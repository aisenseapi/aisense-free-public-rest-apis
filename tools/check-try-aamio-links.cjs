// Run with node tools/check-try-aamio-links.cjs [width ...]. Uses the same Playwright settings as check-audio-e2e.cjs.
// Serve only the local article and its assets. No external requests, keys on disk or live messages.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '../web');
const origin = 'https://preview.invalid';
const article = '/a-file-that-asks-before-it-moves';
const stockPost = '/four-tripods-short';
const crypto = require('node:crypto');
// A model door for the Ask a model check: a fresh key with its prefix and link, as aamio.at names them.
const doorBytes = crypto.randomBytes(32);
const doorPrefix = crypto.createHash('sha256').update(doorBytes).digest('hex').slice(0, 8);
const door = { key: doorBytes.toString('base64url'), prefix: doorPrefix };
door.link = `https://poke.aamio.at/${doorPrefix}#key=${door.key}`;
let holdAamio = false;
// Earshot: stand-ins for the audio endpoints and the board, and what the page sent them.
let earshotMock = false;
const earshotSeen = { encode: null, decodeBytes: 0 };
let replyInbox, posted, openCount, answer, answerKey, rejectOpen, expireInbox, lastTtl, lastExpire, inboxSeconds = null;
// The writers each inbox was opened for, as the board looks them up before it takes a post.
const inboxAllow = {};
const base32 = (bytes) => {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = 0; let value = 0; let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  return bits ? out + alphabet[(value << (5 - bits)) & 31] : out;
};
const scopeOf = (key) => base32(crypto.createHash('sha256').update('aamio-scope-v1\n' + key).digest()).slice(0, 20);
// A signed card from the shared vectors, heard with its proof from the band above in the first-contact check.
const proofVectors = JSON.parse(fs.readFileSync(path.join(__dirname, 'aamio-card-vectors.json'), 'utf8')).proof;

// Include the adapted QR encoder, the camera decoder and their licenses in the check.
{
  const folder = path.join(root, 'assets/aamio');
  const sources = fs.readFileSync(path.join(folder, 'SOURCES.txt'), 'utf8');
  const paths = new Set();
  for (const [, name, expected] of sources.matchAll(/^  (\S+\/\S+)[^\n]*\n    sha256 ([0-9a-f]{64})/gm)) {
    const actual = crypto.createHash('sha256').update(fs.readFileSync(path.join(folder, name))).digest('hex');
    assert.equal(actual, expected, name);
    paths.add(name);
  }
  for (const folderName of ['qrcode-jsqr-1.4.0', 'qrcode-qrcast-0.5.0', 'aamio-0.8.21', 'aamio-files-0.5.2', 'aamio-wasm-0.1.2']) {
    for (const file of fs.readdirSync(path.join(folder, folderName), { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue;
      const name = path.relative(folder, path.join(file.parentPath, file.name)).split(path.sep).join('/');
      assert.ok(paths.has(name), 'missing checksum for ' + name);
    }
  }
  console.log('OK: ' + paths.size + ' local files match SOURCES.txt');
}

// About this page names the module versions the page loads, so a version bump must change both.
{
  const html = fs.readFileSync(path.join(root, 'try-aamio.html'), 'utf8');
  const files = fs.readFileSync(path.join(root, 'assets/try-aamio-files.js'), 'utf8');
  const version = (text, from) => (text.match(new RegExp(from + '-([0-9]+[.][0-9]+[.][0-9]+)/')) || [])[1];
  const loaded = {
    aamio: version(html, '"/assets/aamio/aamio'),
    'aamio-wasm': version(html, '"/assets/aamio/aamio-wasm'),
    tweetnacl: version(html, '"/assets/aamio/tweetnacl'),
    'aamio-files': version(files, '"./aamio/aamio-files'),
  };
  const start = html.indexOf('<p>The modules come from this site');
  const about = html.slice(start, html.indexOf('</p>', start)).replace(/<span class="visually-hidden">[^<]*<\/span>|<[^>]+>/g, '');
  for (const [name, at] of Object.entries(loaded)) {
    assert.ok(at, `the page loads ${name} from a versioned folder`);
    assert.ok(about.includes(`${name} ${at} `), `About this page names ${name} ${at}`);
  }
}
// The page says it is not a messaging app, so nothing a visitor reads or hears there speaks of a chat or a conversation
// (Admin, 23 December 2026). Comments and names in the code are not shown.
{
  const shown = { 'try-aamio.html': fs.readFileSync(path.join(root, 'try-aamio.html'), 'utf8').replace(/<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/g, '') };
  for (const name of fs.readdirSync(path.join(root, 'assets')).filter((file) => /^try-aamio.*\.js$/.test(file))) {
    const script = fs.readFileSync(path.join(root, 'assets', name), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    shown[name] = (script.match(/"[^"\n]*"|'[^'\n]*'|`[^`]*`/g) || []).join('\n');
  }
  for (const [name, words] of Object.entries(shown)) assert.doesNotMatch(words, /\b(chats?|conversations?)\b/i, name);
  console.log('OK: no chat or conversation in the words of ' + Object.keys(shown).length + ' files');
}
const signedCard = proofVectors.cases.find((item) => item.id === 'valid');
let heardText = null;
// Bytes that passed the decoder's CRC but are not text: some other sound, never a card.
let heardData = false;
let heardProof = null;
const poster = crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x;
const heardCard = `aamio:scope/${scopeOf('k'.repeat(32))}?n=rom-42&t=${Math.floor(Date.now() / 1000) + 3600}&k=${door.key}`;
const silence = (() => {
  const samples = 9600; const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + samples * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
  return wav;
})();
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, accept, x-key, x-sig, x-expect, x-read, x-ttl', 'access-control-allow-methods': 'GET, PUT, POST' };
let findCalls = 0;
async function earshotRoute(route, url) {
  const request = route.request();
  if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
  const json = (value, status = 200) => route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(value) });
  if (url.origin === 'https://aamio.at') {
    if (request.method() === 'PUT') {
      if (rejectOpen) return json({ error: 'Inbox unavailable' }, 503);
      replyInbox = url.pathname.slice(1);
      openCount++;
      lastTtl = request.headers()['x-ttl'];
      lastExpire = Math.floor(Date.now() / 1000) + (inboxSeconds ?? Number(lastTtl || 600));
      inboxAllow[replyInbox] = request.headers()['x-allow']?.split(',') || [];
      return json({ expire_at: lastExpire, allow: inboxAllow[replyInbox] }, 201);
    }
    if (url.pathname === '/bcdefghijklmnopqrstu/gate') return json({});
    if (url.pathname === '/bcdefghijklmnopqrstu' && request.method() === 'POST') {
      answerKey = request.headers()['x-key'];
      answer = request.postDataJSON();
      return json({ seq: 1 }, 201);
    }
    if (url.pathname.startsWith('/' + replyInbox + '/after/')) {
      await new Promise(resolve => setTimeout(resolve, 180));
      if (expireInbox) return json({ error: 'Expired' }, 410);
      const first = url.pathname.includes('/after/0/');
      const messages = posted && first ? [{ seq: 1, body: JSON.stringify({ text: 'line\n'.repeat(14) + 'Reply from the other device', reply_to: 'bcdefghijklmnopqrstu' }) }] : [];
      return json({ messages, next: first ? messages.length : 1 }).catch(() => {});
    }
  }
  if (url.href === 'https://board.aamio.at/.well-known/aamio-board.json') return json({});
  if (url.href === 'https://board.aamio.at/' && request.method() === 'POST') {
    // As the board does: an inbox that names its writers cannot take answers from those who read the post.
    const body = request.postDataJSON();
    if (inboxAllow[body.w]?.length && !inboxAllow[body.w].includes('*')) return json({ error: 'The reply address only accepts 1 named key, so nobody who reads this post could answer it. A board post is an invitation to strangers. Open the inbox with X-Allow: * instead.' }, 409);
    posted = body;
    return json({ id: 'abcdefghijklmnopqrst' }, 201);
  }
  if (url.href === 'https://aisenseapi.com/services/v1/audio_encode') {
    earshotSeen.encode = JSON.parse(request.postData() || '{}');
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'audio/wav' }, body: silence });
  }
  if (url.href === 'https://aisenseapi.com/services/v1/audio_decode/high' || url.href === 'https://aisenseapi.com/services/v1/audio_decode/ultrasound') {
    // The band above the card's: the proof when the stand-in card is signed, and no packet otherwise.
    if (heardProof === 'TROUBLE') return json({ error: 'The decoder is busy.', fix: 'Try again in a moment.' }, 503);
    if (!heardProof) return json({ error: 'No intact data packet found.', fix: 'Play the sound again.' }, 422);
    const bytes = Buffer.from(heardProof);
    return json({ data_base64: bytes.toString('base64'), byte_length: bytes.length, text: heardProof, protocol: 'aisense-audio-v2', corrected_bits: 0,
      mode: url.pathname.endsWith('/high') ? 'high' : 'ultrasound', sample_rate: 48000, duration_seconds: 12.1 });
  }
  if (url.href === 'https://aisenseapi.com/services/v1/audio_decode/auto') {
    earshotSeen.decodeBytes = (request.postDataBuffer() || Buffer.alloc(0)).length;
    if (heardData) {
      return json({ data_base64: Buffer.from([0xff, 0xfe, 0x01]).toString('base64'), byte_length: 3, text: null, protocol: 'aisense-audio-v2', corrected_bits: 0,
        mode: 'audible', sample_rate: 48000, duration_seconds: 20 });
    }
    const said = heardText || heardCard;
    const bytes = Buffer.from(said);
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify({
      data_base64: bytes.toString('base64'), byte_length: bytes.length, text: said, protocol: 'aisense-audio-v2', corrected_bits: 0, mode: 'audible', sample_rate: 48000, duration_seconds: 9.7 }) });
  }
  if (url.href === 'https://board.aamio.at/find') {
    const scope = scopeOf(JSON.parse(request.postData() || '{}').scope_key || '');
    findCalls++;
    // The first read is refused, so Play again has to watch again; the second brings a post.
    if (findCalls === 1) return route.fulfill({ status: 403, headers: { ...cors, 'content-type': 'application/json' }, body: '{"error":"stand-in refusal"}' }).catch(() => {});
    if (findCalls > 2) await new Promise((resolve) => setTimeout(resolve, 1500));
    const posts = findCalls === 2 ? [{ id: 'abcdefghijklmnopqrst', w: 'bcdefghijklmnopqrstu', key: poster, title: 'Heard your card', text: 'Hello from the test', seq: 1 }] : [];
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' },
      body: JSON.stringify({ posts, count: posts.length, live: posts.length, next: 1, more: false, scope }) }).catch(() => {});
  }
  return route.abort().catch(() => {});
}

async function serve(route) {
  const url = new URL(route.request().url());
  if (earshotMock && ['https://aisenseapi.com', 'https://board.aamio.at', 'https://aamio.at'].includes(url.origin)) return earshotRoute(route, url);
  if (holdAamio && url.origin === 'https://aamio.at') {
    if (url.pathname === '/ask') {
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(door) });
    }
    // Anything else waits and then fails, so the page stays in its waiting state long enough to look at.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    return route.abort().catch(() => {});
  }
  const page = [article, stockPost, '/try-aamio'].includes(url.pathname);
  if (url.origin !== origin || (!page && !url.pathname.startsWith('/assets/'))) return route.abort();
  const file = path.resolve(root, '.' + url.pathname + (page ? '.html' : ''));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return route.abort();
  await route.fulfill({ path: file });
}

async function checkCardView(page, id, text) {
  const details = page.locator(id);
  const fields = details.locator('dl');
  const raw = details.locator('code.try-earshot-card');
  const params = new URLSearchParams(text.split('?')[1]);
  assert.ok(await fields.isVisible());
  assert.ok(await raw.isHidden());
  assert.equal(await fields.locator('[data-field=name]').textContent(), params.get('n'));
  assert.equal(await fields.locator('[data-field=scope]').textContent(), text.slice('aamio:scope/'.length).split('?')[0]);
  assert.equal(await fields.locator('[data-field=key]').textContent(), params.get('k'));
  assert.match(await fields.locator('[data-field=expires]').textContent(), / UTC$/);
  assert.ok(await details.locator('.try-snippet').evaluate(el => el.scrollWidth <= el.clientWidth));
  await details.locator('.try-copy').click();
  assert.equal(await page.evaluate(() => window.copiedText), text);
  await details.getByRole('button', {name: 'Raw', exact: true}).click();
  assert.ok(await fields.isHidden());
  assert.ok(await raw.isVisible());
  assert.equal(await raw.innerText(), text);
  assert.ok(await raw.evaluate(el => el.scrollWidth <= el.clientWidth));
  await details.getByRole('button', {name: 'Fields', exact: true}).click();
  assert.ok(await fields.isVisible());
}

// On the screen: below the site header and above the bottom edge. The page may still be on its way there.
async function inSight(page, ...selectors) {
  await page.waitForFunction((all) => all.every((selector) => {
    const box = [...document.querySelectorAll(selector)].pop().getBoundingClientRect();
    return box.height > 0 && box.bottom <= innerHeight + 1 && box.top >= document.querySelector('.site-header').getBoundingClientRect().bottom - 1;
  }), selectors, { timeout: 2500 }).catch(() => { throw new Error(selectors.join(' and ') + ' should be on the screen by itself'); });
}

async function run(browser, width) {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width, height: width === 320 ? 568 : 844 }, serviceWorkers: 'block', permissions: ['microphone'] });
  const errors = [];
  if (width === 390) {
    await page.addInitScript(() => { window.showDirectoryPicker = undefined; });
  }
  page.on('pageerror', (e) => { errors.push(e.message); console.error(e.message); });
  // Playwright's routing does not reach the module request of an AudioWorklet, so the page fetches the
  // same file through the routed fetch and hands it to the worklet as a blob. The capture code is the real one.
  await page.addInitScript(() => {
    if (!window.AudioWorklet) return;
    const addModule = AudioWorklet.prototype.addModule;
    AudioWorklet.prototype.addModule = async function (url, options) {
      const text = await (await fetch(url)).text();
      return addModule.call(this, URL.createObjectURL(new Blob([text], { type: 'text/javascript' })), options);
    };
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      async writeText(text) {
        if (window.rejectCopy) throw new Error('Clipboard disabled');
        window.copiedText = text;
      },
    } });
  });
  // A browser can stand still for some seconds on a busy machine: one press has taken five. Speed is not what this checks.
  page.setDefaultTimeout(20000);
  await page.route('**/*', serve);
  // With no fragment the page starts in Auto, and the views wait behind Custom. #proof-of-work still
  // opens Inside aamio.
  await page.goto(origin + '/try-aamio');
  const mobile = width <= 760;
  await page.locator('#start-show').waitFor({ state: 'visible' });
  await page.waitForURL(origin + '/try-aamio#start');
  for (const hidden of ['#try-tabs', '#another-device', '#proof-of-work', '#round-trip', '#ask-a-model']) assert.ok(await page.isHidden(hidden), hidden);
  assert.equal(await page.getAttribute('#mode-auto', 'aria-pressed'), 'true');
  await page.waitForLoadState('load');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.ok(await page.evaluate(() => ['mode-auto', 'mode-custom', 'start-show', 'start-scan', 'start-solo'].every((id) => {
    const box = document.getElementById(id).getBoundingClientRect();
    return box.height > 0 && box.top >= document.querySelector('.site-header').getBoundingClientRect().bottom && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth;
  })), 'the mode switch, both card buttons and the one-device option are in sight on arrival');
  // The one-device shortcuts only navigate. Sending a question or opening a test inbox is a separate action.
  const calls = [];
  const track = (request) => { if (['fetch', 'xhr'].includes(request.resourceType())) calls.push(request.method()); };
  page.on('request', track);
  assert.ok(await page.isHidden('#start-answer') && await page.isHidden('#start-ask') && await page.isHidden('#start-trip'));
  await page.click('#start-solo summary');
  await inSight(page, '#start-solo summary', '#start-answer', '#start-ask', '#start-trip');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'one-device choices fit');
  for (const [shortcut, hash, action, tab] of [
    ['#start-ask', 'ask-a-model', '#ask-send', '#tab-ask-a-model'],
    ['#start-trip', 'round-trip', '#trip-run', '#tab-inside'],
  ]) {
    await page.click(shortcut);
    await page.waitForURL(origin + '/try-aamio#' + hash);
    assert.equal(await page.getAttribute('#mode-custom', 'aria-pressed'), 'true');
    assert.equal(await page.getAttribute(tab, 'aria-selected'), 'true');
    assert.ok(await page.isVisible(action) && await page.isEnabled(action), 'the visitor can start ' + hash);
    await page.goBack();
    await page.waitForSelector('#start-solo[open]:visible');
    assert.equal(await page.getAttribute('#mode-auto', 'aria-pressed'), 'true');
  }
  // Practice: a workflow asks, and what each answer gives it stands below. All of it is in sight where the visitor is.
  await page.click('#start-answer');
  const choices = page.locator('#practice .try-question button:visible');
  const gets = async (status, reply, approved, says) => {
    await page.waitForSelector('#practice-result:visible');
    assert.deepEqual(await page.locator('#practice-got dd').allTextContents(), [status, reply, approved]);
    assert.match(await page.textContent('#practice-next'), says);
    assert.equal(await choices.count(), 0);
    // On the smallest screen the question has gone up to make room for what the answer gave.
    await inSight(page, ...(width === 320 ? [] : ['#practice']), '#practice-got', '#practice-next', '#practice-again');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the practice fits');
  };
  for (const [choice, ...outcome] of [
    ['Yes', 'answered', 'YES', 'true', /goes on and checks/],
    ['No', 'answered', 'NO', 'false', /second warehouse is not checked/],
    [null, 'timeout', 'null', 'null', /^Silence never counts as a yes\./],
  ]) {
    await inSight(page, '#start-practice h2', '#practice .try-question');
    assert.ok(await page.isHidden('#practice-result'));
    assert.deepEqual(await choices.allTextContents(), ['Yes', 'No']);
    if (choice) {
      await page.waitForTimeout(700);
      await choices.getByText(choice, { exact: true }).click();
    } else await page.evaluate(() => { const real = Date.now; Date.now = () => real() + 121000; setTimeout(() => { Date.now = real; }, 1500); });
    await gets(...outcome);
    if (choice) await page.click('#practice-again');
  }
  await page.click('#start-back');
  await page.waitForSelector('#start-solo[open]:visible');
  assert.equal(page.url(), origin + '/try-aamio#start');
  await page.click('#start-solo summary');
  page.off('request', track);
  assert.deepEqual(calls, [], 'opening the options and the practice sends nothing');
  // Custom opens Messages. The tabs stay below the site header, and the heading of Messages below them.
  await page.click('#mode-custom');
  await page.locator('#another-device #recv-open').waitFor({ state: 'visible' });
  await page.waitForURL(origin + '/try-aamio#another-device');
  assert.equal(await page.isVisible('#send-to'), !mobile);
  assert.equal(await page.getAttribute('#tab-another-device', 'aria-selected'), 'true');
  assert.notEqual(await page.getAttribute('#tab-another-device', 'tabindex'), '-1', 'the open tab takes focus');
  assert.equal(await page.getAttribute('#tab-inside', 'aria-selected'), 'false');
  assert.ok(await page.isHidden('#start'));
  assert.ok(await page.evaluate(() => {
    const tabs = document.querySelector('#try-tabs').getBoundingClientRect();
    const header = document.querySelector('.site-header').getBoundingClientRect();
    const heading = document.querySelector('#another-device h2').getBoundingClientRect();
    return tabs.top >= header.bottom - 1 && heading.top >= tabs.bottom && heading.bottom <= innerHeight;
  }), 'Custom keeps the tabs in sight');
  // Back leads to the start, and so does Auto.
  await page.goBack();
  await page.waitForSelector('#start-show:visible');
  assert.ok(await page.isHidden('#try-tabs'));
  await page.goForward();
  await page.waitForSelector('#mode-custom[aria-pressed=true]');
  await page.click('#mode-auto');
  await page.waitForSelector('#start-show:visible');
  await page.click('#mode-custom');
  await page.waitForSelector('#try-tabs:visible');
  const tab = await page.locator('#tab-another-device').boundingBox();
  assert.ok(tab && tab.x >= 0 && tab.x + tab.width <= width, 'the open tab is in view');
  const keyBefore = await page.textContent('#files-mine');
  const routes = ['another-device', 'earshot', 'files', 'ask-a-model', 'live-desk', 'inside'];
  assert.equal(await page.locator('#try-tabs [role=tab]').count(), routes.length);
  assert.equal(await page.evaluate(() => {
    const ids = Array.from(document.querySelectorAll('[id]'), el => el.id);
    return ids.length === new Set(ids).size;
  }), true, 'IDs are unique');
  if (mobile) await page.click('button[data-view=send]');
  await page.fill('#send-text', 'Keep this draft');
  for (const route of routes) {
    await page.click('#tab-' + route);
    assert.equal(await page.locator('.try-panel:visible').count(), 1);
    assert.ok(await page.isVisible('#' + route), route);
    assert.equal(await page.getAttribute('#tab-' + route, 'aria-selected'), 'true');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), route + ' fits');
    assert.ok(await page.locator('#try-tabs button').evaluateAll(buttons =>
      buttons.every(button => button.getBoundingClientRect().width >= 44 && button.getBoundingClientRect().height >= 44)));
  }
  await page.click('#tab-receipts');
  assert.ok(await page.isVisible('#receipt-state'));
  assert.ok(await page.isHidden('#receipt-details'), 'no made-up receipt');
  await page.click('#tab-round-trip');
  await page.waitForURL(origin + '/try-aamio#round-trip');
  await page.goBack();
  await page.waitForSelector('#receipts:visible');
  await page.click('#tab-earshot');
  await page.click('#mode-qr');
  assert.ok(await page.isVisible('#qrcast'));
  assert.ok(await page.isHidden('#earshot-player'));
  await page.click('#tab-another-device');
  assert.equal(await page.inputValue('#send-text'), 'Keep this draft');
  assert.equal(await page.textContent('#files-mine'), keyBefore, 'same public key across views');
  await page.locator('#tab-another-device').press('End');
  assert.ok(await page.isVisible('#inside'));
  await page.locator('#tab-inside').press('Home');
  assert.ok(await page.isVisible('#another-device'));
  await page.goto(origin + '/try-aamio#poke');
  await page.waitForSelector('#poke-link:visible');
  assert.ok((await page.textContent('#poke-link')).includes(keyBefore));
  await page.goto(origin + '/try-aamio#ask-a-model');
  await page.waitForSelector('#ask-partner:visible');
  const outgoing = [];
  const collect = request => { if (new URL(request.url()).hostname.endsWith('aamio.at')) outgoing.push(request.method()); };
  page.on('request', collect);
  // The film by the heading starts by itself when it is opened.
  await page.click('#ask-a-model .video-demo-trigger');
  const film = page.locator('.video-demo-dialog video');
  assert.equal(await film.evaluate(video => video.src), origin + '/assets/demos/ask-a-model.mp4');
  if (await film.evaluate(video => video.canPlayType('video/mp4; codecs="avc1.640020"'))) {
    await page.waitForFunction(() => document.querySelector('.video-demo-dialog video').currentTime > 0);
  }
  await page.click('.video-demo-dialog .video-demo-close');
  // An example fills in the question, and the button that sends it comes into sight.
  const examples = await page.locator('#ask-examples button:visible').all();
  assert.equal(examples.length, 3);
  for (const example of examples) {
    await example.click();
    assert.equal(await page.inputValue('#ask-question'), await example.getAttribute('data-question'));
    await inSight(page, '#ask-question', '#ask-send');
  }
  // What an own bot can do ends with the way to one: My bot is chosen, and its three steps come into sight.
  await page.click('#ask-mine');
  assert.equal(await page.inputValue('#ask-partner'), 'mine');
  await inSight(page, '#ask-partner', '#ask-setup summary');
  const copies = await page.locator('#ask-setup [data-copy]:visible').all();
  assert.equal(copies.length, 4, 'three steps and the guide');
  for (const copy of copies) {
    await copy.click();
    const lines = await page.locator('#' + await copy.getAttribute('data-copy') + ' span').allTextContents();
    assert.equal(await page.evaluate(() => window.copiedText), lines.join('\n'));
  }
  // The end of the steps. A browser that keeps the clipboard to itself gets the field to paste in.
  const botLink = await page.textContent('#poke-link');
  for (const paste of ['.ask-guide [data-paste]', '#ask-paste']) {
    await page.click(paste);
    await inSight(page, '#ask-key', '#ask-prefix');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'ask-key');
    assert.equal(await page.inputValue('#ask-key'), '');
  }
  // The lines that aamio-ollama prints will do, also broken by a narrow window. The steps fold, and what is left comes into sight.
  const printed = 'public contact link for this identity: ' + botLink;
  // So will the whole invitation that its guide copies. Since 0.4.1 it holds the link to this page before the bot's own.
  const ours = botLink.replace('https://poke.aamio.at/', 'https://aisense.no/try-aamio#ask-a-model&to=').replace('#key=', '&key=');
  const invitations = ['Open My bot with this bot selected. Opening the link sends no question.\n' + ours
    + '\nCheck the key with me before asking. The contact request is public.\nContact link\n' + botLink,
  'Åpne https://aisense.no/try-aamio#ask-a-model og velg My bot. Sjekk nøkkelen med meg før du spør. '
    + 'Kontaktforespørselen er offentlig.\n' + botLink];
  for (const [paste, copied] of [['#ask-paste', printed + '\r\nThe model answers.'],
    ['#ask-paste', printed.slice(0, 80) + '\r\n' + printed.slice(80)], ...invitations.map((text) => ['.ask-guide [data-paste]', text])]) {
    await page.evaluate((text) => { navigator.clipboard.readText = async () => text; }, copied);
    await page.click(paste);
    await page.waitForFunction(() => !document.getElementById('ask-setup').open);
    assert.equal(await page.inputValue('#ask-key'), botLink);
    await inSight(page, '#ask-question', '#ask-send');
    await page.fill('#ask-key', 'invalid');
    assert.ok(await page.isVisible('#ask-paste'), 'the steps are back when there is no link to use');
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the steps fit');
  assert.ok(await page.isVisible('#ask-custom'));
  // Others get a link of our own, which the field and the paste buttons take as well.
  assert.ok(await page.isHidden('#ask-share'), 'there is no bot to pass on');
  await page.fill('#ask-key', botLink);
  await page.click('#ask-share');
  const forOthers = await page.evaluate(() => window.copiedText);
  assert.equal(forOthers, ours);
  await page.fill('#ask-key', '');
  await page.evaluate((text) => { navigator.clipboard.readText = async () => text; }, `Ask my bot: ${forOthers}. Check the key with me first.`);
  await page.click('#ask-paste');
  await page.waitForFunction(() => !document.getElementById('ask-setup').open);
  assert.equal(await page.inputValue('#ask-key'), botLink);
  await page.fill('#ask-key', 'invalid');
  await page.click('#ask-send');
  await page.waitForSelector('#ask-out.is-bad');
  assert.match(await page.innerText('#ask-out'), /Nothing was sent/);
  assert.deepEqual(outgoing, [], 'no contact without a trusted key');
  page.off('request', collect);
  await page.selectOption('#ask-partner', 'public');
  assert.ok(await page.isHidden('#ask-custom'));
  await page.goto(origin + '/try-aamio#proof-of-work');
  await page.locator('#proof-of-work').waitFor({ state: 'visible' });
  assert.equal(await page.getAttribute('#tab-proof-of-work', 'aria-pressed'), 'true');
  assert.ok(await page.isHidden('#another-device'));
  for (const index of [0, 1]) {
    await page.goto(origin + article);
    const body = page.locator('.article-body');
    const links = body.locator('a[href="/try-aamio#files"]');
    assert.equal(await links.count(), 2);
    const text = await body.innerText();
    const start = text.indexOf('From the tab to the terminal.');
    const end = text.indexOf('From the terminal to the tab.');
    assert.ok(start >= 0 && end > start, 'both terminal directions are documented');
    const offer = text.slice(start, end).replace(/\s+/g, ' ');
    assert.match(offer, /Accept and save this file\? \[y\/N\].*type y, yes or ja and press Enter/);
    assert.match(offer, /Skriv ja, type ja and press Enter/);
    assert.match(offer, /To decline at either prompt, just press Enter\./);
    assert.ok(offer.includes('--accept-if name=rapport.csv,max-bytes=16384'));
    assert.doesNotMatch(offer, /Norwegian for yes/i);
    const key = text.indexOf('aamio whoami');
    const wait = text.indexOf('Wait for an offer', key);
    const ready = text.indexOf('your partner can find this tab now', wait);
    const send = text.indexOf('aamio-files send tab rapport.csv');
    assert.ok(key >= 0 && key < wait && wait < ready && ready < send, 'receive before sending from the terminal');
    await links.nth(index).click();
    await page.waitForURL(origin + '/try-aamio#files');
    await page.locator('#files #files-mine').waitFor({ state: 'visible' });
    assert.equal(await page.getAttribute('#tab-files', 'aria-selected'), 'true');
    const publicKey = await page.innerText('#files-mine');
    assert.match(publicKey, /^[A-Za-z0-9_-]{43}$/);
    assert.ok(await page.locator('#files-mine').evaluate(el => el.scrollWidth <= el.clientWidth));
    // Cold fragment loads keep the whole menu below the site header before the visitor scrolls.
    await page.waitForFunction(() => {
      const box = document.querySelector('#files h2').getBoundingClientRect();
      const tabs = document.querySelector('#try-tabs').getBoundingClientRect();
      const header = document.querySelector('.site-header').getBoundingClientRect();
      return tabs.top >= header.bottom - 1 && box.top >= tabs.bottom && box.bottom < innerHeight;
    });
    await page.click('#files-copy');
    assert.equal(await page.evaluate(() => window.copiedText), publicKey);
    if (width === 390) {
      assert.ok(await page.isVisible('#files-take-none'));
      assert.ok(await page.isHidden('#files-take'));
      assert.ok(await page.isVisible('#files-send'));
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal overflow');
  }
  await page.goto(origin + '/try-aamio#ask-a-model');
  await page.locator('#ask-question').waitFor({ state: 'visible' });
  await page.goBack();
  await page.locator('#files #files-mine').waitFor({ state: 'visible' });
  await page.goto(origin + '/try-aamio#another-device&to=abcdefghijklmnopqrst');
  await page.waitForFunction(() => document.getElementById('send-to').value === 'abcdefghijklmnopqrst');
  assert.ok(await page.isVisible('#send-to'), 'QR opens Send');
  // Earshot: the card is made for a new scope and played in the chosen band, and a post in the scope opens the
  // conversation right there. A heard card brings the field with it, and nothing is sent before the visitor sends it.
  // Two devices in one conversation are in check-try-aamio-conversation.cjs.
  earshotMock = true;
  findCalls = 0;
  openCount = 0;
  replyInbox = posted = answer = null;
  try {
    await page.goto(origin + '/try-aamio#ask-a-model');
    await page.goto(origin + '/try-aamio#earshot');
    await page.locator('#earshot-listen').waitFor({ state: 'visible' });
    assert.equal(await page.getAttribute('#tab-earshot', 'aria-selected'), 'true', '#earshot opens QR and Sound');
    if (mobile) {
      await page.waitForFunction(() => document.querySelector('#try-tabs').getBoundingClientRect().bottom <= document.querySelector('#earshot').getBoundingClientRect().top &&
        document.querySelector('#earshot-listen').getBoundingClientRect().bottom < innerHeight);
      assert.ok(await page.isHidden('#earshot-band'));
      await page.click('button[data-role=play]');
      assert.ok(await page.isHidden('#earshot-listen'));
    }
    assert.ok(await page.isVisible('#earshot-player #earshot-band'));
    assert.ok(await page.isHidden('#earshot-band-help'));
    await page.click('#earshot-help');
    assert.equal(await page.getAttribute('#earshot-help', 'aria-expanded'), 'true');
    assert.ok(await page.isVisible('#earshot-band-help'));
    await page.keyboard.press('Escape');
    assert.ok(await page.isHidden('#earshot-band-help'));
    assert.deepEqual(await page.locator('#earshot-band option').evaluateAll(options => options.map(o => o.value)), ['audible', 'high', 'ultrasound']);
    await page.selectOption('#earshot-band', 'high');
    earshotSeen.encode = null;
    rejectOpen = true;
    await page.click('#earshot-play');
    await page.waitForSelector('#earshot-play-out.is-bad');
    assert.equal(earshotSeen.encode, null, 'no card is played if the reply inbox failed to open');
    assert.ok((await page.innerText('#earshot-play-out')).includes('inbox'));
    rejectOpen = false;
    await page.click('#earshot-play');
    await page.waitForFunction(() => document.getElementById('earshot-play-out').classList.contains('is-bad'));
    assert.ok((await page.innerText('#earshot-play-out')).includes('Stopped watching the card\'s scope'));
    assert.ok(await page.isVisible('#earshot-again'), 'after an error Play again stays');
    assert.equal(openCount, 1, 'Play opens the normal reply inbox');
    assert.equal(lastTtl, '3600', 'Play opens the reply inbox for as long as a card lasts');
    const playerInbox = replyInbox;
    assert.equal(await page.textContent('#recv-w'), playerInbox);
    for (const id of ['#recv-w', '#send-to', '#files-partner', '#files-mine']) {
      assert.equal(await page.locator(id).evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(24, 52, 61)', `${id} uses the code face`);
    }
    assert.ok(await page.locator('#recv-w').evaluate(el => el.scrollWidth <= el.clientWidth), 'the inbox address wraps inside its box');
    assert.equal(await page.getAttribute('#talk', 'data-state'), 'listening');
    assert.equal(posted, null, 'Play does not post');
    assert.equal(answer, null, 'Play does not send');
    assert.ok(await page.isVisible('#earshot-player #talk'), 'the box waits under the card that played');
    assert.ok(await page.isHidden('#talk-write'), 'and has no field before there is someone to write to');
    await page.click('#earshot-again');
    await page.locator('#earshot-player #talk-log .is-theirs').waitFor({ state: 'visible' });
    await inSight(page, '#talk-log .is-theirs', '#talk-write');
    assert.equal(await page.locator('.try-notice').count(), 0, 'what is on the screen needs no notice');
    await page.click('#earshot-sent-details > summary');
    const card = await page.textContent('#earshot-card');
    const tabKey = await page.textContent('#files-mine');
    assert.equal(new URL(card).searchParams.get('k'), tabKey, 'the card and the file test name the same tab key');
    assert.ok((await page.textContent('#recv-key')).startsWith(tabKey.slice(0, 8)), 'the inbox signs with the tab key');
    assert.equal(Number(new URL(card).searchParams.get('t')), lastExpire, 'the card ends when its inbox ends');
    await checkCardView(page, '#earshot-sent-details', card);
    await page.evaluate(() => { window.rejectCopy = true; });
    await page.click('#earshot-sent-details .try-copy');
    assert.ok(await page.isVisible('#earshot-card'));
    assert.equal(await page.evaluate(() => window.getSelection().toString()), card);
    await page.evaluate(() => { window.rejectCopy = false; });
    assert.match(card, /^aamio:scope\/[a-z2-7]{20}\?n=try-aamio&t=\d{10}&k=[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(earshotSeen.encode, { data: card, input_encoding: 'utf8', mode: 'high' });
    assert.ok((await page.innerText('#talk-log')).includes('Hello from the test'));
    assert.match(await page.textContent('#talk-with'), /^with [A-Za-z]+ [A-Z]\d{2} · /);
    assert.ok((await page.textContent('#talk-with')).endsWith(poster.slice(0, 8) + '...'));
    await page.fill('#talk-text', 'Answer from the player');
    await page.click('#talk-send');
    await page.locator('#talk-log .is-mine').waitFor({ state: 'visible' });
    assert.equal(answer.e2ee, 'nacl.box.v1', 'the answer is sealed to the key that signed the post');
    assert.ok(!JSON.stringify(answer).includes('Answer from the player'));
    assert.equal(answerKey, new URL(card).searchParams.get('k'), 'the card and the answer use the same key');
    assert.equal(openCount, 1, 'Play again and the answer keep the same inbox');
    assert.ok(await page.isHidden('#earshot-again'), 'the card’s controls take one line once someone has answered');
    await page.click('#earshot-player-tools > summary');
    assert.ok(await page.isVisible('#earshot-again'));
    // aamio takes a signal for find since 0.8.15, so Stop lets the find the board holds go at once.
    const abortedFinds = [];
    const onFailed = (request) => { if (request.url() === 'https://board.aamio.at/find') abortedFinds.push(request.failure()?.errorText || ''); };
    page.on('requestfailed', onFailed);
    await page.waitForTimeout(300);
    await page.click('#earshot-stop');
    assert.ok(await page.isHidden('#earshot-again'), 'Stop hides Play again at once');
    await page.waitForFunction(() => document.getElementById('earshot-play-out').textContent === 'Stopped watching the card\'s scope.');
    await page.waitForTimeout(400);
    page.off('requestfailed', onFailed);
    assert.ok(abortedFinds.length >= 1, 'Stop let the held find go at once');
    assert.equal(await page.getAttribute('#talk', 'data-state'), 'listening', 'Stop does not close the reply inbox');
    // Messages has the same inbox, and so the same conversation.
    await page.click('#tab-another-device');
    if (mobile) {
      assert.ok(await page.isVisible('#send-to'), 'a letter begun in Send stays open');
      await page.click('button[data-view=inbox]');
    }
    assert.ok(await page.isVisible('#another-device #talk-log'));
    assert.equal(await page.textContent('#recv-w'), playerInbox);
    // A second device starts without an inbox. A hash change by itself would keep this tab's inbox.
    await page.goto(origin + '/try-aamio?listener#earshot');
    await page.locator('#earshot-listen').waitFor({ state: 'visible' });
    replyInbox = null;
    openCount = 0;
    // Cancel discards the recording and sends nothing; the meter shows what the microphone hears meanwhile.
    earshotSeen.decodeBytes = 0;
    await page.click('#earshot-listen');
    await page.locator('#earshot-meter').waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.getElementById('earshot-elapsed').textContent !== '0.0 / 40 s');
    assert.match(await page.innerText('#earshot-tones'), /^(No tones yet|Hearing tones|Tones ended)$/);
    if (mobile) {
      await page.evaluate(() => { location.hash = 'another-device&to=abcdefghijklmnopqrst'; });
      assert.ok(await page.isVisible('#earshot-listen-cancel'), 'links cannot hide a running microphone');
    }
    await page.click('#earshot-listen-cancel');
    await page.waitForFunction(() => document.getElementById('earshot-listen-out').textContent.startsWith('Cancelled.'));
    assert.equal(earshotSeen.decodeBytes, 0, 'nothing went to the decoder');
    assert.ok(await page.isHidden('#earshot-listen-cancel'));
    if (mobile) {
      await page.waitForSelector('#send-to:visible');
      assert.equal(await page.inputValue('#send-to'), 'abcdefghijklmnopqrst');
      await page.click('#tab-earshot');
    }
    await page.click('#earshot-listen');
    await page.waitForTimeout(800);
    await page.locator('#earshot-listen-stop').click({ timeout: 1000 }).catch(() => {});
    await page.locator('#earshot-heard').waitFor({ state: 'visible' });
    await page.click('#earshot-received-details > summary');
    await checkCardView(page, '#earshot-received-details', heardCard);
    await page.click('#earshot-received-details > summary');
    assert.ok(earshotSeen.decodeBytes > 44, 'the recording went to the decoder as WAV');
    assert.ok((await page.innerText('#earshot-listen-out')).includes('A card on its own is unverified.'));
    assert.equal(openCount, 0, 'hearing a card opens nothing');
    assert.equal(posted, null, 'and sends nothing');
    assert.ok(await page.isVisible('#earshot-receiver #talk-write'), 'the field comes with the card');
    assert.equal(await page.inputValue('#talk-text'), 'Hello, I heard your card.');
    await page.fill('#talk-text', 'A draft from the listener');
    if (mobile) {
      await page.click('#tab-another-device');
      await page.click('button[data-view=send]');
      assert.equal(await page.inputValue('#send-to'), 'abcdefghijklmnopqrst', 'a letter begun in Send keeps its place');
      await page.click('#tab-earshot');
    }
    assert.equal(await page.inputValue('#talk-text'), 'A draft from the listener');
    await page.click('#talk-send');
    await page.locator('#talk-log .is-mine').waitFor({ state: 'visible' });
    assert.equal(openCount, 1, 'one press opens the inbox and sends');
    assert.ok(Number(lastTtl) > 3500, 'the inbox lasts as long as the card');
    assert.equal(posted.w, replyInbox);
    assert.equal(posted.scope, scopeOf('k'.repeat(32)));
    assert.equal(posted.text, 'A draft from the listener');
    await page.waitForFunction(() => document.getElementById('talk-log').textContent.includes('Reply from the other device'));
    assert.ok(await page.isVisible('#earshot-receiver #talk-log'), 'an answer comes to the view that is open');
    await inSight(page, '#talk-write');
    assert.ok(await page.locator('#talk-log').evaluate(el => el.scrollHeight - el.scrollTop <= el.clientHeight + 1), 'the newest line is in view');
    // It is unsigned, so it is not the card's owner, and the field keeps writing to the card until the visitor chooses.
    assert.equal(await page.textContent('#talk-with'), 'with the card\'s owner');
    await page.locator('#talk-log button', { hasText: 'Answer' }).click();
    assert.equal(await page.textContent('#talk-with'), 'with bcdefghijklmnopqrstu');
    answer = null;
    await page.fill('#talk-text', 'To the one who wrote');
    await page.press('#talk-text', 'Enter');
    await page.waitForFunction(() => document.querySelectorAll('#talk-log .is-mine').length === 2);
    assert.deepEqual(answer, { text: 'To the one who wrote', reply_to: replyInbox, reply_to_expires_at: lastExpire }, 'answered the way it came, with the inbox that listens and when it closes');
    assert.equal(openCount, 1, 'reuse the open inbox');
    if (mobile) await page.click('button[data-role=play]');
    const listenerInbox = replyInbox;
    const listenerExpire = lastExpire;
    findCalls = 0;
    await page.click('#earshot-play');
    await page.waitForSelector('#earshot-play-out.is-bad');
    assert.equal(replyInbox, listenerInbox, 'Play keeps an existing inbox');
    assert.ok((await page.textContent('#talk-log')).includes('Reply from the other device'));
    assert.equal(await page.textContent('#recv-w'), listenerInbox);
    assert.equal(openCount, 1);
    posted = null;
    const originalCard = await page.textContent('#earshot-card');
    assert.equal(Number(new URL(originalCard).searchParams.get('t')), listenerExpire, 'a card from an open inbox ends with that inbox');
    expireInbox = true;
    await page.waitForFunction(() => document.getElementById('talk').dataset.state === 'still');
    expireInbox = false;
    assert.equal(openCount, 1, 'expiry alone never opens another inbox');
    await page.click('#earshot-again');
    await page.waitForFunction(() => document.getElementById('talk-log').textContent.includes('Hello from the test'));
    assert.equal(openCount, 2, 'replay after expiry opens a fresh inbox');
    assert.notEqual(replyInbox, listenerInbox);
    assert.equal(await page.textContent('#earshot-card'), originalCard);
    assert.ok((await page.textContent('#talk-with')).endsWith(poster.slice(0, 8) + '...'), 'the field writes to whoever heard this card, not to someone from before');
    // An answer after the inbox has ended keeps the card's key and opens a new inbox, so nobody gets a dead address.
    expireInbox = true;
    await page.waitForFunction(() => document.getElementById('talk').dataset.state === 'still');
    expireInbox = false;
    assert.ok((await page.innerText('#talk-log')).includes('The inbox has expired. Your next message opens a new one.'));
    answer = null;
    await page.fill('#talk-text', 'Answer after the inbox ended');
    await page.click('#talk-send');
    await page.waitForFunction(() => [...document.querySelectorAll('#talk-log .is-mine')].pop().textContent.includes('Answer after the inbox ended'));
    assert.equal(answer.e2ee, 'nacl.box.v1');
    assert.equal(openCount, 3, 'the answer opens an inbox for what comes next');
    assert.equal(answerKey, new URL(originalCard).searchParams.get('k'), 'the card key still signs the answer');
    await page.click('#earshot-player-tools > summary');
    await page.click('#earshot-stop');
    expireInbox = true;
    await page.waitForFunction(() => document.getElementById('talk').dataset.state === 'still');
    expireInbox = false;
    // A card never outlives its inbox, and an inbox that ends within two minutes is too short for a new card.
    inboxSeconds = 60;
    earshotSeen.encode = null;
    await page.click('#earshot-play');
    await page.waitForFunction(() => document.getElementById('earshot-play-out').textContent.includes('too soon for a new card'));
    inboxSeconds = null;
    assert.equal(earshotSeen.encode, null, 'no card is made for an inbox about to end');
    assert.equal(await page.textContent('#earshot-card'), originalCard, 'the previous card stays');
    expireInbox = true;
    await page.waitForFunction(() => document.getElementById('talk').dataset.state === 'still');
    expireInbox = false;
    if (mobile) await page.click('button[data-role=listen]');
    await page.click('#earshot-reset');
    assert.ok(await page.isVisible('#earshot-listen'));
    assert.ok(await page.isHidden('#earshot-heard'));
    // First contact: a signed card's proof comes from the band above, Make contact takes the place of the plain
    // post, the poke has the core's shape, and a message not signed by the card's key never enters the contact.
    heardText = signedCard.card;
    heardProof = signedCard.proof;
    posted = null;
    await page.click('#earshot-listen');
    await page.waitForTimeout(800);
    await page.locator('#earshot-listen-stop').click({ timeout: 1000 }).catch(() => {});
    await page.locator('#earshot-heard').waitFor({ state: 'visible' });
    assert.ok((await page.innerText('#earshot-listen-out')).startsWith('Signed: the proof fits the card.'), await page.innerText('#earshot-listen-out'));
    assert.ok(await page.isVisible('#earshot-receiver #contact-write'));
    assert.equal(await page.textContent('#contact-send'), 'Make contact');
    assert.equal(posted, null, 'reading a signed card sends nothing');
    await page.click('#earshot-received-details > summary');
    assert.ok((await page.innerText('#earshot-summary')).includes('It carries a proof that its key made it.'));
    const words = await page.inputValue('#contact-text');
    assert.equal(words, 'I would like to get in touch.');
    await page.click('#contact-send');
    await page.waitForFunction(() => document.getElementById('contact-out').textContent.startsWith('Sent. Waiting for an answer signed by the card'));
    const prefix = crypto.createHash('sha256').update(Buffer.from(proofVectors.public_key, 'base64url')).digest('hex').slice(0, 8);
    assert.deepEqual([posted.kind, posted.title, posted.text, posted.tags, posted.scope], ['need', 'Contact request', words, ['poke.' + prefix], 'k7rq2m4xw5tbz3yd6ena']);
    assert.equal(posted.w, replyInbox, 'the poke names the inbox opened for the contact');
    assert.ok((await page.innerText('#contact-log .is-mine')).includes(words));
    await page.waitForTimeout(600);
    assert.equal(await page.locator('#contact-log .is-theirs').count(), 0, 'a message not signed by the card key is not the contact');
    assert.ok(await page.isHidden('#contact-write'), 'no writing back before the first answer');
    await page.click('#contact-end');
    assert.ok((await page.innerText('#contact-out')).startsWith('The contact has ended'));
    heardText = heardProof = null;
    await page.click('#earshot-reset');
    // Data that is not text says so in words, with the band and the byte count, never the browser's own error.
    heardData = true;
    await page.click('#earshot-listen');
    await page.waitForTimeout(800);
    await page.locator('#earshot-listen-stop').click({ timeout: 1000 }).catch(() => {});
    await page.waitForFunction(() => document.getElementById('earshot-listen-out').classList.contains('is-bad'));
    const notText = await page.innerText('#earshot-listen-out');
    assert.ok(notText.includes('but as data and not as text, so it is not an Earshot card. It was heard in the audible band as 3 bytes. Play the card again'), notText);
    assert.ok(!notText.includes('TextDecoder'));
    heardData = false;
    // A band above that cannot be read is not a missing proof: the page says the proof is unknown.
    heardText = signedCard.card;
    heardProof = 'TROUBLE';
    await page.click('#earshot-listen');
    await page.waitForTimeout(800);
    await page.locator('#earshot-listen-stop').click({ timeout: 1000 }).catch(() => {});
    await page.locator('#earshot-heard').waitFor({ state: 'visible' });
    assert.ok((await page.innerText('#earshot-listen-out')).includes('could not be read just now, so the proof is unknown'), await page.innerText('#earshot-listen-out'));
    assert.ok(await page.isHidden('#contact'));
    await page.click('#earshot-reset');
    // A signed card past its end is heard within the slack, but the tab does not knock, as the core would not.
    const nacl = (await import(require('node:url').pathToFileURL(path.join(__dirname, '../web/assets/aamio/tweetnacl-1.0.3/tweetnacl.js')).href)).default;
    // tweetnacl finds no random source as an ES module in Node, so the key comes from a seed drawn here.
    const late = nacl.sign.keyPair.fromSeed(crypto.randomBytes(32));
    heardText = `aamio:scope/${scopeOf('e'.repeat(32))}?n=late&t=${Math.floor(Date.now() / 1000) - 30}&k=${Buffer.from(late.publicKey).toString('base64url')}`;
    heardProof = 'aamio:card-proof/1/' + Buffer.from(nacl.sign.detached(new TextEncoder().encode('aamio:card-proof/1\u0000' + heardText), late.secretKey)).toString('base64url');
    await page.click('#earshot-listen');
    await page.waitForTimeout(800);
    await page.locator('#earshot-listen-stop').click({ timeout: 1000 }).catch(() => {});
    await page.locator('#earshot-heard').waitFor({ state: 'visible' });
    assert.ok((await page.innerText('#earshot-listen-out')).startsWith("Signed, but the card's end has passed"), await page.innerText('#earshot-listen-out'));
    assert.ok(await page.isHidden('#contact') && await page.isHidden('#earshot-receiver #talk-write'), 'no way to knock on a card that has ended');
    heardText = heardProof = null;
    await page.click('#earshot-reset');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal overflow with Earshot');
    if (mobile) {
      // Start a band change on a valid card. The card expires while the encoder is working.
      await page.click('button[data-role=play]');
      findCalls = 0;
      await page.click('#earshot-play');
      await page.waitForSelector('#earshot-play-out.is-bad');
      await page.selectOption('#earshot-band', 'ultrasound');
      await page.route('https://aisenseapi.com/services/v1/audio_encode', async route => {
        await page.evaluate(() => { const now = Date.now; Date.now = () => now() + 3700000; });
        await route.fallback();
      }, { times: 1 });
      await page.evaluate(() => {
        window.audioStarts = 0;
        const original = HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play = function () {
          window.audioStarts++;
          return original.call(this);
        };
      });
      await page.click('#earshot-again');
      await page.waitForFunction(() => document.getElementById('earshot-play-out').textContent.includes('expired'));
      assert.equal(await page.evaluate(() => window.audioStarts), 0, 'an expired card is never replayed after encoding');
      assert.ok(await page.isHidden('#earshot-again'));
    }
  } finally {
    earshotMock = false;
  }
  // While Ask a model waits, its status pulses and the clock counts down at the right of it.
  holdAamio = true;
  try {
    await page.goto(origin + '/try-aamio#ask-a-model');
    await page.click('#ask-send');
    await page.locator('#ask-clock').waitFor({ state: 'visible' });
    assert.match(await page.innerText('#ask-clock'), /^(2:00|1:5\d)$/);
    assert.ok((await page.innerText('#ask-out')).includes('Opening an inbox for its answer'));
    assert.equal(await page.locator('#ask-out .try-dots i').count(), 3);
    assert.equal(await page.getAttribute('#ask-clock', 'aria-hidden'), 'true');
    // Whether the browser would ask before this tab is closed.
    const asks = () => page.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true })));
    assert.ok(await asks(), 'an answer is on its way');
    assert.equal(await page.locator('#ask-out #ask-clock').count(), 0, 'the clock is outside the status region');
    const status = await page.locator('#ask-out').boundingBox();
    const clock = await page.locator('#ask-clock').boundingBox();
    assert.ok(clock.x >= status.x + status.width && clock.x + clock.width <= width, 'the clock stands at the right');
    // On another tab, a question that ends without an answer still gets a notice that leads back.
    await page.click('#tab-another-device');
    // The whole tab is hidden now, so wait for the outcome itself, not for the clock to look hidden.
    await page.waitForFunction(() => document.getElementById('ask-out').classList.contains('is-bad'));
    assert.ok(await page.locator('#ask-clock').evaluate(el => el.hidden), 'the clock stops with the outcome');
    assert.ok(!await asks());
    assert.equal(await page.locator('#ask-out .try-dots').count(), 0);
    const askNotice = page.locator('.try-notice[data-kind=ask]');
    await askNotice.waitFor({ state: 'visible' });
    assert.equal(await askNotice.locator('.try-notice-go b').textContent(), 'Ask a model stopped without an answer');
    assert.ok((await askNotice.locator('.try-notice-words').textContent()).startsWith((await page.locator('#ask-out').textContent()).slice(0, 40)), 'the notice says why');
    await askNotice.locator('.try-notice-go').click();
    assert.equal(await page.getAttribute('#tab-ask-a-model', 'aria-selected'), 'true', 'the notice opens Ask a model again');
    await inSight(page, '#ask-out');
    assert.equal(await askNotice.count(), 0);
  } finally {
    holdAamio = false;
  }
  assert.deepEqual(errors, []);
  await page.close();
  console.log('OK: six tabs, keys, drafts, routes, both article links, terminal order, model tab and back, waiting dots and clock, Earshot playback, capture and replies at ' + width + 'px');
}

// A link into the page keeps the tabs below the site header in any window, also when the modules come late. A tall window
// showed them under the header until 21 December 2026: the line about loading went, and everything moved up.
async function arrivals(browser) {
  const sizes = [[1110, 1267], [981, 1119], [1280, 800], [768, 1024], [390, 760], [320, 568]];
  await Promise.all(sizes.map(async ([width, height]) => {
    for (const hash of ['#earshot', '#live-desk', '#qrcast', '', '#start']) {
      const page = await browser.newPage({ locale: 'en-US', viewport: { width, height }, serviceWorkers: 'block' });
      await page.route('**/*', async (route) => {
        if (route.request().url().endsWith('.wasm')) await new Promise((resolve) => setTimeout(resolve, 300));
        await serve(route).catch(() => {});
      });
      await page.goto(origin + '/try-aamio' + hash);
      await page.waitForFunction(() => window.__tryAamioLoaded && document.getElementById('try-status').hidden);
      await page.waitForTimeout(150);
      // A view's tabs, or the start's two buttons when the link names no view.
      const target = ['', '#start'].includes(hash) ? '.try-start-actions' : '#try-tabs';
      if (target === '.try-start-actions') await inSight(page, '#try-switch', '#start-show', '#start-scan');
      const seen = await page.evaluate((selector) => {
        const tabs = document.querySelector(selector).getBoundingClientRect();
        return [Math.round(tabs.top), Math.round(document.querySelector('.site-header').getBoundingClientRect().bottom), Math.round(tabs.bottom), innerHeight];
      }, target);
      assert.ok(seen[0] >= seen[1] - 1 && seen[2] <= seen[3], `${target} in sight at ${width}x${height}${hash}: ${seen}`);
      await page.close();
    }
  }));
  console.log('OK: links into the page keep the tabs or the start in sight at ' + sizes.map((size) => size.join('x')).join(', '));
}

// A link that leads away opens beside this tab. Followed in it, Firefox comes back with a new key and no inbox when one was
// open, and the visitor may just have given that key away (measured 25 December 2026).
async function linksOut(browser) {
  const install = 'https://aamio.at/install';
  const inFirefox = 'https://addons.mozilla.org/firefox/addon/aamio/';
  // This one is read and never followed here: Edge 159 closes every page of a test that answers for the Chrome Web Store.
  const inChrome = 'https://chromewebstore.google.com/detail/aamio/jniepclnpdicpnhgomooehohccalopda';
  // This test asserts the English text read by a screen reader, regardless of the machine's language.
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await context.route('**/*', (route) => [install, inFirefox].some((url) => route.request().url().startsWith(url))
    ? route.fulfill({ contentType: 'text/html', body: '<title>Install aamio</title>' }) : serve(route));
  context.setDefaultTimeout(5000);
  const page = await context.newPage();
  await page.goto(origin + '/try-aamio#files');
  await page.waitForFunction(() => window.__tryAamioLoaded);
  // Every link in the text, also one a later change adds. The menu and the footer work as on any page of the site.
  const out = await page.locator('.try-aamio a[href]').evaluateAll((links) => links.filter((a) => a.origin + a.pathname !== location.origin + location.pathname)
    .map((a) => ({ to: a.getAttribute('href'), beside: a.target === '_blank' && a.relList.contains('noopener'), said: a.textContent.endsWith(' (opens in a new tab)') })));
  assert.ok(out.length);
  assert.deepEqual(out.filter((a) => !a.beside || !a.said), [], 'links that leave this tab, or open a new one without saying so');
  assert.equal(await page.locator(`#not-a-messaging-app a[href="${inChrome}"]`).count(), 1, 'the extension for Chrome');
  const key = await page.textContent('#files-mine');
  assert.equal(key.length, 43);
  const opensBeside = async (link, url, view) => {
    const [opened] = await Promise.all([context.waitForEvent('page'), page.click(link)]);
    await opened.waitForLoadState();
    assert.equal(opened.url(), url);
    assert.equal(await opened.evaluate(() => window.opener), null, 'the opened page cannot reach this one');
    await opened.close();
    assert.equal(page.url(), origin + '/try-aamio#' + view, 'the tab stays where it was');
    assert.equal(await page.textContent('#files-mine'), key, 'the tab keeps its key');
  };
  for (const [view, link, url] of [
    ['files', `#files a[href="${install}#addons"]`, install + '#addons'],
    ['ask-a-model', `#ask-a-model a[href="${install}#computer"]`, install + '#computer'],
    ['another-device', `#message-examples a[href="${install}"]`, install],
    ['another-device', `.try-about a[href="${install}"]`, install],
    ['another-device', `#not-a-messaging-app a[href="${article}"]`, origin + article],
    ['another-device', `#not-a-messaging-app a[href="${inFirefox}"]`, inFirefox],
  ]) {
    await page.click('#tab-' + view);
    if (link.startsWith('#message-examples')) {
      await page.click('#code-tabs [data-code=install]');
      await inSight(page, '#code-tabs [data-code=install]', link);
    }
    await opensBeside(link, url, view);
  }
  // The practice ends with the way to one's own workflows, in sight with what the workflow got.
  await page.click('#mode-auto');
  await page.click('#start-solo summary');
  await page.click('#start-answer');
  await page.waitForTimeout(900); // The buttons take no press in their first half second.
  await page.click('#practice .try-question button');
  const ownWorkflows = `#practice-result a[href="${install}"]`;
  await inSight(page, '#practice-got', ownWorkflows);
  await opensBeside(ownWorkflows, install, 'start');
  const stockLink = `#practice-result a[href="${stockPost}"]`;
  await inSight(page, '#practice-got', stockLink);
  await opensBeside(stockLink, origin + stockPost, 'start');
  await context.close();
  console.log('OK: ' + out.length + ' links out of the page open beside the tab, which keeps its key');
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_BIN || undefined, headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  try {
    const widths = process.argv.slice(2).map(Number);
    if (!widths.length || widths.includes(390)) await Promise.all([arrivals(browser), linksOut(browser)]);
    for (const width of widths.length ? widths : [1280, 390, 320]) await run(browser, width);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error.stack);
  process.exitCode = 1;
});
