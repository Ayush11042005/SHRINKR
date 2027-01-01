const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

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

function createDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(path.resolve(dbPath));
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS links (
      code TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      original_url TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      clicks INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_links_owner_created
      ON links(owner_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS clicks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      clicked_at INTEGER NOT NULL,
      referrer TEXT NOT NULL DEFAULT 'Direct',
      device_type TEXT NOT NULL DEFAULT 'Desktop',
      location TEXT NOT NULL DEFAULT 'Unknown',
      is_bot INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (code) REFERENCES links(code) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_clicks_owner_time
      ON clicks(owner_id, clicked_at DESC);

    CREATE INDEX IF NOT EXISTS idx_clicks_code_time
      ON clicks(code, clicked_at DESC);
  `);

  // Safe migration for existing databases created before location/is_bot columns
  const existingCols = new Set(
    db.prepare('PRAGMA table_info(clicks)').all().map((c) => c.name)
  );
  if (!existingCols.has('location')) {
    db.exec("ALTER TABLE clicks ADD COLUMN location TEXT NOT NULL DEFAULT 'Unknown'");
  }
  if (!existingCols.has('is_bot')) {
    db.exec('ALTER TABLE clicks ADD COLUMN is_bot INTEGER NOT NULL DEFAULT 0');
  }

  const stmtFindByCode = db.prepare(
    'SELECT code, owner_id, original_url, created_at, clicks FROM links WHERE code = ?'
  );
  const stmtFindByOwner = db.prepare(
    'SELECT code, original_url, created_at, clicks FROM links WHERE owner_id = ? ORDER BY created_at DESC'
  );
  const stmtInsertLink = db.prepare(
    'INSERT INTO links (code, owner_id, original_url, created_at, clicks) VALUES (?, ?, ?, ?, 0)'
  );
  const stmtDeleteLink = db.prepare(
    'DELETE FROM links WHERE code = ? AND owner_id = ?'
  );
  const stmtIncrementClicks = db.prepare(
    'UPDATE links SET clicks = clicks + 1 WHERE code = ?'
  );
  const stmtInsertClick = db.prepare(
    'INSERT INTO clicks (code, owner_id, clicked_at, referrer, device_type, location, is_bot) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  const stmtClicksBetween = db.prepare(
    'SELECT code, clicked_at, referrer, device_type, location, is_bot FROM clicks WHERE owner_id = ? AND clicked_at >= ? AND clicked_at <= ? ORDER BY clicked_at ASC'
  );
  const stmtClicksByCodeBetween = db.prepare(
    'SELECT code, clicked_at, referrer, device_type, location, is_bot FROM clicks WHERE owner_id = ? AND code = ? AND clicked_at >= ? AND clicked_at <= ? ORDER BY clicked_at ASC'
  );
  const stmtLinksCreatedBetween = db.prepare(
    'SELECT COUNT(*) AS cnt FROM links WHERE owner_id = ? AND created_at >= ? AND created_at <= ?'
  );

  function createUniqueLink({ ownerId, originalUrl, codeLength = 6, codeGenerator = generateCode }) {
    const now = Date.now();
    let length = codeLength;
    for (let attempt = 0; attempt < 20; attempt++) {
      if (attempt === 10) length += 1;
      const code = codeGenerator(length);
      try {
        stmtInsertLink.run(code, ownerId, originalUrl, now);
        return {
          code,
          originalUrl,
          createdAt: now,
          clicks: 0
        };
      } catch (err) {
        const msg = String((err && err.message) || '');
        if (msg.includes('UNIQUE constraint') || msg.includes('PRIMARY KEY')) {
          continue;
        }
        throw err;
      }
    }
    throw new Error('Could not generate a unique short code after multiple attempts.');
  }

  function listLinksByOwner(ownerId) {
    return stmtFindByOwner.all(ownerId).map((row) => ({
      code: row.code,
      url: row.original_url,
      createdAt: row.created_at,
      clicks: row.clicks
    }));
  }

  function findLinkByCode(code) {
    const row = stmtFindByCode.get(code);
    if (!row) return null;
    return {
      code: row.code,
      ownerId: row.owner_id,
      url: row.original_url,
      createdAt: row.created_at,
      clicks: row.clicks
    };
  }

  function deleteLinkByOwner(code, ownerId) {
    const result = stmtDeleteLink.run(code, ownerId);
    return result.changes > 0;
  }

  function recordClick({
    code,
    ownerId,
    referrer = 'Direct',
    deviceType = 'Desktop',
    location = 'Unknown',
    isBot = false,
    clickedAt = Date.now()
  }) {
    const cleanLocation = String(location || 'Unknown').trim() || 'Unknown';
    stmtIncrementClicks.run(code);
    stmtInsertClick.run(code, ownerId, clickedAt, referrer, deviceType, cleanLocation, isBot ? 1 : 0);
  }

  function getAnalytics(ownerId, range = '7d', selectedCode = null, now = Date.now()) {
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

    const ownerLinks = listLinksByOwner(ownerId);
    const activeCode =
      selectedCode && ownerLinks.some((l) => l.code === selectedCode) ? selectedCode : null;

    const currentEvents = activeCode
      ? stmtClicksByCodeBetween.all(ownerId, activeCode, startTs, endAligned)
      : stmtClicksBetween.all(ownerId, startTs, endAligned);

    const prevEvents = activeCode
      ? stmtClicksByCodeBetween.all(ownerId, activeCode, prevStartTs, prevEndTs)
      : stmtClicksBetween.all(ownerId, prevStartTs, prevEndTs);

    const linksCreatedCurrent = activeCode
      ? ownerLinks.filter((l) => l.code === activeCode && l.createdAt >= startTs && l.createdAt <= endAligned).length
      : Number((stmtLinksCreatedBetween.get(ownerId, startTs, endAligned) || {}).cnt || 0);

    const linksCreatedPrev = activeCode
      ? ownerLinks.filter((l) => l.code === activeCode && l.createdAt >= prevStartTs && l.createdAt <= prevEndTs).length
      : Number((stmtLinksCreatedBetween.get(ownerId, prevStartTs, prevEndTs) || {}).cnt || 0);

    const bucketLabels = [];
    for (let i = 0; i < config.buckets; i++) {
      const ts = startTs + i * config.bucketMs;
      const d = new Date(ts);
      if (config.label === '24h') {
        bucketLabels.push(d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false }));
      } else {
        bucketLabels.push(d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }));
      }
    }

    // Aggregate totals, bots, devices, and locations
    let humanClicks = 0;
    let totalClicks = currentEvents.length;
    let prevHumanClicks = 0;
    const prevTotalClicks = prevEvents.length;
    let latestClickAt = 0;

    const locationTotals = new Map();
    const deviceCounts = { Desktop: 0, Mobile: 0, Tablet: 0 };

    for (const ev of prevEvents) {
      if (!ev.is_bot) prevHumanClicks += 1;
    }

    for (const ev of currentEvents) {
      if (!ev.is_bot) humanClicks += 1;
      if (ev.clicked_at > latestClickAt) latestClickAt = ev.clicked_at;

      const loc = ev.location && String(ev.location).trim() ? String(ev.location).trim() : 'Unknown';
      locationTotals.set(loc, (locationTotals.get(loc) || 0) + 1);

      if (ev.device_type === 'Mobile') deviceCounts.Mobile += 1;
      else if (ev.device_type === 'Tablet') deviceCounts.Tablet += 1;
      else deviceCounts.Desktop += 1;
    }

    // Determine top 5 locations + "Other"
    const sortedLocations = Array.from(locationTotals.entries()).sort((a, b) => b[1] - a[1]);
    const topLocations = sortedLocations.slice(0, 5).map(([name]) => name);
    const hasOther = sortedLocations.length > 5;
    const seriesNames = hasOther ? [...topLocations, 'Other'] : topLocations;

    const seriesBuckets = new Map(seriesNames.map((name) => [name, new Array(config.buckets).fill(0)]));
    const seriesTotals = new Map(seriesNames.map((name) => [name, 0]));

    for (const ev of currentEvents) {
      const idx = Math.floor((ev.clicked_at - startTs) / config.bucketMs);
      if (idx < 0 || idx >= config.buckets) continue;

      const rawLoc = ev.location && String(ev.location).trim() ? String(ev.location).trim() : 'Unknown';
      const bucketKey = topLocations.includes(rawLoc) ? rawLoc : 'Other';
      if (!seriesBuckets.has(bucketKey)) continue;
      seriesBuckets.get(bucketKey)[idx] += 1;
      seriesTotals.set(bucketKey, (seriesTotals.get(bucketKey) || 0) + 1);
    }

    const locationSeries = seriesNames.map((name) => ({
      name,
      total: seriesTotals.get(name) || 0,
      buckets: seriesBuckets.get(name) || new Array(config.buckets).fill(0)
    }));

    return {
      range: config.label,
      selectedCode: activeCode,
      updatedAt: now,
      latestClickAt,
      bucketLabels,
      locationSeries,
      stats: {
        linksCreated: {
          value: linksCreatedCurrent,
          previous: linksCreatedPrev,
          delta: calcDelta(linksCreatedCurrent, linksCreatedPrev)
        },
        humanClicks: {
          value: humanClicks,
          previous: prevHumanClicks,
          delta: calcDelta(humanClicks, prevHumanClicks)
        },
        totalClicks: {
          value: totalClicks,
          previous: prevTotalClicks,
          delta: calcDelta(totalClicks, prevTotalClicks)
        }
      },
      devices: [
        { name: 'Desktop', count: deviceCounts.Desktop },
        { name: 'Mobile', count: deviceCounts.Mobile },
        { name: 'Tablet', count: deviceCounts.Tablet }
      ],
      availableLinks: ownerLinks.map((l) => ({
        code: l.code,
        url: l.url,
        clicks: l.clicks
      }))
    };
  }

  return {
    db,
    createUniqueLink,
    listLinksByOwner,
    findLinkByCode,
    deleteLinkByOwner,
    recordClick,
    getAnalytics,
    close: () => db.close()
  };
}

module.exports = { createDatabase, generateCode };
