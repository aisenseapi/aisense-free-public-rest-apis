// Offline integration test of the real round trip. The two reads are independent.
'use strict';
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const web = path.resolve(__dirname, '../web');
const hash = data => createHash('sha256').update(data).digest('hex');
const origin = 'https://receipt.invalid';
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, PUT, DELETE' };
let current, altered, messages, reported, closed = 0;
async function serve(route) {
  const req = route.request();
  const url = new URL(req.url());
  if (url.origin === origin) {
    const f = path.resolve(web, '.' + url.pathname + (url.pathname === '/try-aamio' ? '.html' : ''));
    if (!f.startsWith(web + path.sep) || !fs.existsSync(f)) return route.abort();
    return route.fulfill({ path: f });
  }
  if (url.origin !== 'https://aamio.at') return route.abort();
  const json = (data, status = 200) => route.fulfill({ status, headers: cors, json: data });
  const headers = req.headers();
  const [, w, action] = url.pathname.split('/');
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
  if (req.method() === 'PUT') {
    messages = [];
    current = w;
    return json({ allow: ['*'], expire_at: Math.floor(Date.now() / 1000) + 120 }, 201);
  }
  assert.equal(w, current);
  if (req.method() === 'DELETE') { closed++; return json({}); }
  if (action === 'gate') return json({ require: { pow: { bits: 16 } } });
  if (req.method() === 'POST') {
    if (req.postData() === 'signed, but no work') return json({}, 428);
    const body = req.postData();
    const seq = messages.length + 1;
    const entry = { body, seq, at: 1800000000 + seq, sha256: hash(body), from: headers['x-key'], sig: headers['x-sig'] };
    messages.push(entry);
    return json({ seq, verified: true, sealed: true, met: { pow: 16 } }, 201);
  }
  if (action === 'receipt') {
    const lines = messages.map(({ seq, at, from, sha256 }) => ({ seq, at, from, sha256 }));
    if (altered === 'lines') lines[0].sha256 = hash('another envelope');
    reported = hash(lines.map(m => [m.seq, m.at, m.sha256, m.from].join('\t') + '\n').join(''));
    return json({ messages: lines, root: reported, count: altered === 'count' ? 3 : lines.length });
  }
  return json({ messages, next: messages.length });
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_BIN || undefined, headless: true });
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', serve);
    await page.goto(origin + '/try-aamio#round-trip');
    for (const mode of ['none', 'lines', 'count']) {
      altered = mode;
      const before = closed;
      await page.click('#trip-run');
      await page.waitForSelector('#trip-run:enabled');
      assert.equal(closed, before + 1);
      assert.equal(messages.length, 2);
      await page.click('#tab-receipts');
      assert.ok(await page.isVisible('#receipt-details'));
      assert.ok(await page.isVisible('#receipt-state.' + (mode === 'none' ? 'is-ok' : 'is-bad')));
      assert.equal(await page.textContent('#receipt-reported'), reported);
      assert.equal((await page.textContent('#receipt-computed')) === reported, mode !== 'lines');
      await page.click('#tab-round-trip');
    }
    assert.deepEqual(errors, []);
    console.log('OK: receipt, different envelopes with a self-consistent root, incorrect count and three closes');
  } finally { await browser.close(); }
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
