const crypto = require('node:crypto');
const { validateUrlFormat, verifyDomainDns } = require('../lib/validate');
const {
  getOrCreateAnonymousId,
  extractReferrerDomain,
  detectDeviceType,
  isKnownBot,
  resolveClickLocation,
  createRateLimiter
} = require('../lib/security');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

function generateCode(length = 6) {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

function calcDelta(current, previous) {
  if (previous === 0) {
    if (current === 0) return { pct: 0, label: '0%', direction: 'flat' };
    return { pct: 100, label: '+100%', direction: 'up' };
  }
  const raw = Math.round(((current - previous) / previous) * 100);
  if (raw > 0) return { pct: raw, label: `+${raw}%`, direction: 'up' };
  if (raw < 0) return { pct: raw, label: `${raw}%`, direction: 'down' };
  return { pct: 0, label: '0%', direction: 'flat' };
}

// Pure-JS in-memory fallback (works on every Node.js version without node:sqlite)
function createMemoryStore() {
  const links = new Map(); // code -> { code, ownerId, url, createdAt, clicks }
  const clicks = []; // { code, ownerId, clickedAt, referrer, deviceType, location, isBot }

  return {
    createUniqueLink({ ownerId, originalUrl }) {
      const now = Date.now();
      for (let attempt = 0; attempt < 20; attempt++) {
        const code = generateCode(attempt >= 10 ? 7 : 6);
        if (links.has(code)) continue;
        links.set(code, { code, ownerId, url: originalUrl, createdAt: now, clicks: 0 });
        return { code, originalUrl, createdAt: now, clicks: 0 };
      }
      throw new Error('Could not generate a unique short code.');
    },
    listLinksByOwner(ownerId) {
      return Array.from(links.values())
        .filter((l) => l.ownerId === ownerId)
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(({ code, url, createdAt, clicks: c }) => ({ code, url, createdAt, clicks: c }));
    },
    findLinkByCode(code) {
      return links.get(code) || null;
    },
    deleteLinkByOwner(code, ownerId) {
      const item = links.get(code);
      if (!item || item.ownerId !== ownerId) return false;
      links.delete(code);
      return true;
    },
    recordClick({ code, ownerId, referrer = 'Direct', deviceType = 'Desktop', location = 'Unknown', isBot = false, clickedAt = Date.now() }) {
      const item = links.get(code);
      if (item) item.clicks += 1;
      clicks.push({ code, ownerId, clickedAt, referrer, deviceType, location, isBot: Boolean(isBot) });
    },
    getAnalytics(ownerId, range = '7d', selectedCode = null, now = Date.now()) {
      const config = {
        '24h': { buckets: 12, bucketMs: 2 * 60 * 60 * 1000, label: '24h' },
        '7d': { buckets: 7, bucketMs: 24 * 60 * 60 * 1000, label: '7d' },
        '30d': { buckets: 10, bucketMs: 3 * 24 * 60 * 60 * 1000, label: '30d' }
      }[range] || { buckets: 7, bucketMs: 24 * 60 * 60 * 1000, label: '7d' };

      const windowMs = config.buckets * config.bucketMs;
      const endAligned = Math.ceil(now / config.bucketMs) * config.bucketMs;
      const startTs = endAligned - windowMs;
      const prevStartTs = startTs - windowMs;
      const prevEndTs = startTs - 1;

      const ownerLinks = this.listLinksByOwner(ownerId);
      const activeCode = selectedCode && ownerLinks.some((l) => l.code === selectedCode) ? selectedCode : null;

      const currentEvents = clicks.filter(
        (ev) => ev.ownerId === ownerId && (!activeCode || ev.code === activeCode) && ev.clickedAt >= startTs && ev.clickedAt <= endAligned
      );
      const prevEvents = clicks.filter(
        (ev) => ev.ownerId === ownerId && (!activeCode || ev.code === activeCode) && ev.clickedAt >= prevStartTs && ev.clickedAt <= prevEndTs
      );

      const linksCreatedCurrent = ownerLinks.filter(
        (l) => (!activeCode || l.code === activeCode) && l.createdAt >= startTs && l.createdAt <= endAligned
      ).length;
      const linksCreatedPrev = ownerLinks.filter(
        (l) => (!activeCode || l.code === activeCode) && l.createdAt >= prevStartTs && l.createdAt <= prevEndTs
      ).length;

      const bucketLabels = [];
      for (let i = 0; i < config.buckets; i++) {
        const d = new Date(startTs + i * config.bucketMs);
        bucketLabels.push(
          config.label === '24h'
            ? d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
            : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
        );
      }

      let humanClicks = 0;
      let prevHumanClicks = 0;
      let latestClickAt = 0;
      const locationTotals = new Map();
      const deviceCounts = { Desktop: 0, Mobile: 0, Tablet: 0 };

      for (const ev of prevEvents) if (!ev.isBot) prevHumanClicks += 1;
      for (const ev of currentEvents) {
        if (!ev.isBot) humanClicks += 1;
        if (ev.clickedAt > latestClickAt) latestClickAt = ev.clickedAt;
        const loc = ev.location && String(ev.location).trim() ? String(ev.location).trim() : 'Unknown';
        locationTotals.set(loc, (locationTotals.get(loc) || 0) + 1);
        if (ev.deviceType === 'Mobile') deviceCounts.Mobile += 1;
        else if (ev.deviceType === 'Tablet') deviceCounts.Tablet += 1;
        else deviceCounts.Desktop += 1;
      }

      const sortedLocations = Array.from(locationTotals.entries()).sort((a, b) => b[1] - a[1]);
      const topLocations = sortedLocations.slice(0, 5).map(([name]) => name);
      const seriesNames = sortedLocations.length > 5 ? [...topLocations, 'Other'] : topLocations;

      const seriesBuckets = new Map(seriesNames.map((n) => [n, new Array(config.buckets).fill(0)]));
      const seriesTotals = new Map(seriesNames.map((n) => [n, 0]));

      for (const ev of currentEvents) {
        const idx = Math.floor((ev.clickedAt - startTs) / config.bucketMs);
        if (idx < 0 || idx >= config.buckets) continue;
        const rawLoc = ev.location && String(ev.location).trim() ? String(ev.location).trim() : 'Unknown';
        const key = topLocations.includes(rawLoc) ? rawLoc : 'Other';
        if (!seriesBuckets.has(key)) continue;
        seriesBuckets.get(key)[idx] += 1;
        seriesTotals.set(key, (seriesTotals.get(key) || 0) + 1);
      }

      return {
        range: config.label,
        selectedCode: activeCode,
        updatedAt: now,
        latestClickAt,
        bucketLabels,
        locationSeries: seriesNames.map((name) => ({
          name,
          total: seriesTotals.get(name) || 0,
          buckets: seriesBuckets.get(name) || new Array(config.buckets).fill(0)
        })),
        stats: {
          linksCreated: { value: linksCreatedCurrent, previous: linksCreatedPrev, delta: calcDelta(linksCreatedCurrent, linksCreatedPrev) },
          humanClicks: { value: humanClicks, previous: prevHumanClicks, delta: calcDelta(humanClicks, prevHumanClicks) },
          totalClicks: { value: currentEvents.length, previous: prevEvents.length, delta: calcDelta(currentEvents.length, prevEvents.length) }
        },
        devices: [
          { name: 'Desktop', count: deviceCounts.Desktop },
          { name: 'Mobile', count: deviceCounts.Mobile },
          { name: 'Tablet', count: deviceCounts.Tablet }
        ],
        availableLinks: ownerLinks.map((l) => ({ code: l.code, url: l.url, clicks: l.clicks }))
      };
    }
  };
}

let store;
let storageEngine = 'memory';
try {
  const { createDatabase } = require('../lib/db');
  store = createDatabase(process.env.DB_PATH || '/tmp/shrinkr.db');
  storageEngine = 'sqlite';
} catch {
  store = createMemoryStore();
}

const cookieSecret = process.env.COOKIE_SECRET || crypto.randomBytes(32).toString('hex');
const limiter = createRateLimiter({
  maxRequests: Number(process.env.RATE_LIMIT_MAX || 20),
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS || 60000)
});

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

module.exports = async (req, res) => {
  const host = req.headers.host || 'localhost';
  const proto = req.headers['x-forwarded-proto'] || (host.includes('localhost') ? 'http' : 'https');
  const baseUrl = (process.env.BASE_URL || `${proto}://${host}`).replace(/\/+$/, '');
  const isHttps = baseUrl.startsWith('https://');
  const reqUrl = new URL(req.url || '/', `${proto}://${host}`);
  const pathname = reqUrl.pathname;
  const method = (req.method || 'GET').toUpperCase();

  if (pathname === '/health') {
    return sendJson(res, 200, { status: 'ok', storage: storageEngine });
  }

  if (pathname === '/api/config' && method === 'GET') {
    getOrCreateAnonymousId(req, res, cookieSecret, isHttps);
    return sendJson(res, 200, { baseUrl, shortDomain: new URL(baseUrl).host });
  }

  if (pathname.startsWith('/api/')) {
    const ownerId = getOrCreateAnonymousId(req, res, cookieSecret, isHttps);

    if (pathname === '/api/links' && method === 'GET') {
      const list = store.listLinksByOwner(ownerId);
      const totalClicks = list.reduce((sum, l) => sum + (l.clicks || 0), 0);
      return sendJson(res, 200, { links: list, totalClicks, baseUrl });
    }

    if (pathname === '/api/links' && method === 'POST') {
      const rate = limiter.check(ownerId);
      if (!rate.allowed) {
        return sendJson(res, 429, { code: 'RATE_LIMITED', error: `Too many links created. Please wait ${rate.retryAfterSec}s and try again.` }, { 'Retry-After': String(rate.retryAfterSec) });
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, 400, { code: 'BAD_REQUEST', error: err.message });
      }

      const formatCheck = validateUrlFormat(body.url, [new URL(baseUrl).host, host, 'shrinkr.link']);
      if (!formatCheck.ok) {
        return sendJson(res, 400, { code: formatCheck.code, error: formatCheck.message });
      }

      if (String(process.env.ENABLE_DNS_CHECK ?? 'true').toLowerCase() !== 'false') {
        const dnsCheck = await verifyDomainDns(formatCheck.hostname);
        if (!dnsCheck.ok) {
          return sendJson(res, 400, { code: dnsCheck.code, error: dnsCheck.message });
        }
      }

      const created = store.createUniqueLink({ ownerId, originalUrl: formatCheck.url });
      return sendJson(res, 201, {
        link: {
          code: created.code,
          url: created.originalUrl,
          shortUrl: `${baseUrl}/${created.code}`,
          createdAt: created.createdAt,
          clicks: created.clicks
        }
      });
    }

    const delMatch = pathname.match(/^\/api\/links\/([A-Za-z0-9_-]{4,16})$/);
    if (delMatch && method === 'DELETE') {
      const deleted = store.deleteLinkByOwner(delMatch[1], ownerId);
      if (!deleted) return sendJson(res, 404, { code: 'NOT_FOUND', error: 'Short link not found.' });
      return sendJson(res, 200, { ok: true, code: delMatch[1] });
    }

    if (pathname === '/api/analytics' && method === 'GET') {
      const range = reqUrl.searchParams.get('range') || '7d';
      const selectedCode = reqUrl.searchParams.get('code') || null;
      return sendJson(res, 200, store.getAnalytics(ownerId, range, selectedCode));
    }

    return sendJson(res, 404, { code: 'NOT_FOUND', error: 'API route not found.' });
  }

  // Public redirect: GET /:code
  const codeMatch = pathname.match(/^\/([A-Za-z0-9_-]{3,20})$/);
  if (codeMatch && (method === 'GET' || method === 'HEAD')) {
    const link = store.findLinkByCode(codeMatch[1]);
    if (link) {
      if (method === 'GET') {
        const referrer = extractReferrerDomain(req.headers.referer, [new URL(baseUrl).host, host]);
        const ua = req.headers['user-agent'] || '';
        const location = (await resolveClickLocation(req).catch(() => 'Unknown')) || 'Unknown';
        store.recordClick({
          code: link.code,
          ownerId: link.ownerId,
          referrer,
          deviceType: detectDeviceType(ua),
          location,
          isBot: isKnownBot(ua)
        });
      }
      res.writeHead(302, { Location: link.url, 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
  }

  res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end('<h1>404 — Link not found</h1><p><a href="/">Back to SHRINKR</a></p>');
};
