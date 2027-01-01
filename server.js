const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { loadEnv } = require('./lib/env');
const { createDatabase } = require('./lib/db');
const { validateUrlFormat, verifyDomainDns } = require('./lib/validate');
const {
  getOrCreateAnonymousId,
  extractReferrerDomain,
  detectDeviceType,
  isKnownBot,
  resolveClickLocation,
  createRateLimiter
} = require('./lib/security');

loadEnv();

const ROOT_DIR = __dirname;
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
}

function serveFile(res, filePath, statusCode = 200) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const data = fs.readFileSync(filePath);
  res.writeHead(statusCode, {
    'Content-Type': contentType,
    'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=3600'
  });
  res.end(data);
}

function createServer(options = {}) {
  const port = Number(options.port ?? process.env.PORT ?? 8000);
  const baseUrl = String(options.baseUrl ?? process.env.BASE_URL ?? `http://localhost:${port}`).replace(/\/+$/, '');
  const cookieSecret = String(
    options.cookieSecret ??
      process.env.COOKIE_SECRET ??
      crypto.randomBytes(32).toString('hex')
  );
  const dbPath = options.dbPath ?? process.env.DB_PATH ?? path.join(ROOT_DIR, 'data', 'shrinkr.db');
  const rateLimitMax = Number(options.rateLimitMax ?? process.env.RATE_LIMIT_MAX ?? 20);
  const rateLimitWindowMs = Number(options.rateLimitWindowMs ?? process.env.RATE_LIMIT_WINDOW_MS ?? 60_000);
  const enableDnsCheck =
    options.enableDnsCheck !== undefined
      ? Boolean(options.enableDnsCheck)
      : String(process.env.ENABLE_DNS_CHECK ?? 'true').toLowerCase() !== 'false';
  const dnsCheckFn = options.dnsCheckFn || verifyDomainDns;
  const geoLookupFn = options.geoLookupFn || resolveClickLocation;

  let baseHost = 'localhost';
  try {
    baseHost = new URL(baseUrl).host;
  } catch {
    baseHost = `localhost:${port}`;
  }

  const isHttps = baseUrl.startsWith('https://');
  const db = createDatabase(dbPath);
  const limiter = createRateLimiter({ maxRequests: rateLimitMax, windowMs: rateLimitWindowMs });

  const server = http.createServer(async (req, res) => {
    setSecurityHeaders(res);

    let reqUrl;
    try {
      reqUrl = new URL(req.url || '/', `http://${req.headers.host || baseHost}`);
    } catch {
      sendJson(res, 400, { error: 'Bad request' });
      return;
    }

    const pathname = reqUrl.pathname;
    const method = (req.method || 'GET').toUpperCase();

    // Health check
    if (pathname === '/health' && method === 'GET') {
      sendJson(res, 200, { status: 'ok' });
      return;
    }

    // Config endpoint (public)
    if (pathname === '/api/config' && method === 'GET') {
      getOrCreateAnonymousId(req, res, cookieSecret, isHttps);
      let shortDomain = baseHost;
      try {
        shortDomain = new URL(baseUrl).host;
      } catch {}
      sendJson(res, 200, { baseUrl, shortDomain });
      return;
    }

    // API routes (scoped to anonymous browser ID)
    if (pathname.startsWith('/api/')) {
      const ownerId = getOrCreateAnonymousId(req, res, cookieSecret, isHttps);

      // GET /api/links
      if (pathname === '/api/links' && method === 'GET') {
        const links = db.listLinksByOwner(ownerId);
        const totalClicks = links.reduce((sum, l) => sum + (l.clicks || 0), 0);
        sendJson(res, 200, { links, totalClicks, baseUrl });
        return;
      }

      // POST /api/links
      if (pathname === '/api/links' && method === 'POST') {
        const rate = limiter.check(ownerId);
        if (!rate.allowed) {
          sendJson(
            res,
            429,
            {
              code: 'RATE_LIMITED',
              error: `Too many links created. Please wait ${rate.retryAfterSec}s and try again.`
            },
            { 'Retry-After': String(rate.retryAfterSec) }
          );
          return;
        }

        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJson(res, err.status || 400, { code: 'BAD_REQUEST', error: err.message });
          return;
        }

        const blockedHosts = [baseHost, req.headers.host || '', 'shrinkr.link'];
        const formatCheck = validateUrlFormat(body.url, blockedHosts);
        if (!formatCheck.ok) {
          sendJson(res, 400, { code: formatCheck.code, error: formatCheck.message });
          return;
        }

        if (enableDnsCheck) {
          const dnsCheck = await dnsCheckFn(formatCheck.hostname);
          if (!dnsCheck.ok) {
            sendJson(res, 400, { code: dnsCheck.code, error: dnsCheck.message });
            return;
          }
        }

        try {
          const created = db.createUniqueLink({
            ownerId,
            originalUrl: formatCheck.url
          });
          sendJson(res, 201, {
            link: {
              code: created.code,
              url: created.originalUrl,
              shortUrl: `${baseUrl}/${created.code}`,
              createdAt: created.createdAt,
              clicks: created.clicks
            }
          });
        } catch (err) {
          console.error('[SHRINKR] Failed to create link:', err);
          sendJson(res, 500, { code: 'SERVER_ERROR', error: 'Unable to save short link. Please try again.' });
        }
        return;
      }

      // DELETE /api/links/:code
      const delMatch = pathname.match(/^\/api\/links\/([A-Za-z0-9_-]{4,16})$/);
      if (delMatch && method === 'DELETE') {
        const deleted = db.deleteLinkByOwner(delMatch[1], ownerId);
        if (!deleted) {
          sendJson(res, 404, { code: 'NOT_FOUND', error: 'Short link not found.' });
          return;
        }
        sendJson(res, 200, { ok: true, code: delMatch[1] });
        return;
      }

      // GET /api/analytics?range=24h|7d|30d&code=optional
      if (pathname === '/api/analytics' && method === 'GET') {
        const range = reqUrl.searchParams.get('range') || '7d';
        const selectedCode = reqUrl.searchParams.get('code') || null;
        const data = db.getAnalytics(ownerId, range, selectedCode);
        sendJson(res, 200, data);
        return;
      }

      sendJson(res, 404, { code: 'NOT_FOUND', error: 'API route not found.' });
      return;
    }

    // Serve SPA root
    if (pathname === '/' && method === 'GET') {
      getOrCreateAnonymousId(req, res, cookieSecret, isHttps);
      serveFile(res, path.join(ROOT_DIR, 'index.html'), 200);
      return;
    }

    // Serve explicit static files
    const staticFiles = new Set(['/styles.css', '/app.js', '/link-pulse.js', '/index.html']);
    if (staticFiles.has(pathname) && method === 'GET') {
      serveFile(res, path.join(ROOT_DIR, pathname.slice(1)), 200);
      return;
    }

    if (pathname.startsWith('/assets/') && method === 'GET') {
      const safeName = path.basename(pathname);
      const assetPath = path.join(ROOT_DIR, 'assets', safeName);
      if (fs.existsSync(assetPath) && fs.statSync(assetPath).isFile()) {
        serveFile(res, assetPath, 200);
        return;
      }
      sendJson(res, 404, { error: 'Asset not found.' });
      return;
    }

    // Public short-link redirect: GET /:code (works for everyone!)
    const codeMatch = pathname.match(/^\/([A-Za-z0-9_-]{3,20})$/);
    if (codeMatch && (method === 'GET' || method === 'HEAD')) {
      const code = codeMatch[1];
      const link = db.findLinkByCode(code);
      if (link) {
        if (method === 'GET') {
          const referrer = extractReferrerDomain(req.headers.referer, [baseHost, req.headers.host || '']);
          const ua = req.headers['user-agent'] || '';
          const deviceType = detectDeviceType(ua);
          const isBot = isKnownBot(ua);
          let location = 'Unknown';
          try {
            location = (await geoLookupFn(req)) || 'Unknown';
          } catch {
            location = 'Unknown';
          }
          db.recordClick({
            code: link.code,
            ownerId: link.ownerId,
            referrer,
            deviceType,
            location,
            isBot
          });
        }
        res.writeHead(302, {
          Location: link.url,
          'Cache-Control': 'no-store'
        });
        res.end();
        return;
      }

      // Unknown short code -> friendly 404 page
      const htmlPath = path.join(ROOT_DIR, 'index.html');
      const html = fs
        .readFileSync(htmlPath, 'utf8')
        .replace(
          '<body',
          `<body data-initial-route="not-found" data-missing-code="${code.replace(/[^A-Za-z0-9_-]/g, '')}"`
        );
      res.writeHead(404, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store'
      });
      res.end(html);
      return;
    }

    // Fallback 404 page
    const htmlPath = path.join(ROOT_DIR, 'index.html');
    const html = fs.readFileSync(htmlPath, 'utf8').replace('<body', '<body data-initial-route="not-found"');
    res.writeHead(404, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(html);
  });

  server.shrinkrDb = db;
  server.shrinkrBaseUrl = baseUrl;
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 8000);
  const server = createServer({ port });
  server.listen(port, () => {
    console.log(`SHRINKR running at ${server.shrinkrBaseUrl} (listening on port ${port})`);
  });
}

module.exports = { createServer };
