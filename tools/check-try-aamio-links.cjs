// Run with node tools/check-try-aamio-links.cjs. Uses the same Playwright settings as check-audio-e2e.cjs.
// Serve only the local article and its assets. No external requests, keys on disk or live messages.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '../web');
const origin = 'https://preview.invalid';
const article = '/a-file-that-asks-before-it-moves';

async function serve(route) {
  const url = new URL(route.request().url());
  const page = [article, '/try-aamio'].includes(url.pathname);
  if (url.origin !== origin || (!page && !url.pathname.startsWith('/assets/'))) return route.abort();
  const file = path.resolve(root, '.' + url.pathname + (page ? '.html' : ''));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return route.abort();
  await route.fulfill({ path: file });
}

async function run(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 844 }, serviceWorkers: 'block' });
  const errors = [];
  if (width === 390) {
    await page.addInitScript(() => { window.showDirectoryPicker = undefined; });
  }
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.route('**/*', serve);
  for (const index of [0, 1]) {
    await page.goto(origin + article);
    const body = page.locator('.article-body');
    const links = body.locator('a[href="/try-aamio#files"]');
    assert.equal(await links.count(), 2);
    const text = await body.innerText();
    const key = text.indexOf('aamio whoami');
    const wait = text.indexOf('Wait for an offer', key);
    const ready = text.indexOf('your partner can find this tab now', wait);
    const send = text.indexOf('aamio-files send tab rapport.csv');
    assert.ok(key >= 0 && key < wait && wait < ready && ready < send, 'receive before sending from the terminal');
    await links.nth(index).click();
    await page.waitForURL(origin + '/try-aamio#files');
    await page.locator('#another-device #files').waitFor({ state: 'visible' });
    assert.equal(await page.getAttribute('#tab-another-device', 'aria-selected'), 'true');
    assert.match(await page.innerText('#files-mine'), /^[A-Za-z0-9_-]{43}$/);
    if (width === 390) {
      assert.ok(await page.isVisible('#files-take-none'));
      assert.ok(await page.isHidden('#files-take'));
      assert.ok(await page.isVisible('#files-send'));
    }
    // The site scrolls smoothly unless the visitor prefers reduced motion.
    await page.waitForFunction(() => {
      const box = document.getElementById('files').getBoundingClientRect();
      return box.top >= -1 && box.bottom < innerHeight;
    });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal overflow');
  }
  await page.goto(origin + '/try-aamio#ask-a-model');
  await page.locator('#ask-question').waitFor({ state: 'visible' });
  await page.goBack();
  await page.locator('#another-device #files').waitFor({ state: 'visible' });
  await page.goto(origin + '/try-aamio#another-device&to=abcdefghijklmnopqrst');
  await page.waitForFunction(() => document.getElementById('send-to').value === 'abcdefghijklmnopqrst');
  assert.deepEqual(errors, []);
  await page.close();
  console.log('OK: both article links, terminal order, model tab and back at ' + width + 'px');
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_BIN || undefined, headless: true });
  try {
    for (const width of [1280, 390]) await run(browser, width);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
