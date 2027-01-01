let cachedHandler = null;
let initError = null;

function getHandler() {
  if (cachedHandler) return cachedHandler;
  if (initError) throw initError;

  try {
    const { createServer } = require('../server');
    const dbPath = process.env.DB_PATH || '/tmp/shrinkr.db';
    const baseUrl =
      process.env.BASE_URL ||
      (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : 'http://localhost:3000');

    const server = createServer({
      dbPath,
      baseUrl,
      enableDnsCheck: String(process.env.ENABLE_DNS_CHECK ?? 'true').toLowerCase() !== 'false'
    });
    cachedHandler = server.listeners('request')[0];
    return cachedHandler;
  } catch (err) {
    initError = err;
    throw err;
  }
}

module.exports = (req, res) => {
  try {
    const handler = getHandler();
    return handler(req, res);
  } catch (err) {
    console.error('[SHRINKR Vercel] Function init failed:', err);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(
      JSON.stringify({
        code: 'FUNCTION_INIT_ERROR',
        error: err && err.message ? err.message : 'Server initialization failed.',
        hint: 'Ensure Vercel Project Settings -> General -> Node.js Version is set to 22.x (required for node:sqlite).'
      })
    );
  }
};
