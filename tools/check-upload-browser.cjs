// Run with node tools/check-upload-browser.cjs. Same PLAYWRIGHT_MODULE and BROWSER_BIN as check-audio-e2e.cjs.
// The page and its assets come from web/. The storage endpoint is played here, so nothing is uploaded anywhere.
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '../web');
const origin = 'https://preview.invalid';
const endpoint = 'https://aisenseapi.com/services/v1/storage';
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' };

/** A page of its own, with the storage service it talks to: what is stored, what was asked, and how it answers. */
async function open(browser, options = {}) {
  const context = await browser.newContext({ viewport: { width: options.width || 1280, height: options.height || 800 } });
  // held is a promise the answer to an upload waits for, one for each upload.
  const api = { stored: new Map(), deletions: [], refuse: [], held: [], tokens: options.tokens !== false };
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) {
      const file = path.join(root, url.pathname === '/upload' ? 'upload.html' : url.pathname);
      if (!file.startsWith(root) || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ contentType: types[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
    }
    if (!request.url().startsWith(endpoint)) return route.abort();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const answer = (status, body) => route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
    const parts = request.url().slice(endpoint.length).split('/');
    if (parts.length === 1) {
      await api.held.shift();
      if (options.limit) return answer(429, { error: 'Too many' });
      const id = crypto.randomUUID();
      const token = crypto.randomBytes(32).toString('hex');
      api.stored.set(id, token);
      return answer(200, { storage_id: id, storage_url: `${endpoint}/${id}`, sha256_hash: '0'.repeat(64), bytes: 5,
        expire_timestamp: Math.floor(Date.now() / 1000) + 86400,
        ...(api.tokens ? { delete_token: token, delete_url: `${endpoint}/${id}/delete` } : {}) });
    }
    if (parts.length === 3 && parts[2] === 'delete') {
      const bearer = await request.headerValue('authorization');
      api.deletions.push({ id: parts[1], method: request.method(), bearer, body: request.postData() });
      const refusal = api.refuse.shift();
      if (refusal === 'network') return route.abort('connectionreset');
      if (refusal) return answer(refusal, refusal === 503 ? { error: 'Deletion is unavailable' } : { error: 'Too many' });
      if (bearer !== `Bearer ${api.stored.get(parts[1])}`) return answer(403, { error: 'The delete_token does not belong to this id' });
      api.stored.delete(parts[1]);
      return answer(200, { ok: true, id: parts[1], deleted: true });
    }
    return answer(404, { error: 'Storage id unknown' });
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(origin + '/upload');
  const row = (n = 0) => page.locator('.up-item').nth(n);
  const upload = async (text) => {
    const before = await page.locator('.up-url input').count();
    await page.fill('#up-text', text);
    await page.click('#up-send');
    await page.waitForFunction((n) => document.querySelectorAll('.up-url input').length > n, before);
    // The newest file comes first.
    return (await row().locator('input').inputValue()).slice(endpoint.length + 1);
  };
  return { context, page, api, errors, row, upload, close: () => context.close() };
}

const focused = (page) => page.evaluate(() => document.activeElement.textContent);

/** The whole of an element comes onto the screen, below the bar at the top, and stays there. */
async function inView(page, locator, what) {
  const look = () => locator.evaluate((node) => {
    const box = node.getBoundingClientRect();
    const header = document.querySelector('.site-header');
    const bar = getComputedStyle(header).position === 'static' ? 0 : header.getBoundingClientRect().bottom;
    return { top: Math.round(box.top - bar), below: Math.round(box.bottom - innerHeight), left: Math.round(box.left), right: Math.round(box.right - innerWidth),
      wider: document.documentElement.scrollWidth - innerWidth };
  });
  const good = (box) => box.top >= 0 && box.below <= 0 && box.left >= 0 && box.right <= 0 && box.wider <= 0;
  const until = Date.now() + 5000;
  let box = await look();
  for (let times = 0; times < 4 && Date.now() < until; box = await look()) {
    times = good(box) ? times + 1 : 0;
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.ok(good(box), `${what} is on the screen: ${JSON.stringify(box)}`);
}

const checks = {
  async 'delete after a question, and the link goes'(browser) {
    const { page, api, errors, row, upload, close } = await open(browser);
    const id = await upload('the wrong file');
    const token = api.stored.get(id);
    const hidden = async () => {
      const kept = await page.evaluate(() => [document.documentElement.outerHTML, location.href, document.cookie, JSON.stringify(localStorage), JSON.stringify(sessionStorage),
        ...[...document.querySelectorAll('input, textarea')].map((field) => field.value)].join('\n'));
      assert.ok(!kept.includes(token), 'the token is nowhere in the page, its address or its storage');
    };
    await hidden();
    await row().getByRole('button', { name: /^Delete .* now$/ }).click();
    assert.equal(await row().locator('.up-url').isVisible(), false);
    assert.equal(await focused(page), 'Keep it');
    await page.keyboard.press('Enter');
    assert.equal(await row().locator('.up-url').isVisible(), true);
    assert.equal(await focused(page), 'Delete now');
    assert.equal(api.deletions.length, 0, 'nothing is sent before the answer to the question');
    await page.keyboard.press('Enter');
    await row().getByRole('button', { name: 'Yes, delete it' }).click();
    await row().locator('.up-gone').waitFor();
    assert.deepEqual(api.deletions, [{ id, method: 'POST', bearer: `Bearer ${token}`, body: null }]);
    assert.equal(api.stored.size, 0);
    assert.match(await row().innerText(), /deleted\s+The file is gone and the link no longer works[.]/);
    assert.equal(await row().locator('input, button, a').count(), 0, 'nothing is left to copy, open or press');
    assert.match(await focused(page), /^The file is gone/);
    await hidden();
    assert.deepEqual(errors, []);
    await close();
  },

  async 'each file has its own button'(browser) {
    const { api, row, upload, close } = await open(browser);
    const first = await upload('first');
    const second = await upload('second');
    const kept = api.stored.get(second);
    await row(1).getByRole('button', { name: /^Delete .* now$/ }).click();
    await row(1).getByRole('button', { name: 'Yes, delete it' }).click();
    await row(1).locator('.up-gone').waitFor();
    assert.equal(api.deletions[0].id, first);
    assert.deepEqual([...api.stored], [[second, kept]]);
    assert.equal(await row(0).locator('input').inputValue(), `${endpoint}/${second}`);
    await close();
  },

  async 'a refusal is told, and the next press works'(browser) {
    const { api, row, upload, close } = await open(browser);
    await upload('stays for a while');
    api.refuse = [503, 'network', 429];
    await row().getByRole('button', { name: /^Delete .* now$/ }).click();
    const yes = row().getByRole('button', { name: 'Yes, delete it' });
    for (const told of [/^The file was not deleted: Deletion is unavailable[.] Try again[.]$/, /^Network error, so the file may still be there[.] Try again[.]$/, /^Rate limit reached for your network, so the file is still there[.]/]) {
      const asked = api.deletions.length;
      await yes.click();
      while (api.deletions.length === asked) await new Promise((done) => setTimeout(done, 10));
      await row().locator('.up-error').filter({ hasText: told }).waitFor();
      assert.equal(await row().locator('.up-error').count(), 1, 'one message at a time');
    }
    await yes.click();
    await row().locator('.up-gone').waitFor();
    assert.equal(await row().locator('.up-error').count(), 0);
    assert.equal(api.stored.size, 0);
    await close();
  },

  async 'an answer without a token gives a link as before'(browser) {
    const { errors, row, upload, close } = await open(browser, { tokens: false });
    await upload('no token');
    assert.deepEqual(await row().locator('.up-url > *').evaluateAll((all) => all.map((one) => one.textContent)), ['', 'Copy', 'Open']);
    assert.deepEqual(errors, []);
    await close();
  }
};

/** Press the button without the mouse, as Playwright's own click scrolls the page first. */
const send = (page, text) => page.evaluate((value) => {
  document.getElementById('up-text').value = value;
  document.getElementById('up-send').click();
}, text);

/** Where something is on the screen, when it has been in one place for a while. */
async function atRest(locator) {
  let last = null;
  for (let times = 0; times < 5;) {
    const now = await locator.evaluate((node) => Math.round(node.getBoundingClientRect().top));
    times = now === last ? times + 1 : 0;
    last = now;
    await new Promise((done) => setTimeout(done, 100));
  }
  return last;
}

/** An answer that comes when it is told to. */
function hold(api) {
  let go;
  api.held.push(new Promise((done) => { go = done; }));
  return go;
}

Object.assign(checks, {
  async 'a page on its way somewhere else comes back to the row'(browser) {
    const { page, row, close } = await open(browser, { width: 375, height: 667 });
    await page.evaluate(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
    await page.evaluate(() => {
      const drop = document.getElementById('up-drop').getBoundingClientRect();
      scrollBy({ top: drop.top, behavior: 'instant' });
      scrollTo({ top: 0, behavior: 'smooth' });
      document.getElementById('up-text').value = 'while the page moves';
      document.getElementById('up-send').click();
    });
    await row().locator('.up-url').waitFor();
    await inView(page, row(), 'the row');
    await close();
  },

  async 'a slow answer is brought into view, a link or a refusal'(browser) {
    await Promise.all([{}, { limit: true }].map(async (options) => {
      const { api, page, row, close } = await open(browser, { width: 320, height: 568, ...options });
      const go = hold(api);
      await send(page, 'this takes time');
      await inView(page, row(), 'the row that says uploading');
      // The page moves on without the visitor, as when a font or a picture above comes late.
      await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
      await new Promise((done) => setTimeout(done, 1600));
      go();
      await row().locator(options.limit ? '.up-error' : '.up-url').waitFor();
      await inView(page, row(), options.limit ? 'the refusal' : 'the link');
      await close();
    }));
  },

  async 'whoever has moved on is left where they are'(browser) {
    const { api, page, row, close } = await open(browser, { width: 1280, height: 720 });
    const go = hold(api);
    await send(page, 'a long upload');
    await inView(page, row(), 'the row that says uploading');
    const footer = page.locator('footer').last();
    await page.mouse.move(640, 400);
    await page.mouse.wheel(0, 20000);
    const there = await atRest(footer);
    assert.ok(there < 720 && await atRest(row()) < -300, 'the visitor is at the foot of the page and the row is not in sight');
    go();
    await row().locator('.up-url').waitFor({ state: 'attached' });
    assert.ok(Math.abs(await atRest(footer) - there) < 3, 'the page stays where the visitor is');
    await close();
  },

  async 'an older upload that ends later does not move the page'(browser) {
    const { api, page, row, close } = await open(browser, { width: 375, height: 667 });
    const go = hold(api);
    await send(page, 'the older one');
    await send(page, 'the newer one');
    await row(0).locator('.up-url').waitFor();
    await inView(page, row(0), 'the newer row');
    const there = await atRest(row(0));
    go();
    await row(1).locator('.up-url').waitFor({ state: 'attached' });
    assert.ok(Math.abs(await atRest(row(0)) - there) < 3, 'the page stays where it is');
    await close();
  }
});

for (const [width, height] of [[320, 568], [375, 667], [1280, 720]]) {
  checks[`what comes is where the visitor is, ${width} px wide`] = async (browser) => {
    const { page, row, upload, close } = await open(browser, { width, height });
    await upload('look here');
    await inView(page, row(), 'the link with its buttons');
    await row().getByRole('button', { name: /^Delete .* now$/ }).click();
    await inView(page, row(), 'the question');
    await row().getByRole('button', { name: 'Yes, delete it' }).click();
    await row().locator('.up-gone').waitFor();
    await inView(page, row(), 'the word that it is gone');
    await close();
  };
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_BIN || undefined, headless: true });
  const failed = [];
  await Promise.all(Object.entries(checks).map(async ([name, check]) => {
    try {
      await check(browser);
      console.log('OK: ' + name);
    } catch (error) {
      failed.push(name);
      console.log('FAILED: ' + name + '\n  ' + String(error.message).split('\n').slice(0, 12).join('\n  '));
    }
  }));
  await browser.close();
  console.log(`check-upload-browser: ${Object.keys(checks).length - failed.length} passed / ${failed.length} failed`);
  process.exitCode = failed.length ? 1 : 0;
})();
