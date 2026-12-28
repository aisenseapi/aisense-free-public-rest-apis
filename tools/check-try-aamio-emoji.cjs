// The real message box and picker, with an in-memory send function. No inbox or external requests.
// Same PLAYWRIGHT_MODULE and BROWSER_BIN as check-try-aamio-talk.cjs.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const web = path.resolve(__dirname, '../web');
const style = fs.readFileSync(path.join(web, 'try-aamio.html'), 'utf8').match(/<style>[\s\S]*?<\/style>/)[0];
const origin = 'https://emoji.invalid';
const fixture = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<link rel="stylesheet" href="/aisense.css">' + style + '<main class="try-aamio"></main>';

async function run(browser, width) {
  const mobile = width < 600;
  const height = mobile ? 500 : 800;
  const page = await browser.newPage({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile,
    colorScheme: width === 390 ? 'dark' : 'light', serviceWorkers: 'block', reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: fixture });
    if (!['/aisense.css', '/try-aamio-talk.js', '/try-aamio-emoji.js', '/try-aamio-words.js'].includes(url.pathname)) return route.abort();
    return route.fulfill({ path: path.join(web, 'assets', url.pathname) });
  });
  await page.goto(origin);
  await page.evaluate(async () => {
    const { mountEmoji } = await import('/try-aamio-emoji.js');
    const { makeTalk } = await import('/try-aamio-talk.js');
    const talk = makeTalk({ id: 'talk', name: 'Conversation', exclusive: f => f, setText: (node, value) => { node.textContent = value; } });
    document.querySelector('main').append(talk.element);
    talk.element.hidden = false;
    talk.write(true, { whom: 'Hugin A22' });
    const button = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Pick', id: 'talk-emoji' });
    talk.field.after(button);
    const sent = [];
    const tool = mountEmoji({ talk, button, describe: e => e.message, send: async (party, body) => {
      if (body.reaction.emoji === '❤️') throw new Error('expired');
      sent.push([party.key, body.reaction]);
    } });
    const a = { key: 'a'.repeat(43), sealed: true, w: 'a'.repeat(20) }, id = 'z'.repeat(26);
    tool.bind(talk.add({ who: 'Hugin A22', text: 'Hello' }), a, id);
    tool.bind(talk.add({ text: 'Duplicate' }), a, id);
    tool.bind(talk.add({ text: 'Open' }), { ...a, sealed: false }, 'b'.repeat(26));
    tool.bind(talk.add({ text: 'No identifier' }), a);
    tool.bind(talk.add({ text: 'Bad file id' }), a, 'file:' + 'z'.repeat(32));
    window.testEmoji = { tool, a, id, sent, talk };
  });
  const field = page.locator('#talk-text'), button = page.locator('#talk-emoji');
  const picker = page.locator('#talk-emojis'), react = page.locator('.try-react');
  assert.equal(await react.count(), 1);
  await field.fill('Hello, world');
  await field.evaluate(input => input.setSelectionRange(5, 7));
  await button.click();
  const box = await picker.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= height);
  await picker.getByText('😊').click();
  assert.equal(await field.inputValue(), 'Hello😊world');
  await button.press('Space');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(await field.inputValue(), 'Hello😊😢world');
  await field.fill('x'.repeat(499));
  await button.click();
  await picker.getByText('😊').click();
  assert.equal(await field.inputValue(), 'x'.repeat(499), 'never insert half of an emoji');

  // A contact link can change the conversation without any pointer or focus event.
  await field.fill('First draft');
  await button.click();
  await page.evaluate(() => {
    const { tool, talk } = window.testEmoji;
    const stale = document.querySelector('#talk-emojis button');
    tool.close();
    talk.write(true, { whom: 'Saga B66', draft: 'New draft' });
    stale.click();
  });
  assert.equal(await field.inputValue(), 'New draft');
  assert.equal(await button.getAttribute('aria-expanded'), 'false');
  assert.ok(await picker.isHidden());
  await react.click();
  await page.evaluate(() => {
    const stale = document.querySelector('#talk-emojis button');
    window.testEmoji.tool.close();
    stale.click();
  });
  assert.equal(await react.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(await page.evaluate(() => window.testEmoji.sent), []);
  assert.ok(await picker.isHidden());

  if (mobile) {
    const words = page.locator('.try-talk-words').first();
    await words.scrollIntoViewIfNeeded();
    const { x, y } = await words.boundingBox();
    const session = await page.context().newCDPSession(page);
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x + 8, y: y + 6 }] });
    await picker.waitFor({ state: 'visible' });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else {
    await react.hover();
    await react.click();
  }
  await picker.getByText('👍').click();
  assert.equal(await page.textContent('.try-reactions .is-you'), '👍');
  await page.evaluate(() => {
    const { tool, a, id } = window.testEmoji;
    for (const bad of [null, { id, emoji: 'x' }, { id, emoji: ['❤️'] }, { id, emoji: '❤️', extra: 1 }]) tool.receive(a, bad);
    for (const party of [{ ...a, sealed: false }, { ...a, key: 'b'.repeat(43) }]) tool.receive(party, { id, emoji: '❤️' });
  });
  assert.equal(await page.textContent('.try-reactions .is-other'), '');
  // A changed reaction to a hidden conversation counts once, including a subsequent removal.
  const changed = await page.evaluate(() => {
    const { tool, a, id, talk } = window.testEmoji;
    const line = talk.lines()[0];
    line.hidden = true;
    const flags = ['x', '', '🙏', '🙏', '', '', '🙏'].map(emoji => tool.receive(a, { id, emoji }));
    flags.push(tool.receive({ ...a, key: 'b'.repeat(43) }, { id, emoji: '😂' }));
    line.hidden = false;
    return flags;
  });
  assert.deepEqual(changed, [false, false, true, false, true, false, true, false]);
  await react.click();
  await picker.getByText('👍').click();
  assert.equal(await page.textContent('.try-reactions .is-you'), '');
  assert.equal(await page.textContent('.try-reactions .is-other'), '🙏');
  await react.click();
  await picker.getByText('❤️').click();
  assert.equal(await page.textContent('.try-reactions .is-you'), '', 'failed reaction stays unsent');
  assert.match(await page.innerText('#talk-out'), /expired/);
  const file = 'file:' + 'b'.repeat(32);
  await page.evaluate(id => {
    const { tool, a, talk } = window.testEmoji;
    tool.bind(talk.add({ mine: true, text: 'Photo.jpg' }), a, id);
    tool.receive(a, { id, emoji: '😂' });
  }, file);
  assert.equal(await page.textContent('.is-mine .try-reactions .is-other'), '😂');
  await page.locator('.is-mine .try-react').click();
  await picker.getByText('🙏').click();
  const key = 'a'.repeat(43), id = 'z'.repeat(26);
  assert.deepEqual(await page.evaluate(() => window.testEmoji.sent), [
    [key, { id, emoji: '👍' }], [key, { id, emoji: '' }], [key, { id: file, emoji: '🙏' }],
  ]);
  if (mobile) {
    await page.clock.install();
    await page.evaluate(() => {
      const line = document.querySelector('.is-mine .try-talk-words');
      line.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', isPrimary: true, bubbles: true }));
      window.testEmoji.tool.close();
    });
    await page.clock.fastForward(500);
    assert.ok(await picker.isHidden(), 'leaving the view also cancels a pending long press');
  }
  assert.deepEqual(errors, []);
  await page.close();
  console.log(width, 'px | emoji, keyboard,', mobile ? 'long press,' : 'mouse,', 'private reactions OK');
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_BIN || undefined, headless: true });
  try { await Promise.all([320, 390, 1110].map(width => run(browser, width))); }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
