const { createServer } = require('../server');

// Vercel serverless filesystem is read-only outside /tmp.
// For permanent persistence in production, swap SQLite for a cloud database (e.g. Neon, Turso, or Upstash).
const dbPath = process.env.DB_PATH || '/tmp/shrinkr.db';
const baseUrl =
  process.env.BASE_URL ||
  (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : 'http://localhost:3000');

const server = createServer({
  dbPath,
  baseUrl,
  enableDnsCheck: String(process.env.ENABLE_DNS_CHECK ?? 'true').toLowerCase() !== 'false'
});

const requestHandler = server.listeners('request')[0];

module.exports = (req, res) => requestHandler(req, res);
