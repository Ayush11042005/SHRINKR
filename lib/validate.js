const dns = require('node:dns').promises;
const net = require('node:net');

const ERROR_MESSAGES = {
  EMPTY: 'Enter a valid link, like https://example.com/page',
  INVALID: 'Enter a valid link, like https://example.com/page',
  SPACES: 'Links cannot contain spaces. Remove any spaces and try again.',
  SCHEME: 'Only http:// and https:// links are supported.',
  PRIVATE_HOST: "Local and private network links can't be shortened.",
  SELF_LINK: "You can't shorten a SHRINKR link.",
  DNS_NOT_FOUND: "We couldn't find this website. Check the spelling."
};

function isPrivateIPv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 169 && b === 254) return true; // link-local 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  return false;
}

function isPrivateIPv6(ip) {
  const lower = ip.toLowerCase();
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // fc00::/7
  if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
    return true; // fe80::/10
  }
  if (lower.startsWith('::ffff:')) {
    const mapped = lower.slice('::ffff:'.length);
    if (net.isIPv4(mapped)) return isPrivateIPv4(mapped);
  }
  return false;
}

function isPrivateIP(address) {
  const clean = address.replace(/^\[|\]$/g, '');
  if (net.isIPv4(clean)) return isPrivateIPv4(clean);
  if (net.isIPv6(clean)) return isPrivateIPv6(clean);
  return false;
}

function isPrivateHostname(hostname) {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.endsWith('.lan') ||
    h.endsWith('.home.arpa')
  ) {
    return true;
  }
  if (net.isIP(h)) return isPrivateIP(h);
  return false;
}

function isValidDomainSyntax(hostname) {
  const h = hostname.toLowerCase();
  if (!h || h.length > 253) return false;
  if (h.startsWith('.') || h.endsWith('.') || h.includes('..')) return false;
  const labels = h.split('.');
  if (labels.length < 2) return false; // Must have domain ending
  const tld = labels[labels.length - 1];
  if (!/^[a-z]{2,63}$/.test(tld)) return false;
  for (const label of labels) {
    if (!label || label.length > 63) return false;
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) return false;
  }
  return true;
}

function normalizeHost(host) {
  return String(host || '').toLowerCase().replace(/^www\./, '').split(':')[0];
}

function validateUrlFormat(rawInput, blockedHosts = []) {
  if (typeof rawInput !== 'string') {
    return { ok: false, code: 'EMPTY', message: ERROR_MESSAGES.EMPTY };
  }

  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, code: 'EMPTY', message: ERROR_MESSAGES.EMPTY };
  }

  if (/\s/.test(trimmed)) {
    return { ok: false, code: 'SPACES', message: ERROR_MESSAGES.SPACES };
  }

  if (/[\u0000-\u001F\u007F]/.test(trimmed)) {
    return { ok: false, code: 'INVALID', message: ERROR_MESSAGES.INVALID };
  }

  if (trimmed.length > 2048) {
    return { ok: false, code: 'INVALID', message: 'Link is too long. Please keep it under 2,048 characters.' };
  }

  // Detect explicit scheme (e.g. javascript:, data:, file:, ftp:, http:, https:)
  const schemeMatch = trimmed.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
  let candidate = trimmed;

  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') {
      return { ok: false, code: 'SCHEME', message: ERROR_MESSAGES.SCHEME };
    }
    if (!/^https?:\/\/[^/]/i.test(trimmed)) {
      return { ok: false, code: 'INVALID', message: ERROR_MESSAGES.INVALID };
    }
  } else {
    if (trimmed.startsWith('//')) {
      return { ok: false, code: 'INVALID', message: ERROR_MESSAGES.INVALID };
    }
    candidate = `https://${trimmed}`;
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, code: 'INVALID', message: ERROR_MESSAGES.INVALID };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, code: 'SCHEME', message: ERROR_MESSAGES.SCHEME };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, code: 'INVALID', message: ERROR_MESSAGES.INVALID };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname) {
    return { ok: false, code: 'INVALID', message: ERROR_MESSAGES.INVALID };
  }

  // Block localhost and private IP/hosts first (clearer error than self-link during local dev)
  if (isPrivateHostname(hostname)) {
    return { ok: false, code: 'PRIVATE_HOST', message: ERROR_MESSAGES.PRIVATE_HOST };
  }

  // Block SHRINKR's own short links
  const normalizedTarget = normalizeHost(hostname);
  const selfHosts = new Set(['shrinkr.link', ...blockedHosts.map(normalizeHost)].filter(Boolean));
  if (selfHosts.has(normalizedTarget)) {
    return { ok: false, code: 'SELF_LINK', message: ERROR_MESSAGES.SELF_LINK };
  }

  // Require a valid public domain ending (reject bare IPs or missing TLDs)
  if (net.isIP(hostname.replace(/^\[|\]$/g, ''))) {
    return { ok: false, code: 'INVALID', message: ERROR_MESSAGES.INVALID };
  }

  if (!isValidDomainSyntax(hostname)) {
    return { ok: false, code: 'INVALID', message: ERROR_MESSAGES.INVALID };
  }

  return {
    ok: true,
    url: parsed.toString(),
    hostname
  };
}

function withTimeout(promise, ms) {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error('DNS lookup timed out');
      err.code = 'ETIMEOUT';
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

async function verifyDomainDns(hostname, timeoutMs = 4000) {
  try {
    const records = await withTimeout(dns.lookup(hostname, { all: true }), timeoutMs);
    if (!Array.isArray(records) || records.length === 0) {
      return { ok: false, code: 'DNS_NOT_FOUND', message: ERROR_MESSAGES.DNS_NOT_FOUND };
    }
    for (const rec of records) {
      if (rec && rec.address && isPrivateIP(rec.address)) {
        return { ok: false, code: 'PRIVATE_HOST', message: ERROR_MESSAGES.PRIVATE_HOST };
      }
    }
    return { ok: true };
  } catch (err) {
    if (
      err &&
      (err.code === 'ENOTFOUND' ||
        err.code === 'ENODATA' ||
        err.code === 'EAI_FAIL' ||
        err.code === 'EAI_NONAME' ||
        err.code === 'ESERVFAIL' ||
        err.code === 'ETIMEOUT' ||
        err.code === 'EAI_AGAIN')
    ) {
      return { ok: false, code: 'DNS_NOT_FOUND', message: ERROR_MESSAGES.DNS_NOT_FOUND };
    }
    return { ok: false, code: 'DNS_NOT_FOUND', message: ERROR_MESSAGES.DNS_NOT_FOUND };
  }
}

module.exports = {
  ERROR_MESSAGES,
  validateUrlFormat,
  verifyDomainDns,
  isPrivateHostname,
  isPrivateIP
};
