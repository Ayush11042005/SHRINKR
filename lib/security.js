const crypto = require('node:crypto');

const COOKIE_NAME = 'shrinkr_uid';

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const val = decodeURIComponent(pair.slice(idx + 1).trim());
    out[key] = val;
  }
  return out;
}

function signId(id, secret) {
  const mac = crypto.createHmac('sha256', secret).update(id).digest('base64url');
  return `${id}.${mac}`;
}

function verifySignedId(signedValue, secret) {
  if (!signedValue || typeof signedValue !== 'string') return null;
  const dotIdx = signedValue.lastIndexOf('.');
  if (dotIdx === -1) return null;
  const id = signedValue.slice(0, dotIdx);
  const sig = signedValue.slice(dotIdx + 1);
  if (!id || !sig) return null;
  const expected = crypto.createHmac('sha256', secret).update(id).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  return id;
}

function getOrCreateAnonymousId(req, res, secret, isSecure = false) {
  const cookies = parseCookies(req.headers.cookie);
  const existing = verifySignedId(cookies[COOKIE_NAME], secret);
  if (existing) {
    return existing;
  }
  const id = crypto.randomBytes(16).toString('hex');
  const signed = signId(id, secret);
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(signed)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${60 * 60 * 24 * 365}`
  ];
  if (isSecure) parts.push('Secure');
  const prev = res.getHeader('Set-Cookie');
  const next = prev ? (Array.isArray(prev) ? [...prev, parts.join('; ')] : [prev, parts.join('; ')]) : parts.join('; ');
  res.setHeader('Set-Cookie', next);
  return id;
}

function extractReferrerDomain(referrerHeader, ownHosts = []) {
  if (!referrerHeader) return 'Direct';
  try {
    const u = new URL(referrerHeader);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (!host) return 'Direct';
    const selfSet = new Set(ownHosts.map((h) => String(h || '').toLowerCase().replace(/^www\./, '').split(':')[0]));
    if (selfSet.has(host)) return 'SHRINKR';
    return host;
  } catch {
    return 'Direct';
  }
}

function detectDeviceType(userAgent) {
  const ua = String(userAgent || '').toLowerCase();
  if (!ua) return 'Desktop';
  if (/ipad|tablet|playbook|silk|(android(?!.*mobile))/.test(ua)) return 'Tablet';
  if (/mobi|iphone|ipod|android|blackberry|iemobile|opera mini/.test(ua)) return 'Mobile';
  return 'Desktop';
}

const BOT_UA_PATTERN =
  /bot|crawler|spider|slurp|facebookexternalhit|twitterbot|slackbot|discordbot|whatsapp|telegrambot|linkedinbot|embedly|quora|pinterest|lighthouse|headlesschrome|phantomjs|puppeteer|playwright|curl|wget|python-requests|python-urllib|axios|node-fetch|undici|go-http-client|java\/|okhttp|uptime|monitoring|pingdom|statuspage|preview|scrapy/i;

function isKnownBot(userAgent) {
  if (!userAgent) return false;
  return BOT_UA_PATTERN.test(String(userAgent));
}

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  const realIp = req.headers['x-real-ip'] || req.headers['cf-connecting-ip'] || req.headers['fly-client-ip'];
  if (typeof realIp === 'string' && realIp.trim()) {
    return realIp.trim();
  }
  return (req.socket && req.socket.remoteAddress) || '';
}

function isLocalIp(ip) {
  const clean = String(ip || '').toLowerCase().replace(/^::ffff:/, '').trim();
  if (!clean) return true;
  if (clean === '::1' || clean === 'localhost' || clean === '0.0.0.0') return true;
  if (clean.startsWith('127.') || clean.startsWith('10.') || clean.startsWith('192.168.') || clean.startsWith('169.254.')) {
    return true;
  }
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(clean)) return true;
  if (clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('fe80')) return true;
  return false;
}

function resolveLocationFromHeaders(headers = {}) {
  const city =
    headers['x-vercel-ip-city'] ||
    headers['cf-ipcity'] ||
    headers['x-geo-city'] ||
    '';
  const country =
    headers['cf-ipcountry'] ||
    headers['x-vercel-ip-country'] ||
    headers['x-geo-country'] ||
    headers['x-country-code'] ||
    '';

  const cleanCity = String(city).trim();
  const cleanCountry = String(country).trim().toUpperCase();
  if (cleanCity && cleanCity !== 'unknown') {
    try {
      return decodeURIComponent(cleanCity);
    } catch {
      return cleanCity;
    }
  }
  if (cleanCountry && cleanCountry !== 'XX' && cleanCountry !== 'T1' && cleanCountry !== 'UNKNOWN') {
    return cleanCountry;
  }
  return '';
}

async function resolveClickLocation(req, timeoutMs = 1500) {
  // 1. Prefer CDN / reverse-proxy headers (zero external call, instant)
  const fromHeaders = resolveLocationFromHeaders(req.headers);
  if (fromHeaders) return fromHeaders;

  // 2. Skip private/local IPs (cannot resolve city/country)
  const ip = getClientIp(req);
  if (isLocalIp(ip)) return 'Unknown';

  // 3. Best-effort public IP lookup — IP is discarded immediately after this returns
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`https://ipapi.co/${encodeURIComponent(ip)}/json/`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' }
    });
    if (!res.ok) return 'Unknown';
    const data = await res.json();
    if (data && typeof data.city === 'string' && data.city.trim()) {
      return data.city.trim();
    }
    if (data && typeof data.country_name === 'string' && data.country_name.trim()) {
      return data.country_name.trim();
    }
    return 'Unknown';
  } catch {
    return 'Unknown';
  } finally {
    clearTimeout(timer);
  }
}

function createRateLimiter({ maxRequests = 20, windowMs = 60_000 } = {}) {
  const buckets = new Map();

  function cleanup(now) {
    if (buckets.size < 500) return;
    for (const [key, entry] of buckets.entries()) {
      if (now - entry.start >= windowMs) {
        buckets.delete(key);
      }
    }
  }

  function check(key) {
    const now = Date.now();
    cleanup(now);
    const entry = buckets.get(key);
    if (!entry || now - entry.start >= windowMs) {
      buckets.set(key, { start: now, count: 1 });
      return { allowed: true, remaining: Math.max(0, maxRequests - 1), retryAfterSec: 0 };
    }
    if (entry.count >= maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.start + windowMs - now) / 1000));
      return { allowed: false, remaining: 0, retryAfterSec };
    }
    entry.count += 1;
    return { allowed: true, remaining: Math.max(0, maxRequests - entry.count), retryAfterSec: 0 };
  }

  return { check };
}

module.exports = {
  COOKIE_NAME,
  parseCookies,
  signId,
  verifySignedId,
  getOrCreateAnonymousId,
  extractReferrerDomain,
  detectDeviceType,
  isKnownBot,
  resolveLocationFromHeaders,
  resolveClickLocation,
  createRateLimiter
};
