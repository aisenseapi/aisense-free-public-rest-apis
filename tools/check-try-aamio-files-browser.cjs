// node tools/check-try-aamio-files-browser.cjs. Same Playwright environment as check-try-aamio-links.cjs.
// Two real tabs, including signing, sealing, verification and local crypto. All traffic is intercepted.
// The directory, presence, inboxes and temporary Storage object exist only here, in memory.
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '../web');
const origin = 'https://preview.invalid';
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const boxes = new Map();
const presence = new Map();
const errors = [];
const operations = [];
let object, blob, corrupt, token, refuses;

async function mock(route) {
  const req = route.request();
  const { origin: host, pathname } = new URL(req.url());
  if (host === origin) {
    const file = path.resolve(root, '.' + pathname + (pathname === '/try-aamio' ? '.html' : ''));
    if (file.startsWith(root + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      return route.fulfill({ path: file });
    }
    return route.abort();
  }
  const method = req.method();
  const headers = { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET, PUT, POST',
    'access-control-allow-headers': 'accept, authorization, content-type, x-key, x-sig, x-expect, x-read, x-ttl, x-allow' };
  const json = value => route.fulfill({ headers, json: value });
  if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
  if (host === 'https://aamio.at') {
    if (pathname === '/p/lookup') return json({ matches: [...presence].map(([key, w]) => ({ key, w })) });
    if (pathname.startsWith('/p/') && method === 'PUT') {
      presence.set(pathname.slice(3), req.postDataJSON().w);
      return json({});
    }
    const [, w, argument, after] = pathname.split('/');
    if (!/^[a-z2-7]{20}$/.test(w)) return route.abort();
    if (method === 'PUT') {
      const partner = req.headers()['x-allow'];
      boxes.set(w, { partner, messages: [] });
      return json({ expire_at: Math.floor(Date.now() / 1000) + 1800, allow: [partner] });
    }
    if (argument === 'gate') return json({});
    const box = boxes.get(w);
    if (method === 'POST') {
      assert.equal(req.headers()['x-expect'], 'open', 'a message opens no inbox of its own');
      if (!box) return route.fulfill({ status: 412, headers, json: { error: 'No open inbox', w } });
      const from = req.headers()['x-key'];
      const sig = req.headers()['x-sig'];
      const body = req.postData();
      assert.equal(from, box.partner);
      assert.ok(sig && !body.includes('sample.bin') && !body.includes('aamio-files'));
      const seq = box.messages.length + 1;
      box.messages.push({ from, sig, body, seq, sha256: hash(body) });
      return json({ seq });
    }
    if (argument === 'after') await new Promise(resolve => setTimeout(resolve, 45));
    return json({ messages: box.messages.slice(Number(after || 0)), next: box.messages.length });
  }
  if (host === 'https://aisenseapi.com' && pathname.startsWith('/services/v1/storage/')) {
    if (pathname === '/services/v1/storage/' + object + '/delete') {
      operations.push('DELETE');
      assert.equal(method, 'POST');
      assert.equal(req.headers().authorization, 'Bearer ' + token);
      return refuses ? route.fulfill({ status: 503, headers }) : json({ ok: true, id: object, deleted: true });
    }
    operations.push(method);
    if (method === 'POST') {
      assert.equal(pathname, '/services/v1/storage/max_downloads/3');
      const form = await new Response(req.postDataBuffer(), { headers: req.headers() }).formData();
      assert.equal(form.get('file').name, 'blob.bin');
      blob = Buffer.from(await form.get('file').arrayBuffer());
      object = crypto.randomUUID();
      token = crypto.randomBytes(32).toString('hex');
      return json({ storage_id: object, sha256_hash: hash(blob), bytes: blob.length, delete_token: token });
    }
    assert.equal(pathname, '/services/v1/storage/' + object + '/sha256/' + hash(blob));
    return route.fulfill({ headers, body: corrupt ? blob.subarray(1) : blob, contentType: 'application/octet-stream' });
  }
  return route.abort();
}

function fakeDirectory() {
  const entries = new Map();
  window.showDirectoryPicker = async () => ({
    name: 'Offline', queryPermission: async () => 'granted',
    async getFileHandle(name, { create } = {}) {
      if (!entries.has(name)) {
        if (!create) throw new DOMException('No file', 'NotFoundError');
        entries.set(name, new File([], name));
      }
      return {
        getFile: async () => entries.get(name),
        async createWritable() {
          let staged;
          return {
            write: async bytes => { staged = new File([bytes], name); },
            close: async () => { entries.set(name, staged); },
            abort: async () => {},
          };
        },
      };
    },
  });
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_BIN || undefined, headless: true });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce' });
    context.setDefaultTimeout(8000);
    await context.route('**/*', route => mock(route).catch(error => {
      errors.push(error.message);
      return route.abort().catch(() => {});
    }));
    const [send, take] = await Promise.all([context.newPage(), context.newPage()]);
    await take.addInitScript(fakeDirectory);
    await Promise.all([send, take].map(async page => {
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(origin + '/try-aamio#files');
      await page.locator('#files-mine').filter({ hasText: /^[\w-]{43}$/ }).waitFor();
    }));
    const key = page => page.textContent('#files-mine');
    await send.fill('#files-partner', await key(send));
    await send.click('#files-send');
    await send.locator('#files-send-out').filter({ hasText: 'own key' }).waitFor();
    // The neutral key, which nobody holds and anybody can sign for.
    await send.fill('#files-partner', 'AQ' + 'A'.repeat(41));
    await send.click('#files-send');
    await send.locator('#files-send-out').filter({ hasText: 'full public key' }).waitFor();
    await send.fill('#files-partner', await key(take));
    await take.fill('#files-partner', await key(send));
    await take.click('#files-folder');
    const large = crypto.randomBytes(16385);
    async function review(name, buffer) {
      await send.setInputFiles('#files-file', { name, mimeType: 'application/octet-stream', buffer });
      await send.click('#files-send');
      await send.locator('#files-review').waitFor();
      const terms = await send.textContent('#files-review-text');
      assert.ok(terms.includes(await key(take)));
      assert.equal(terms.includes('When your partner\'s device confirms receipt, this tab tries to delete them.'), buffer.length > 16384);
      assert.ok(await send.isDisabled('#files-partner'));
    }
    await review('sample.bin', large);
    await send.click('#files-cancel');
    await send.locator('#files-send-out').filter({ hasText: 'Cancelled' }).waitFor();
    assert.equal(boxes.size, 0, 'no inbox or offer before sender consent');
    // Whether the browser would ask before this tab is closed.
    const asks = (page) => page.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true })));
    async function transfer(name, bytes, decline, expected) {
      const before = operations.slice();
      await take.click('#files-wait');
      await take.locator('#files-take-out').filter({ hasText: 'your partner can find this tab now' }).waitFor();
      await review(name, bytes);
      await send.click('#files-approve');
      await take.locator('#files-offer').waitFor();
      assert.deepEqual(await Promise.all([send, take].map(asks)), [true, true], 'a file is on its way');
      const details = await take.textContent('#files-offer-text');
      assert.ok(details.includes(await key(send)) && details.includes(hash(bytes)));
      assert.equal(details.includes('AI SENSE Storage sees IP addresses'), bytes.length > 16384);
      assert.ok(!details.includes('This tab deletes'), 'the receiver deletes nothing');
      assert.deepEqual(operations, before, 'no upload before recipient consent');
      await take.click(decline ? '#files-decline' : '#files-save');
      await send.locator('#files-send-out').filter({ hasText: expected }).waitFor();
      await take.locator('#files-wait-stop').waitFor({ state: 'hidden' });
      await send.locator('#files-send-stop').waitFor({ state: 'hidden' });
      assert.deepEqual(await Promise.all([send, take].map(asks)), [false, false], 'the exchange is over');
    }
    await transfer('sample.bin', large, true, /declined/);
    await transfer('small.bin', large.subarray(0, 16384), false, /Saved by your partner/);
    assert.deepEqual(operations, [], 'declined and direct files never use Storage');
    await transfer('sample.bin', large, false, /Saved by your partner: sample\.bin, SHA-256 [0-9a-f]{64}\. The encrypted copy in Storage is deleted\.$/);
    assert.deepEqual(operations, ['POST', 'GET', 'DELETE']);
    assert.ok(!blob.includes(large) && blob.length === large.length + 40);
    await transfer('sample.bin', large, false, /already has/);
    await transfer('sample.bin', crypto.randomBytes(16385), false, /declined/);
    assert.deepEqual(operations, ['POST', 'GET', 'DELETE'], 'duplicate and name collision do not upload again');
    corrupt = true;
    await transfer('incomplete.bin', large, false, /could not save and check the file\. The encrypted copy in Storage is deleted\.$/);
    assert.deepEqual(operations, ['POST', 'GET', 'DELETE', 'POST', 'GET', 'DELETE']);
    assert.ok(await take.isVisible('#files-take-out.is-bad'), 'no saved receipt after a broken download');
    corrupt = false;
    refuses = true;
    await transfer('kept.bin', large, false, /Saved by your partner: kept\.bin.*The encrypted copy may stay in Storage for up to 24 hours\.$/);
    // The partner has just gone, and for up to two minutes its presence still names the inbox it closed.
    boxes.delete(presence.get(await key(take)));
    await review('late.bin', large.subarray(0, 16384));
    await send.click('#files-approve');
    await send.locator('#files-send-out.is-bad').filter({ hasText: /^Your partner's inbox has closed\. Start again when your partner is online\.$/ }).waitFor();
    assert.deepEqual(errors, []);
    console.log('OK: two tabs, both approvals, decline, direct, encrypted Storage, read-back receipt, duplicate, conflict, truncated download and the deletion of the encrypted copy');
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error.message, errors);
  process.exitCode = 1;
});
