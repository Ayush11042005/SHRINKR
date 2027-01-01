const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validateUrlFormat } = require('../lib/validate');
const { createDatabase } = require('../lib/db');
const { createServer } = require('../server');

function extractCookie(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  if (!raw.length) return '';
  return raw[0].split(';')[0];
}

test('URL validator accepts valid links and prepends https:// when missing', () => {
  const a = validateUrlFormat('https://example.com/page?q=1');
  assert.equal(a.ok, true);
  assert.equal(a.url, 'https://example.com/page?q=1');

  const b = validateUrlFormat('http://example.org/docs');
  assert.equal(b.ok, true);
  assert.equal(b.url, 'http://example.org/docs');

  const c = validateUrlFormat('example.com/hello');
  assert.equal(c.ok, true);
  assert.equal(c.url, 'https://example.com/hello');
});

test('URL validator rejects empty, spaces, bad schemes, missing TLDs, private hosts, and self links', () => {
  const blocked = ['localhost:8000', 'myshrink.example'];

  const cases = [
    ['', 'EMPTY'],
    ['   ', 'EMPTY'],
    ['https://example.com/has space', 'SPACES'],
    ['example .com', 'SPACES'],
    ['javascript:alert(1)', 'SCHEME'],
    ['data:text/html,<h1>hi</h1>', 'SCHEME'],
    ['file:///etc/passwd', 'SCHEME'],
    ['ftp://example.com/file', 'SCHEME'],
    ['https://nodomain', 'INVALID'],
    ['not-a-valid-url', 'INVALID'],
    ['http://localhost:3000/test', 'PRIVATE_HOST'],
    ['http://127.0.0.1/admin', 'PRIVATE_HOST'],
    ['http://192.168.1.5/router', 'PRIVATE_HOST'],
    ['http://10.0.0.1/internal', 'PRIVATE_HOST'],
    ['http://172.16.4.2/app', 'PRIVATE_HOST'],
    ['http://[::1]/secret', 'PRIVATE_HOST'],
    ['https://shrinkr.link/Ab3xK9', 'SELF_LINK'],
    ['https://myshrink.example/xyz123', 'SELF_LINK']
  ];

  for (const [input, expectedCode] of cases) {
    const res = validateUrlFormat(input, blocked);
    assert.equal(res.ok, false, `Expected "${input}" to be rejected`);
    assert.equal(res.code, expectedCode, `Expected "${input}" to return ${expectedCode}, got ${res.code}`);
  }
});

test('SQLite database persists links across reopen and handles short-code collisions', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shrinkr-db-'));
  const dbPath = path.join(tmpDir, 'test.db');

  const db1 = createDatabase(dbPath);
  const first = db1.createUniqueLink({
    ownerId: 'owner-1',
    originalUrl: 'https://example.com/one',
    codeGenerator: () => 'DUP123'
  });
  assert.equal(first.code, 'DUP123');

  let calls = 0;
  const second = db1.createUniqueLink({
    ownerId: 'owner-1',
    originalUrl: 'https://example.com/two',
    codeGenerator: () => {
      calls += 1;
      return calls === 1 ? 'DUP123' : 'UNQ456';
    }
  });
  assert.equal(second.code, 'UNQ456');
  assert.equal(calls, 2);

  // Ensure clicks table stores no IP address column
  const cols = db1.db.prepare('PRAGMA table_info(clicks)').all().map((c) => c.name);
  assert.equal(cols.includes('ip'), false);
  assert.equal(cols.includes('ip_address'), false);
  assert.equal(cols.includes('user_agent'), false);

  db1.close();

  // Reopen from disk to prove persistence
  const db2 = createDatabase(dbPath);
  const list = db2.listLinksByOwner('owner-1');
  assert.equal(list.length, 2);
  db2.close();

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('End-to-end API: DNS error, anonymous isolation, public redirect, click analytics, rate limit & 404', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shrinkr-api-'));
  const dbPath = path.join(tmpDir, 'api.db');

  const server = createServer({
    port: 0,
    baseUrl: 'http://127.0.0.1:8000',
    cookieSecret: 'test-secret-key-123456',
    dbPath,
    rateLimitMax: 3,
    rateLimitWindowMs: 60_000,
    enableDnsCheck: true,
    dnsCheckFn: async (host) => {
      if (host.includes('fake-domain-xyz')) {
        return {
          ok: false,
          code: 'DNS_NOT_FOUND',
          message: "We couldn't find this website. Check the spelling."
        };
      }
      return { ok: true };
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;

  try {
    // 1. Fake domain rejected by DNS check
    const fakeRes = await fetch(`${origin}/api/links`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://fake-domain-xyz.invalid' })
    });
    assert.equal(fakeRes.status, 400);
    const fakeJson = await fakeRes.json();
    assert.equal(fakeJson.message || fakeJson.error, "We couldn't find this website. Check the spelling.");
    const cookieA = extractCookie(fakeRes);
    assert.ok(cookieA.startsWith('shrinkr_uid='));

    // 2. User A creates a valid link (missing https:// should be auto-added)
    const createRes = await fetch(`${origin}/api/links`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ url: 'example.com/launch-page' })
    });
    assert.equal(createRes.status, 201);
    const createdJson = await createRes.json();
    assert.equal(createdJson.link.url, 'https://example.com/launch-page');
    const code = createdJson.link.code;

    // 3. Anonymous browser B cannot see User A's links or analytics
    const listB = await fetch(`${origin}/api/links`);
    const cookieB = extractCookie(listB);
    const jsonB = await listB.json();
    assert.equal(jsonB.links.length, 0);
    assert.notEqual(cookieA, cookieB);

    // 4. Public redirect works for EVERYONE (no cookie!) and records click + referrer + device
    const redirectRes = await fetch(`${origin}/${code}`, {
      redirect: 'manual',
      headers: {
        Referer: 'https://github.com/vercel/next.js',
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile'
      }
    });
    assert.equal(redirectRes.status, 302);
    assert.equal(redirectRes.headers.get('location'), 'https://example.com/launch-page');

    // 5. Analytics for User A reflect the real click across 24h, 7d, 30d
    for (const range of ['24h', '7d', '30d']) {
      const aRes = await fetch(`${origin}/api/analytics?range=${range}`, {
        headers: { Cookie: cookieA }
      });
      assert.equal(aRes.status, 200);
      const aJson = await aRes.json();
      assert.equal(aJson.stats.totalClicks.value, 1);
      assert.equal(aJson.stats.humanClicks.value, 1);
      assert.equal(aJson.stats.linksCreated.value, 1);
      assert.equal(aJson.locationSeries.length, 1);
      assert.equal(aJson.locationSeries[0].name, 'Unknown');
      const mobile = aJson.devices.find((d) => d.name === 'Mobile');
      assert.equal(mobile.count, 1);
    }

    // 6. Rate limiting triggers 429 on 4th POST within window for User A
    const r3 = await fetch(`${origin}/api/links`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ url: 'https://example.com/three' })
    });
    assert.equal(r3.status, 201);

    const r4 = await fetch(`${origin}/api/links`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ url: 'https://example.com/four' })
    });
    assert.equal(r4.status, 429);
    assert.ok(Number(r4.headers.get('retry-after')) >= 1);

    // 7. Unknown short code returns 404 HTML page
    const notFoundRes = await fetch(`${origin}/NoSuchCode9`);
    assert.equal(notFoundRes.status, 404);
    const nfHtml = await notFoundRes.text();
    assert.match(nfHtml, /data-initial-route="not-found"/);
    assert.match(nfHtml, /data-missing-code="NoSuchCode9"/);

    // 8. User B cannot delete User A's link
    const badDel = await fetch(`${origin}/api/links/${code}`, {
      method: 'DELETE',
      headers: { Cookie: cookieB }
    });
    assert.equal(badDel.status, 404);

    // 9. States section and Three.js library removed from UI
    const homeHtml = await (await fetch(`${origin}/`)).text();
    assert.equal(homeHtml.includes('view-states'), false);
    assert.equal(homeHtml.includes('States Board'), false);
    assert.equal(homeHtml.includes('three.min.js'), false);
  } finally {
    server.close();
    server.shrinkrDb.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Link Pulse analytics: 0 clicks, 1 click, and many clicks with top 5 locations + Other, bot exclusion & link filter', () => {
  const db = createDatabase(':memory:');
  const owner = 'pulse-owner';
  const now = Date.now();

  const linkA = db.createUniqueLink({ ownerId: owner, originalUrl: 'https://example.com/a', codeGenerator: () => 'LINKA1' });
  const linkB = db.createUniqueLink({ ownerId: owner, originalUrl: 'https://example.com/b', codeGenerator: () => 'LINKB2' });

  // 0 clicks state
  const empty = db.getAnalytics(owner, '7d', null, now);
  assert.equal(empty.stats.totalClicks.value, 0);
  assert.equal(empty.stats.humanClicks.value, 0);
  assert.equal(empty.stats.linksCreated.value, 2);
  assert.equal(empty.locationSeries.length, 0);

  // 1 click state
  db.recordClick({
    code: linkA.code,
    ownerId: owner,
    location: 'London',
    deviceType: 'Desktop',
    isBot: false,
    clickedAt: now - 1000
  });
  const single = db.getAnalytics(owner, '7d', null, now);
  assert.equal(single.stats.totalClicks.value, 1);
  assert.equal(single.stats.humanClicks.value, 1);
  assert.equal(single.locationSeries.length, 1);
  assert.equal(single.locationSeries[0].name, 'London');
  assert.equal(single.stats.totalClicks.delta.label, '+100%');

  // Many clicks across 7 distinct locations + 2 bot clicks + previous period clicks
  const locs = ['London', 'Tokyo', 'New York', 'Berlin', 'Toronto', 'Sydney', 'Mumbai'];
  locs.forEach((loc, idx) => {
    const count = 7 - idx; // London gets highest, Mumbai lowest
    for (let i = 0; i < count; i++) {
      db.recordClick({
        code: idx % 2 === 0 ? linkA.code : linkB.code,
        ownerId: owner,
        location: loc,
        deviceType: i % 3 === 0 ? 'Mobile' : i % 3 === 1 ? 'Tablet' : 'Desktop',
        isBot: false,
        clickedAt: now - (i + 1) * 3600_000
      });
    }
  });
  // Add 2 bot clicks
  db.recordClick({ code: linkA.code, ownerId: owner, location: 'Unknown', deviceType: 'Desktop', isBot: true, clickedAt: now - 5000 });
  db.recordClick({ code: linkB.code, ownerId: owner, location: 'Unknown', deviceType: 'Desktop', isBot: true, clickedAt: now - 4000 });
  // Add 10 clicks in previous 7d window to check delta %
  for (let p = 0; p < 10; p++) {
    db.recordClick({ code: linkA.code, ownerId: owner, location: 'London', deviceType: 'Desktop', isBot: false, clickedAt: now - 9 * 24 * 3600_000 });
  }

  const many = db.getAnalytics(owner, '7d', null, now);
  assert.equal(many.locationSeries.length, 6); // Top 5 + Other
  assert.equal(many.locationSeries[5].name, 'Other');
  assert.equal(many.stats.totalClicks.value, 1 + 28 + 2); // 31 total
  assert.equal(many.stats.humanClicks.value, 1 + 28); // 29 human (2 bots excluded)
  assert.equal(many.stats.totalClicks.previous, 10);
  assert.equal(many.stats.totalClicks.delta.direction, 'up');

  // Selected link filter chip
  const filtered = db.getAnalytics(owner, '7d', linkB.code, now);
  assert.equal(filtered.selectedCode, linkB.code);
  assert.ok(filtered.stats.totalClicks.value < many.stats.totalClicks.value);

  db.close();
});
