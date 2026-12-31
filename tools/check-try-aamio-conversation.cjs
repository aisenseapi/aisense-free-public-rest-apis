// Two devices talk through /try-aamio, and nothing that arrives may have to be looked for (Admin, 21 December 2026:
// "kan ikke være slik at bruker selv må klikke rundt for å finne ting").
//
// Each scenario opens two pages with a small aamio between them, on this machine only. The test presses what a person
// presses to say something and nothing more. After every arrival the newest words and the field to answer in have to be
// on the screen, in the view that was open. Keys, signatures and sealing are the page's own.
//
// Run with node tools/check-try-aamio-conversation.cjs [scenario ...]. Same PLAYWRIGHT_MODULE and BROWSER_BIN as
// check-try-aamio-links.cjs.
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const zlib = require('node:zlib');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const web = path.resolve(__dirname, '../web');
const origin = 'https://two-devices.invalid';
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*, authorization', 'access-control-allow-methods': 'GET, PUT, POST, DELETE' };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const base32 = (bytes) => {
  const bits = [...bytes].map((n) => n.toString(2).padStart(8, '0')).join('');
  return bits.match(/.{5}/g).map((n) => 'abcdefghijklmnopqrstuvwxyz234567'[parseInt(n, 2)]).join('');
};
const scopeOf = (key) => base32(crypto.createHash('sha256').update('aamio-scope-v1\n' + key).digest()).slice(0, 20);
const silence = (() => {
  const samples = 9600; const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + samples * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
  return wav;
})();
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==';

// The language pack and the recognizer of Dictate, played in the page: hears(words) is what has been said so far. The real ones
// are tried in check-speech.cjs.
const SPEECH = {
  packs: `const here = new Set();
    export const missing = async ({ pack }) => (here.has(pack) ? 0 : 41000000);
    export const stored = async () => here.size * 41000000;
    export const clear = async () => here.clear();
    export const load = async ({ pack }, { more = () => {} } = {}) => { more(here.has(pack) ? 0 : 41000000); here.add(pack); return []; };`,
  session: `export function dictation({ live, level, words, ended }) {
    let said = "";
    let over = false;
    window.hears = (text) => { if (!over) words(said = text); };
    setTimeout(() => { if (!over) { live(); level(1); } }, 100);
    return { cancel() { over = true; },
      stop(why = "") { setTimeout(() => { if (!over) { over = true; ended(said && said + ", bye", why); } }, 400); } };
  }`,
};

// The QR code service, played by the page's own encoder: a real code for the payload in the service's blue, so a test
// can tell its picture from the plain one the tab draws when the service does not answer.
let qrcast = null;
async function qrPng(text) {
  qrcast ??= await import(pathToFileURL(path.join(web, 'assets/aamio/qrcode-qrcast-0.5.0/symbol.js')).href);
  const rows = qrcast.encode(text).rows();
  const scale = 6;
  const size = rows.length * scale;
  const line = size * 3 + 1;
  const raw = Buffer.alloc(line * size, 255);
  for (let y = 0; y < size; y++) {
    raw[y * line] = 0;
    for (let x = 0; x < size; x++) {
      if (rows[Math.floor(y / scale)][Math.floor(x / scale)]) raw.set([29, 88, 141], y * line + 1 + x * 3);
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([head, body, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}

// A small aamio: inboxes, the board with its scopes, and a decoder that hears the card played last.
function world() {
  const inboxes = new Map();
  // Addresses where aamio.at still knows of an inbox: one that is open, or one a test took from the map, which has just
  // expired and refuses with 410. A while later nothing is left there, and at once when the owner closes it. A message to
  // such an address opens a new inbox that nobody reads, and is answered like any other, unless it asks for an open one.
  // The gate does not know an inbox that a message opened before its owner has read it.
  const kept = new Set();
  const storage = new Map();
  const uploads = [];
  const posts = [];
  const log = [];
  // The life an inbox is given in place of the one it was asked for, how long the service takes to open it, and the days
  // that have gone by. The visitors' browsers are in one language, and its list of words can be another than the page's.
  const rules = { life: 0, slow: 0, days: 0, locale: 'en-US', list: null };
  const now = () => Math.floor(Date.now() / 1000 + rules.days * 86400);
  const qr = { calls: 0, fail: false, payloads: [], image: qrPng };
  // The lists of words that were asked for.
  const lists = [];
  let card = null;
  const put = (w, body, headers = {}) => {
    const inbox = inboxes.get(w);
    inbox.messages.push({ body, seq: inbox.messages.length + 1, at: now(), from: headers['x-key'], sig: headers['x-sig'],
      sha256: crypto.createHash('sha256').update(body).digest('hex'), met: { pow: 0 } });
    return inbox.messages.length;
  };
  async function route(route) {
    const req = route.request();
    const url = new URL(req.url());
    const json = (data, status = 200) => route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(data) });
    if (url.origin === origin) {
      if (/\/try-aamio-words-\w+\.js$/.test(url.pathname)) {
        lists.push(url.pathname.slice(-5, -3));
        const list = await rules.list?.(lists.at(-1));
        if (rules.list) return list ? route.fulfill({ contentType: 'text/javascript', body: list }) : route.abort();
      }
      const speech = SPEECH[/^\/assets\/speech\/(\w+)\.js$/.exec(url.pathname)?.[1]];
      if (speech) return route.fulfill({ contentType: 'text/javascript', body: speech });
      const file = path.resolve(web, '.' + (url.pathname === '/try-aamio' ? '/try-aamio.html' : url.pathname));
      return file.startsWith(web + path.sep) && fs.existsSync(file) ? route.fulfill({ path: file }) : route.abort();
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const headers = req.headers();
    if (url.origin === 'https://aisenseapi.com' && url.pathname.startsWith('/services/v1/storage/')) {
      const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
      if (req.method() === 'POST' && url.pathname === '/services/v1/storage/max_downloads/3') {
        const form = await new Response(req.postDataBuffer(), { headers }).formData();
        const object = crypto.randomUUID();
        const bytes = Buffer.from(await form.get('file').arrayBuffer());
        const delete_token = crypto.randomBytes(32).toString('hex');
        storage.set(object, bytes);
        uploads.push({ bytes, delete_token });
        return json({ storage_id: object, sha256_hash: hash(bytes), bytes: bytes.length, delete_token });
      }
      const [, , , , object, action, digest] = url.pathname.split('/');
      const bytes = storage.get(object);
      if (req.method() === 'POST' && action === 'delete') {
        if (!bytes || headers.authorization !== 'Bearer ' + uploads.find(made => made.bytes === bytes).delete_token) return json({ error: 'refused' }, 403);
        storage.delete(object);
        return json({ ok: true, id: object, deleted: true });
      }
      if (!bytes || hash(bytes) !== digest) return route.abort();
      return route.fulfill({ contentType: 'application/octet-stream', headers: cors, body: bytes });
    }
    const [, w, action, after] = url.pathname.split('/');
    if (url.origin === 'https://aamio.at') {
      if (req.method() === 'PUT') {
        const allow = headers['x-allow']?.split(',') || [];
        const life = rules.life || Number(headers['x-ttl']);
        const end = now() + life;
        inboxes.set(w, { allow, messages: [], ttl: life, end, open: true });
        kept.add(w);
        log.push('open');
        await pause(rules.slow);
        return json({ allow, created_at: end - life, expire_at: end }, 201);
      }
      if (req.method() === 'DELETE') {
        inboxes.delete(w);
        kept.delete(w);
        return json({ deleted: true });
      }
      if (!kept.has(w) || inboxes.get(w)?.open === false) {
        if (action === 'gate') return json({ error: 'No thread', w }, 404);
        if (headers['x-expect']) return json({ error: 'No open inbox', w }, 412);
      }
      if (!kept.has(w) && req.method() === 'POST') {
        inboxes.set(w, { allow: [], messages: [], ttl: 600, open: false });
        kept.add(w);
      }
      const inbox = inboxes.get(w);
      if (!inbox) return json({ error: 'Thread has expired' }, 410);
      if (action === 'gate') return json({});
      if (action === 'after') {
        inbox.open = true;
        for (const end = Date.now() + 1200; Date.now() < end && inboxes.has(w) && inbox.messages.length <= Number(after);) await pause(30);
        return json({ exists: true, messages: inbox.messages.slice(Number(after)), next: inbox.messages.length });
      }
      if (inbox.allow.length && !inbox.allow.includes('*') && !inbox.allow.includes(headers['x-key'])) return json({ error: 'This inbox names its writers.' }, 403);
      const body = req.postData();
      log.push(JSON.parse(body).e2ee ? 'sealed' : 'open text');
      return json({ seq: put(w, body, headers), met: { pow: 0 } }, 201);
    }
    if (url.origin === 'https://board.aamio.at') {
      if (w === '.well-known') return json({});
      if (w === 'find') {
        const query = req.postDataJSON();
        const scope = query.scope_key ? scopeOf(query.scope_key) : undefined;
        const match = () => posts.filter((post) => post.seq > (query.after || 0) && post.scope === scope && !post.gone && (!query.tags || post.tags?.some((tag) => query.tags.includes(tag))));
        for (const end = Date.now() + 1200; Date.now() < end && !match().length;) await pause(30);
        return json({ scope, next: posts.length, posts: match().reverse() });
      }
      if (req.method() === 'POST') {
        const body = req.postDataJSON();
        // As the board does: an inbox that names its writers cannot take answers from those who read the post.
        const allow = inboxes.get(body.w)?.allow;
        if (allow?.length && !allow.includes('*')) return json({ error: 'The reply address only accepts named keys.' }, 409);
        const post = { ...body, key: headers['x-key'], id: base32(crypto.randomBytes(20)).slice(0, 20), seq: posts.length + 1, expire_at: now() + body.ttl };
        posts.push(post);
        log.push(body.scope ? 'scope post' : 'public post');
        return json(post, 201);
      }
      const post = posts.find((item) => item.id === w);
      if (req.method() === 'DELETE') post.gone = true;
      return post && !post.gone ? json(post) : json({ error: 'gone' }, 404);
    }
    if (url.pathname.endsWith('/qrcode_encode')) {
      qr.calls++;
      const { payload } = req.postDataJSON();
      qr.payloads.push(payload);
      return qr.fail ? json({ error: 'stand-in failure' }, 500) : json({ qrcode_image: await qr.image(payload) });
    }
    if (url.pathname.endsWith('/audio_encode')) {
      const request = req.postDataJSON();
      card = request.input_encoding === 'base64' ? Buffer.from(request.data, 'base64') : request.data;
      return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'audio/wav' }, body: silence });
    }
    if (url.pathname.endsWith('/audio_decode/auto')) {
      const bytes = Buffer.from(card);
      return json({ data_base64: bytes.toString('base64'), byte_length: bytes.length, text: card, protocol: 'aisense-audio-v2', corrected_bits: 0, mode: 'audible', sample_rate: 48000, duration_seconds: 14 });
    }
    if (url.pathname.includes('/audio_decode/')) return json({ error: 'No intact data packet found.' }, 422);
    return route.abort();
  }
  return { route, inboxes, posts, log, rules, put, storage, uploads, qr, lists, sweep: (w) => kept.delete(w), reopen(w, inbox) { inboxes.set(w, inbox); kept.add(w); }, get card() { return card; } };
}

const SCREENS = { computer: [1280, 800], phone: [390, 660], small: [320, 568], side: [667, 331], long: [776, 356], tall: [1110, 1267] };

async function device(browser, aamio, screen, hash) {
  const [width, height] = SCREENS[screen];
  return tab(await browser.newContext({ viewport: { width, height }, locale: aamio.rules?.locale, serviceWorkers: 'block', permissions: ['microphone'], reducedMotion: 'reduce' }), aamio, hash);
}

// One more tab of the same browser has the same storage.
async function tab(context, aamio, hash) {
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  page.problems = [];
  page.aamio = aamio;
  page.on('pageerror', (error) => page.problems.push(error.message));
  await page.addInitScript(() => {
    // A visit that comes days later, for what the browser keeps.
    const days = location.protocol === 'https:' && Number(localStorage.getItem('test-later'));
    if (days) {
      const wall = Date.now.bind(Date);
      window.Date = class extends Date {
        constructor(...given) { super(...(given.length ? given : [wall() + days])); }
        static now() { return wall() + days; }
      };
    }
    // Playwright's routing does not reach the module request of an AudioWorklet, so the page hands it over as a blob.
    const addModule = AudioWorklet.prototype.addModule;
    AudioWorklet.prototype.addModule = async function (url, options) {
      const text = await (await fetch(url)).text();
      return addModule.call(this, URL.createObjectURL(new Blob([text], { type: 'text/javascript' })), options);
    };
    // Another browser tab in front, as far as the page can tell.
    let hidden = false;
    Object.defineProperty(document, 'visibilityState', { get: () => (hidden ? 'hidden' : 'visible') });
    Object.defineProperty(document, 'hidden', { get: () => hidden });
    window.putAway = (value) => { hidden = value; document.dispatchEvent(new Event('visibilitychange')); };
    // Safari works out what matchMedia() says only after the page has heard of its new size and of how it was moved. Until
    // then the answer is the one from before. A keyboard of Safari's makes it so here.
    const ask = window.matchMedia.bind(window);
    const { get } = Object.getOwnPropertyDescriptor(MediaQueryList.prototype, 'matches');
    const told = new Map();
    let late = false;
    const tell = () => {
      for (const list of told.keys()) told.set(list, get.call(list));
      if (late) requestAnimationFrame(tell);
    };
    window.answerLate = (yes) => {
      if (yes && !late) requestAnimationFrame(tell);
      late = yes;
    };
    window.matchMedia = (query) => {
      const list = ask(query);
      const now = () => told.set(list, get.call(list));
      now();
      list.addEventListener('change', now, true);
      return list;
    };
    Object.defineProperty(MediaQueryList.prototype, 'matches', { configurable: true, get() { return late && told.has(this) ? told.get(this) : get.call(this); } });
  });
  await page.route('**/*', (route) => aamio.route(route).catch(() => route.abort().catch(() => {})));
  await page.goto(origin + '/try-aamio' + hash);
  await page.waitForFunction(() => window.__tryAamioLoaded && document.getElementById('try-status').hidden);
  return page;
}

// The words have arrived, in the view that was open, and both they and the field are on the screen. A page someone holds
// still settles within a moment.
async function reads(page, words, box = '#talk') {
  const hash = await page.evaluate(() => location.hash);
  await page.waitForFunction(([text, id]) => [...document.querySelectorAll(id + ' .is-theirs .try-talk-words')].some((line) => line.textContent.includes(text)), [words, box]);
  await page.waitForFunction(([text, id]) => {
    const talk = document.querySelector(id);
    const line = [...talk.querySelectorAll('.is-theirs')].filter((item) => item.textContent.includes(text)).pop().getBoundingClientRect();
    const field = talk.querySelector('.try-talk-write').getBoundingClientRect();
    const log = talk.querySelector('.try-talk-log').getBoundingClientRect();
    const top = Math.max(document.querySelector('.site-header').getBoundingClientRect().bottom, log.top) - 1;
    return line.top >= top && line.bottom <= Math.min(innerHeight, log.bottom) + 1 && field.height > 0 && field.top >= top && field.bottom <= innerHeight + 1;
  }, [words, box], { timeout: 2500 }).catch(async () => {
    throw new Error(`"${words}" is not on the screen by itself: ` + JSON.stringify(await page.evaluate((id) => {
      const rect = (element) => { const r = element?.getBoundingClientRect(); return r && [Math.round(r.top), Math.round(r.bottom)]; };
      return { height: innerHeight, line: rect(document.querySelector(id + ' .is-theirs:last-child')), field: rect(document.querySelector(id + ' .try-talk-write')), notices: document.querySelector('#try-notices').innerText };
    }, box)));
  });
  assert.equal(await page.evaluate(() => location.hash), hash, 'the view that was open stays open');
  assert.equal(await page.locator('.try-notice[data-kind=talk]').count(), 0, 'words on the screen need no notice');
}

async function says(page, words, { box = '#talk', key = false } = {}) {
  await page.fill(box + '-text', words);
  if (key) await page.press(box + '-text', 'Enter');
  else await page.click(box + '-send');
  await page.waitForFunction(([text, id]) => [...document.querySelectorAll(id + ' .is-mine .try-talk-words')].some((line) => line.textContent === text), [words, box]);
  assert.equal(await page.inputValue(box + '-text'), '', 'the field is ready for the next line');
}

// A keyboard takes the lower part of a phone's screen without changing the page's own height, and the field stands right
// above it. The phone may have lifted what is seen, so the top of the page behind the keyboard lies above the screen.
// Safari measures from what is seen, and the others from that top. window.above is what can be seen then. Safari also tells
// where it is a moment after a script has moved the page, and Safari 18 keeps only the last of two distances that are asked
// for right after each other. Once the page has been scrolled, Safari 27 leaves out the bar above the keys, so less can be
// seen than it says. The field can stand half above what is seen. behind is how far under the edge it is left.
const keyboard = ([high, up, own, over, left, name = '#talk-text', behind = -12, out = false]) => {
  answerLate(own);
  const height = innerHeight - high;
  const above = window.above = { top: own ? 0 : up, bottom: height + (own ? 0 : up) - left, says: height + (own ? 0 : up), fixed: own ? up : 0 };
  const supports = window.supports ||= CSS.supports.bind(CSS);
  CSS.supports = (...what) => (what[0] === '-webkit-touch-callout' ? own : supports(...what));
  let told = scrollY;
  window.whole ||= visualViewport;
  addEventListener('scroll', () => setTimeout(() => { told = scrollY; }, 100), { passive: true });
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: { offsetLeft: 0, offsetTop: up, width: innerWidth, height, scale: 1,
    get pageLeft() { return scrollX; }, get pageTop() { return own ? told : scrollY + up; } } });
  const by = window.by ||= window.scrollBy;
  let from = 0;
  let asked = 0;
  window.scrollBy = !own ? by : (where) => {
    const now = performance.now();
    if (now - asked > 50) from = scrollY;
    else setTimeout(() => scrollTo({ top: from + where.top, behavior: 'instant' }), 100);
    asked = now;
    by.call(window, where);
  };
  // Safari lifts the site's header out of what is seen, together with the top of the page.
  document.querySelector('.site-header').style.transform = out && own && up ? `translateY(${-up}px)` : '';
  const field = document.querySelector(name);
  field.focus({ preventScroll: true });
  const box = field.getBoundingClientRect();
  by.call(window, { top: over ? box.top + box.height / 2 - above.top : box.bottom - behind - above.bottom, behavior: 'instant' });
};
const keyboardUp = (page, taken, { lifted = 0, safari = true, half = false, bar = 0, name } = {}) => page.evaluate(keyboard, [taken, lifted, safari, half, bar, name]);
// Safari drops wishes to scroll while it fits the page to its own bars or to the keyboard, and says nothing.
const lose = (page, time) => page.evaluate((ms) => {
  const real = window.to ||= window.scrollTo;
  window.lost = 0;
  window.scrollTo = () => { window.lost++; };
  clearTimeout(window.busy);
  window.busy = setTimeout(() => { window.scrollTo = real; }, ms);
}, time);
const wasLost = async (page, what) => assert.ok(await page.evaluate(() => window.lost) > 0, `${what}: a wish was dropped`);
// The phone is turned while someone writes. Safari lays the page out anew, leaves the field behind the keyboard, and drops
// wishes to scroll until it is done. All of that is there when the page hears of it. It has heard of what came before.
// early is what Safari can say half a second before that: how little there is left to see, while the page is still as it was.
// A finger on the page ends what the turn before began, as time does.
async function turnPhone(page, screen, taken, { lifted = 150, safari = true, name = '#talk-text', behind = 218, busy = 700, early = 0 } = {}) {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  if (early) {
    await pause(600);
    await page.evaluate((height) => {
      dispatchEvent(new Event('pointerdown'));
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: { ...visualViewport, height } });
      whole.dispatchEvent(new Event('resize'));
    }, early);
    await pause(500);
  }
  await lose(page, busy);
  await page.evaluate(`window.lies = false; addEventListener('resize', () => { (${keyboard})(${JSON.stringify([taken, lifted, safari, false, 0, name, behind, true])}); lies = true; }, { once: true, capture: true })`);
  await page.setViewportSize({ width: SCREENS[screen][0], height: SCREENS[screen][1] });
  await page.waitForFunction(() => window.lies);
}

// A press on a button takes it away a moment later.
const keyboardGone = (page) => page.evaluate(() => {
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: whole });
  Object.assign(above, { top: 0, bottom: innerHeight, says: innerHeight, fixed: 0 });
  document.querySelector('.site-header').style.transform = '';
  visualViewport.dispatchEvent(new Event('resize'));
});
// The site's header covers the top of what is seen there. Words with no room below it show their end.
const aboveKeyboard = (page, selectors, what) => page.waitForFunction((ids) => {
  const boxes = ids.map((id) => [...document.querySelectorAll(id)].at(-1)?.getBoundingClientRect());
  if (!boxes.every((box) => box?.height)) return false;
  const under = Math.max(above.top, document.querySelector('.site-header').getBoundingClientRect().bottom);
  const tall = boxes.at(-1).bottom - boxes[0].top > above.bottom - 12 - under;
  return boxes.every((box) => (tall ? box.bottom > under + 20 : box.top >= under - 1) && box.bottom <= above.bottom + 1);
}, selectors, { timeout: 2500 }).catch(async () => {
  throw new Error(`${what}: ${selectors} not above the keyboard: ${await page.evaluate((ids) => JSON.stringify([above, ...ids.map((id) => [...document.querySelectorAll(id)].at(-1)?.getBoundingClientRect())]), selectors)}`);
});

// The other inbox is closed. The page says so beside the field, the words wait there, and nothing is sent or looks sent.
async function refused(page, aamio, words, keyboard) {
  if (keyboard) await keyboardUp(page, ...keyboard);
  const lines = await page.locator('#talk-log .is-mine').count();
  const sent = () => aamio.log.filter((entry) => entry !== 'open').length;
  const before = sent();
  if (words !== await page.inputValue('#talk-text')) await page.fill('#talk-text', words);
  await page.click('#talk-send');
  // The button is back when the attempt is over. Until then the text can be the one from the attempt before.
  await page.waitForFunction(() => !document.querySelector('#talk-send').disabled);
  assert.equal(await page.textContent('#talk-out.is-bad'),
    'Stopped. Their inbox is closed, so nothing was sent. Ask for a new contact card, or wait for their next message.');
  assert.equal(await page.inputValue('#talk-text'), words, 'the words wait in the field');
  assert.equal(await page.locator('#talk-log .is-mine').count(), lines, 'no line looks sent');
  assert.equal(sent(), before, 'nothing is sent');
  await (keyboard ? aboveKeyboard(page, ['#talk-text', '#talk-out'], `closed, ${JSON.stringify(keyboard)}`) : inView(page, ['#talk-text', '#talk-out']));
}

// The inbox at w is open when this page looks for it, and has run out or been closed when the next message gets there.
async function closing(page, aamio, w) {
  const inbox = aamio.inboxes.get(w);
  let next = 'open';
  await page.route('https://aamio.at/' + w, (route) => {
    if (route.request().method() === 'POST' && next !== 'open') aamio.inboxes.delete(w);
    if (route.request().method() === 'POST' && next === 'closed') aamio.sweep(w);
    return route.fallback();
  });
  return { w, inbox, closes: (how) => { next = how; aamio.reopen(w, inbox); } };
}

const played = async (page) => {
  if (await page.isVisible('[data-role=play]')) await page.click('[data-role=play]');
  await page.click('#earshot-play');
  await page.waitForFunction(() => document.getElementById('earshot-play-out').textContent.startsWith('The card has played'));
};
// What the page asks aamio for goes to instead() for as long as there is one, and is counted.
const AWAY = 'No connection to aamio right now. Trying again...';
async function onTheWay(page) {
  const way = { asked: 0, instead: null };
  await page.route(/^https:\/\/(board\.)?aamio\.at\//, (route) => {
    way.asked++;
    return way.instead ? way.instead(route) : route.fallback();
  });
  return way;
}
const breaks = (route) => route.abort();
const saysAway = (page, box = '#talk-away') => page.waitForFunction(([id, words]) => document.querySelector(id).textContent === words, [box, AWAY]);
const heard = async (page) => {
  await page.click('#earshot-listen');
  await pause(700);
  await page.locator('#earshot-listen-stop').click({ timeout: 1000 }).catch(() => {});
  await page.waitForSelector('#talk-write:visible');
};
const notice = (page, kind = 'talk') => page.locator(`.try-notice[data-kind=${kind}]`);
// The page has come to rest. After the wheel or a key the browser goes on moving it for a while, also past a place that the page
// has gone to meanwhile.
// A finger that moves the page. It is still there when the page hears of the scroll, also when the machine is slow to say so.
const finger = (page, by) => page.evaluate((far) => {
  const here = () => dispatchEvent(new Event('touchmove'));
  const before = scrollY;
  here();
  addEventListener('scroll', here, { once: true, capture: true });
  scrollTo({ top: before + far, behavior: 'instant' });
  if (scrollY === before) removeEventListener('scroll', here, true);
}, by);
const atRest = (page) => page.evaluate(() => new Promise((done) => {
  let last = NaN;
  let same = 0;
  const look = () => {
    same = scrollY === last ? same + 1 : 0;
    last = scrollY;
    if (same > 12) done();
    else requestAnimationFrame(look);
  };
  look();
}));

// The notice can be read above the keyboard and beside what must not be covered. A fixed box is placed on the page behind the
// keyboard, and Safari counts from what is seen. There it stands as much higher as the page is lifted.
const noticeAbove = (page, kind, clear = []) => page.waitForFunction(([one, others]) => {
  const box = document.querySelector(`.try-notice[data-kind=${one}]`)?.getBoundingClientRect();
  if (!box?.height || box.top - above.fixed < above.top - 1 || box.bottom - above.fixed > above.bottom + 1) return false;
  return others.every((id) => {
    const other = [...document.querySelectorAll(id)].at(-1).getBoundingClientRect();
    return other.top >= box.bottom - above.fixed || other.bottom <= box.top - above.fixed;
  });
}, [kind, clear], { timeout: 2500 });

// What the page shows is whole on the screen: below the site header, inside the window, and wide enough.
// A bot on another computer, as aamio-ollama 0.4.0 answers from there: it finds the poke, says where to ask and answers.
async function ownBot(page) {
  return page.evaluate(async () => {
    const { Aamio, Keys, hashPrefix } = await import('aamio');
    const client = new Aamio({ keys: Keys.generate() });
    const prefix = hashPrefix(client.keys.public);
    const door = await client.open({ ttl: 900, allow: ['*'] });
    const answers = { 'What does a wheel change cost?': ['240 kroner per wheel.', { source: 'faq' }] };
    const mark = (kind, more) => ({ auto: 'replied', ollama: { v: 1, kind, ...more } });
    window.received = [];
    (async () => {
      const greeted = new Set();
      for (let after = 0; ;) {
        const { posts } = await client.board.find({ tags: ['poke.' + prefix], kind: 'need' });
        for (const post of posts) {
          if (greeted.has(post.id)) continue;
          greeted.add(post.id);
          await client.send(post.w, { text: 'Hello', reply_to: door.w, post: post.id, data: mark('hello') }, { encryptTo: post.key });
        }
        const page = await client.read(door, { after, wait: 1 });
        for (const { seq, sha256, from, json } of page.messages) {
          after = seq;
          window.received.push(json.text);
          const [text, more] = answers[json.text] ?? ['960 kroner.', { source: 'model', model: 'gemma4:e4b' }];
          await client.send(json.reply_to, { text, re: sha256, data: mark('answer', { id: json.data.ollama.id, ...more }) }, { encryptTo: from });
        }
      }
    })().catch((error) => { window.botStopped = String(error); });
    return `https://poke.aamio.at/${prefix}#key=${client.keys.public}`;
  });
}

async function inView(page, selectors) {
  const rects = () => page.evaluate((ids) => ids.map((id) => {
    const box = document.querySelector(id)?.getBoundingClientRect();
    return box && { id, top: Math.round(box.top), bottom: Math.round(box.bottom), left: Math.round(box.left), right: Math.round(box.right) };
  }), selectors);
  await page.waitForFunction((ids) => ids.every((id) => {
    const box = document.querySelector(id)?.getBoundingClientRect();
    const top = document.querySelector('.site-header').getBoundingClientRect().bottom;
    return box && box.height > 0 && box.top >= top - 1 && box.bottom <= innerHeight + 1 && box.left >= 0 && box.right <= innerWidth + 1;
  }), selectors, { timeout: 2500 }).catch(async () => {
    throw new Error(`${selectors.join(', ')} not on the screen: ${JSON.stringify(await rects())}, window ${JSON.stringify(await page.evaluate(() => [innerWidth, innerHeight]))}`);
  });
}

// The QR code on the screen, read back from its pixels as a phone's camera reads it.
const qrText = (page, selector, side) => page.evaluate(async ([id, pixels]) => {
  await import('/assets/aamio/qrcode-jsqr-1.4.0/jsQR.js');
  let canvas = document.querySelector(id);
  if (canvas instanceof HTMLImageElement) {
    const image = canvas;
    await image.decode();
    canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    canvas.getContext('2d').drawImage(image, 0, 0);
  }
  if (pixels) {
    const small = document.createElement('canvas');
    small.width = small.height = pixels;
    const ctx = small.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(canvas, 0, 0, pixels, pixels);
    canvas = small;
  }
  const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  return window.jsQR(data.data, data.width, data.height)?.data;
}, [selector, side]);

// A camera that films one QR code with the given text, drawn by the page's own encoder.
const filming = (page, text) => page.evaluate(async (value) => {
  const { encode } = await import('/assets/aamio/qrcode-qrcast-0.5.0/symbol.js');
  const rows = encode(value).rows();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = rows.length * 6;
  const ctx = canvas.getContext('2d');
  navigator.mediaDevices.getUserMedia = async () => {
    const stream = canvas.captureStream(5);
    window.track = stream.getVideoTracks()[0];
    const timer = setInterval(() => {
      if (!stream.active) return clearInterval(timer);
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = 'black';
      rows.forEach((row, y) => row.forEach((dark, x) => { if (dark) ctx.fillRect(x * 6, y * 6, 6, 6); }));
    }, 75);
    return stream;
  };
}, text);

// A phone's camera with one QR code on a small screen in front of it. As real ones it gives a small picture unless it is
// asked for more, and it can turn its light only when `stops` says how far. `over` is how many stops too bright the screen
// is until someone turns the light down. The test can change window.scene while the camera runs. A ramp in place of the
// code tells by its colour which part of the picture stands where.
const phoneCamera = (page, scene) => page.evaluate(async (first) => {
  const { encode } = await import('/assets/aamio/qrcode-qrcast-0.5.0/symbol.js');
  window.scene = { square: 3, at: [0, 0], over: 0, stops: 0, ...first };
  window.asked = [];
  window.turned = [];
  window.looks = [];
  const drawImage = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function (source, ...rest) {
    if (source instanceof HTMLVideoElement) window.looks.push(rest);
    return drawImage.call(this, source, ...rest);
  };
  const sheet = (width, height) => Object.assign(document.createElement('canvas'), { width, height });
  navigator.mediaDevices.getUserMedia = async (wanted) => {
    window.asked.push(wanted);
    const full = first.tall ? [1080, 1920] : [1920, 1080];
    const enough = wanted.video.width?.ideal >= 1920 && wanted.video.height?.ideal >= 1080;
    const room = sheet(...full);
    const canvas = sheet(...full.map((side) => (enough ? side : side / 3)));
    const ctx = room.getContext('2d');
    const out = canvas.getContext('2d');
    let light = 0;
    let drawn = '';
    let code = null;
    const stream = canvas.captureStream(10);
    const track = window.track = stream.getVideoTracks()[0];
    track.getSettings = () => ({ exposureCompensation: light });
    track.getCapabilities = () => (window.scene.stops ? { exposureCompensation: { min: -window.scene.stops, max: window.scene.stops, step: 0.1 } } : {});
    track.applyConstraints = async ({ advanced: [{ exposureCompensation }] }) => {
      window.turned.push(exposureCompensation);
      if (window.scene.slow) await new Promise((done) => setTimeout(done, window.scene.slow));
      light = exposureCompensation;
    };
    const stop = track.stop.bind(track);
    track.stop = () => { if (track.readyState === 'live') window.left = light; stop(); };
    const timer = setInterval(() => {
      if (!stream.active) return clearInterval(timer);
      const { text, ramp, square, at, over } = window.scene;
      const tone = (value) => { const lit = Math.min(255, Math.round(value * 2 ** (over + light))); return `rgb(${lit},${lit},${lit})`; };
      const now = JSON.stringify([window.scene, light]);
      if (ramp && now !== drawn) {
        const image = ctx.createImageData(room.width, room.height);
        for (let y = 0, i = 0; y < room.height; y++) for (let x = 0; x < room.width; x++, i += 4) image.data.set([x * 255 / room.width, y * 255 / room.height, 90, 255], i);
        ctx.putImageData(image, 0, 0);
      } else if (!ramp && now !== drawn) {
        ctx.fillStyle = tone(30);
        ctx.fillRect(0, 0, room.width, room.height);
        if (text) {
          const rows = encode(text).rows();
          code = sheet(rows.length * 8, rows.length * 8);
          const pen = code.getContext('2d');
          rows.forEach((row, y) => row.forEach((dark, x) => { pen.fillStyle = tone(dark ? 20 : 200); pen.fillRect(x * 8, y * 8, 8, 8); }));
          const side = rows.length * square;
          ctx.imageSmoothingQuality = 'high';
          drawImage.call(ctx, code, room.width / 2 + at[0] - side / 2, room.height / 2 + at[1] - side / 2, side, side);
        }
      }
      drawn = now;
      out.imageSmoothingQuality = 'high';
      drawImage.call(out, room, 0, 0, canvas.width, canvas.height);
    }, 100);
    return stream;
  };
}, scene);
const cameraIsOff = (page) => page.waitForFunction(() => window.track.readyState === 'ended', null, { timeout: 1500 });

// One shows the contact card, and the link is what the other device's camera app would open.
async function cardShown(browser, aamio, screen, source = 'service') {
  const a = await device(browser, aamio, screen, '');
  assert.equal(await a.evaluate(() => location.hash), '#start');
  assert.ok(await a.isHidden('#try-tabs') && await a.isHidden('#another-device'), 'the start stands alone');
  await inView(a, ['#try-switch', '#start-show', '#start-scan']);
  assert.deepEqual(aamio.log, [], 'a visit opens nothing');
  await a.click('#start-show');
  await a.waitForSelector('#start-card:visible');
  const link = await a.textContent('#start-url');
  assert.match(link, /^https:\/\/aisense\.no\/try-aamio#cz01=[A-Za-z0-9_-]{166}$/);
  assert.ok(await qrText(a, '#start-qr') === link, 'the QR code holds exactly the link');
  assert.equal(await a.getAttribute('#start-qr', 'data-source'), source, 'the card comes from the ' + source);
  assert.ok(aamio.qr.payloads.includes(link), 'the service is asked for exactly this link');
  await inView(a, ['#start-qr', '#start-key']);
  assert.deepEqual(aamio.log, ['open']);
  return { a, link, key: await a.textContent('#start-key') };
}

async function expireInbox(a, aamio) {
  assert.ok(aamio.inboxes.delete(await a.textContent('#recv-w')), 'the open inbox is removed');
  await a.waitForFunction(() => document.getElementById('recv-left').textContent === 'expired' &&
    document.getElementById('talk').dataset.state === 'still');
}

async function checkExpiredCard(a) {
  assert.equal(await a.getAttribute('#talk', 'data-state'), 'still', 'a late picture cannot restart listening');
  assert.ok(await a.isHidden('#start-card') && await a.isHidden('#start-copy'), 'the dead card cannot be shared');
  assert.ok(!await a.textContent('#start-url') && !await a.textContent('#start-left'), 'no stale link or countdown');
  assert.ok(await a.isVisible('#start-show') || await a.isVisible('#start-back'), 'there is a way to start again');
}

async function attach(page, file, action = 'Choose file') {
  await page.click('#talk-attach');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByText(action, { exact: true }).first().click()]);
  await chooser.setFiles(file);
  await page.waitForSelector('#talk-file-draft:visible');
}

// A workflow that asks the holder of a contact card for a yes or a no, as the aamio node for n8n does it, with the page's
// own client: the answer has an inbox of its own, open to the one who is asked. It counts when that key signed it, it came
// sealed and it says this question's code and then yes or no. The first such answer decides, and the inbox is closed.
async function workflow(browser, aamio, link) {
  const page = await device(browser, aamio, 'computer', '');
  await page.evaluate(async (fragment) => {
    const { Aamio, Keys, hashPrefix, verify } = await import('aamio');
    const { readContactFragment } = await import('/assets/try-aamio-earshot.js');
    const client = new Aamio({ keys: new Keys(crypto.getRandomValues(new Uint8Array(32))) });
    const { key, address } = readContactFragment(fragment, verify, client.keys.public);
    const asked = new Map();
    window.ask = async (words, sealed) => {
      const inbox = await client.open({ ttl: 180, allow: [key] });
      const code = inbox.w.slice(0, 6).toUpperCase();
      const until = Math.floor(Date.now() / 1000) + 120;
      asked.set(inbox.w, { inbox, code });
      await client.send(address, { text: `${words}\n\nReply ${code} YES or ${code} NO within 120 seconds.`,
        reply_to: inbox.w, reply_to_expires_at: until, from: hashPrefix(client.keys.public) }, { encryptTo: sealed ? key : null });
      return { w: inbox.w, code };
    };
    // An agent that writes on its own: with an inbox it has opened, or at an address where it only waits.
    window.tell = async (text, at, more) => {
      const inbox = at ? { w: at } : await client.open({ ttl: 600 });
      asked.set(inbox.w, { inbox });
      await client.send(address, { text, reply_to: inbox.w, from: hashPrefix(client.keys.public), ...more }, { encryptTo: key });
      return inbox.w;
    };
    // All that has come to one of its inboxes, opened.
    window.bodies = async (w) => (await client.read(asked.get(w).inbox, { wait: 1 })).messages.map(({ json }) => json);
    window.answers = async (w) => {
      const { inbox, code } = asked.get(w);
      const { messages } = await client.read(inbox, { wait: 1 });
      const valid = messages.filter(({ from, verified, encrypted, json }) => from === key && verified && encrypted &&
        json.text.trim().toUpperCase().startsWith(code + ' ')).map(({ json }) => json.text.trim().slice(code.length + 1)).filter((value) => /^(yes|no)$/i.test(value));
      return [valid[0] ?? null, messages.length];
    };
    // With its answer, or when it no longer waits, the workflow closes the inbox.
    window.finish = (w) => client.close(asked.get(w).inbox);
  }, new URL(link).hash);
  return { page, ask: (words, sealed = true) => page.evaluate(([text, on]) => window.ask(text, on), [words, sealed]),
    tell: (text, w, more) => page.evaluate(([words, at, other]) => window.tell(words, at, other), [text, w, more]),
    bodies: (w) => page.evaluate((at) => window.bodies(at), w),
    answers: (w) => page.evaluate((at) => window.answers(at), w), finish: (w) => page.evaluate((at) => window.finish(at), w) };
}
const answerButtons = (page) => page.locator('#talk-log .try-question button:visible');
// The newest line has its buttons inside the box and on the screen. A line taller than the box shows its end.
const buttonsShow = (page, box = '#talk-log') => page.waitForFunction((id) => {
  const log = document.querySelector(id);
  const row = log.querySelector(':scope > :last-child .try-question')?.getBoundingClientRect();
  const frame = log.getBoundingClientRect();
  return row?.height > 0 && row.top >= Math.max(frame.top, document.querySelector('.site-header').getBoundingClientRect().bottom) && row.bottom <= Math.min(frame.bottom, innerHeight);
}, box);
const questionSays = (page, words) => page.waitForFunction((text) => [...document.querySelectorAll('#talk-log .try-file-status')].pop()?.innerText.startsWith(text), words);
// The buttons take no press in their first half second and a little more: it was meant for what stood there before.
const readQuestion = () => pause(700);

// What is kept on the device. The sixth digit sends the code by itself.
const CODE = '482915';
async function typeCode(page, code = CODE, at = '#lock-code') {
  await page.focus(at);
  await page.keyboard.type(code);
}
async function keepHere(page, code = CODE) {
  await page.click('#keep-open');
  await typeCode(page, code, '#keep-code');
  await page.waitForSelector('#keep-title:text-is("Type the six digits once more")');
  await typeCode(page, code, '#keep-code');
  await page.waitForSelector('#keep-lock:visible');
}
const NOTHING = { names: [], mark: null };
async function anew(page) {
  await page.reload();
  await page.waitForSelector('#try-lock:visible');
  await page.waitForFunction(() => document.getElementById('try-status').hidden);
}
// The next visit, days after this one.
async function later(page, days) {
  page.aamio.rules.days = days;
  await page.evaluate((ms) => localStorage.setItem('test-later', ms), days * 86400e3);
  await page.reload();
  await page.waitForFunction(() => window.__tryAamioLoaded && document.getElementById('try-status').hidden);
}
async function twoMet(browser, screen) {
  const aamio = world();
  const { a, link } = await cardShown(browser, aamio, 'computer');
  const b = await device(browser, aamio, screen, new URL(link).hash);
  await b.click('#start-write');
  await says(b, 'First');
  await reads(a, 'First');
  await says(a, 'Hello');
  await reads(b, 'Hello');
  return { aamio, a, b, link };
}
const shownPeople = (page) => page.evaluate(() => [...document.querySelectorAll('#talk-name, #talk-with, #talk-keys code')].map((item) => item.textContent));
// The two records the browser holds, and what can be read in them without the code.
const stored = (page) => page.evaluate(async () => {
  const names = (await indexedDB.databases()).map(({ name }) => name);
  if (!names.length) return { names, mark: localStorage.getItem('try-aamio-kept') };
  const base = await new Promise((done) => { indexedDB.open('try-aamio').onsuccess = (event) => done(event.target.result); });
  const record = await new Promise((done) => { base.transaction('kept').objectStore('kept').get('profile').onsuccess = (event) => done(event.target.result); });
  base.close();
  if (!record) return { names, mark: localStorage.getItem('try-aamio-kept'), empty: true };
  return { names, mark: localStorage.getItem('try-aamio-kept'), fields: Object.keys(record).sort(), tries: record.tries,
    words: new TextDecoder('latin1').decode(record.body), size: record.body.byteLength };
});
const shownWords = (page) => page.locator('#talk-log > :not([hidden]) .try-talk-words').allInnerTexts();

// The page's words in other languages. A list as the page gets it, as an object.
const wordsIn = async (name) => (await import('data:text/javascript;base64,' + fs.readFileSync(path.join(web, `assets/try-aamio-words-${name}.js`)).toString('base64'))).default;
async function speaks(page, name) {
  await page.selectOption('#try-language', name);
  await page.waitForFunction((lang) => document.getElementById('start').lang === lang, name);
}
// What can be seen of the page's own words that has not come by the list, when the list puts each text in brackets with the
// name of the language, as ⟦nb:...⟧. In English nothing has brackets, and neither has a tool of Custom's, ever.
const outsideList = (page) => page.evaluate(() => {
  const found = [];
  const language = document.getElementById('try-language').value;
  const older = new RegExp(language === 'en' ? '⟦' : `⟦(?!${language}:)`);
  // What contacts and services wrote, names, addresses, keys and code. The names of the two modes, the languages and aamio.
  const others = 'code, option, #practice-got, [translate=no], [alt=aamio], .try-talk-words, .try-person, .try-notice-words';
  const names = /\S+\.png|\bpow \d+|\b[a-z2-7]{20}\b/g;
  const seen = (element) => element.checkVisibility({ visibilityProperty: true });
  const where = (element) => element.id || element.closest('[id]').id + ' ' + element.className;
  for (const root of document.querySelectorAll('[data-words]')) {
    if (root.parentElement?.closest('[data-words]')) continue;
    let depth = 0;
    const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const { data, parentElement } = texts.currentNode;
      let bare = '';
      for (const sign of data) {
        if (sign === '⟦') depth++;
        else if (sign === '⟧') depth--;
        else if (!depth) bare += sign;
      }
      if (older.test(data) && seen(parentElement)) found.push(`${where(parentElement)}: ${data.trim()}`);
      if (language !== 'en' && /\p{L}{2}/u.test(bare.replace(names, '')) && seen(parentElement) && !parentElement.closest(others)) found.push(`${where(parentElement)}: ${bare.trim()}`);
    }
    for (const element of [root, ...root.querySelectorAll('*')]) {
      for (const name of ['aria-label', 'title', 'placeholder', 'alt']) {
        const words = element.getAttribute(name);
        if (words && older.test(words)) found.push(`${where(element)} ${name}: ${words}`);
        if (language !== 'en' && words && /\p{L}{2}/u.test(words) && !words.includes('⟦') && seen(element) && !element.closest(others)) found.push(`${where(element)} ${name}: ${words}`);
      }
    }
  }
  const all = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (all.nextNode()) {
    const { data, parentElement } = all.currentNode;
    if (data.includes('⟦') && !parentElement.closest('[data-words], script')) found.push(`in Custom, ${where(parentElement)}: ${data.trim()}`);
  }
  return [...new Set(found)];
});
// A world where the list puts every text in brackets, and what has been found outside it in all the states looked at.
async function inBrackets() {
  const aamio = world();
  const found = new Set();
  aamio.rules.locale = 'nb-NO';
  const sources = Object.keys(await wordsIn('nb'));
  aamio.rules.list = (name) => 'export default ' + JSON.stringify(Object.fromEntries(sources.map((source) => [source, `⟦${name}:${source}⟧`])));
  const looked = async (state, ...pages) => {
    for (const page of pages) for (const words of await outsideList(page)) found.add(`${state}, ${words}`);
  };
  // Another language, and another, English and the first one again. Clocks have changed by the next second.
  const turned = async (state, ...pages) => {
    for (const name of ['he', 'de', 'en', 'nb']) {
      for (const page of pages) await speaks(page, name);
      await pause(1100);
      await looked(`${state} in ${name}`, ...pages);
    }
  };
  return { aamio, found, looked, turned };
}
// What is wider than its place: the page, something that reaches past the window, or a button its words do not fit in.
const cramped = (page) => page.evaluate(() => {
  const found = document.documentElement.scrollWidth > innerWidth ? [`the page is ${document.documentElement.scrollWidth} wide`] : [];
  for (const element of document.querySelectorAll('[data-words], [data-words] *')) {
    const box = element.getBoundingClientRect();
    if (!box.width || element.closest('.visually-hidden, svg, option')) continue;
    const name = element.id || element.className || element.tagName;
    if (box.left < -1 || box.right > innerWidth + 1) found.push(`${name} from ${Math.round(box.left)} to ${Math.round(box.right)}`);
    if (element.tagName === 'BUTTON' && element.scrollWidth > element.offsetWidth + 1) found.push(`${name} is ${element.offsetWidth} wide and its words ${element.scrollWidth}`);
  }
  return [...new Set(found)];
});

const myLabel = page => page.textContent('#talk-name .try-person');
// Two people, each in their own language: what the page uses of the browser, played here, and what a visitor does.
const fishStand = ({ translator, voices, without = [], takes = 0 }) => {
  window.lest = [];
  window.made = [];
  if (!translator) delete window.Translator;
  else {
    let fresh = false;
    addEventListener('click', () => { fresh = true; }, true);
    const knows = (pair) => !without.some((one) => Object.values(pair).includes(one));
    window.Translator = { availability: async (pair) => knows(pair) ? 'downloadable' : 'unavailable', async create({ sourceLanguage, targetLanguage }) {
      if (!knows({ sourceLanguage, targetLanguage })) throw new DOMException('', 'NotSupportedError');
      if (!fresh) throw new DOMException('', 'NotAllowedError');
      fresh = false;
      made.push(sourceLanguage + '>' + targetLanguage);
      return { translate: (words) => new Promise((done) => setTimeout(done, takes, `<${targetLanguage}> ${words}`)) };
    } };
  }
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  Object.assign(speechSynthesis, { getVoices: () => voices, cancel() {}, resume() {},
    speak(one) { lest.push(one.lang + ': ' + one.text); setTimeout(() => one.onstart?.(), 5); setTimeout(() => one.onend?.(), 40); } });
};
const mic = '#talk .speech-tool';
const ear = '#talk .talk-ear';
const list = '#talk .tongues:not([hidden])';
const pick = (page, id) => page.click(`${list} [data-tongue=${id}]`);
const cutNames = (page) => page.locator(list + ' .tongues-list span').evaluateAll((names) => names.filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.textContent));
const talk = async (page, words, id) => {
  await page.click(mic);
  if (id) await pick(page, id);
  await page.waitForSelector('#talk .speech[data-state=listens]', { state: 'attached' });
  await page.evaluate((text) => hears(text), words);
  await page.click('#talk-send');
};

const scenarios = {
  // Auto speaks the visitor's language. Every text of the page's own comes by the list, so with each of them in brackets
  // nothing may stand without. The tools in Custom are in English, with no bracket anywhere.
  async words(browser) {
    const { aamio, found, looked, turned } = await inBrackets();
    const { a, link } = await cardShown(browser, aamio, 'computer');
    await looked('the contact card', a);
    await a.click('#start-play');
    await a.locator('#start-bands button').first().click();
    await a.waitForFunction(() => document.getElementById('start-out').textContent.includes('has played'));
    await looked('the card as sound', a);
    const b = await device(browser, aamio, 'phone', '');
    await b.click('#start-solo summary');
    await looked('the start', b);
    for (const answer of [0, 1]) {
      await b.click('#start-answer');
      await b.locator('#practice .try-question button:visible').first().waitFor();
      await looked('the practice', b);
      await pause(700);
      await b.locator('#practice .try-question button:visible').nth(answer).click();
      await b.waitForSelector('#practice-result:visible');
      await looked('the practice, answered', b);
      await b.click('#start-back');
    }
    await b.click('#start-sound');
    await looked('listening', b);
    await b.click('#start-listen');
    await b.waitForSelector('#start-listen-stop:visible');
    await looked('listening to the microphone', b);
    await b.click('#start-back');
    await b.click('#start-scan');
    await b.waitForFunction(() => /Keep the card|Allow camera access/.test(document.getElementById('start-out').textContent));
    await looked('the camera', b);
    await b.evaluate((hash) => { location.hash = hash; }, new URL(link).hash.slice(0, 60));
    await b.waitForFunction(() => document.getElementById('start-out').textContent.includes('does not hold'));
    await looked('half a link', b);
    await b.evaluate((hash) => { location.hash = hash; }, new URL(link).hash);
    await b.waitForSelector('#start-write:visible');
    await looked('the key to compare', b);
    await b.click('#start-write');
    await looked('the first message', b);
    await says(b, 'Hello');
    await reads(a, 'Hello');
    await says(a, 'Hello to you');
    await reads(b, 'Hello to you');
    await looked('messages', a, b);
    // A question to the other one, and the answer.
    await a.click('#talk-decision');
    await looked('a question to write', a);
    await a.click('#decision-send');
    await a.waitForSelector('#decision-error:not(:empty)');
    await looked('no question written', a);
    await a.fill('#decision-words', 'Shall we go?');
    await a.click('#decision-send');
    await answerButtons(b).first().waitFor();
    await looked('a question', a, b);
    await readQuestion();
    await answerButtons(b).first().click();
    await a.waitForFunction(() => document.getElementById('talk-log').textContent.includes('Signature verified'));
    await looked('an answer', a, b);
    // A file, taken and refused, and a reaction to it.
    for (const [name, choice, end] of [['first.png', '.try-file-accept', 'received and checked'], ['second.png', '.try-file-decline', 'Declined.']]) {
      await b.click('#talk-attach');
      await looked('ways to choose a file', b);
      await b.keyboard.press('Escape');
      await b.setInputFiles('#talk-file', { name, mimeType: 'image/png', buffer: Buffer.from(pixel, 'base64') });
      await b.waitForSelector('#talk-file-draft:visible');
      await looked('a file to send', b);
      await b.click('#talk-send');
      await a.waitForSelector(choice);
      await looked('a file is offered', a, b);
      await a.click(choice);
      await b.locator('.is-mine').filter({ hasText: name }).getByText(end).waitFor();
      await looked('the file is ' + end, a, b);
    }
    await a.locator('.is-theirs .try-react').first().click();
    await looked('the reactions', a);
    await a.locator('#talk-emojis button', { hasText: '❤️' }).click();
    await b.waitForSelector('.is-mine .try-reactions .is-other');
    await looked('a reaction', a, b);
    // Another language while a third file waits to be sent.
    await b.setInputFiles('#talk-file', { name: 'third.png', mimeType: 'image/png', buffer: Buffer.from(pixel, 'base64') });
    await b.waitForSelector('#talk-file-draft:visible');
    await turned('messages, a question and files', a, b);
    await b.locator('#talk-file-draft button').click();
    // Kept on the device, with a code that is too easy, two that differ, a wrong one and the right one.
    await b.click('#keep-open');
    for (const code of ['123456', CODE, '735926']) {
      await typeCode(b, code, '#keep-code');
      await looked('a code of six digits', b);
    }
    await typeCode(b, CODE, '#keep-code');
    await pause(200);
    await typeCode(b, CODE, '#keep-code');
    await b.waitForSelector('#keep-lock:visible');
    await looked('kept', b);
    await b.click('#keep-lock');
    await b.waitForSelector('#try-lock:visible');
    await typeCode(b, '735926');
    await b.waitForFunction(() => document.getElementById('lock-out').textContent.includes('Wrong code'));
    await looked('a wrong code', b);
    await typeCode(b);
    await b.waitForSelector('#keep-lock:visible');
    await looked('opened again', b);
    assert.deepEqual([...found], [], 'in Auto every text comes by the list, and in Custom none does');
    return [a, b];
  },

  // The same beside the tools of Custom, with several who write, and when an inbox has closed.
  async wordsBesideTools(browser) {
    const { aamio, found, looked, turned } = await inBrackets();
    const a = await device(browser, aamio, 'computer', '#another-device');
    await a.click('#recv-open');
    await a.waitForSelector('#recv-w:visible');
    await looked('an open inbox', a);
    const b = await device(browser, aamio, 'phone', '#another-device&to=' + await a.textContent('#recv-w'));
    await b.fill('#send-text', 'From the phone');
    await b.click('#send-go');
    await reads(a, 'From the phone');
    await says(a, 'From the computer');
    await reads(b, 'From the computer');
    await looked('messages beside the tools', a, b);
    aamio.put(await a.textContent('#recv-w'), JSON.stringify({ text: 'I am someone else', reply_to: 'b'.repeat(20) }));
    await a.waitForFunction(() => document.getElementById('talk-log').textContent.includes('someone else'));
    await looked('someone else', a);
    for (const view of ['earshot', 'files', 'ask-a-model', 'live-desk', 'inside']) {
      await a.click('#tab-' + view);
      await looked(view, a);
    }
    await says(b, 'Where are you?');
    await notice(a).waitFor({ state: 'visible' });
    await looked('a notice', a);
    await a.click('#tab-live-desk');
    await a.click('#desk-open');
    await a.waitForSelector('#desk-stop:visible');
    await looked('an open desk', a);
    await a.click('#desk-stop');
    await a.click('#tab-another-device');
    await a.waitForFunction(() => document.getElementById('talk-log').textContent.includes('Where are you?'));
    aamio.inboxes.delete(await a.textContent('#recv-w'));
    await a.waitForFunction(() => document.getElementById('talk').dataset.state === 'still');
    await b.fill('#talk-text', 'Too late');
    await b.click('#talk-send');
    await b.waitForSelector('#talk-out.is-bad');
    await looked('a closed inbox', a, b);
    await turned('a closed inbox', a, b);
    // Auto with two contacts, one of them out of sight.
    const { a: shows, link } = await cardShown(browser, { ...aamio, log: aamio.log.splice(0) && aamio.log }, 'phone');
    const [c, d] = await Promise.all([0, 1].map(() => device(browser, aamio, 'phone', new URL(link).hash)));
    for (const page of [c, d]) await page.click('#start-write');
    await says(c, 'First');
    await reads(shows, 'First');
    await says(d, 'Second');
    await shows.waitForFunction(() => document.querySelectorAll('#talk-recipients button').length === 2);
    await looked('two contacts', shows);
    await shows.locator('#talk-recipients button[aria-pressed=false]').click();
    await reads(shows, 'Second');
    await looked('the other contact', shows);
    assert.deepEqual([...found], [], 'in Auto every text comes by the list, and in Custom none does');
    return [a, b, shows, c, d];
  },

  // The page opens in the browser's language, and the menu changes the words where they stand. The contacts, the messages,
  // a draft and the open inbox stay as they are, and what goes to the other side is the same in every language.
  async languages(browser) {
    const aamio = world();
    aamio.rules.locale = 'nb-NO';
    const lists = { nb: await wordsIn('nb'), he: await wordsIn('he'), en: {} };
    const { a, link } = await cardShown(browser, aamio, 'computer');
    aamio.rules.locale = 'en-US';
    const b = await device(browser, aamio, 'phone', new URL(link).hash);
    assert.deepEqual(aamio.lists, ['nb'], 'only the list that is needed, and none for English');
    assert.equal(await a.inputValue('#try-language'), 'nb');
    assert.equal(await b.inputValue('#try-language'), 'en');
    await b.click('#start-write');
    await says(b, 'Good morning');
    await reads(a, 'Good morning');
    await says(a, 'God morgen');
    await reads(b, 'God morgen');
    await a.fill('#talk-text', 'Et utkast');
    const { page: flow, ask, answers } = await workflow(browser, aamio, link);
    const { w } = await ask('Shall we go?');
    await a.locator('#talk-recipients button[aria-pressed=false]').click();
    await answerButtons(a).first().waitFor();
    const kept = () => a.evaluate(() => [...document.querySelectorAll('.try-talk-words, .try-person, #talk-keys code, #recv-w')].map((item) => item.textContent).sort());
    const before = await kept();
    const log = aamio.log.length;
    for (const name of ['he', 'en', 'nb', 'he']) {
      await speaks(a, name);
      const say = (source) => lists[name][source] ?? source;
      assert.deepEqual(await kept(), before, name + ': names, keys and messages stay');
      assert.equal(await a.innerText('#talk-send'), say('Send'));
      assert.equal(await a.getAttribute('#talk-text', 'placeholder'), say('Write a message'));
      assert.deepEqual(await answerButtons(a).allInnerTexts(), [say('Yes'), say('No')]);
      assert.equal(await a.innerText('#mode-auto') + await a.innerText('#mode-custom'), 'AutoCustom');
      const [clip, send] = await Promise.all(['#talk-attach', '#talk-send'].map((id) => a.locator(id).boundingBox()));
      assert.equal(clip.x > send.x, name === 'he', name + ': the way it is read');
      assert.equal(await a.evaluate(() => document.documentElement.scrollWidth), 1280);
    }
    assert.equal(aamio.log.length, log, 'another language opens and sends nothing');
    await readQuestion();
    await answerButtons(a).first().click();
    await a.waitForFunction((words) => document.getElementById('talk-log').textContent.includes(words), lists.he['You answered {choice}.'].split('{')[0]);
    assert.deepEqual(await answers(w), ['YES', 1], 'the answer is the one the workflow waits for');
    await a.locator('#talk-recipients button[aria-pressed=false]').click();
    assert.equal(await a.inputValue('#talk-text'), 'Et utkast', 'the draft is still there');
    // The choice is for the next visit too, until it is the browser's own language again.
    const chosen = () => a.evaluate(() => localStorage.getItem('try-aamio-language'));
    assert.equal(await chosen(), 'he');
    await a.reload();
    await a.waitForFunction(() => window.__tryAamioLoaded && document.getElementById('try-status').hidden);
    assert.equal(await a.innerText('#start-title'), lists.he['Connect devices']);
    await speaks(a, 'nb');
    assert.equal(await chosen(), null);
    // The first of the visitor's languages that there is a list for. English without one, and when the list does not come.
    const opened = async (languages) => {
      const context = await browser.newContext({ serviceWorkers: 'block' });
      await context.addInitScript((names) => Object.defineProperty(navigator, 'languages', { get: () => names }), languages);
      const page = await tab(context, aamio, '');
      const title = await page.innerText('#start-title');
      const name = await page.inputValue('#try-language');
      await context.close();
      return [name, title];
    };
    assert.deepEqual(await opened(['fr-FR', 'pt-PT', 'en']), ['pt', (await wordsIn('pt'))['Connect devices']]);
    assert.deepEqual(await opened(['fr-FR', 'nl']), ['en', 'Connect devices']);
    assert.deepEqual(await opened(['en-GB', 'nb']), ['en', 'Connect devices']);
    // Other names for the same languages. The Chinese list has simplified characters, so who reads the others gets English.
    assert.deepEqual(await opened(['nn-NO']), ['nb', lists.nb['Connect devices']]);
    assert.deepEqual(await opened(['zh-CN']), ['zh', (await wordsIn('zh'))['Connect devices']]);
    assert.deepEqual(await opened(['zh-Hant-TW', 'zh-HK']), ['en', 'Connect devices']);
    // The last choice counts, also when the list of the one before it takes longer. A list that never comes changes nothing.
    aamio.rules.list = async (name) => {
      if (name === 'ja') await pause(700);
      return name === 'hi' ? null : 'export default ' + JSON.stringify(await wordsIn(name));
    };
    await b.selectOption('#try-language', 'ja');
    await speaks(b, 'es');
    await b.selectOption('#try-language', 'hi');
    await pause(900);
    assert.equal(await b.inputValue('#try-language'), 'es');
    assert.equal(await b.innerText('#talk-send'), (await wordsIn('es')).Send);
    assert.equal(await b.evaluate(() => localStorage.getItem('try-aamio-language')), 'es');
    aamio.rules.list = () => null;
    assert.deepEqual(await opened(['de-DE']), ['en', 'Connect devices']);
    return [a, b, flow];
  },

  // Every language has room on the narrowest phone. One page goes through the steps, and in each of them through all of them.
  async narrowLanguages(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'computer');
    const b = await device(browser, aamio, 'small', '');
    const names = await b.locator('#try-language option').evaluateAll((all) => all.map(({ value }) => value));
    const found = [];
    const fits = async (step) => {
      for (const name of names) {
        await speaks(b, name);
        for (const what of await cramped(b)) found.push(`${step} in ${name}: ${what}`);
      }
    };
    await b.click('#start-solo summary');
    await fits('the start');
    await b.click('#start-answer');
    await b.locator('#practice .try-question button:visible').first().waitFor();
    await fits('the practice');
    await pause(700);
    await b.locator('#practice .try-question button:visible').first().click();
    await fits('the practice, answered');
    await b.click('#start-back');
    await b.click('#start-sound');
    await fits('listening');
    await b.click('#start-back');
    await b.click('#start-show');
    await b.waitForSelector('#start-card:visible');
    await b.click('#start-play');
    await fits('the contact card');
    await b.evaluate((hash) => { location.hash = hash; }, new URL(link).hash);
    await b.waitForSelector('#start-write:visible');
    await fits('the key to compare');
    await b.click('#start-write');
    await says(b, 'Hello');
    await reads(a, 'Hello');
    await says(a, 'Hello to you');
    await reads(b, 'Hello to you');
    await b.setInputFiles('#talk-file', { name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from(pixel, 'base64') });
    await b.waitForSelector('#talk-file-draft:visible');
    await b.click('#keep-open');
    await fits('messages, a file and the code to choose');
    await b.click('#keep-cancel');
    await b.click('#talk-decision');
    await fits('a question');
    await b.click('#decision-cancel');
    await speaks(b, 'en');
    await keepHere(b);
    await anew(b);
    await fits('locked');
    assert.deepEqual(found, []);
    return [a, b];
  },

  async decisionKeyboard(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'computer');
    const b = await device(browser, aamio, 'small', new URL(link).hash);
    await b.click('#start-write');
    await b.click('#talk-decision');
    const before = [...aamio.log];
    const name = '#decision-words';
    await b.fill(name, 'Still open?');
    await b.press(name, 'Shift+Enter');
    assert.equal(await b.inputValue(name), 'Still open?');
    assert.equal(await b.getAttribute(name, 'enterkeyhint'), 'send', 'the key on a phone says what it does');
    const words = 'x'.repeat(499) + '?';
    await b.fill(name, words);
    const fits = async () => {
      const boxes = await b.evaluate(() => {
        const dlg = document.querySelector('#decision-dialog');
        const bounds = dlg.getBoundingClientRect();
        const field = document.activeElement.getBoundingClientRect();
        const footer = document.querySelector('#decision-send').getBoundingClientRect();
        const visible = ['#decision-send', '#decision-cancel'].every(id => {
          const box = document.querySelector(id).getBoundingClientRect();
          return box.top >= above.top + above.fixed - 1 && box.bottom <= above.bottom + above.fixed + 1 &&
            document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest(id);
        });
        return visible && field.top < footer.top - 18 && field.bottom >= bounds.top + 18 && dlg.scrollWidth <= dlg.clientWidth ?
          null : [bounds, field, footer, above];
      });
      assert.equal(boxes, null, 'the active field and both actions stay visible ' + JSON.stringify(boxes));
    };
    await keyboardUp(b, 285, { lifted: 72, bar: 52, name });
    await b.evaluate(() => whole.dispatchEvent(new Event('resize')));
    await fits();
    for (const [screen, taken, safari] of [['long', 205, true], ['phone', 300, false], ['side', 235, false]]) {
      await turnPhone(b, screen, taken, { name, safari, lifted: 70, busy: 1600 });
      await b.evaluate(() => whole.dispatchEvent(new Event('resize')));
      await pause(560);
      assert.equal(await b.evaluate(() => window.lost), 0, 'no background seek while typing in a modal');
      await fits();
    }
    assert.equal(await b.inputValue(name), words);
    assert.deepEqual(aamio.log, before, 'no implicit send');
    await keyboardGone(b);
    await b.click('#decision-cancel');
    assert.ok(await b.isHidden('#decision-dialog'));
    return [a, b];
  },

  // Auto asks for the words and nothing else. Enter sends them, and the time is two minutes, or what is left of the inbox.
  async decisionAuto(browser) {
    const pages = [];
    for (const [life, slow, most] of [[0, 0, 120], [75, 2300, 73]]) {
      const aamio = world();
      Object.assign(aamio.rules, { life, slow });
      const { a, link } = await cardShown(browser, aamio, 'small');
      Object.assign(aamio.rules, { life: 0, slow: 0 });
      const b = await device(browser, aamio, 'phone', new URL(link).hash);
      await b.click('#start-write');
      await says(b, 'Ready here');
      await reads(a, 'Ready here');
      await a.click('#talk-decision');
      assert.ok(await a.isHidden('#decision-seconds') && await a.isHidden('#decision-time'), 'no choice of time in Auto');
      assert.match(await a.textContent('#decision-limits'), /up to two minutes/);
      await a.fill('#decision-words', 'Hold the room\n for Friday?');
      const before = aamio.log.length;
      await a.press('#decision-words', 'Enter');
      const words = 'Hold the room for Friday?';
      await b.getByRole('group', { name: words, exact: true }).waitFor();
      await buttonsShow(b);
      assert.equal(await a.locator('#talk-log .is-mine .try-talk-words').last().textContent(), words, 'what was pasted is one line');
      assert.deepEqual(aamio.log.slice(before), ['sealed'], 'Enter sends once');
      const clock = text => text.match(/(\d):(\d\d) left/).slice(1).reduce((min, sec) => min * 60 + Number(sec), 0);
      const [asks, answers] = [await a.innerText('#talk-log .try-decision-result'), await b.innerText('#talk-log .try-question .try-left')].map(clock);
      assert.ok(asks <= most && answers < asks && answers > most - 12, `the buttons go first: ${answers} of ${asks} seconds`);
      const note = await b.evaluate(() => { const box = document.querySelector('.try-decision-privacy'); return [box.textContent, box.getClientRects().length, box.offsetHeight]; });
      assert.ok(/save your signed answer/.test(note[0]) && note[2] < 30, 'one short line says that the answer is signed: ' + note);
      await readQuestion();
      await answerButtons(b).first().click();
      await a.locator('#talk-log .try-decision-result').filter({ hasText: 'Yes · Signature verified' }).waitFor();
      const [file] = await Promise.all([a.waitForEvent('download'), a.click('#talk-log .try-decision-download')]);
      const { question } = JSON.parse(fs.readFileSync(await file.path(), 'utf8'));
      assert.ok(question.until - question.issued <= most && question.until - question.issued > most - 12, 'the time given: ' + (question.until - question.issued));
      pages.push(a, b);
    }
    return pages;
  },

  // A text-only client reads the words, even though only an updated Try tab can return the signed answer.
  async decisionLegacy(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'phone');
    const b = await device(browser, aamio, 'computer', '');
    await b.evaluate(async hash => {
      const { Aamio, Keys, hashPrefix, verify } = await import('aamio');
      const { readContactFragment } = await import('/assets/try-aamio-earshot.js');
      const client = new Aamio({ keys: Keys.generate() });
      const { key, address } = readContactFragment(hash, verify, client.keys.public);
      const inbox = await client.open({ ttl: 120 });
      window.sendText = text => client.send(address,
        { text, from: hashPrefix(client.keys.public), reply_to: inbox.w }, { encryptTo: key });
      window.readText = async () => {
        const { messages } = await client.read(inbox, { wait: 1 });
        return messages.filter(m => m.from === key && m.encrypted && m.verified).map(m => m.json.text);
      };
      await window.sendText('Plain client here');
    }, new URL(link).hash);
    await reads(a, 'Plain client here');
    await a.click('#talk-decision');
    await a.fill('#decision-words', 'Reserve the studio tomorrow?');
    await a.click('#decision-send');
    const result = a.locator('#talk-log .try-decision-result');
    await result.filter({ hasText: 'Waiting' }).waitFor();
    const texts = await b.evaluate(() => window.readText());
    assert.equal(texts.length, 1);
    assert.ok(texts[0].startsWith('Reserve the studio tomorrow?\n\n') && /your own words/.test(texts[0]), texts[0]);
    await b.evaluate(() => window.sendText('YES'));
    await reads(a, 'YES');
    assert.match(await result.innerText(), /Waiting/);
    assert.equal(await a.locator('.try-decision-download').count(), 0);
    return [a, b];
  },

  // Extra application fields are legal in ordinary Aamio messages. Only our version owns this path.
  async decisionOtherData(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'phone');
    const flow = await workflow(browser, aamio, link);
    await flow.page.evaluate(async hash => {
      const { Aamio, Keys, hashPrefix, verify } = await import('aamio');
      const { readContactFragment } = await import('/assets/try-aamio-earshot.js');
      const client = new Aamio({ keys: Keys.generate() });
      const { key, address } = readContactFragment(hash, verify, client.keys.public);
      const inbox = await client.open({ ttl: 120 });
      for (const [text, decision] of [['Ordinary approval', 'approved'], ['Other app', { format: 'reports-v1' }],
        ['Skip invalid control', { format: 'aisense-decision-v1', question: {} }], ['Final note', null]]) {
        await client.send(address, { text, decision, from: hashPrefix(client.keys.public), reply_to: inbox.w }, { encryptTo: key });
      }
    }, new URL(link).hash);
    await reads(a, 'Final note');
    assert.deepEqual(await a.locator('#talk-log .try-talk-words').allTextContents(),
      ['Ordinary approval', 'Other app', 'Final note']);
    assert.equal(await answerButtons(a).count(), 0);
    assert.equal(await a.locator('.try-decision-download').count(), 0);
    return [a, flow.page];
  },

  async decisionSkew(browser) {
    // The inbox's own created_at is independent of each browser's wall clock.
    const pages = [];
    for (const [skew, slow] of [[-20, 0], [20, 2600], [-3, 0], [3, 0]]) {
      const aamio = world();
      aamio.rules.slow = slow;
      const { a, link } = await cardShown(browser, aamio, 'computer');
      const b = await device(browser, aamio, 'phone', new URL(link).hash);
      await b.evaluate(delta => {
        const wall = Date.now;
        Date.now = () => wall() + delta * 1000;
      }, skew);
      await b.click('#start-write');
      await says(b, 'Ready here');
      await reads(a, 'Ready here');
      for (const [s, r] of [[a, b], [b, a]]) {
        await s.click('#mode-custom');
        await s.click('#talk-decision');
        await s.fill('#decision-words', 'Reserve four?');
        await s.fill('#decision-seconds', '10');
        await s.click('#decision-send');
        await buttonsShow(r);
        await readQuestion();
        await answerButtons(r).first().click();
        await s.locator('#talk-log .try-decision-result').filter({ hasText: 'Yes · Signature verified' }).waitFor();
        assert.equal(await s.locator('.try-decision-download:visible').count(), 1);
      }
      pages.push(a, b);
    }
    return pages;
  },


  // Expiry invalidates the old return address, but never sends or erases an unsent question.
  async decisionDraftExpiry(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'phone');
    const b = await device(browser, aamio, 'computer', new URL(link).hash);
    await b.click('#start-write');
    await says(b, 'Ready here');
    await reads(a, 'Ready here');
    await a.fill('#talk-text', 'Keep this note');
    const old = await a.textContent('#recv-w');
    const to = await b.textContent('#files-mine');
    const words = 'Hold the room for Friday?';
    await a.click('#mode-custom');
    await a.click('#talk-decision');
    await a.fill('#decision-words', words);
    await a.fill('#decision-seconds', '75');
    const sent = [...aamio.log];
    await expireInbox(a, aamio);
    assert.equal(await a.isVisible('#decision-dialog'), true, 'the unsent question stays open after inbox expiry');
    assert.equal(await a.inputValue('#decision-words'), words);
    assert.equal(await a.inputValue('#decision-seconds'), '75');
    assert.equal(await a.textContent('#decision-key'), to);
    assert.equal(await a.inputValue('#talk-text'), 'Keep this note');
    assert.deepEqual(aamio.log, sent, 'expiry neither sends nor opens a new inbox');
    await a.click('#decision-send');
    await buttonsShow(b);
    assert.equal(await b.locator('#talk-log .try-talk-words').last().textContent(), words);
    assert.notEqual(await a.textContent('#recv-w'), old);
    assert.deepEqual(aamio.log.slice(sent.length), ['open', 'sealed']);
    await readQuestion();
    await answerButtons(b).first().click();
    const result = a.locator('#talk-log .try-decision-result');
    await result.filter({ hasText: 'Yes · Signature verified' }).waitFor();
    assert.equal(await a.inputValue('#talk-text'), 'Keep this note');
    assert.equal(await a.locator('.try-decision-download:visible').count(), 1);
    assert.deepEqual(aamio.log.slice(sent.length), ['open', 'sealed', 'sealed']);
    return [a, b];
  },

  // An already sent question cannot carry on waiting on a replacement inbox.
  async decisionPendingExpiry(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'computer');
    const b = await device(browser, aamio, 'phone', new URL(link).hash);
    await b.click('#start-write');
    await says(b, 'Ready here');
    await reads(a, 'Ready here');
    await a.click('#talk-decision');
    await a.fill('#decision-words', 'Hold the studio?');
    await a.click('#decision-send');
    await buttonsShow(b);
    const result = a.locator('#talk-log .try-decision-result');
    await result.filter({ hasText: 'Waiting' }).waitFor();
    const before = [...aamio.log];
    await expireInbox(a, aamio);
    assert.equal(await result.innerText(), 'Inbox closed');
    assert.equal(await a.locator('.try-decision-download').count(), 0);
    assert.deepEqual(aamio.log, before, 'no automatic resubmission');
    await readQuestion();
    await answerButtons(b).first().click();
    await questionSays(b, 'This question is closed.');
    assert.equal(await a.locator('.try-decision-download').count(), 0);
    assert.deepEqual(aamio.log, before, 'a stale answer does not recreate the return inbox');
    return [a, b];
  },


  // The two pages share only the local transport. Exercise both signatures on the actual file saved by the browser.
  async decision(browser) {
    const aamio = world();
    const { a, link, key } = await cardShown(browser, aamio, 'computer');
    const b = await device(browser, aamio, 'small', new URL(link).hash);
    const other = await b.textContent('#files-mine');
    await b.click('#start-write');
    await says(b, 'Warehouse here');
    await reads(a, 'Warehouse here');
    await a.fill('#talk-text', 'A note for later');
    await b.fill('#talk-text', 'My own draft');
    await a.click('#mode-custom');
    await a.click('#talk-decision');
    assert.ok(await a.isVisible('#decision-dialog'));
    assert.equal(await a.inputValue('#decision-seconds'), '120');
    assert.equal(await a.getAttribute('#decision-words', 'maxlength'), '500');
    await a.fill('#decision-words', 'Never sent');
    await a.click('#decision-cancel');
    assert.ok(await a.isHidden('#decision-dialog'));
    assert.equal(await a.inputValue('#talk-text'), 'A note for later');
    assert.deepEqual(aamio.log, ['open', 'open', 'sealed'], 'opening and cancelling sent nothing');

    const ids = new Set();
    for (const [choice, seconds, words] of [
      ['Yes', 120, 'Reserve four tripods?'],
      ['No', 300, 'Keep <b>five</b> at Tromsø?'],
    ]) {
      const before = aamio.log.length;
      await a.click('#talk-decision');
      if (choice === 'Yes') {
        for (const [text, time] of [['  ', '120'], [words, '9'], [words, '301'], [words, '11.5']]) {
          await a.fill('#decision-words', text);
          await a.fill('#decision-seconds', time);
          if (await a.isEnabled('#decision-send')) await a.click('#decision-send');
          assert.ok(await a.isVisible('#decision-dialog'), 'invalid question or wait stays in the dialog');
          assert.equal(aamio.log.length, before);
        }
      }
      await a.fill('#decision-words', '  ' + words + '  ');
      await a.fill('#decision-seconds', String(seconds));
      await a.click('#decision-send');
      const result = a.locator('#talk-log .try-decision-result').last();
      await result.filter({ hasText: 'Waiting' }).waitFor();
      const group = b.getByRole('group', { name: words, exact: true });
      await group.waitFor();
      await buttonsShow(b);
      assert.deepEqual(await answerButtons(b).allTextContents(), ['Yes', 'No']);
      assert.equal(await b.locator('#talk-log .try-talk-words b').count(), 0, 'question is plain text');
      assert.equal(await a.inputValue('#talk-text'), 'A note for later');
      assert.deepEqual(aamio.log.slice(before), ['sealed']);
      await readQuestion();
      // Both events arrive in one turn. The first wins even if a stale button gets another click.
      await group.getByRole('button').evaluateAll((buttons, first) => {
        buttons[first].click();
        buttons[1 - first].click();
        buttons[first].click();
      }, choice === 'Yes' ? 0 : 1);
      await questionSays(b, 'You answered ' + choice + '.');
      await result.filter({ hasText: 'Signature verified' }).waitFor();
      assert.match(await result.innerText(), new RegExp('\\b' + choice + '\\b'));
      assert.equal(await answerButtons(b).count(), 0);
      assert.equal(await b.inputValue('#talk-text'), 'My own draft');
      assert.equal(await a.inputValue('#talk-text'), 'A note for later');
      const download = a.locator('#talk-log .try-decision-download:visible').last();
      const [file] = await Promise.all([a.waitForEvent('download'), download.click()]);
      assert.match(file.suggestedFilename(), /\.json$/i);
      const record = JSON.parse(fs.readFileSync(await file.path(), 'utf8'));
      assert.deepEqual(Object.keys(record).sort(), ['answer', 'format', 'question']);
      assert.equal(record.format, 'aisense-decision-v1');
      const { question: q, answer: r } = record;
      assert.deepEqual(Object.keys(q).sort(), ['from', 'id', 'issued', 'signature', 'to', 'until', 'words']);
      assert.deepEqual(Object.keys(r).sort(), ['at', 'choice', 'id', 'signature']);
      assert.ok(q.id && !ids.has(q.id), 'each question has a fresh id');
      ids.add(q.id);
      assert.equal(q.from, key);
      assert.equal(q.to, other);
      const cli = require('node:child_process').spawnSync(process.execPath, [
        path.join(__dirname, 'verify-decision.cjs'), await file.path(), '--responder', other,
      ], { encoding: 'utf8' });
      assert.equal(cli.status, 0, cli.stderr);
      assert.ok(cli.stdout.includes('Both signatures verified. Answer ' + choice.toUpperCase()));
      assert.equal(q.words, words);
      assert.equal(q.until - q.issued, seconds);
      assert.equal(r.id, q.id);
      assert.equal(r.choice, choice.toUpperCase());
      assert.ok(Number.isInteger(r.at) && q.issued <= r.at && r.at < q.until);
      assert.deepEqual(await b.evaluate(async saved => {
        const { verify } = await import('aamio');
        const { verifyReceipt } = await import('/assets/try-aamio-decision.js');
        const check = (question, answer) => verifyReceipt({ ...saved, question, answer }, verify);
        const { question, answer } = saved;
        return [check(question, answer), check({ ...question, words: 'Something else?' }, answer),
          check(question, { ...answer, choice: answer.choice === 'YES' ? 'NO' : 'YES' })];
      }, record), [true, false, false]);
      assert.deepEqual(aamio.log.slice(before), ['sealed', 'sealed'], 'one question, one reply and no upload');
    }
    await a.click('#talk-send');
    await reads(b, 'A note for later');
    await b.click('#talk-send');
    await reads(a, 'My own draft');
    assert.equal(aamio.uploads.length, 0);
    return [a, b];
  },

  // A question can start a private exchange immediately after opening a card.
  async decisionFirst(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'phone');
    const b = await device(browser, aamio, 'small', new URL(link).hash);
    await b.click('#start-write');
    const before = [...aamio.log];
    await b.click('#talk-decision');
    await b.click('#decision-dialog summary');
    assert.equal(await b.textContent('#decision-key'), await a.textContent('#files-mine'));
    assert.ok(await b.locator('#decision-dialog').evaluate(el => el.scrollWidth <= el.clientWidth));
    await b.keyboard.press('Escape');
    assert.deepEqual(aamio.log, before);
    await b.click('#talk-decision');
    const words = 'Hold the studio until Friday? ' + 'x'.repeat(470);
    assert.equal(words.length, 500);
    await b.fill('#decision-words', words);
    await b.click('#decision-send');
    await buttonsShow(a);
    assert.equal(await a.locator('#talk-log .try-talk-words').last().textContent(), words);
    const note = a.locator('#talk-log .try-decision-privacy').last();
    assert.ok(await note.isVisible());
    assert.match(await note.textContent(), /save your signed answer/);
    assert.ok(await a.locator('#talk-log').evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.equal(await b.isDisabled('#talk-decision'), true);
    await readQuestion();
    await answerButtons(a).last().click();
    await b.locator('#talk-log .try-decision-result').filter({ hasText: 'No · Signature verified' }).waitFor();
    assert.ok(await b.isEnabled('#talk-decision'));
    assert.equal(await b.locator('.try-decision-download:visible').count(), 1);
    assert.deepEqual(aamio.log, ['open', 'open', 'sealed', 'sealed']);
    return [a, b];
  },

  async decisionTimeout(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'phone');
    const b = await device(browser, aamio, 'computer', new URL(link).hash);
    await b.click('#start-write');
    await says(b, 'Waiting for a question');
    await reads(a, 'Waiting for a question');
    await a.click('#mode-custom');
    await a.click('#talk-decision');
    await a.fill('#decision-words', 'Release the hold?');
    await a.fill('#decision-seconds', '10');
    await a.click('#decision-send');
    const result = a.locator('#talk-log .try-decision-result');
    await result.filter({ hasText: 'Waiting' }).waitFor();
    await buttonsShow(b);
    const stale = await answerButtons(b).first().elementHandle();
    await says(b, 'YES');
    await reads(a, 'YES');
    assert.match(await result.innerText(), /Waiting/, 'ordinary text cannot answer a decision');
    await answerButtons(b).first().waitFor({ state: 'hidden', timeout: 16000 });
    assert.match(await result.innerText(), /Waiting/, 'the buttons go while an answer on its way still counts');
    await result.filter({ hasText: 'Time expired' }).waitFor({ timeout: 4000 });
    await stale.evaluate(button => button.click());
    assert.equal(await a.locator('#talk-log .try-decision-download:visible').count(), 0);
    assert.doesNotMatch(await result.innerText(), /Signature verified/);
    await says(b, 'Still connected');
    await reads(a, 'Still connected');
    assert.deepEqual(aamio.log, ['open', 'open', 'sealed', 'sealed', 'sealed', 'sealed'], 'expiry sends no reply');
    return [a, b];
  },

  // A asks B, switches to C and starts typing. The result and its receipt stay in the conversation with B.
  async decisionPeer(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'phone');
    const b = await device(browser, aamio, 'phone', new URL(link).hash);
    const c = await device(browser, aamio, 'computer', new URL(link).hash);
    await b.click('#start-write');
    await says(b, 'First reader');
    await reads(a, 'First reader');
    await c.click('#start-write');
    await says(c, 'Second reader');
    const other = a.locator('#talk-recipients button[aria-pressed=false]');
    await other.waitFor();
    await a.fill('#talk-text', 'First draft');
    await a.click('#talk-decision');
    await a.fill('#decision-words', 'Keep the spare?');
    await a.click('#decision-send');
    await buttonsShow(b);
    await other.click();
    await a.fill('#talk-text', 'Second draft');
    assert.doesNotMatch(await a.innerText('#talk-log'), /Keep the spare/);
    await readQuestion();
    await answerButtons(b).first().click();
    await a.locator('#talk-log .try-decision-result').filter({ hasText: 'Signature verified' }).waitFor({ state: 'attached' });
    assert.equal(await a.inputValue('#talk-text'), 'Second draft');
    assert.doesNotMatch(await a.innerText('#talk-log'), /Keep the spare|Signature verified/);
    assert.equal(await a.locator('#talk-log .try-decision-download:visible').count(), 0);
    await a.click('#talk-send');
    await reads(c, 'Second draft');
    assert.doesNotMatch(await c.textContent('#talk-log'), /Keep the spare|Signature verified|First draft/);
    await other.click();
    assert.equal(await a.inputValue('#talk-text'), 'First draft');
    assert.match(await a.innerText('#talk-log'), /Signature verified/);
    assert.ok(await a.isVisible('#talk-log .try-decision-download'));
    assert.doesNotMatch(await b.textContent('#talk-log'), /Second draft/);
    return [a, b, c];
  },

  // The microphone stands beside the paperclip. What is said is written in the line and goes like any other: Send writes the last
  // words first, and turns the microphone off. The words are for the contact they were spoken to, and a line on its way does not take them with it.
  async dictation(browser) {
    const { aamio, a, b, link } = await twoMet(browser, 'small');
    const go = '#talk .speech-tool';
    const state = (page, name) => page.waitForSelector(`#talk .speech[data-state="${name}"]`, { state: 'attached' });
    const list = '#talk .tongues:not([hidden])';
    const speak = async (page, words) => {
      await page.evaluate((text) => hears(text), words);
      assert.equal(await page.inputValue('#talk-text'), words);
    };
    await b.click(go);
    await b.waitForSelector(list + ' small:has-text("41 MB")');
    await inView(b, [list, list + ' [data-tongue=en]', '#talk-text', go]);
    await b.click(list + ' [data-tongue=en]');
    await state(b, 'listens');
    await b.waitForSelector(list, { state: 'detached' });
    await inView(b, ['#talk-text', go]);
    await speak(b, 'Good morning');
    // What arrives meanwhile is on the screen, and the words stand as they were.
    await says(a, 'I hear you');
    await reads(b, 'I hear you');
    assert.equal(await b.inputValue('#talk-text'), 'Good morning');
    const before = aamio.log.length;
    await b.click('#talk-send');
    assert.equal(aamio.log.length, before, 'nothing goes out before the last words');
    await reads(a, 'Good morning, bye');
    await b.waitForFunction(() => document.querySelector('#talk-text').value === '');
    // Enter does the same. The next one begins while that line is still on its way, and is not stopped when it goes.
    await b.route((url) => url.hostname === 'aamio.at', async (route) => {
      if (route.request().method() === 'POST') await pause(900);
      await route.fallback();
    });
    await b.click(go);
    await state(b, 'listens');
    await speak(b, 'Again');
    await b.press('#talk-text', 'Enter');
    await b.waitForFunction(() => document.querySelector('#talk-text').value === 'Again, bye');
    await b.click(go);
    await state(b, 'listens');
    assert.equal(await b.inputValue('#talk-text'), 'Again, bye', 'the line is on its way');
    await reads(a, 'Again, bye');
    await b.waitForFunction(() => document.querySelector('#talk-text').value === '');
    await pause(400);
    await state(b, 'listens');
    // The line shows only the end of a long text, so all of it stands below, and is on the screen while it grows.
    const long = 'And once more, with so much to say that the line under the messages cannot show all of it';
    await b.evaluate(() => scrollBy(0, document.querySelector('#talk .speech-line').getBoundingClientRect().bottom - innerHeight + 4));
    for (const upTo of [20, 50, long.length]) {
      await speak(b, long.slice(0, upTo).trim());
      await inView(b, ['#talk-text', go, ...(upTo > 20 ? ['#talk .speech-whole'] : [])]);
    }
    assert.equal(await b.innerText('#talk .speech-whole'), long);
    await b.click('#talk-send');
    await reads(a, long + ', bye');
    await b.waitForSelector('#talk .speech-whole', { state: 'hidden' });
    assert.deepEqual(await a.locator('#talk-log .is-theirs .try-talk-words').allTextContents(), ['First', 'Good morning, bye', 'Again, bye', long + ', bye'], 'each of them once');
    // Another contact is chosen while someone speaks. The words stay with the first one.
    const c = await device(browser, aamio, 'small', new URL(link).hash);
    await c.click('#start-write');
    await says(c, 'Another one');
    await a.waitForSelector('#talk-recipients button:has-text("1 new")');
    await a.click(go);
    await a.click(list + ' [data-tongue=en]');
    await state(a, 'listens');
    await a.click('#talk-recipients button[aria-pressed=false]');
    await state(a, 'still');
    await a.evaluate(() => hears('For the first'));
    assert.equal(await a.inputValue('#talk-text'), '', 'also when no word had come yet');
    await a.click('#talk-recipients button[aria-pressed=false]');
    await a.click(go);
    await state(a, 'listens');
    await speak(a, 'For the first');
    await a.click('#talk-recipients button[aria-pressed=false]');
    await state(a, 'still');
    await a.evaluate(() => hears('For the first, and more'));
    assert.equal(await a.inputValue('#talk-text'), '');
    await a.click('#talk-recipients button[aria-pressed=false]');
    assert.equal(await a.inputValue('#talk-text'), 'For the first');
    // The page's language is the one that is asked for first, and every text of the line is in it.
    await a.fill('#talk-text', '');
    for (const [page, name, stop] of [[b, 'he', 'עצירה'], [b, 'de', 'Stopp']]) {
      await speaks(page, name);
      await page.click(go);
      await state(page, 'listens');
      // On at once in the language from the last time, with the choice of another one over the row.
      await page.waitForSelector(list + '[data-shape=brief]');
      assert.deepEqual(await cramped(page), [], name);
      assert.deepEqual(await cutNames(page), [], 'each name in the line is whole');
      // One line has no room for what a language takes to fetch. A press on one that is not here yet opens the whole list, where
      // it stands beside the name. Nothing is fetched before that.
      if (name === 'he') {
        await page.click(list + ' [data-tongue=he]');
        await page.waitForSelector(list + '[data-shape=whole] [data-tongue=he] small:has-text("41")');
        assert.equal(await page.evaluate(() => document.activeElement.dataset.tongue), 'he');
        assert.equal(await page.getAttribute('#talk .speech', 'data-state'), 'listens', 'it goes on in the language it had');
      } else await page.click(list + ' .tongues-more');
      await page.waitForSelector(list + '[data-shape=whole] [data-tongue=da]');
      assert.deepEqual(await cramped(page), [], name + ', all of them');
      await page.click(list + ' [data-tongue=' + name + ']');
      await state(page, 'listens');
      assert.equal(await page.textContent(go + ' .tool-tongue'), name.toUpperCase());
      assert.equal(await page.locator('#talk .speech-word > :visible').innerText(), stop);
      assert.deepEqual(await cramped(page), [], name + ', listening');
      await page.click(go);
      await state(page, 'still');
      assert.deepEqual(await cramped(page), [], name + ', done');
    }
    return [a, b, c];
  },

  // The first thing that is said comes with a translation. That makes the line higher, and the buttons stay on the screen all
  // the same, with what is said under them. A turned phone has the list over the buttons, and then they come back.
  async 'bablefish-view'(browser) {
    const pages = await Promise.all(['computer', 'phone', 'small', 'side'].map(async (screen) => {
      const aamio = world();
      const { a, link } = await cardShown(browser, aamio, 'computer');
      const b = await device(browser, aamio, screen, new URL(link).hash);
      await b.click('#start-write');
      await b.waitForSelector(mic);
      await a.evaluate(`(${fishStand})(${JSON.stringify({ translator: true, voices: [{ name: 'Local', lang: 'pt-BR', localService: true }] })})`);
      await b.evaluate(`(${fishStand})(${JSON.stringify({ translator: false, voices: [{ name: 'Norsk', lang: 'nb_NO', localService: true }] })})`);
      const row = ['#talk-text', mic, ear, '#talk .fish-status'];
      await talk(b, 'Sykdommen blir spredt av griser og videre over på mennesker via', 'nb');
      await a.waitForSelector(list);
      await pick(a, 'pt');
      await a.waitForSelector('#talk-log .fish-words');
      await inView(a, row);
      await talk(a, 'O acidente ocorreu em grande altitude no terreno montanhoso', 'pt');
      await b.waitForSelector(list);
      await inView(b, [list]);
      await pick(b, 'nb');
      await b.waitForSelector('#talk-log .is-theirs .fish-words');
      await inView(b, row);
      // The next one says nothing new under the buttons, and makes the messages as much higher.
      await talk(a, 'Os feridos foram levados para o hospital, e a estrada está fechada até amanhã de manhã');
      await b.waitForSelector('#talk-log .is-theirs:last-child .fish-words');
      await pause(300);
      await inView(b, row);
      // Someone who has gone on to read the rest of the page is left there, and the line is translated all the same.
      await b.evaluate(() => document.activeElement.blur());
      await b.mouse.move(100, 200);
      await b.mouse.wheel(0, 900);
      await pause(500);
      const where = () => b.evaluate(() => {
        window.readHere ??= [...document.querySelectorAll('main h2, main h3, main p, main li')].find((one) => one.getClientRects().length && one.getBoundingClientRect().top > innerHeight / 3);
        return window.readHere.getBoundingClientRect().top;
      });
      const at = await where();
      const had = await b.locator('#talk-log .is-theirs .fish-words').count();
      await talk(a, 'O acidente ocorreu em grande altitude');
      await b.waitForFunction((n) => document.querySelectorAll('#talk-log .is-theirs .fish-words').length > n, had);
      await pause(300);
      assert.ok(Math.abs(await where() - at) < 2, `${screen}: what is read stays where it is: ${at} and ${await where()}`);
      // With the loudspeaker on before anything is said, nothing new is said under the buttons when a line comes, and its
      // translation makes it higher a moment later.
      const { a: c, b: d } = await twoMet(browser, screen);
      for (const page of [c, d]) await page.evaluate(`(${fishStand})(${JSON.stringify({ translator: page === d, takes: 150, voices: [{ name: 'Local', lang: 'pt-BR', localService: true }, { name: 'Norsk', lang: 'nb_NO', localService: true }] })})`);
      await d.click(ear);
      await pick(d, 'nb');
      await c.click(ear);
      await pick(c, 'pt');
      await reads(d, 'aamio bablefish is on. My language: Português.');
      await says(c, 'Olá');
      for (const words of ['Bom dia', 'Tudo bem', 'Até logo']) {
        await says(c, words);
        await d.waitForSelector(`#talk-log .is-theirs:last-child .fish-words:has-text("${words}")`);
        await pause(150);
        await inView(d, row);
      }
      return [a, b, c, d];
    }));
    return pages.flat();
  },
  // Two people, each in their own language. The voices and the browser's translator are played in the page. As the real one, the
  // translator wants a press of its own for each direction it has not fetched yet. The phone has no translator, and gets its
  // translation along with the line.
  async bablefish(browser) {
    const { a, b } = await twoMet(browser, 'small');
    await a.evaluate(`(${fishStand})(${JSON.stringify({ translator: true, voices: [{ name: 'Local English', lang: 'en-US', localService: true }, { name: 'Maker português', lang: 'pt-BR', localService: false }] })})`);
    await b.evaluate(`(${fishStand})(${JSON.stringify({ translator: false, voices: [{ name: 'Norsk', lang: 'nb_NO', localService: true }] })})`);
    const heard = (page) => page.evaluate(() => lest);
    const tap = (page, what) => page.evaluate((one) => {
      const button = document.querySelector(one);
      button.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', isPrimary: true, bubbles: true }));
      button.click();
    }, what);
    // Spoken on the phone, in a language the other browser does not know. It asks for one, where the visitor is.
    await talk(b, 'God morgen', 'nb');
    await reads(a, 'God morgen, bye');
    await a.waitForSelector(list + ' .tongues-lead:has-text("Norsk bokmål")');
    await inView(a, [list, '#talk-text']);
    assert.match(await a.innerText(list + ' .tongues-foot'), /sent to Maker/, 'an online voice says where the words go, before the press');
    await pick(a, 'pt');
    await a.waitForSelector('#talk-log .fish-words:has-text("<pt> God morgen, bye")');
    await a.waitForFunction(() => lest.length === 2);
    assert.deepEqual(await heard(a), ['pt-BR: Português', 'pt-BR: <pt> God morgen, bye']);
    assert.deepEqual((await shownWords(a)).at(-1), 'God morgen, bye', 'the signed words stand as they came');
    assert.equal(await a.innerText('#talk .fish-status'), 'aamio bablefish: Norsk bokmål → Português');
    // The answer is spoken in the language that was chosen first, and the phone gets the translation along.
    await a.click(mic);
    await a.waitForSelector(list);
    assert.deepEqual((await a.locator(list + ' .tongues-row').evaluateAll((rows) => rows.map((row) => row.dataset.tongue))).slice(0, 2), ['pt', 'nb'], 'the language of the one is the first choice for the other, and then theirs');
    await a.keyboard.press('Escape');
    assert.deepEqual(await a.evaluate(() => made), ['no>pt', 'pt>no'], 'each direction once, in a press of its own, and before there is something to translate');
    await talk(a, 'Bom dia', 'pt');
    await reads(b, 'Bom dia, bye');
    await b.waitForSelector(list + ' .tongues-lead:has-text("Português")');
    await inView(b, [list, '#talk-text']);
    await pick(b, 'nb');
    await b.waitForSelector('#talk-log .fish-words:has-text("<no> Bom dia, bye")');
    await b.waitForFunction(() => lest.length === 2);
    assert.deepEqual(await heard(b), ['nb_NO: Norsk bokmål', 'nb_NO: <no> Bom dia, bye']);
    assert.deepEqual(await a.evaluate(() => made), ['no>pt', 'pt>no']);
    // One press turns it off, and one more turns it on in the same language, with the others beside it. The newest line is read.
    await b.click(ear);
    assert.equal(await b.getAttribute(ear, 'aria-pressed'), 'false');
    await talk(a, 'Até logo');
    await reads(b, 'Até logo, bye');
    await b.waitForSelector('#talk-log .is-theirs:last-child .fish-ask');
    await pause(200);
    assert.deepEqual([(await heard(b)).length, await b.locator('#talk-log .is-theirs:last-child .fish-line').count()], [2, 0], 'off is off');
    await b.click(ear);
    await b.waitForSelector(list + '[data-shape=brief] .tongues-row');
    await b.waitForFunction(() => lest.length === 4);
    assert.deepEqual((await heard(b)).slice(2), ['nb_NO: Norsk bokmål', 'nb_NO: <no> Até logo, bye'], 'only the newest is read');
    // What arrives while someone speaks waits until they are done.
    await b.click(mic);
    await b.waitForSelector('#talk .speech[data-state=listens]', { state: 'attached' });
    await b.evaluate(() => hears('Vent litt'));
    await talk(a, 'Agora');
    await reads(b, 'Agora, bye');
    await pause(200);
    assert.equal((await heard(b)).length, 4, 'nothing is read into an open microphone');
    await b.click('#talk-send');
    await b.waitForFunction(() => lest.length === 5);
    assert.equal((await heard(b)).at(-1), 'nb_NO: <no> Agora, bye');
    // Over the keyboard of a phone the microphone is still there. A press on it takes the keyboard away, and the choice is in sight.
    const row = () => b.evaluate(() => [...document.querySelectorAll('#talk-write > :is(button, input)')].filter((one) => one.getClientRects().length).map((one) => one.id || one.classList[1]).join(' '));
    const all = 'talk-attach speech-tool talk-ear talk-text talk-emoji talk-send';
    assert.equal(await row(), all);
    await keyboardUp(b, 250);
    await b.waitForFunction(() => !document.querySelector('#talk .talk-ear').getClientRects().length);
    assert.equal(await row(), 'speech-tool talk-text talk-emoji talk-send', 'one row over the keyboard of the smallest phone');
    await aboveKeyboard(b, ['#talk .speech-tool', '#talk-text'], 'the microphone while someone writes');
    await tap(b, mic);
    assert.equal(await b.evaluate(() => document.activeElement.id), '', 'the field lets go of the keyboard');
    await keyboardGone(b);
    await b.waitForSelector(list + '[data-shape=brief]');
    assert.equal(await row(), all);
    await inView(b, [list, '#talk-text', mic]);
    await tap(b, mic);
    await b.waitForSelector('#talk .speech[data-state=still]', { state: 'attached' });
    // With a mouse the caret is in the field, so Enter sends what was said.
    await a.click(mic);
    await a.waitForSelector('#talk .speech[data-state=listens]', { state: 'attached' });
    await a.evaluate(() => hears('Com o teclado'));
    await a.keyboard.press('Enter');
    await reads(b, 'Com o teclado, bye');
    await b.waitForFunction(() => lest.length === 6);
    // A press on the loudspeaker of a line reads it again. While it is read, a press stops it.
    await b.waitForFunction(() => !document.querySelector('#talk-log .is-read'));
    await b.click('#talk-log .has-fish .fish-read >> nth=-1');
    await b.waitForFunction(() => lest.length === 7);
    for (const page of [a, b]) assert.deepEqual(await cramped(page), []);
    return [a, b];
  },

  // Someone who only writes, and turns the loudspeaker on first. The other one is told once and asked once. After a no, each line
  // has a button for it. What the one browser translated on the way out stands under the line it was sent with.
  async 'bablefish-written'(browser) {
    const { a, b } = await twoMet(browser, 'small');
    await a.evaluate(`(${fishStand})(${JSON.stringify({ translator: true, voices: [{ name: 'Local', lang: 'pt-BR', localService: true }, { name: 'Maker English', lang: 'en-US', localService: false }] })})`);
    await b.evaluate(`(${fishStand})(${JSON.stringify({ translator: false, voices: [{ name: 'Norsk', lang: 'nb_NO', localService: true }] })})`);
    const told = 'aamio bablefish is on. My language: Norsk bokmål.';
    await b.click(ear);
    await b.click(list + ' [data-tongue=nb]');
    await reads(a, told);
    await a.waitForSelector(list + ' .tongues-lead:has-text("Norsk bokmål")');
    await a.keyboard.press('Escape');
    await a.waitForSelector(list, { state: 'detached' });
    await says(b, 'Hei på deg');
    await reads(a, 'Hei på deg');
    await a.waitForSelector('#talk-log .fish-ask');
    assert.equal(await a.locator(list).count(), 0, 'a no is a no');
    assert.equal(await a.locator('#talk-log .fish-words').count(), 0);
    await inView(a, ['#talk-log .fish-ask', '#talk-text']);
    await a.click('#talk-log .fish-ask');
    await pick(a, 'pt');
    await a.waitForSelector('#talk-log .is-theirs .fish-words:has-text("<pt> Hei på deg")');
    await a.waitForFunction(() => lest.at(-1) === 'pt-BR: <pt> Hei på deg');
    assert.equal(await a.locator('#talk-log .fish-ask').count(), 0);
    await says(a, 'Obrigado');
    await b.waitForSelector('#talk-log .is-theirs .fish-words:has-text("<no> Obrigado")');
    assert.equal(await a.innerText('#talk-log .is-mine:last-child .fish-words'), '<no> Obrigado');
    assert.match(await a.innerText('#talk-log .is-mine:last-child .fish-line'), /translated on this device/);
    assert.match(await b.innerText('#talk-log .is-theirs:last-child .fish-line'), /translated by the other device/);
    await says(b, 'Ha det');
    await reads(a, 'Ha det');
    assert.equal((await shownWords(a)).filter((one) => one === told).length, 1, 'it is told once');
    // Another language in the short line, with a voice that gets the words: the whole list says whom they go to, before the press
    // that turns it on. The next time it is known.
    const again = async (id) => {
      await a.click(ear);
      await a.click(ear);
      await a.waitForSelector(list + '[data-shape=brief]');
      await pick(a, id);
    };
    await again('en');
    await a.waitForSelector(list + '[data-shape=whole] .tongues-foot:has-text("sent to Maker")');
    await inView(a, [list + ' [data-tongue=en]', list + ' .tongues-foot']);
    assert.equal(await a.evaluate(() => lest.some((one) => one.startsWith('en-US'))), false, 'nothing is read by it yet');
    await pick(a, 'en');
    await a.waitForFunction(() => lest.includes('en-US: English'));
    await again('pt');
    await again('en');
    await a.waitForSelector(list, { state: 'detached' });
    await a.waitForFunction(() => lest.at(-1) !== 'pt-BR: Português' && document.querySelector('#talk .talk-ear .tool-tongue').textContent === 'EN');
    for (const page of [a, b]) assert.deepEqual(await cramped(page), []);
    return [a, b];
  },
  // Chrome does not translate every language that can be spoken here. Then both are told so, and no button promises it. Another
  // language works as before.
  async 'bablefish-limits'(browser) {
    const { a, b } = await twoMet(browser, 'small');
    await a.evaluate(`(${fishStand})(${JSON.stringify({ translator: true, without: ['is', 'af'], voices: [{ name: 'Local', lang: 'pt-BR', localService: true }] })})`);
    await b.evaluate(`(${fishStand})(${JSON.stringify({ translator: false, voices: [{ name: 'Norsk', lang: 'nb_NO', localService: true }] })})`);
    const status = (page) => page.innerText('#talk .fish-status');
    const lines = (await shownWords(b)).length;
    await talk(b, 'Halló þarna', 'is');
    await a.waitForSelector(list);
    await pick(a, 'pt');
    await a.waitForFunction(() => /^Neither browser can translate between Íslenska and Português\./.test(document.querySelector('#talk .fish-status').textContent));
    assert.equal(await a.locator('#talk-log .fish-ask, #talk-log .fish-words').count(), 0, 'no button for what cannot be done');
    await inView(a, ['#talk-text', '#talk .fish-status']);
    await talk(a, 'Bom dia', 'pt');
    await b.waitForSelector(list);
    await pick(b, 'is');
    await b.waitForFunction(() => /^Neither browser can translate between Português and Íslenska\./.test(document.querySelector('#talk .fish-status').textContent));
    await inView(b, ['#talk-text', '#talk .fish-status']);
    await reads(b, 'Bom dia, bye');
    await pause(300);
    for (const page of [a, b]) assert.deepEqual((await shownWords(page)).slice(lines), ['Halló þarna, bye', 'Bom dia, bye'], 'nobody is told to press for a translation that will not come');
    // The language is off the short list, so it is found in the whole one.
    await b.click(mic);
    await b.click(list + ' .tongues-more');
    await pick(b, 'nb');
    await b.waitForSelector('#talk .speech[data-state=listens]', { state: 'attached' });
    await b.evaluate(() => hears('God morgen'));
    await b.click('#talk-send');
    // The press from a moment ago can be enough for the browser. Otherwise the line has a button.
    await a.waitForSelector('#talk-log :is(.fish-ask, .fish-words)');
    if (await a.locator('#talk-log .fish-ask').count()) await a.click('#talk-log .fish-ask');
    await a.waitForSelector('#talk-log .fish-words:has-text("<pt> God morgen, bye")');
    assert.equal(await status(a), 'aamio bablefish: Norsk bokmål → Português');
    // The same is found out where nobody has pressed anything for a while. A button for it would be a promise.
    await a.evaluate(() => Object.defineProperty(navigator, 'userActivation', { configurable: true, value: { isActive: false } }));
    await b.click(mic);
    await b.click(list + ' .tongues-more');
    await pick(b, 'af');
    await b.waitForSelector('#talk .speech[data-state=listens]', { state: 'attached' });
    await b.evaluate(() => hears('Goeie dag'));
    await b.click('#talk-send');
    await a.waitForFunction(() => /^Neither browser can translate between Afrikaans and Português\./.test(document.querySelector('#talk .fish-status').textContent));
    assert.equal(await a.locator('#talk-log .is-theirs:last-child :is(.fish-ask, .fish-words)').count(), 0);
    await a.evaluate(() => { delete navigator.userActivation; });
    // By now four languages are likely, and the line has room for as many names as are whole.
    await b.click(mic);
    await b.waitForSelector(list + '[data-shape=brief] .tongues-row');
    assert.deepEqual(await cutNames(b), []);
    await pick(b, 'nb');
    await b.waitForSelector('#talk .speech[data-state=listens]', { state: 'attached' });
    await b.evaluate(() => hears('God kveld'));
    await b.click('#talk-send');
    await a.waitForSelector('#talk-log .is-theirs:last-child .fish-words');
    // A page that is read from the right has its arrow the other way.
    await speaks(a, 'he');
    await a.click(ear);
    await a.click(ear);
    assert.match(await status(a), /Norsk bokmål\u2069? ← \u2068?Português/);
    for (const page of [a, b]) assert.deepEqual(await cramped(page), []);
    return [a, b];
  },

  // The other end can be a bot that answers what it gets. The line that says bablefish is on was written by no one, so it carries
  // the program mark, and such a bot leaves it alone. What the visitor writes carries none, for that is what it should answer.
  async 'bablefish-bot'(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'computer');
    await a.evaluate(`(${fishStand})(${JSON.stringify({ translator: false, voices: [{ name: 'Norsk', lang: 'nb_NO', localService: true }] })})`);
    const bot = await workflow(browser, aamio, link);
    const w = await bot.tell('Ask me about the manual.');
    await reads(a, 'Ask me about the manual.');
    await a.click(ear);
    await pick(a, 'nb');
    await a.waitForFunction(() => document.querySelectorAll('#talk-log .is-mine').length === 1);
    await says(a, 'What does E12 mean?');
    let got = [];
    for (let i = 0; i < 60 && got.length < 2; i++) {
      got = await bot.bodies(w);
      await pause(50);
    }
    assert.deepEqual(got.map(({ text, auto, bablefish }) => [text.split('.')[0], auto, bablefish.hears, bablefish.starts]),
      [['aamio bablefish is on', 'generated', 'nb', true], ['What does E12 mean?', undefined, 'nb', undefined]]);
    return [a, bot.page];
  },

  // The box of messages can be made higher and lower, by hand and with the arrow keys. The field stays on the screen, the newest
  // line stays over it, and someone who reads further up keeps their place.
  async height(browser) {
    const { a, b } = await twoMet(browser, 'phone');
    for (let n = 1; n < 9; n++) await says(a, 'Line ' + n);
    await reads(b, 'Line 8');
    for (const page of [a, b]) {
      const at = () => page.evaluate(async () => {
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        const [log, form, grip] = ['#talk-log', '#talk-write', '#talk-grip'].map((one) => document.querySelector(one).getBoundingClientRect());
        const box = document.querySelector('#talk-log');
        return { high: Math.round(log.height), field: form.bottom <= innerHeight, end: box.scrollHeight - box.clientHeight - box.scrollTop < 3, top: box.scrollTop, x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
      });
      const drag = async (by) => {
        const { x, y } = await at();
        await page.mouse.move(x, y);
        await page.mouse.down();
        for (let step = 1; step <= 6; step++) await page.mouse.move(x, y + by * step / 6);
        await page.mouse.up();
        return at();
      };
      const first = await at();
      const lower = await drag(-120);
      assert.equal(lower.high, first.high - 120);
      assert.ok(lower.end && lower.field, 'the newest line and the field are there');
      let last = await drag(2000);
      for (let more = 0; more < 3; more++) last = await drag(2000);
      assert.ok(last.high > first.high + 60 && last.end && last.field, 'as high as the screen has room for, with the field on it ' + JSON.stringify([first, last]));
      await inView(page, ['#talk-text', '#talk-send']);
      const low = await drag(-2000);
      assert.equal(low.high, 96);
      await page.focus('#talk-grip');
      await page.keyboard.press('ArrowDown');
      assert.equal((await at()).high, 128);
      assert.equal(await page.getAttribute('#talk-grip', 'aria-valuenow'), '128');
      // Someone who reads an older line keeps it when the box grows.
      await page.evaluate(() => { document.querySelector('#talk-log').scrollTop = 40; });
      await pause(100);
      const read = await drag(80);
      assert.equal(read.top, 40);
      await page.dblclick('#talk-grip');
      assert.equal((await at()).high, first.high, 'two presses give the height back to the page');
    }
    // Over the keyboard of a tablet there is less room, and the field stays there with as much of the messages as fits.
    await a.evaluate(() => { document.querySelector('#talk-log').scrollTop = 9999; });
    await a.focus('#talk-text');
    await keyboardUp(a, 330);
    const bar = await a.evaluate(() => { const box = document.querySelector('#talk-grip').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; });
    await a.mouse.move(bar.x, bar.y);
    await a.mouse.down();
    for (const far of [40, 150, 400]) await a.mouse.move(bar.x, bar.y + far);
    await a.mouse.up();
    await aboveKeyboard(a, ['#talk-log > :last-child', '#talk-text'], 'the newest line and the field over the keyboard');
    assert.equal(await a.getAttribute('#talk-grip', 'aria-valuenow'), await a.getAttribute('#talk-grip', 'aria-valuemax'), 'as high as there is room for over the keyboard');
    await keyboardGone(a);
    // A turned phone has less room than the height that was chosen.
    await b.focus('#talk-grip');
    await b.keyboard.press('End');
    await b.setViewportSize({ width: 660, height: 390 });
    await pause(300);
    const room = await b.evaluate(() => document.querySelector('#talk-log').getBoundingClientRect().height + document.querySelector('#talk-write').getBoundingClientRect().height);
    assert.ok(room < 390, 'the box fits the turned phone: ' + room);
    return [a, b];
  },

  async people(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'phone');
    const b = await device(browser, aamio, 'tall', new URL(link).hash);
    await b.click('#start-write');
    await b.fill('#talk-text', 'Hello ');
    await b.click('#talk-emoji');
    await b.locator('#talk-emojis button', { hasText: '😊' }).click();
    assert.equal(await b.inputValue('#talk-text'), 'Hello 😊');
    await b.click('#talk-send');
    await reads(a, 'Hello 😊');
    const first = await myLabel(b);
    assert.match(first, /^[A-Za-z]+ [A-Z]\d{2}$/);
    assert.equal(await a.textContent('#talk-with'), 'with ' + first);
    assert.equal(await b.textContent('#talk-with'), 'with ' + await myLabel(a));
    assert.equal(await b.textContent('#talk-out'), 'Delivered to inbox');
    await b.click('#talk-keys summary');
    assert.match(await b.innerText('#talk-receipt'), /Delivered as message.*It asks for no work\..*does not confirm that it was read/);
    await b.click('#talk-keys summary');
    assert.ok(await a.isHidden('#talk-recipients'));
    await a.fill('#talk-text', 'For the first scanner');
    await attach(a, { name: 'first.txt', mimeType: 'text/plain', buffer: Buffer.from('private') });
    const c = await device(browser, aamio, 'small', new URL(link).hash);
    await c.click('#start-write');
    await says(c, 'Another scanner');
    await a.waitForSelector('#talk-recipients button:has-text("1 new")');
    assert.equal(await a.locator('#talk-log .is-theirs:visible').count(), 1);
    assert.doesNotMatch(await a.innerText('#talk'), /Another scanner/);
    assert.doesNotMatch(await a.innerText('#try-notices'), /Another scanner/);
    assert.equal(await a.inputValue('#talk-text'), 'For the first scanner');
    assert.equal(await a.textContent('#talk-recipients [aria-pressed=true]'), first);
    assert.match(await a.textContent('#talk-private'), /still write to/);
    const second = await myLabel(c);
    await a.click('#talk-recipients button[aria-pressed=false]');
    assert.match(await a.innerText('#talk-log'), /Another scanner/);
    assert.doesNotMatch(await a.innerText('#talk-log'), /Hello/);
    assert.equal(await a.inputValue('#talk-text'), '');
    assert.ok(await a.isHidden('#talk-file-draft'));
    await a.fill('#talk-text', 'For the second scanner');
    await a.click('#mode-custom');
    assert.ok((await a.textContent('#talk-with')).startsWith('with ' + second + ' · '));
    assert.equal(await a.locator('#talk-log .is-theirs:visible').count(), 2);
    await a.locator('#talk-log .try-react').first().click();
    await a.locator('#talk-emojis button', { hasText: '👍' }).click();
    await b.waitForSelector('.try-reactions .is-other:has-text("👍")');
    assert.equal(await c.locator('.try-reactions .is-other:not(:empty)').count(), 0);
    await a.click('#mode-auto');
    assert.equal(await a.inputValue('#talk-text'), 'For the second scanner');
    assert.equal(await a.textContent('#talk-with'), 'with ' + second);
    assert.deepEqual(await a.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
    assert.doesNotMatch(await a.innerText('#talk-log'), /Hello|👍/);
    assert.equal(await a.textContent('#talk-with'), 'with ' + second);
    await a.click('#talk-send');
    await reads(c, 'For the second scanner');
    assert.equal(await a.textContent('#talk-log .is-mine .try-talk-by'), 'You to ' + second);
    await a.click('#mode-custom');
    await a.locator('#talk-log').getByRole('button', { name: 'Answer' }).click();
    await a.click('#mode-auto');
    assert.match(await a.innerText('#talk-log'), /Hello/);
    assert.doesNotMatch(await a.innerText('#talk-log'), /For the second/);
    assert.equal(await a.inputValue('#talk-text'), 'For the first scanner');
    assert.ok((await a.innerText('#talk-file-draft')).includes('first.txt'));
    await a.click('#talk-send');
    await b.waitForSelector('.try-file-accept');
    await b.click('.try-file-decline');
    await a.waitForSelector('.try-file-status:has-text("No file content sent")');
    assert.ok(!(await c.textContent('#talk-log')).includes('first.txt'));
    assert.equal(aamio.log.filter(item => item === 'open').length, 3);
    assert.ok(!aamio.log.includes('open text'));
    return [a, b, c];
  },

  // Four browsers share one address. Auto shows one sender even when files, reactions and text interleave.
  async separateChats(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'small');
    const [b, c, d] = await Promise.all(['phone', 'computer', 'tall'].map(size => device(browser, aamio, size, new URL(link).hash)));
    await Promise.all([b, c, d].map(page => page.click('#start-write')));
    await says(b, 'First chat');
    await reads(a, 'First chat');
    await a.fill('#talk-text', 'First draft');
    const buttons = a.locator('#talk-recipients button');
    await Promise.all([says(c, 'Second chat'), says(d, 'Third chat')]);
    await a.waitForFunction(() => document.querySelectorAll('#talk-recipients button').length === 3);
    assert.equal(await a.inputValue('#talk-text'), 'First draft');
    assert.match(await a.innerText('#talk-log'), /First chat/);
    assert.doesNotMatch(await a.innerText('#talk-log'), /Second|Third/);
    const labelB = await myLabel(b), labelC = await myLabel(c);
    assert.equal(await a.getAttribute('#talk-send', 'aria-label'), 'Send to ' + labelB);
    await attach(c, { name: 'second.txt', mimeType: 'text/plain', buffer: Buffer.from('Only for the owner') });
    await c.click('#talk-send');
    await a.waitForSelector('#talk-recipients button:has-text("2 new")');
    assert.ok(await a.isHidden('.try-file-accept'));
    assert.doesNotMatch(await a.innerText('#talk'), /second.txt/);
    await buttons.filter({ hasText: labelC }).click();
    assert.ok(await a.isVisible('.try-file-accept'));
    assert.equal(await a.inputValue('#talk-text'), '');
    assert.doesNotMatch(await a.innerText('#talk-log'), /First chat|Third chat/);
    await a.click('.try-file-accept');
    await a.waitForSelector('.try-file-download');
    await a.fill('#talk-text', 'Second draft');
    await b.locator('.try-react').first().click();
    await b.locator('#talk-emojis button', { hasText: '👍' }).click();
    await a.waitForFunction(() => document.querySelectorAll('#talk-recipients button[aria-pressed=false]').length === 2
      && [...document.querySelectorAll('#talk-recipients button[aria-pressed=false]')].every(button => button.textContent.includes('1 new')));
    assert.doesNotMatch(await a.innerText('#talk-log'), /👍/);
    assert.equal(await a.inputValue('#talk-text'), 'Second draft');
    await buttons.filter({ hasText: labelB }).click();
    assert.ok(await a.isHidden('.try-file-download'));
    assert.match(await a.innerText('#talk-log'), /👍/);
    assert.equal(await a.inputValue('#talk-text'), 'First draft');
    await a.press('#talk-text', 'Enter');
    await reads(b, 'First draft');
    assert.doesNotMatch(await c.textContent('#talk-log'), /First draft/);
    assert.doesNotMatch(await d.textContent('#talk-log'), /First draft|second.txt/);
    await buttons.filter({ hasText: labelC }).click();
    assert.equal(await a.inputValue('#talk-text'), 'Second draft');
    assert.ok(await a.isVisible('.try-file-download'));
    assert.equal(aamio.log.filter(event => event === 'open').length, 4);
    return [a, b, c, d];
  },

  // Auto keeps the words of a chat in the background to itself, and still tells a visitor who looked away who wrote.
  // The box comes back with the news above the field. After scrolling away by hand, the visitor is not pulled back,
  // and a notice names the sender without the words and opens that chat.
  async awayNotice(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'phone');
    const b = await device(browser, aamio, 'phone', new URL(link).hash);
    await b.click('#start-write');
    await says(b, 'First person');
    await reads(a, 'First person');
    const onScreen = (selector, words) => a.waitForFunction(([selector, words]) => {
      const node = document.querySelector(selector);
      if (!node || node.closest('[hidden]')) return false;
      const box = node.getBoundingClientRect();
      return box.height > 0 && box.top >= 0 && box.bottom <= innerHeight && node.textContent.includes(words);
    }, [selector, words]);
    const outOfSight = () => a.waitForFunction(() => {
      const box = document.getElementById('talk').getBoundingClientRect();
      return box.bottom < 0 || box.top > innerHeight;
    });
    await a.evaluate(() => document.querySelector('.try-about').scrollIntoView({ block: 'start', behavior: 'instant' }));
    await outOfSight();
    const c = await device(browser, aamio, 'phone', new URL(link).hash);
    await c.click('#start-write');
    await says(c, 'Second person');
    const other = await myLabel(c);
    await onScreen('#talk-private', other + ' wrote too');
    assert.doesNotMatch(await a.innerText('#talk-log') + await a.innerText('#try-notices'), /Second person/);
    await a.mouse.move(4, 400);
    await a.mouse.wheel(0, 5000);
    await outOfSight();
    await says(c, 'Second person again');
    await onScreen('#try-notices .try-notice', 'New message from ' + other);
    assert.doesNotMatch(await a.innerText('#try-notices'), /Second person/);
    await outOfSight();
    await a.click('#try-notices .try-notice-go');
    await reads(a, 'Second person again');
    assert.equal(await a.textContent('#talk-recipients [aria-pressed=true]'), other);
    assert.doesNotMatch(await a.innerText('#talk-log'), /First person/);
    return [a, b, c];
  },

  // C and D write while A is away from the chat with B. A chooses which chat to read.
  async awaySeveral(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'phone');
    const [b, c, d] = await Promise.all(['computer', 'small', 'tall'].map(size => device(browser, aamio, size, new URL(link).hash)));
    await Promise.all([b, c, d].map(page => page.click('#start-write')));
    await says(b, 'First chat');
    await reads(a, 'First chat');
    await a.fill('#talk-text', 'Draft for B');
    await a.mouse.move(4, 400);
    await a.mouse.wheel(0, 5000);
    await a.waitForFunction(() => document.querySelector('#talk').getBoundingClientRect().bottom < 0);
    const notice = a.locator('#try-notices [data-kind="talk-other"]');
    const current = () => a.textContent('#talk-recipients [aria-pressed=true]');
    await says(c, 'Private C');
    await notice.waitFor();
    await says(c, 'Again C');
    await a.waitForSelector('#talk-recipients button:has-text("2 new")');
    assert.equal(await notice.locator('b').textContent(), 'New message from ' + await myLabel(c) + ' (2)');
    await says(d, 'Private D');
    await a.waitForSelector('#talk-recipients button:has-text("1 new")');
    assert.equal(await notice.locator('b').textContent(), 'New messages from several contacts');
    await says(d, 'Again D');
    await a.waitForFunction(() => [...document.querySelectorAll('#talk-recipients button')].filter(b => b.textContent.includes('2 new')).length === 2);
    assert.equal(await notice.count(), 1);
    assert.equal(await notice.locator('b').textContent(), 'New messages from several contacts');
    assert.equal(await notice.locator('i').textContent(), 'Show');
    assert.doesNotMatch(await notice.innerHTML(), /Private|Again|Draft for B|[A-Za-z0-9_-]{43}/);
    await notice.locator('button.try-notice-go').click();
    await a.waitForFunction(() => {
      const box = document.querySelector('#talk-recipients').getBoundingClientRect();
      return box.top >= 0 && box.bottom <= innerHeight;
    });
    assert.equal(await current(), await myLabel(b));
    assert.equal(await a.inputValue('#talk-text'), 'Draft for B');
    assert.doesNotMatch(await a.innerText('#talk-log'), /Private|Again/);
    await a.locator('#talk-recipients button', { hasText: await myLabel(c) }).click();
    await reads(a, 'Again C');
    assert.doesNotMatch(await a.innerText('#talk-log'), /Private D|Again D/);
    assert.equal(await a.locator('#talk-recipients button:has-text("2 new")').count(), 1);
    return [a, b, c, d];
  },

  // When the QR code service fails, the tab draws a plain code, so the card and the inbox code still hold their links.
  async qrFallback(browser) {
    const aamio = world();
    aamio.qr.fail = true;
    const { a, link } = await cardShown(browser, aamio, 'phone', 'tab');
    assert.ok(aamio.qr.calls === 1 && aamio.qr.payloads[0] === link, 'only the visible CZ01 was requested');
    await a.click('#mode-custom');
    await a.waitForSelector('#recv-way:not([open]) > summary:visible');
    assert.equal(aamio.qr.calls, 1, 'a closed address panel asks for nothing');
    await a.click('#recv-way > summary');
    await a.waitForSelector('#recv-qr[data-source="tab"]:visible');
    const address = 'https://aisense.no/try-aamio#another-device&to=' + await a.textContent('#recv-w');
    assert.ok(await qrText(a, '#recv-qr') === address && aamio.qr.payloads[1] === address);
    assert.equal(aamio.qr.calls, 2, 'opening the address panel adds one request');
    return [a];
  },

  async qrSmallScreen(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'phone');
    for (const side of [210, 260]) {
      assert.ok(await qrText(a, '#start-qr', side) === link, 'the scaled card matches at ' + side + ' px');
    }
    // The choice stands in Custom only and covers the card in Auto.
    await a.click('#start-back');
    await a.click('#mode-custom');
    await a.check('#recv-local-qr');
    await a.click('#mode-auto');
    await a.click('#start-show');
    await a.waitForSelector('#start-qr[data-source="tab"]:visible');
    assert.ok(await qrText(a, '#start-qr', 210) === link, 'changing the drawing keeps the same signed expiry');
    assert.equal(aamio.qr.calls, 1);
    return [a];
  },

  async qrLocal(browser) {
    const aamio = world();
    const a = await device(browser, aamio, 'phone', '');
    // Auto is Auto (Admin, 22 December 2026): the choice to draw codes here stands in Custom, above Open an inbox.
    assert.equal(await a.locator('#start input[type="checkbox"]:visible, #start .try-qr-choice').count(), 0, 'Auto offers no QR choice');
    await a.click('#mode-custom');
    await a.check('#recv-local-qr');
    await a.click('#mode-auto');
    await a.click('#start-show');
    await a.waitForSelector('#start-qr[data-source="tab"]:visible');
    assert.ok(await qrText(a, '#start-qr') === await a.textContent('#start-url'), 'the choice in Custom covers the card in Auto');
    await a.click('#mode-custom');
    assert.ok(await a.isChecked('#recv-local-qr'), 'the choice stays for the page');
    await a.click('#recv-way > summary');
    await a.waitForSelector('#recv-qr[data-source="tab"]:visible');
    assert.ok(await qrText(a, '#recv-qr') === 'https://aisense.no/try-aamio#another-device&to=' + await a.textContent('#recv-w'));
    await a.uncheck('#recv-local-qr');
    await a.click('#recv-way > summary');
    await a.click('#recv-way > summary');
    await a.waitForSelector('#recv-qr:visible');
    await a.click('#mode-auto');
    assert.equal(aamio.qr.calls, 0, 'choosing local, switching views and changing back send nothing');
    return [a];
  },

  // On a phone, an address behind Send gets its code when a turn to landscape shows both panes (Codex, 22 December 2026).
  async qrRotate(browser) {
    const aamio = world();
    const a = await device(browser, aamio, 'phone', '#another-device');
    await a.evaluate(() => window.putAway(true));
    await a.click('#recv-open');
    await a.waitForSelector('#recv-box:visible');
    await a.click('#device-switch [data-view="send"]');
    await a.evaluate(() => window.putAway(false));
    await pause(300);
    assert.ok(aamio.qr.calls === 0 && await a.isHidden('#recv-way'), 'the address is out of sight behind Send');
    await a.setViewportSize({ width: 844, height: 390 });
    await a.waitForSelector('#recv-qr[data-source="service"]:visible');
    const address = 'https://aisense.no/try-aamio#another-device&to=' + await a.textContent('#recv-w');
    assert.ok(aamio.qr.calls === 1 && await qrText(a, '#recv-qr') === address, 'turning the phone draws it');
    return [a];
  },

  // A connection too slow for the reader within the four seconds still gets its card. The service is not asked, since
  // its picture could not be read back, and the tab shows its own drawing.
  async qrSlowReader(browser) {
    const aamio = world();
    const a = await device(browser, aamio, 'phone', '');
    let asked = 0;
    await a.route('**/qrcode-jsqr-1.4.0/jsQR.js', async (route) => {
      asked++;
      await pause(7000);
      await route.fallback();
    });
    await a.click('#start-show');
    await a.waitForSelector('#start-qr[data-source="tab"]:visible', { timeout: 6000 });
    assert.equal(asked, 1, 'the reader started loading with the click');
    assert.equal(aamio.qr.calls, 0, 'no service picture that cannot be read back');
    assert.ok(!await a.isVisible('#start-out.is-bad'), 'no error instead of a card');
    assert.ok(await qrText(a, '#start-qr') === await a.textContent('#start-url'), 'the drawn code holds the link');
    return [a];
  },

  // An open address gets its code when it comes into view, after a return to the tab or to Custom, and a code that was
  // on its way when the view changed is kept. Nobody has to open the address again to see it.
  async qrBackInView(browser) {
    const aamio = world();
    const a = await device(browser, aamio, 'computer', '#another-device');
    const address = async () => 'https://aisense.no/try-aamio#another-device&to=' + await a.textContent('#recv-w');
    await a.evaluate(() => window.putAway(true));
    await a.click('#recv-open');
    await a.waitForSelector('#recv-box:visible');
    await pause(300);
    assert.equal(aamio.qr.calls, 0, 'nothing is asked while another tab is in front');
    await a.evaluate(() => window.putAway(false));
    await a.waitForSelector('#recv-qr[data-source="service"]:visible');
    assert.ok(aamio.qr.calls === 1 && await qrText(a, '#recv-qr') === await address(), 'the return to the tab draws it');

    let release;
    const held = new Promise(resolve => { release = resolve; });
    aamio.qr.image = async text => { await held; return qrPng(text); };
    const asked = a.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/qrcode_encode'));
    await a.click('#recv-open');
    await a.click('#recv-confirm-yes');
    await asked;
    try {
      await a.click('#mode-auto');
    } finally { release(); }
    await a.waitForFunction(() => document.getElementById('recv-qr').dataset.source === 'service');
    await a.click('#mode-custom');
    await a.waitForSelector('#recv-qr[data-source="service"]:visible');
    assert.ok(aamio.qr.calls === 2 && await qrText(a, '#recv-qr') === await address(), 'the code on its way was kept');

    aamio.qr.image = qrPng;
    await a.evaluate(() => window.putAway(true));
    await a.click('#recv-open');
    await a.click('#recv-confirm-yes');
    await a.waitForFunction(() => document.getElementById('recv-qr').hidden);
    await a.click('#mode-auto');
    await a.evaluate(() => window.putAway(false));
    await pause(300);
    assert.equal(aamio.qr.calls, 2, 'an address out of sight in Custom asks for nothing');
    await a.click('#mode-custom');
    await a.waitForSelector('#recv-qr[data-source="service"]:visible');
    assert.ok(aamio.qr.calls === 3 && await qrText(a, '#recv-qr') === await address(), 'the way back to Custom draws it');
    return [a];
  },

  async qrShareLink(browser) {
    const aamio = world();
    const a = await device(browser, aamio, 'phone', '');
    await a.click('#start-link');
    await a.waitForSelector('#start-url:visible');
    assert.ok(await qrText(a, '#start-qr') === await a.textContent('#start-url'));
    assert.equal(aamio.qr.calls, 0, 'sharing a link does not require a remote QR code');
    return [a];
  },

  async qrRenewedSameView(browser) {
    const aamio = world();
    let release;
    const held = new Promise(resolve => { release = resolve; });
    aamio.qr.image = async text => {
      if (aamio.qr.calls === 1) await held;
      return qrPng(text);
    };
    const a = await device(browser, aamio, 'computer', '#another-device');
    const first = a.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/qrcode_encode'));
    await a.click('#recv-open');
    await first;
    try {
      await a.click('#recv-open');
      await a.click('#recv-confirm-yes');
      await a.waitForSelector('#recv-qr[data-source="service"]:visible');
    } finally { release(); }
    await a.click('#recv-way > summary');
    await a.click('#recv-way > summary');
    await a.waitForSelector('#recv-qr:visible');
    assert.equal(aamio.qr.calls, 2, 'one per new inbox, no requests for reopening either code');
    const current = 'https://aisense.no/try-aamio#another-device&to=' + await a.textContent('#recv-w');
    assert.ok(current !== aamio.qr.payloads[0] && current === aamio.qr.payloads[1]);
    assert.ok(await qrText(a, '#recv-qr') === current, 'only the new address can be scanned');
    await expireInbox(a, aamio);
    assert.ok(await a.isHidden('#recv-box'));
    assert.ok(await a.isHidden('#recv-qr') && await a.isDisabled('#recv-copy'));
    assert.ok(!await a.getAttribute('#recv-qr', 'src') && !await a.textContent('#recv-w'));
    assert.ok((await a.textContent('#code-out')).includes('<address>'));
    return [a];
  },

  async qrChangeMind(browser) {
    const aamio = world();
    let release;
    const held = new Promise(resolve => { release = resolve; });
    aamio.qr.image = async text => { await held; return qrPng(text); };
    const a = await device(browser, aamio, 'phone', '');
    const first = a.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/qrcode_encode'));
    await a.click('#start-show');
    await first;
    try {
      await a.click('#start-sound');
      await a.waitForSelector('#start-audio:visible');
    } finally { release(); }
    await a.waitForFunction(() => !document.getElementById('start-show').disabled);
    assert.ok(await a.isVisible('#start-audio') && await a.isHidden('#start-card'));
    assert.ok(!await a.textContent('#start-url'));
    return [a];
  },

  async qrNeitherVerified(browser) {
    const aamio = world();
    const a = await device(browser, aamio, 'phone', '');
    await a.evaluate(async () => {
      await import('/assets/aamio/qrcode-jsqr-1.4.0/jsQR.js');
      window.jsQR = () => null;
    });
    await a.click('#start-show');
    await a.waitForSelector('#start-out.is-bad');
    assert.ok(await a.isHidden('#start-card') && await a.isVisible('#start-show'));
    assert.ok(!await a.textContent('#start-url') && !await a.getAttribute('#start-qr', 'data-source'));
    assert.equal(aamio.qr.calls, 1, 'no remote retry after failed verification');
    return [a];
  },

  async qrHiddenInbox(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'computer');
    const b = await device(browser, aamio, 'phone', new URL(link).hash);
    const before = aamio.qr.calls;
    await b.click('#start-write');
    await says(b, 'An ordinary reply');
    await reads(a, 'An ordinary reply');
    assert.equal(aamio.inboxes.size, 2, 'the reply opened its own inbox');
    assert.equal(aamio.qr.calls, before, 'the hidden reply address stayed out of the QR service');
    return [a, b];
  },

  async qrExpiredDuringPaint(browser) {
    const aamio = world();
    let release;
    const held = new Promise(resolve => { release = resolve; });
    aamio.qr.image = async text => {
      if (text.includes('#cz01=')) await held;
      return qrPng(text);
    };
    const a = await device(browser, aamio, 'phone', '');
    const request = a.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/qrcode_encode') &&
      r.postDataJSON().payload.includes('#cz01='));
    await a.click('#start-show');
    await request;
    try {
      await expireInbox(a, aamio);
    } finally { release(); }
    await a.waitForFunction(() => !document.getElementById('start-show').disabled);
    await checkExpiredCard(a);
    return [a];
  },

  async qrExpiredAfterPaint(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'computer');
    const b = await device(browser, aamio, 'phone', new URL(link).hash);
    await b.click('#start-write');
    await says(b, 'Keep this line');
    await reads(a, 'Keep this line');
    await a.fill('#talk-text', 'My draft');
    await a.click('#start-card-way > summary');
    await a.waitForSelector('#start-qr:visible');
    await expireInbox(a, aamio);
    await checkExpiredCard(a);
    assert.ok(await a.isVisible('#talk-log') && (await a.innerText('#talk-log')).includes('Keep this line'));
    assert.equal(await a.inputValue('#talk-text'), 'My draft');
    return [a, b];
  },

  async qrWrongPayload(browser) {
    const aamio = world();
    aamio.qr.image = () => qrPng('https://example.invalid/other');
    const { a } = await cardShown(browser, aamio, 'phone', 'tab');
    return [a];
  },

  async qrTooLarge(browser) {
    const aamio = world();
    aamio.qr.image = () => 'A'.repeat(1024 * 1024);
    const { a } = await cardShown(browser, aamio, 'phone', 'tab');
    assert.equal(aamio.qr.calls, 1, 'an oversized response gets one local fallback');
    return [a];
  },

  async qrUnreadable(browser) {
    const aamio = world();
    aamio.qr.image = () => pixel; // A valid PNG, but no QR code.
    const { a } = await cardShown(browser, aamio, 'phone', 'tab');
    return [a];
  },

  // Fetch succeeds. The four-second limit also covers waiting for a decoded service image.
  async qrSlowDecode(browser) {
    const aamio = world();
    const a = await device(browser, aamio, 'phone', '');
    await a.evaluate(() => {
      const decode = HTMLImageElement.prototype.decode;
      const hold = new Promise(resolve => { window.resumeDecode = resolve; });
      HTMLImageElement.prototype.decode = async function () {
        await decode.call(this);
        window.decoding = true;
        await hold;
      };
    });
    await a.click('#start-show');
    await a.waitForFunction(() => window.decoding);
    try {
      await a.waitForSelector('#start-qr[data-source="tab"]:visible', { timeout: 6000 });
    } finally { await a.evaluate(() => window.resumeDecode()); }
    await a.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.equal(await a.getAttribute('#start-qr', 'data-source'), 'tab', 'late service image did not overwrite the fallback');
    assert.ok(await qrText(a, '#start-qr') === await a.textContent('#start-url'));
    return [a];
  },

  async chatFiles(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'small');
    const b = await device(browser, aamio, 'phone', new URL(link).hash);
    await b.click('#start-write');
    await a.evaluate(() => { window.showDirectoryPicker = undefined; });
    const download = async (name, bytes) => {
      await b.click('#talk-send');
      await a.waitForSelector('.try-file-accept');
      await inView(a, ['.try-file-accept', '.try-file-decline', '#talk-text']);
      const offer = a.locator('.is-theirs:has(.try-file-accept)');
      assert.ok(await offer.evaluate(line => {
        const log = line.parentElement.getBoundingClientRect();
        const first = line.querySelector('.try-talk-by').getBoundingClientRect();
        return first.top >= Math.max(log.top, document.querySelector('.site-header').getBoundingClientRect().bottom) - 1
          && line.getBoundingClientRect().bottom <= Math.min(log.bottom, innerHeight) + 1;
      }), 'sender, file name and decisions are visible together');
      assert.equal(aamio.storage.size, 0, 'no upload before acceptance');
      await a.click('.try-file-accept');
      const line = a.locator('.is-theirs').filter({ hasText: name });
      const [file] = await Promise.all([a.waitForEvent('download'), line.locator('.try-file-download').click()]);
      assert.equal(file.suggestedFilename(), name);
      assert.ok(fs.readFileSync(await file.path()).equals(bytes));
      await b.locator('.is-mine').filter({ hasText: name }).getByText('received and checked the file').waitFor();
    };
    const photo = Buffer.from(pixel, 'base64');
    await attach(b, { name: 'camera.png', mimeType: 'image/png', buffer: photo }, 'Take photo');
    assert.equal(await b.getAttribute('#talk-photo', 'capture'), 'environment');
    await download('camera.png', photo);
    assert.equal(aamio.storage.size, 0);
    await a.locator('.is-theirs .try-react').click();
    await a.locator('#talk-emojis button', { hasText: '❤️' }).click();
    await b.waitForSelector('.is-mine .try-reactions .is-other:has-text("❤️")');
    await b.locator('#talk-text').evaluate(field => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(20000).fill(42)], 'pasted.png', { type: 'image/png' }));
      field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await b.click('#talk-send');
    await b.waitForSelector('#talk-out.is-bad:has-text("Approve")');
    assert.equal(aamio.storage.size, 0);
    await b.check('#talk-file-approve');
    const pasted = Buffer.alloc(20000, 42);
    await download('pasted.png', pasted);
    await b.locator('.is-mine').filter({ hasText: 'pasted.png' }).getByText('The encrypted copy in Storage is deleted.').waitFor();
    assert.equal(aamio.storage.size, 0, 'the encrypted copy goes when the partner has the file');
    assert.equal(aamio.uploads.length, 1);
    assert.ok(!aamio.uploads[0].bytes.includes(pasted.subarray(0, 100)));
    assert.ok(!aamio.log.includes('open text'));
    return [a, b];
  },

  // The start: one shows the contact card, the other opens its link, compares the key and writes. Everything is sealed,
  // the first message too, and the conversation takes the card's place.
  // A workflow asks for a yes or a no. Two buttons stand where the typed answer was explained, on the screen by themselves,
  // and one press sends what the workflow waits for to the address of that question.
  async question(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'small');
    const flow = await workflow(browser, aamio, link);
    // A press in the same moment as the question arrives was not an answer to it.
    await a.evaluate(() => new MutationObserver((_, watch) => {
      const button = document.querySelector('#talk .try-question button');
      if (!button) return;
      watch.disconnect();
      button.click();
      window.pressedTooSoon = true;
    }).observe(document.getElementById('talk-log'), { childList: true, subtree: true }));
    const words = 'We are four tripods short. Should we check the second warehouse?';
    const first = await flow.ask(words);
    await reads(a, words);
    assert.ok(await a.evaluate(() => window.pressedTooSoon));
    assert.deepEqual(await answerButtons(a).allTextContents(), ['Yes', 'No']);
    assert.match(await a.textContent('.try-question .try-left'), /^[12]:\d\d left$/);
    assert.doesNotMatch(await a.innerText('#talk-log'), /Reply|Answer/, 'nothing says how to type the answer');
    assert.equal(await a.getByRole('group', { name: words }).count(), 1, 'the buttons say what they answer');
    for (const button of await answerButtons(a).all()) assert.ok((await button.boundingBox()).height >= 44, 'a finger hits it');
    assert.deepEqual(await flow.answers(first.w), [null, 0]);
    await readQuestion();
    await answerButtons(a).first().focus();
    await a.keyboard.press('Enter');
    await questionSays(a, 'You answered Yes.');
    assert.equal(await answerButtons(a).count(), 0);
    assert.equal(await a.evaluate(() => document.activeElement.className), 'try-file-status', 'the keyboard keeps its place');
    assert.deepEqual(await flow.answers(first.w), ['YES', 1]);
    assert.doesNotMatch(await a.innerText('#talk-log'), /Sent as/, 'Auto leaves the code out');
    // The next question from the same workflow has an address and an answer of its own.
    const second = await flow.ask('Order four new ones?');
    await reads(a, 'Order four new ones?');
    await readQuestion();
    await answerButtons(a).nth(1).click();
    await questionSays(a, 'You answered No.');
    assert.deepEqual([await flow.answers(first.w), await flow.answers(second.w)], [['YES', 1], ['NO', 1]]);
    // Sent in the open it is an ordinary message, and the words say how to type the answer.
    const { code } = await flow.ask('In the open?', false);
    await reads(a, `Reply ${code} YES or ${code} NO within 120 seconds.`);
    assert.equal(await answerButtons(a).count(), 0);
    // Above a keyboard there is no room for all of the box. The buttons and the field are what has to be seen.
    // The last two have four pixels to spare, and in the last one nobody writes and the field stands too low. The page goes
    // there once and stands still, and has not gone further than it stays.
    let both = 0; // The question and the field.
    const tight = () => a.evaluate((high) => Math.round(innerHeight - document.querySelector('.site-header').getBoundingClientRect().bottom - high - 12 - 4), both);
    for (const [taken, how, low] of [[275, {}], [315, { lifted: 40, safari: false }], [0, {}], [0, {}, true]]) {
      await keyboardUp(a, taken || await tight(), how);
      await a.evaluate(() => {
        const real = window.really ||= window.scrollTo;
        window.went = [];
        window.scrollTo = (where) => { went.push(Math.round(where.top)); real.call(window, where); };
      });
      if (low) await a.evaluate(() => { document.activeElement.blur(); scrollBy({ top: -30, behavior: 'instant' }); });
      await flow.ask('Above the keyboard?');
      await a.waitForFunction(() => document.querySelector('#talk-log > :last-child .try-talk-words').textContent === 'Above the keyboard?');
      await pause(700);
      await aboveKeyboard(a, ['#talk-log > :last-child .try-question', '#talk-text'], `a question, ${JSON.stringify(how)}`);
      if (!taken) await pause(1200);
      const went = await a.evaluate(() => went.concat(Math.round(scrollY)));
      assert.ok(went.length < 3 && Math.max(...went) - went.at(-1) < 2, `a question, ${JSON.stringify(how)}: the page goes there once: ${went}`);
      const [row, head] = await a.evaluate(() => [document.querySelector('#talk-log > :last-child .try-question').getBoundingClientRect().top, document.querySelector('.site-header').getBoundingClientRect().bottom]);
      assert.ok(row >= head, `a question, ${JSON.stringify(how)}: its buttons at ${row} are behind the header, ${head}`);
      both = await a.evaluate(() => {
        const line = document.querySelector('#talk-log > :last-child');
        const high = document.querySelector('#talk-write').getBoundingClientRect().bottom - line.getBoundingClientRect().top;
        line.remove();
        return high;
      });
    }
    await keyboardUp(a, 0);
    // A long question is all there, with the buttons in sight below it. Then the time to answer ends, for this one while
    // someone looks at it, and for the next while the answer is on its way.
    const long = 'One more thing. '.repeat(160) + 'Still there?';
    await flow.ask(long);
    await a.waitForFunction((text) => document.querySelector('#talk-log > :last-child .try-talk-words').textContent === text, long);
    await buttonsShow(a);
    const late = await flow.ask('In time?');
    await reads(a, 'In time?');
    await a.route('https://aamio.at/' + late.w, async (route) => {
      if (route.request().method() === 'POST') await a.evaluate(() => { const real = Date.now; Date.now = () => real() + 130000; });
      return route.fallback();
    });
    await readQuestion();
    await answerButtons(a).last().click();
    await questionSays(a, 'The time is over. Your answer was not confirmed.');
    await a.waitForFunction(() => [...document.querySelectorAll('#talk-log .try-file-status')].at(-2).textContent === 'The time to answer is over.');
    assert.equal(await answerButtons(a).count(), 0);
    await a.click('#mode-custom');
    assert.match(await a.innerText('#talk-log'), new RegExp(`Sent as ${first.code} YES\\.[^]*Sent as ${second.code} NO\\.`));
    return [a, flow.page];
  },

  // The answer goes to who asked, also while the visitor writes to someone else. When it cannot be confirmed it may have
  // arrived, so only the same answer can be sent again, and a workflow that has its answer has closed the question.
  async questionKept(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'computer');
    const b = await device(browser, aamio, 'phone', new URL(link).hash);
    await b.click('#start-write');
    await says(b, 'Hello from the shop');
    await reads(a, 'Hello from the shop');
    await a.click('#mode-custom');
    await a.fill('#talk-text', 'A draft for the shop');
    const flow = await workflow(browser, aamio, link);
    const { w } = await flow.ask('Check the second warehouse?');
    await reads(a, 'Check the second warehouse?');
    assert.deepEqual(await a.locator('#talk-log > :last-child button:visible').allTextContents(), ['Yes', 'No'], 'no other way to answer');
    await a.route('https://aamio.at/' + w, async (route) => {
      const request = route.request();
      if (request.method() !== 'POST') return route.fallback();
      aamio.put(w, request.postData(), request.headers());
      return route.abort();
    });
    await readQuestion();
    await answerButtons(a).nth(1).click();
    await questionSays(a, 'Could not confirm your answer. It may have arrived');
    assert.deepEqual(await answerButtons(a).allTextContents(), ['Send No again']);
    assert.deepEqual(await flow.answers(w), ['NO', 1]);
    await a.unroute('https://aamio.at/' + w);
    await flow.finish(w);
    await answerButtons(a).click();
    await questionSays(a, 'This question is closed. Your answer was not confirmed.');
    assert.equal(await answerButtons(a).count(), 0);
    // A workflow that is stopped takes no answer, and none is left in an inbox nobody reads. The last one stops before
    // this tab has seen its inbox.
    for (const [words, unseen, closed] of [['And the third one?', false, 2], ['And the fourth one?', true, 3]]) {
      if (unseen) await a.route('https://aamio.at/*/gate', (route) => route.abort());
      const stopped = await flow.ask(words);
      await reads(a, words);
      if (unseen) await a.unroute('https://aamio.at/*/gate');
      await flow.finish(stopped.w);
      await readQuestion();
      await answerButtons(a).first().click();
      await a.waitForFunction((count) => [...document.querySelectorAll('#talk-log .try-file-status')].filter((status) => status.textContent.startsWith('This question is closed.')).length === count, closed);
      assert.ok(!aamio.inboxes.has(w) && !aamio.inboxes.has(stopped.w), 'nothing is sent to a closed inbox');
    }
    assert.equal(await a.inputValue('#talk-text'), 'A draft for the shop');
    assert.ok((await a.getAttribute('#talk-send', 'aria-label')).startsWith('Send to ' + await myLabel(b)), 'the field still writes to the shop');
    assert.equal(await b.locator('#talk-log .is-theirs').count(), 0, 'nobody else gets the answer');
    return [a, b, flow.page];
  },

  // A phone held sideways has a low box, and with large text the question fills more than all of it. The buttons are in
  // sight all the same, also the second time.
  async practiceLow(browser) {
    const aamio = world();
    const page = await device(browser, aamio, 'side', '');
    await page.addStyleTag({ content: '#practice-log .try-talk-words { font-size: 2em; }' });
    await page.click('#start-solo summary');
    await page.click('#start-answer');
    await buttonsShow(page, '#practice-log');
    await readQuestion();
    await page.click('#practice .try-question button');
    await page.click('#practice-again');
    await buttonsShow(page, '#practice-log');
    assert.ok(await page.evaluate(() => { const log = document.getElementById('practice-log'); return log.scrollHeight > log.clientHeight; }), 'the box is too low for all of it');
    assert.deepEqual(aamio.log, []);
    return [page];
  },

  async start(browser, shower = 'computer', scanner = 'phone') {
    const aamio = world();
    const { a, link, key } = await cardShown(browser, aamio, shower);
    const b = await device(browser, aamio, scanner, link.slice(link.indexOf('#')));
    assert.equal(await b.evaluate(() => location.hash), '#start', 'the card is read once and leaves the address bar');
    assert.equal(await b.textContent('#start-owner'), key, 'the same key on both screens');
    await inView(b, ['#start-owner', '#start-write']);
    assert.deepEqual(aamio.log, ['open'], 'reading a card sends nothing and opens nothing');
    await b.click('#start-write');
    await inView(b, ['#talk-text', '#talk-send']);
    await says(b, 'Hei');
    await reads(a, 'Hei');
    assert.ok(await a.isHidden('#start-qr'), 'the card gives its room to the conversation');
    await says(a, 'Hei tilbake');
    await reads(b, 'Hei tilbake');
    await says(b, 'Kryptert hele veien?', { key: true });
    await reads(a, 'Kryptert hele veien?');
    assert.deepEqual(aamio.log, ['open', 'open', 'sealed', 'sealed', 'sealed'], 'the first message is sealed as well');
    return [a, b];
  },
  // The phone shows its card, and the computer opens the link.
  startBack: (browser) => scenarios.start(browser, 'small', 'computer'),

  // Scan a contact card: the camera reads the card on the other screen and stops.
  async startCamera(browser) {
    const aamio = world();
    const { a, link, key } = await cardShown(browser, aamio, 'computer');
    const b = await device(browser, aamio, 'small', '');
    await filming(b, link);
    await b.click('#start-scan');
    await b.waitForSelector('#start-review:visible');
    assert.equal(await b.evaluate(() => window.track.readyState), 'ended', 'the camera stops once the card is read');
    assert.equal(await b.textContent('#start-owner'), key);
    await inView(b, ['#start-owner', '#start-write']);
    assert.deepEqual(aamio.log, ['open']);
    await b.click('#start-write');
    await says(b, 'Skannet!');
    await reads(a, 'Skannet!');
    await says(a, 'Fint');
    await reads(b, 'Fint');
    assert.deepEqual(aamio.log, ['open', 'open', 'sealed', 'sealed']);
    return [a, b];
  },

  // A card that is cut, changed, written another way, out of date or one's own is refused in words, and nothing goes.
  async startLinks(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'computer');
    const fragment = link.slice(link.indexOf('#'));
    const b = await device(browser, aamio, 'phone', '');
    const visit = async (page, value) => {
      await page.evaluate((v) => { location.hash = v; }, value);
      await page.waitForFunction(() => location.hash === '#start');
    };
    const packet = Buffer.from(fragment.slice(6), 'base64url');
    const changed = Buffer.from(packet);
    changed[40] ^= 1;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const twin = fragment.slice(0, -1) + alphabet[alphabet.indexOf(fragment.at(-1)) + 1];
    assert.ok(Buffer.from(twin.slice(6), 'base64url').equals(packet), 'the twin decodes to the same bytes');
    for (const [bad, said] of [[fragment.slice(0, -1), /whole contact card/], [twin, /whole contact card/], [fragment + 'A', /whole contact card/],
      ['#cz01=' + changed.toString('base64url'), /invalid/], ['#CZ01=' + fragment.slice(6), /whole contact card/]]) {
      await visit(b, bad);
      assert.ok(await b.isHidden('#start-review'));
      assert.match(await b.textContent('#start-out'), said);
      await inView(b, ['#start-out']);
    }
    // The card's own tab refuses it and goes on showing it.
    await visit(a, fragment);
    assert.match(await a.textContent('#start-out'), /own contact/);
    assert.ok(await a.isVisible('#start-qr'), 'the card stays on the screen');
    // After its end, and then in time.
    await b.evaluate(() => { const real = Date.now; window.realNow = real; Date.now = () => real() + 601000; });
    await visit(b, fragment);
    assert.match(await b.textContent('#start-out'), /expired/);
    await b.evaluate(() => { Date.now = window.realNow; });
    await visit(b, fragment);
    await b.waitForSelector('#start-review:visible');
    // A card the visitor waited too long with is refused when they write, and nothing goes.
    await b.evaluate(() => { const real = Date.now; Date.now = () => real() + 601000; });
    await b.click('#start-write');
    await b.waitForFunction(() => /expired/.test(document.getElementById('start-out').textContent));
    assert.ok(await b.isHidden('#talk-write'), 'there is no field for an expired card');
    assert.deepEqual(aamio.log, ['open'], 'no link sends anything or opens anything');
    return [a, b];
  },

  // Showing the card again keeps whom the field writes to. Someone new who scans it writes in and never takes the
  // field, the draft stays, and what was written for one never reaches the other (Codex's review, 21 December 2026).
  async startAgain(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'computer');
    const fragment = link.slice(link.indexOf('#'));
    const b = await device(browser, aamio, 'phone', fragment);
    await b.click('#start-write');
    await says(b, 'Hei fra B');
    await reads(a, 'Hei fra B');
    const toB = await a.textContent('#talk-with');
    await a.fill('#talk-text', 'Bare til B');
    await a.click('#start-back');
    await a.click('#start-show');
    await a.waitForSelector('#start-card:visible');
    assert.equal(await a.textContent('#talk-with'), toB, 'the field still writes to B');
    assert.equal(await a.inputValue('#talk-text'), 'Bare til B', 'and keeps the draft');
    const c = await device(browser, aamio, 'small', fragment);
    await c.click('#start-write');
    await says(c, 'Jeg er C');
    await a.waitForFunction(() => document.querySelector('#talk-log').textContent.includes('Jeg er C'));
    assert.equal(await a.textContent('#talk-with'), toB, 'a new writer does not take the field');
    assert.equal(await a.inputValue('#talk-text'), 'Bare til B');
    await a.press('#talk-text', 'Enter');
    await reads(b, 'Bare til B');
    assert.ok(!(await c.textContent('#talk-log')).includes('Bare til B'), 'C never gets what was written for B');
    return [a, b, c];
  },

  // Play as sound, in the band chosen on the card (Admin, 21 December 2026: "audible ... ikke high eller ultra"). The
  // other device listens under Connect by sound, compares the key and writes, and the answer comes in the start's box.
  async startSound(browser) {
    const aamio = world();
    const { a, key } = await cardShown(browser, aamio, 'computer');
    const b = await device(browser, aamio, 'phone', '');
    await b.click('#start-sound');
    await inView(b, ['#start-listen']);
    assert.equal(await b.evaluate(() => location.hash), '#start', 'listening stays in Auto');
    assert.ok(await b.isHidden('#earshot'));
    await b.click('#start-listen');
    await b.waitForSelector('#start-meter:visible');
    // Play as sound opens the bands right under it, and plays nothing before one is chosen (Admin: "kan man ikke trykke
    // på den, så velg?", with Audible as the clear blue choice).
    let encoded = 0;
    a.on('request', (request) => { if (request.url().endsWith('/audio_encode')) encoded++; });
    await a.click('#start-play');
    await inView(a, ['#start-bands [data-band=audible]', '#start-bands [data-band=ultrasound]']);
    assert.equal(await a.getAttribute('#start-play', 'aria-expanded'), 'true');
    assert.ok(await a.evaluate(() => document.querySelector('#start-bands [data-band=audible]').classList.contains('button-primary')), 'Audible is the blue one');
    await pause(300);
    assert.equal(encoded, 0, 'opening the bands plays nothing');
    const asked = a.waitForRequest((request) => request.url().endsWith('/audio_encode'));
    await a.click('#start-bands [data-band=ultrasound]');
    assert.equal((await asked).postDataJSON().mode, 'ultrasound', 'the band chosen on the card');
    assert.equal(await a.getAttribute('#start-bands [data-band=ultrasound]', 'aria-pressed'), 'true');
    await a.waitForFunction(() => /played in the Ultra band/.test(document.getElementById('start-out').textContent));
    assert.equal(await a.inputValue('#earshot-band'), 'ultrasound', 'one band for the tab');
    assert.equal(aamio.card.length, 124);
    await b.click('#start-listen-stop');
    await b.waitForSelector('#start-review:visible');
    assert.equal(await b.textContent('#start-owner'), key);
    await inView(b, ['#start-owner', '#start-write']);
    assert.deepEqual(aamio.log, ['open'], 'the listener has not contacted the sender before checking the key');
    await b.click('#start-write');
    await says(b, 'Hørte deg');
    await reads(a, 'Hørte deg');
    await says(a, 'Fint');
    await reads(b, 'Fint');
    assert.deepEqual(aamio.log, ['open', 'open', 'sealed', 'sealed']);
    assert.equal(await b.evaluate(() => location.hash), '#start');
    return [a, b];
  },

  // No microphone before the explicit listening click, no recording sent on cancellation or navigation.
  async startSoundCancel(browser) {
    const aamio = world();
    const b = await device(browser, aamio, 'small', '#start');
    let uploads = 0;
    b.on('request', (request) => { if (request.url().includes('/audio_decode/')) uploads++; });
    await b.evaluate(() => {
      const media = navigator.mediaDevices;
      const open = media.getUserMedia.bind(media);
      media.getUserMedia = async (options) => {
        window.micRequested = true;
        const stream = await open(options);
        window.mic = stream.getAudioTracks()[0];
        return stream;
      };
    });
    await b.click('#start-sound');
    await inView(b, ['#start-listen']);
    assert.ok(!await b.evaluate(() => window.micRequested));
    const start = async () => {
      await b.click('#start-listen');
      await b.waitForSelector('#start-meter:visible');
      await inView(b, ['#start-listen-cancel', '#start-meter', '#start-out']);
      assert.equal(await b.evaluate(() => window.mic.readyState), 'live');
    };
    const stopped = async () => {
      await b.waitForFunction(() => window.mic.readyState === 'ended');
      assert.ok(await b.isHidden('#start-meter'));
      assert.equal(uploads, 0);
    };
    await start();
    await b.click('#start-listen-cancel');
    await stopped();
    assert.match(await b.textContent('#start-out'), /Cancelled/);
    await start();
    await b.evaluate(() => window.putAway(true));
    await stopped();
    await b.evaluate(() => window.putAway(false));
    await start();
    await b.evaluate(() => { location.hash = '#earshot'; });
    await stopped();
    await b.waitForSelector('#earshot-listen:visible');
    // Returning from a late permission prompt must not restart a discarded capture or expose a new stream.
    await b.evaluate(() => {
      const media = navigator.mediaDevices;
      const open = media.getUserMedia;
      window.mic = null;
      media.getUserMedia = (options) => new Promise((resolve) => {
        window.grant = () => resolve(open(options));
      });
      location.hash = '#start';
    });
    await b.click('#start-sound');
    await b.click('#start-listen');
    await b.waitForFunction(() => !!window.grant);
    await b.click('#start-back');
    await b.evaluate(() => window.grant());
    await b.waitForFunction(() => !!window.mic);
    await stopped();
    assert.ok(await b.isVisible('#start-choose'));
    assert.deepEqual(aamio.log, []);
    return [b];
  },

  // A decoded packet needs the same signature as the QR card, even if the decoder reports success.
  async startSoundChanged(browser) {
    const aamio = world();
    const { a } = await cardShown(browser, aamio, 'computer');
    await a.click('#start-play');
    await a.click('#start-bands [data-band=audible]');
    await a.waitForFunction(() => /has played/.test(document.getElementById('start-out').textContent));
    aamio.card[70] ^= 1;
    const b = await device(browser, aamio, 'phone', '');
    await b.click('#start-sound');
    await b.click('#start-listen');
    await b.waitForFunction(() => parseFloat(document.getElementById('start-elapsed').textContent) > 0);
    await b.click('#start-listen-stop');
    await b.waitForSelector('#start-out.is-bad');
    assert.match(await b.textContent('#start-out'), /signature/);
    assert.ok(await b.isHidden('#start-review'));
    assert.ok(await b.isVisible('#start-listen'));
    assert.deepEqual(aamio.log, ['open']);
    return [a, b];
  },

  // A card that comes by link while the camera looks for one stops the camera.
  async startScanLink(browser) {
    const aamio = world();
    const { a, link, key } = await cardShown(browser, aamio, 'computer');
    const b = await device(browser, aamio, 'phone', '');
    await filming(b, 'https://example.com/not-a-card');
    await b.click('#start-scan');
    await b.waitForFunction(() => /not an aamio contact card/.test(document.getElementById('start-out').textContent));
    assert.equal(await b.evaluate(() => window.track.readyState), 'live');
    await b.evaluate((value) => { location.hash = value; }, link.slice(link.indexOf('#')));
    await b.waitForSelector('#start-review:visible');
    assert.equal(await b.evaluate(() => window.track.readyState), 'ended', 'the camera stops when a card comes by link');
    assert.ok(await b.isHidden('#start-camera'));
    assert.equal(await b.textContent('#start-owner'), key);
    return [a, b];
  },

  // With less than two minutes left on the inbox, a new card asks first, and the inbox closes only after yes.
  async startLate(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'computer');
    const first = [...aamio.inboxes.keys()][0];
    await a.evaluate(() => { const real = Date.now; Date.now = () => real() + 490000; });
    await a.click('#start-back');
    await a.click('#start-show');
    await a.waitForSelector('#start-confirm:visible');
    await inView(a, ['#start-confirm-yes', '#start-confirm-no']);
    assert.deepEqual(aamio.log, ['open'], 'nothing opens before the visitor answers');
    await a.click('#start-confirm-no');
    assert.ok(await a.isHidden('#start-confirm'));
    await a.click('#start-show');
    await a.waitForSelector('#start-confirm:visible');
    await pause(300);
    assert.ok(aamio.inboxes.has(first), 'the inbox is kept until yes');
    await a.click('#start-confirm-yes');
    await a.waitForSelector('#start-card:visible');
    for (let i = 0; i < 60 && aamio.inboxes.has(first); i++) await pause(50);
    assert.ok(!aamio.inboxes.has(first), 'the old inbox closed after yes');
    assert.deepEqual(aamio.log, ['open', 'open']);
    assert.notEqual(await a.textContent('#start-url'), link, 'a new card for the new inbox');
    return [a];
  },

  // A signed CZ01 contact by sound: the key is checked first, the words go sealed, and an old contact is refused.
  async cardputer(browser) {
    const aamio = world();
    const [a, b] = await Promise.all([device(browser, aamio, 'computer', '#earshot'), device(browser, aamio, 'small', '#earshot')]);
    if (await a.isVisible('[data-role=play]')) await a.click('[data-role=play]');
    await a.click('#earshot-player-tools details summary:has-text("Cardputer")');
    await a.click('#earshot-device-play');
    await a.waitForFunction(() => document.getElementById('earshot-play-out').textContent.startsWith('CZ01 played'));
    assert.equal(aamio.card.length, 124);
    assert.equal(aamio.card.subarray(0, 4).toString(), 'CZ01');
    await b.click('#earshot-listen');
    await pause(700);
    await b.locator('#earshot-listen-stop').click({ timeout: 1000 }).catch(() => {});
    await b.waitForSelector('#device-write:visible');
    assert.ok(await b.textContent('#device-owner') === (await a.textContent('#poke-link')).split('#key=')[1], 'device owner matches');
    assert.ok(await b.textContent('#earshot-heard-card') === await a.textContent('#poke-link'), 'device contact matches');
    assert.deepEqual(aamio.log, ['open']);
    await b.click('#device-write');
    assert.deepEqual(aamio.log, ['open']);
    // Leaving a verified contact on screen does not keep it valid.
    await b.evaluate(() => { const real = Date.now; window.realNow = real; Date.now = () => real() + 720000; });
    await b.fill('#talk-text', 'Too late');
    await b.click('#talk-send');
    await b.waitForFunction(() => document.getElementById('talk-out').textContent.includes('expired'));
    assert.deepEqual(aamio.log, ['open']);
    await b.evaluate(() => { Date.now = window.realNow; });
    await says(b, 'Blåbærsyltetøy!');
    await reads(a, 'Blåbærsyltetøy!');
    await says(a, 'ÆØÅ og æøå');
    await reads(b, 'ÆØÅ og æøå');
    assert.deepEqual(aamio.log, ['open', 'open', 'sealed', 'sealed']);
    return [a, b];
  },

  // A poke link pasted in QRcast opens the form for that key, and nothing goes out before the visitor agrees.
  async deviceLink(browser) {
    const aamio = world();
    const [a, b] = await Promise.all([device(browser, aamio, 'computer', '#earshot'), device(browser, aamio, 'phone', '#qrcast')]);
    const link = await a.textContent('#poke-link');
    assert.equal(link.length, 78);
    await b.click('#qr-paste > summary');
    const wrong = link.replace(/\/([a-f0-9])(?=[a-f0-9]{7}#key=)/, (_, c) => c === '0' ? '/1' : '/0');
    await b.fill('#qr-input-card', wrong);
    await b.click('#qr-check');
    await b.waitForSelector('#qr-out.is-bad');
    await b.fill('#qr-input-card', link);
    await b.click('#qr-check');
    await b.waitForSelector('#poke-form:visible');
    assert.ok(await b.inputValue('#poke-target') === link, 'the intended contact is selected');
    assert.equal(await b.isChecked('#poke-consent'), false);
    assert.deepEqual(aamio.log, []);
    await b.check('#poke-consent');
    await b.click('#poke-send');
    await b.waitForFunction(() => document.getElementById('poke-form').hidden);
    assert.deepEqual(aamio.log, ['open', 'public post']);
    assert.deepEqual(aamio.posts[0].tags, ['poke.' + link.split('/').pop().slice(0, 8)]);
    return [a, b];
  },

  // The same by camera, and the device answers in the conversation.
  async deviceCamera(browser) {
    const aamio = world();
    const b = await device(browser, aamio, 'small', '#qrcast');
    // The QR code as a Cardputer ADV draws it for the CZ01 test key. Version 4-L, byte mode.
    const link = 'https://poke.aamio.at/e37abcd7#key=Md6-VdN8cidosTcTHKpghwgLLgtguUvXhdFFdc-kmLw';
    const rows = [
      '111111100001010110111101001111111',
      '100000101110001101100000101000001',
      '101110100111100110000111101011101',
      '101110101111111001011010101011101',
      '101110100001000111110101001011101',
      '100000101110011110100110001000001',
      '111111101010101010101010101111111',
      '000000000100001010011100100000000',
      '111110111011111101010000110101010',
      '011000010111101010101111001000111',
      '000111110010001110000010011001010',
      '100001011111100010101111010100100',
      '000110100100111111000000010111000',
      '101010010101000011111101101000011',
      '001110110110111101000000001000010',
      '001111011100001100011111110100100',
      '100000101010111001001010010110010',
      '000011010001001010001001101001011',
      '100010101110101111101000011111010',
      '111001001001001010001110011010100',
      '101111111100101100010010100110010',
      '100100011100001010010101001101011',
      '100110101110101100000110011001010',
      '101111011011001100111111001001100',
      '100000101110111111001011111111001',
      '000000001010001010110010100010101',
      '111111101010111111100101101010110',
      '100000100010000000001110100011101',
      '101110101010101000000000111110011',
      '101110101001011110011010110111000',
      '101110101110100100001111101001010',
      '100000101000100100101111000011100',
      '111111101001111000010111110110010',
    ];
    await b.evaluate((code) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = (33 + 8) * 8;
      const ctx = canvas.getContext('2d');
      navigator.mediaDevices.getUserMedia = async () => {
        const stream = canvas.captureStream(5);
        window.track = stream.getVideoTracks()[0];
        const timer = setInterval(() => {
          if (!stream.active) return clearInterval(timer);
          ctx.fillStyle = 'white';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = 'black';
          code.forEach((row, y) => [...row].forEach((dot, x) => {
            if (dot === '1') ctx.fillRect((4 + x) * 8, (4 + y) * 8, 8, 8);
          }));
        }, 75);
        return stream;
      };
    }, rows);
    await b.click('#qr-camera');
    await b.waitForSelector('#poke-form:visible');
    assert.equal(await b.evaluate(() => window.track.readyState), 'ended');
    assert.ok(await b.inputValue('#poke-target') === link, 'the intended contact is selected');
    assert.equal(await b.isChecked('#poke-consent'), false);
    assert.deepEqual(aamio.log, []);
    assert.ok(await b.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await b.check('#poke-consent');
    await b.click('#poke-send');
    await b.waitForFunction(() => document.getElementById('poke-form').hidden);
    // Return the first answer with the ADV's key and message fields, over the in-memory service.
    await b.evaluate(async (post) => {
      const { Aamio, Keys, hashPrefix } = await import('aamio');
      const keys = new Keys(new Uint8Array(32).fill(23));
      const client = new Aamio({ keys });
      const thread = await client.open({ ttl: 600 });
      await client.send(post.w, { text: 'Hei fra ADV!', reply_to: thread.w, from: hashPrefix(keys.public), post: post.id }, { encryptTo: post.key });
    }, aamio.posts[0]);
    await reads(b, 'Hei fra ADV!');
    await says(b, 'Ærlig talt!');
    assert.deepEqual(aamio.log, ['open', 'public post', 'open', 'sealed', 'sealed']);
    return [b];
  },

  // One plays, the other listens, and they go on where they are.
  async sound(browser, player = 'phone', listener = 'computer') {
    const aamio = world();
    const [a, b] = await Promise.all([device(browser, aamio, player, '#earshot'), device(browser, aamio, listener, '#earshot')]);
    await played(a);
    assert.equal(aamio.qr.calls, 0, 'playing a card needs no QR service');
    assert.ok(await a.isVisible('#talk-empty'), 'the box says that it waits');
    assert.ok(await a.isHidden('#talk-write'), 'there is no one to write to yet');
    // A break in the network ends neither the card nor its inbox. Both say so for as long as it lasts.
    if (player === 'phone') {
      const way = await onTheWay(a);
      way.instead = breaks;
      await saysAway(a);
      await saysAway(a, '#earshot-play-out');
      way.instead = null;
      await a.waitForFunction(() => !document.querySelector('#talk-away').textContent && document.querySelector('#earshot-play-out').textContent.startsWith('The card has played'));
    }
    await heard(b);
    assert.equal(await b.inputValue('#talk-text'), 'Hello, I heard your card.');
    assert.deepEqual(aamio.log, ['open'], 'hearing a card sends nothing and opens nothing');
    await b.click('#talk-send');
    await reads(a, 'Hello, I heard your card.');
    assert.ok(await a.isHidden('#earshot-play'), 'the card’s controls give their room to the conversation');
    await says(a, 'Hi, I hear you too.');
    await reads(b, 'Hi, I hear you too.');
    // An answer that comes while the next line is being written does not take it away.
    await b.fill('#talk-text', 'Half a line');
    await says(a, 'Are you writing?', { key: true });
    await reads(b, 'Are you writing?');
    assert.equal(await b.inputValue('#talk-text'), 'Half a line');
    await b.press('#talk-text', 'Enter');
    await reads(a, 'Half a line');
    for (const words of ['One more', 'And one that is long enough to take two or three lines on the screen of a phone', 'Last']) {
      await says(b, words, { key: true });
      await reads(a, words);
    }
    assert.deepEqual(aamio.log, ['open', 'open', 'scope post', ...Array(6).fill('sealed')], 'the first words go through the card, and everything after is sealed');
    assert.equal(aamio.inboxes.size, 2);
    assert.ok([...aamio.inboxes.values()].every((inbox) => inbox.ttl > 3500), 'both can answer for as long as the card lasts');
    return [a, b];
  },
  // The same with the roles turned, on the smallest phone.
  back: (browser) => scenarios.sound(browser, 'computer', 'small'),

  // Each question is answered by itself, one of them with words the bot's owner approved. The next question about an answer
  // is one press away.
  async bot(browser, screen = 'phone') {
    const aamio = world();
    const [a, b] = await Promise.all([device(browser, aamio, screen, '#ask-a-model'), device(browser, aamio, 'computer', '')]);
    const link = await ownBot(b);
    const answered = async (words, says) => {
      await a.waitForFunction((text) => document.getElementById('ask-answer').textContent === text, words);
      await a.waitForFunction(() => !document.getElementById('ask-send').disabled);
      assert.ok((await a.innerText('#ask-out')).endsWith(says), await a.innerText('#ask-out'));
      await inView(a, ['#ask-answer', '#ask-more']);
    };
    await a.selectOption('#ask-partner', 'mine');
    await a.fill('#ask-key', link);
    assert.ok(await a.isHidden('#ask-along-row') && await a.isHidden('#ask-more'));
    await a.fill('#ask-question', 'What does a wheel change cost?');
    const before = aamio.log.length;
    await a.click('#ask-send');
    // The page asks once whether to trust the bot, right under the button that was pressed, and a yes sends the question.
    await inView(a, ['#ask-question', '#ask-send', '#ask-confirm-yes']);
    assert.deepEqual([aamio.log.length, await a.evaluate(() => document.activeElement.id)], [before, 'ask-confirm-no']);
    await a.click('#ask-confirm-yes');
    await answered('240 kroner per wheel.', 'It says its owner wrote this answer and no model was used.');
    // One press: the field is empty and ready to write in, and what goes along is said right by it.
    await a.click('#ask-more');
    await inView(a, ['#ask-question', '#ask-along-row', '#ask-send']);
    assert.deepEqual(await a.evaluate(() => [document.activeElement.id, document.activeElement.value, document.getElementById('ask-along').checked]), ['ask-question', '', true]);
    await a.keyboard.type('What do four wheels cost?');
    await a.click('#ask-along-see summary');
    const both = 'Q: What does a wheel change cost?\nA: 240 kroner per wheel.\n\nWhat do four wheels cost?';
    assert.equal(await a.textContent('#ask-along-text'), both);
    await a.click('#ask-send');
    await answered('960 kroner.', 'It says gemma4:e4b wrote this.');
    // The next one goes alone unless the visitor says otherwise, and the bot gives its owner's words again.
    assert.ok(!await a.isChecked('#ask-along') && await a.isHidden('#ask-along-see'));
    await a.fill('#ask-question', 'What does a wheel change cost?');
    await a.click('#ask-send');
    await answered('240 kroner per wheel.', 'no model was used.');
    assert.deepEqual(await b.evaluate(() => [window.received, window.botStopped]), [['What does a wheel change cost?', both, 'What does a wheel change cost?'], undefined]);
    assert.ok(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'everything fits across the screen');
    assert.equal(aamio.inboxes.size, 1, 'every question closed its own inbox, and the door is left');
    assert.ok(aamio.posts.every((post) => post.gone), 'no contact request is left on the board');
    // Another bot gets nothing of this.
    await a.selectOption('#ask-partner', 'public');
    assert.ok(await a.isHidden('#ask-along-row') && await a.isHidden('#ask-more'));
    return [a, b];
  },
  botSmall: (browser) => scenarios.bot(browser, 'small'),
  botComputer: (browser) => scenarios.bot(browser, 'computer'),

  // The link others get to a bot. It names who is asked, leaves the address at once and sends nothing by itself.
  async botLink(browser, screen = 'small') {
    const aamio = world();
    const b = await device(browser, aamio, 'computer', '');
    const link = await ownBot(b);
    const before = aamio.log.length;
    const [prefix, key] = link.slice('https://poke.aamio.at/'.length).split('#key=');
    const hash = `#ask-a-model&to=${prefix}&key=${key}`;
    const leaked = [];
    const a = await device(browser, { route: (route) => {
      const req = route.request();
      if ([req.url(), JSON.stringify(req.headers()), req.postData()].some((v) => v?.includes(key))) leaked.push(req.url().slice(0, 40));
      return aamio.route(route);
    } }, screen, hash);
    const seen = (page) => page.evaluate(() => {
      const $ = (id) => document.getElementById(id);
      return { at: location.hash, who: $('ask-partner').selectedOptions[0].textContent, bot: $('ask-key').value, question: $('ask-question').value, asks: !$('ask-confirm').hidden,
        owner: ['ask-setup', 'ask-share'].filter((id) => $(id).offsetParent) };
    });
    const visit = (page, fragment) => page.evaluate((value) => new Promise((done) => {
      window.addEventListener('hashchange', () => setTimeout(done), { once: true });
      location.hash = value;
    }), fragment);
    const press = async () => {
      await a.click('#ask-send');
      await inView(a, ['#ask-question', '#ask-send', '#ask-confirm-yes']);
    };
    const chosen = { at: '#ask-a-model', who: 'My bot (from the link)', bot: link, question: '', asks: false, owner: [] };
    await a.waitForLoadState('load');
    await pause(300);
    assert.deepEqual(await seen(a), chosen);
    // The smallest phone has room for the question and its button. Some keys take a line more than others there.
    await inView(a, [...(screen === 'small' ? [] : ['#ask-key']), '#ask-question', '#ask-send']);
    assert.ok(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'everything fits across the screen');
    // Whether to trust the bot is still for the visitor to say.
    await a.fill('#ask-question', 'What does a wheel change cost?');
    await press();
    await a.click('#ask-confirm-no');
    assert.deepEqual([(await seen(a)).asks, await a.evaluate(() => document.activeElement.id)], [false, 'ask-send']);
    // A link that is broken names nobody, and takes neither the words in the field nor the visitor to the steps for owners.
    const asking = { ...chosen, question: 'What does a wheel change cost?' };
    const wrong = prefix.slice(0, 7) + (prefix.endsWith('0') ? '1' : '0');
    for (const bad of [hash.replace(prefix, wrong), hash.slice(0, -1), hash.replace('&key=', '%26key='), hash.replace('model&', 'model?'),
      '#ask-a-model&to=' + prefix, '#ask-a-model&key=' + key, '#ASK-A-MODEL&to=' + prefix]) {
      await press();
      await visit(a, bad);
      assert.deepEqual(await seen(a), { ...asking, bot: '' }, bad.replace(key, 'KEY'));
      assert.match(await a.textContent('#ask-prefix.is-bad'), /Ask its owner for the link again/);
      await inView(a, ['#ask-key', '#ask-prefix']);
      await visit(a, hash);
      assert.deepEqual(await seen(a), asking);
    }
    assert.deepEqual([aamio.log.length, leaked], [before, []], 'a link opens nothing and sends nothing');
    // A question that is out keeps its bot. Nobody answers for the public one here.
    await a.selectOption('#ask-partner', 'public');
    const other = await a.textContent('#poke-link');
    await a.selectOption('#ask-partner', 'mine');
    await a.fill('#ask-key', other);
    await press();
    await a.click('#ask-confirm-yes');
    await a.waitForFunction(() => /where to ask/.test(document.getElementById('ask-out').textContent));
    await visit(a, hash);
    assert.deepEqual(await a.evaluate(() => [document.getElementById('ask-key').value, location.hash]), [other, '#ask-a-model']);
    assert.match(await a.textContent('#ask-out'), /Open the link again afterwards/);
    await inView(a, ['#ask-out']);
    await a.click('#ask-stop');
    await a.waitForFunction(() => !document.getElementById('ask-send').disabled);
    const own = await seen(a);
    assert.deepEqual([own.who, own.owner], ['My bot', ['ask-setup', 'ask-share']], 'whoever puts a bot in the field has what its owner needs');
    await visit(a, hash);
    assert.deepEqual(await seen(a), asking);
    // A yes to one bot is not a yes to another.
    await press();
    await a.click('#ask-confirm-yes');
    await a.waitForFunction(() => document.getElementById('ask-answer').textContent === '240 kroner per wheel.');
    assert.deepEqual(leaked, [], 'the whole key of the bot is never sent');
    await a.waitForFunction(() => !document.getElementById('ask-send').disabled);
    // Neither a reload nor another view brings the link back.
    await a.reload();
    await a.waitForFunction(() => window.__tryAamioLoaded);
    assert.deepEqual(await a.evaluate(() => [location.hash, document.getElementById('ask-key').value]), ['#ask-a-model', '']);
    // The page's own reader takes the same link as a QR code.
    const c = await device(browser, aamio, 'phone', '');
    await filming(c, 'https://aisense.no/try-aamio' + hash);
    await c.click('#start-scan');
    await c.waitForSelector('#ask-custom:visible');
    assert.deepEqual(await seen(c), chosen);
    assert.equal(await c.evaluate(() => window.track.readyState), 'ended', 'the camera stops');
    return [a, b, c];
  },
  botLinkPhone: (browser) => scenarios.botLink(browser, 'phone'),
  botLinkComputer: (browser) => scenarios.botLink(browser, 'computer'),

  // In another view the words come as a notice, and the conversation is one press away.
  async elsewhere(browser) {
    const aamio = world();
    const [a, b] = await Promise.all([device(browser, aamio, 'phone', '#earshot'), device(browser, aamio, 'computer', '#earshot')]);
    await played(a);
    await heard(b);
    await b.click('#talk-send');
    await reads(a, 'Hello, I heard your card.');
    for (const page of [a, b]) await page.click('#tab-files');
    await b.click('#tab-earshot');
    await says(b, 'Where did you go?');
    await notice(a).waitFor({ state: 'visible' });
    assert.ok((await notice(a).innerText()).includes('Where did you go?'), 'the notice has the words');
    assert.ok(await a.isVisible('#tab-earshot .try-unread'), 'and the view it came to is marked');
    assert.ok(await a.isVisible('#files'), 'no view changes by itself');
    await notice(a).locator('.try-notice-go').click();
    await reads(a, 'Where did you go?');
    assert.ok(await a.isHidden('#tab-earshot .try-unread'));
    // By the view's own button as well, without the notice.
    await a.click('#tab-ask-a-model');
    await says(b, 'And now?');
    await notice(a).waitFor({ state: 'visible' });
    await a.click('#tab-earshot');
    await reads(a, 'And now?');
    // Messages holds the same conversation, since it is the tab's one inbox.
    await a.click('#tab-another-device');
    await a.waitForFunction(() => { const box = document.querySelector('#talk-write').getBoundingClientRect(); return box.height > 0 && box.bottom <= innerHeight; });
    await says(b, 'In Messages too');
    await reads(a, 'In Messages too');
    // Writing somewhere else is not interrupted.
    await b.click('#tab-ask-a-model');
    await b.click('#tab-earshot');
    await b.evaluate(() => { window.putAway(true); });
    await says(a, 'While you were away');
    await b.waitForFunction(() => document.title.startsWith('(1) '));
    await b.evaluate(() => { window.putAway(false); });
    await reads(b, 'While you were away');
    assert.ok(!(await b.title()).startsWith('('), 'the count goes from the title');
    return [a, b];
  },

  // A QR code from one to the other: the phone comes with the address, and both can answer.
  async code(browser) {
    const aamio = world();
    const a = await device(browser, aamio, 'computer', '#another-device');
    await a.click('#recv-open');
    await a.waitForSelector('#recv-w:visible');
    await a.waitForSelector('#recv-qr[data-source="service"]:visible');
    assert.equal(await qrText(a, '#recv-qr'), 'https://aisense.no/try-aamio#another-device&to=' + await a.textContent('#recv-w'),
      'the inbox code from the QR code service holds the link');
    const b = await device(browser, aamio, 'phone', '#another-device&to=' + await a.textContent('#recv-w'));
    assert.ok(await b.evaluate(() => { const box = document.getElementById('send-go').getBoundingClientRect(); return box.top > 0 && box.bottom <= innerHeight; }), 'the form is ready on the screen');
    assert.equal(aamio.log.length, 1, 'a link opens and sends nothing');
    await b.fill('#send-text', 'Hello from the phone');
    await b.click('#send-go');
    await reads(a, 'Hello from the phone');
    assert.ok(await a.isHidden('#recv-qr'), 'the QR code has done its work');
    await says(a, 'Hello from the computer');
    await reads(b, 'Hello from the computer');
    assert.ok(await b.isHidden('#talk-recipients'), 'learning the key for the address does not add a second recipient');
    assert.ok(await b.isHidden('#send-form') && await b.isHidden('#send-to'), 'one field to write in, and it is under the conversation');
    await b.click('button[data-view=inbox]');
    await says(b, 'From the other view');
    await reads(a, 'From the other view');
    // Another writer never takes the field, and what is written to one never goes to the other.
    await a.fill('#talk-text', 'Only for the phone');
    aamio.put(await a.textContent('#recv-w'), JSON.stringify({ text: 'I am someone else', reply_to: 'b'.repeat(20) }));
    await a.waitForFunction(() => document.querySelector('#talk-log').textContent.includes('someone else'));
    const to = await a.textContent('#talk-with');
    assert.equal(await a.inputValue('#talk-text'), 'Only for the phone');
    await a.locator('#talk-log button:visible', { hasText: 'Answer' }).click();
    assert.equal(await a.textContent('#talk-with'), 'with ' + 'b'.repeat(20));
    assert.equal(await a.inputValue('#talk-text'), '');
    await a.locator('#talk-log button:visible', { hasText: 'Answer' }).click();
    assert.equal(await a.textContent('#talk-with'), to);
    assert.equal(await a.inputValue('#talk-text'), 'Only for the phone');
    await a.press('#talk-text', 'Enter');
    await reads(b, 'Only for the phone');
    return [a, b];
  },

  // Someone has scrolled away from the field to read, and the field is still in focus. A new line leaves them there, with a
  // notice where they can see it, also above a phone's keyboard. Whoever still sees the field goes on writing above it.
  async readerStays(browser) {
    const one = async (screen, keys, pages = 0) => {
      const aamio = world();
      const { a, link } = await cardShown(browser, aamio, 'computer');
      const b = await device(browser, aamio, screen, new URL(link).hash);
      const what = `${screen}, ${JSON.stringify(keys)}`;
      await b.click('#start-write');
      await says(b, 'First');
      await reads(a, 'First');
      await says(a, 'Hello');
      await reads(b, 'Hello');
      await b.click('#talk-text');
      await b.fill('#talk-text', 'Keep this draft');
      if (keys) await keyboardUp(b, keys.high || 250, keys);
      const byHand = async (by) => {
        if (keys) await finger(b, by);
        else if (pages && by < -100) for (let left = pages; left; left--) await b.keyboard.press('PageUp', { delay: 200 });
        else {
          // Beside the lines, which would take the wheel for themselves.
          await b.mouse.move(4, 400);
          await b.mouse.wheel(0, by);
        }
        await pause(150);
      };
      // A little nudge by hand leaves the field in sight. It is where they write, so the page follows the next line there,
      // also a long one that pushes the field out of sight at once. That is while the box still grows with its lines.
      const both = ['#talk-log > :last-child', '#talk-write'];
      const formAt = () => b.evaluate(() => document.querySelector('#talk-write').getBoundingClientRect().top + scrollY);
      await byHand(-20);
      await pause(900);
      const from = await formAt();
      for (const words of ['This one is long. The van leaves in five minutes, there is room for one more box in the back, and the keys lie by the door.', 'Short']) {
        await says(a, words);
        await b.waitForFunction((text) => document.querySelector('#talk-log').textContent.includes(text), words);
        await pause(300);
        await (keys ? aboveKeyboard(b, both, `${what}, ${words}`) : inView(b, both));
        assert.equal(await notice(b).count(), 0, `${what}: no notice beside the line itself`);
      }
      assert.ok(await formAt() - from > 60, `${what}: the lines pushed the field down`);
      const stays = async (words) => {
        const before = await b.evaluate(() => scrollY);
        await says(a, words);
        await b.waitForFunction((text) => document.querySelector('#talk-log').textContent.includes(text), words);
        await pause(700);
        const after = await b.evaluate(() => [scrollY, document.activeElement.id]);
        assert.ok(Math.abs(after[0] - before) < 3, `${what}: the reader stays, ${before} -> ${after[0]}`);
        assert.equal(after[1], 'talk-text', `${what}: the field is in focus`);
        await (keys ? noticeAbove(b, 'talk') : notice(b).waitFor());
      };
      const goAway = async (by) => {
        await byHand(by);
        await b.waitForFunction(() => {
          const box = document.querySelector('#talk-write').getBoundingClientRect();
          return box.top > (window.above?.says ?? innerHeight) || box.bottom < (window.above?.top ?? 0);
        }, null, { timeout: 2500 });
        await atRest(b);
      };
      const [up, down] = keys ? [-500, 900] : [-3000, 1200];
      await goAway(up);
      await pause(1000);
      await stays('An update');
      // While the page is on its way under a finger as well.
      await byHand(-20);
      await stays('One more');
      assert.match(await notice(b).innerText(), /\(2\)/);
      const opens = async () => {
        await notice(b).locator('.try-notice-go').click();
        await (keys ? aboveKeyboard(b, both, `${what}, Open`) : inView(b, both));
      };
      await opens();
      if (keys) {
        // A long line has no room beside the field above the keyboard. The press takes the keyboard away a moment later, with
        // the site's header back over the top, and then there is room for all of it.
        await keyboardUp(b, keys.high || 250, keys);
        await goAway(up);
        await stays('One more, and it is long. The van has room for two boxes in the back, the keys lie by the door, and it leaves in five minutes.');
        await opens();
        await keyboardGone(b);
        await aboveKeyboard(b, both, `${what}, the keyboard is gone`);
      }
      assert.equal(await notice(b).count(), 0);
      assert.equal(await b.inputValue('#talk-text'), 'Keep this draft');
      // Whoever sends from further up or down with the keyboard's own key is back at the field, and sees the line that went out,
      // or the words about what stopped it.
      const sends = async (words, by, last, lost = 0) => {
        await b.fill('#talk-text', words);
        if (keys) await keyboardUp(b, keys.high || 250, keys);
        await goAway(by);
        if (lost) await lose(b, lost);
        await b.keyboard.press('Enter');
        await b.waitForFunction(() => !document.querySelector('#talk-send').disabled);
        assert.match(await b.locator(last).last().textContent(), last === '#talk-out' ? /^Stopped\. Their inbox is closed/ : new RegExp(words));
        await (keys ? aboveKeyboard(b, [last, '#talk-write'], `${what}, ${words}`) : inView(b, [last, '#talk-write']));
        if (!lost) return;
        await wasLost(b, words);
        // Whoever puts the keyboard away right after stays where they are.
        const at = await b.evaluate(() => scrollY);
        await keyboardGone(b);
        await pause(900);
        assert.ok(Math.abs(await b.evaluate(() => scrollY) - at) < 3, `${what}: the page stays when the keyboard goes`);
      };
      await sends('Sent from further up', up, '#talk-log > :last-child');
      await sends('Sent from further down', down, '#talk-log > :last-child');
      if (keys) {
        await b.emulateMedia({ reducedMotion: 'no-preference' });
        await sends('Sent while Safari was busy', up, '#talk-log > :last-child', 700);
        await b.emulateMedia({ reducedMotion: 'reduce' });
      }
      const w = await a.textContent('#recv-w');
      aamio.inboxes.delete(w);
      aamio.sweep(w);
      await sends('Stopped from further up', up, '#talk-out');
      await sends('Stopped from further down', down, '#talk-out');
      return [a, b];
    };
    return (await Promise.all([one('small', { lifted: 150 }), one('small', { lifted: 0, high: 281 }), one('phone', { lifted: 150, safari: false }), one('computer', null), one('computer', null, 3)])).flat();
  },

  // Whoever writes while the phone is turned sees the field afterwards as well, on its side and back, and the page goes on
  // following it. Whoever had moved away from it, or moves the page right after, keeps their place.
  async turnedWriting(browser) {
    const one = async (keys) => {
      const aamio = world();
      const { a, link } = await cardShown(browser, aamio, 'computer');
      const b = await device(browser, aamio, 'phone', new URL(link).hash);
      const what = JSON.stringify(keys);
      const turn = (side, how) => turnPhone(b, side ? 'long' : 'phone', side ? 260 : 250, { ...keys, ...how });
      const both = ['#talk-log > :last-child', '#talk-write'];
      const place = () => b.evaluate(() => scrollY);
      await b.click('#start-write');
      await says(b, 'First');
      await reads(a, 'First');
      await says(a, 'Hello');
      await reads(b, 'Hello');
      await b.fill('#talk-text', 'Keep this draft');
      await keyboardUp(b, 250, keys);
      // Too low or too high, and Safari may be busy for longer than a moment. An iPhone Air left the field with its upper 10
      // pixels out of sight, and upright again at the top, without the words above it. Once it also said, before the page had
      // been turned, that 28 pixels were left to see.
      for (const [side, how] of [[true, {}], [false, {}], [true, { behind: 40 }], [false, { behind: -400 }], [true, { behind: 290, busy: 1300 }], [false, { busy: 1300 }],
        [true, { behind: -58 }], [false, { behind: -338 }], [true, { behind: -58, early: 28 }], [false, { behind: -338, early: 28 }]]) {
        await turn(side, how);
        await aboveKeyboard(b, side ? ['#talk-write'] : both, `${what}, turned ${JSON.stringify([side, how])}`);
        await wasLost(b, `${what}, turned`);
        assert.deepEqual(await b.evaluate(() => [document.activeElement.id, document.activeElement.value]), ['talk-text', 'Keep this draft']);
        // A line that comes right after is where they write, with no notice beside it.
        const words = `A line ${side ? 'on the side' : 'upright'} ${JSON.stringify(how)}`;
        await says(a, words);
        await b.waitForFunction((text) => document.querySelector('#talk-log').textContent.includes(text), words);
        await pause(300);
        await aboveKeyboard(b, side ? ['#talk-write'] : both, `${what}, ${words}`);
        assert.equal(await notice(b).count(), 0, `${what}: no notice after ${words}`);
      }
      // Safari can move the page once more when the field was already there, and the first letters come while it is busy.
      await turn(true, { behind: -12, busy: 0 });
      await pause(2200);
      await b.evaluate(() => scrollBy({ top: -160, behavior: 'instant' }));
      await aboveKeyboard(b, ['#talk-write'], `${what}, moved once more`);
      await turn(false);
      await b.evaluate(() => document.activeElement.dispatchEvent(new Event('input', { bubbles: true })));
      await aboveKeyboard(b, both, `${what}, the first letters`);
      // A thumb that slips while the phone is turned changes nothing.
      await turn(true);
      await b.evaluate(() => { for (const hand of ['pointerdown', 'touchmove']) dispatchEvent(new Event(hand)); });
      await aboveKeyboard(b, ['#talk-write'], `${what}, a thumb that slips`);
      await turn(false);
      await aboveKeyboard(b, both, `${what}, upright again`);
      // A finger that moves the page after the turn decides.
      await turn(true, { busy: 0 });
      await pause(700);
      await aboveKeyboard(b, ['#talk-write'], `${what}, before the finger`);
      await finger(b, -400);
      const left = await place();
      await pause(1300);
      assert.equal(await place(), left, `${what}: the page stays where the finger left it`);
      // They read something else now. The phone is turned back, and the page is left alone.
      await turn(false, { behind: 700, busy: 1200 });
      await pause(1500);
      assert.equal(await b.evaluate(() => window.lost), 0, `${what}: nobody asked for the field`);
      await b.evaluate(() => { dispatchEvent(new Event('touchmove')); document.querySelector('#talk-write').scrollIntoView({ block: 'center', behavior: 'instant' }); });
      await pause(400);
      // What stopped a message is said in sight, also when the keyboard's own key is pressed while Safari is busy.
      const w = await a.textContent('#recv-w');
      aamio.inboxes.delete(w);
      aamio.sweep(w);
      await b.fill('#talk-text', 'Is anyone there?');
      await keyboardUp(b, 250, keys);
      await turn(true, { busy: 900 });
      await turn(false, { busy: 900 });
      // Safari tells of its own movement all the while, also between the key and the answer.
      await b.evaluate(() => addEventListener('submit', () => setTimeout(() => whole.dispatchEvent(new Event('scroll'))), { once: true }));
      await b.keyboard.press('Enter');
      await b.waitForFunction(() => !document.querySelector('#talk-send').disabled);
      assert.match(await b.locator('#talk-out').textContent(), /^Stopped\. Their inbox is closed/);
      await aboveKeyboard(b, ['#talk-write', '#talk-out'], `${what}, stopped right after the turn`);
      // The fields of Custom, one line and several.
      await b.evaluate(() => document.activeElement.blur());
      await keyboardGone(b);
      await b.click('#mode-custom');
      for (const [tab, name] of [['#tab-ask-a-model', '#ask-question'], ['#tab-files', '#files-partner']]) {
        await b.click(tab);
        await b.fill(name, 'Some words');
        await keyboardUp(b, 250, { ...keys, name });
        for (const side of [true, false]) {
          await turn(side, { name });
          await aboveKeyboard(b, [name], `${what}, ${name}, ${side}`);
        }
        await b.evaluate(() => document.activeElement.blur());
        await keyboardGone(b);
      }
      // A window on a computer that is made tall and wide again has no keyboard over it. The field is in sight all the while,
      // and the page is not moved.
      await a.click('#talk-text');
      await inView(a, ['#talk-text']);
      await a.evaluate(() => { window.asked = 0; const real = window.scrollTo; window.scrollTo = (...where) => { asked++; real.apply(window, where); }; });
      for (const screen of ['tall', 'computer']) {
        await a.setViewportSize({ width: SCREENS[screen][0], height: SCREENS[screen][1] });
        await pause(700);
        await inView(a, ['#talk-text']);
      }
      assert.equal(await a.evaluate(() => window.asked), 0, `${what}: a window on a computer is left alone`);
      return [a, b];
    };
    return (await Promise.all([one({ lifted: 150 }), one({ lifted: 150, safari: false })])).flat();
  },

  // The browser asks before a tab with an open inbox is loaded anew, or before a link leads away in it, and the same when it
  // is closed, which Playwright does without asking. It asks about nothing else, and whoever stays has lost nothing, not even
  // what came while the question stood there.
  async leaving(browser) {
    const aamio = world();
    const asks = async (page, leave, { meanwhile = async () => {}, stay = true, goes = !stay } = {}) => {
      const asked = [];
      const answer = async (dialog) => {
        asked.push(dialog.type());
        await meanwhile();
        await (stay ? dialog.dismiss() : dialog.accept());
      };
      page.on('dialog', answer);
      await page.evaluate(() => { window.mark = 7; });
      await leave();
      // A new page can take seconds to begin on a machine that looks names up slowly, so one that is due is waited for.
      if (goes) await page.waitForFunction(() => window.mark !== 7, null, { timeout: 15000 }).catch(() => {});
      await pause(800);
      page.off('dialog', answer);
      return [asked.join(), await page.evaluate(() => window.mark === 7)];
    };
    const anew = (page) => () => page.evaluate(() => { setTimeout(() => location.reload()); });
    const [asked, quiet, gone] = [['beforeunload', true], ['', true], ['', false]];
    // Someone who has pressed around, and has nothing open.
    const c = await device(browser, aamio, 'phone', '');
    await c.click('#start-scan');
    assert.deepEqual(await asks(c, anew(c), { goes: true }), gone, 'nothing is open, and nothing is asked');
    const { a, link } = await cardShown(browser, aamio, 'computer');
    assert.deepEqual(await asks(a, anew(a)), asked, 'a card is shown');
    const b = await device(browser, aamio, 'small', new URL(link).hash);
    await b.click('#start-write');
    await says(b, 'First');
    await reads(a, 'First');
    await b.fill('#talk-text', 'Half written');
    assert.deepEqual(await asks(b, anew(b), { meanwhile: () => says(a, 'Written meanwhile') }), asked, 'loaded anew');
    await reads(b, 'Written meanwhile');
    assert.deepEqual(await asks(b, () => b.evaluate(() => { document.querySelector('.site-header a[href="/"]').click(); })), asked, 'a link of the site');
    assert.equal(await b.inputValue('#talk-text'), 'Half written');
    // Another view, a new tab and a download leave the tab where it is.
    await b.context().route('**/*', (route) => route.abort());
    for (const step of [() => { location.hash = '#messages'; }, () => { document.querySelector('a[target=_blank]').click(); },
      () => Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob(['words'])), download: 'words.txt' }).click()]) {
      assert.deepEqual(await asks(b, () => b.evaluate(step)), quiet, String(step));
    }
    await says(b, 'Still here');
    await reads(a, 'Still here');
    await expireInbox(b, aamio);
    assert.deepEqual(await asks(b, anew(b), { goes: true }), gone, 'the inbox has expired');
    assert.deepEqual(await asks(a, anew(a), { stay: false }), ['beforeunload', false], 'whoever leaves, leaves');
    return [a, b, c];
  },

  // What someone keeps on their device is there again after the page has been loaded anew, and the inbox goes on.
  async kept(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'computer');
    const b = await device(browser, aamio, 'small', new URL(link).hash);
    assert.equal(await b.isVisible('#keep-open'), false, 'there is nobody to keep yet');
    await b.click('#start-write');
    await says(b, 'First');
    await reads(a, 'First');
    await says(a, 'Hello');
    await reads(b, 'Hello');
    await b.locator('.is-theirs .try-react').last().click();
    await b.locator('#talk-emojis button', { hasText: '👍' }).click();
    await a.waitForSelector('.try-reactions .is-other:text-is("👍")');
    assert.deepEqual(await stored(b), NOTHING, 'nothing is stored unasked');
    await b.click('#keep-open');
    assert.ok(await b.isHidden('#keep-choice') && await b.isVisible('#keep-custom'), 'Auto offers no other choice');
    await typeCode(b, '123456', '#keep-code');
    await b.waitForSelector('#keep-out.is-bad:has-text("easy to guess")');
    await typeCode(b, CODE, '#keep-code');
    await typeCode(b, '482916', '#keep-code');
    await b.waitForSelector('#keep-out.is-bad:has-text("different")');
    assert.deepEqual(await stored(b), NOTHING, 'nothing is stored before the code is chosen');
    await b.click('#keep-cancel');
    await keepHere(b);
    await inView(b, ['#talk-log > :last-child', '#talk-text', '#keep-line', '#keep-lock']);
    const who = await shownPeople(b);
    await b.fill('#talk-text', 'Half written');
    await pause(700);
    const { words, ...rest } = await stored(b);
    assert.deepEqual({ ...rest, size: rest.size > 500 }, { names: ['try-aamio'], mark: 'code', tries: 0, size: true,
      fields: ['body', 'iv', 'kind', 'owner', 'salt', 'seen', 'tries', 'version'] });
    assert.doesNotMatch(words, /First|Hello|Half|seed|people|lines/, 'what is kept cannot be read without the code');
    const opened = aamio.log.filter((what) => what === 'open').length;
    await anew(b);
    assert.deepEqual(await Promise.all(['#start', '#try-switch', '#talk', '#try-tabs'].map((id) => b.isVisible(id))), [false, false, false, false], 'only the lock is there');
    assert.doesNotMatch(await b.innerText('body'), /Hello|Half written/);
    await inView(b, ['#lock-title', '#lock-code', '#lock-reset']);
    await says(a, 'While it was locked');
    await typeCode(b, '482916');
    await b.waitForSelector('#lock-out.is-bad:text-is("Wrong code. 5 tries left. If they are all wrong, your key, contacts, messages and drafts are deleted from this browser.")');
    // A press on the first place, with three digits in: the next one still goes behind them.
    await typeCode(b, CODE.slice(0, 3));
    assert.deepEqual(await b.locator('#lock-form .try-code i').evaluateAll((all) => all.map((place) => place.className)), ['is-set', 'is-set', 'is-set', 'is-next', '', '']);
    await b.click('#lock-code', { position: { x: 3, y: 20 } });
    await b.keyboard.type(CODE.slice(3));
    await reads(b, 'While it was locked');
    assert.equal(await b.inputValue('#lock-code'), '', 'the code does not stay in the page');
    assert.deepEqual(await shownWords(b), ['First', 'Hello', 'While it was locked'], 'every line is there, and once');
    assert.deepEqual([await shownPeople(b), await b.inputValue('#talk-text')], [who, 'Half written']);
    assert.equal(await b.locator('.try-reactions .is-you:visible').innerText(), '👍');
    assert.equal((await stored(b)).tries, 0, 'the right code clears the count');
    await b.click('#talk-send');
    await reads(a, 'Half written');
    await a.locator('.is-theirs .try-react').first().click();
    await a.locator('#talk-emojis button', { hasText: '❤️' }).click();
    await b.waitForSelector('#talk-log .is-mine:has-text("First") .try-reactions .is-other:text-is("❤️")');
    assert.equal(await a.isVisible('#talk-recipients'), false, 'they are the same contact as before');
    assert.equal(aamio.log.filter((what) => what === 'open').length, opened, 'the inbox that was open goes on');
    return [a, b];
  },

  // Six wrong codes delete it all, however they are spread over visits. A try counts before its answer is known, so nobody
  // gets one back by closing the page.
  async keptGuessed(browser) {
    const { a, b } = await twoMet(browser, 'phone');
    const before = await b.textContent('#files-mine');
    await keepHere(b);
    const wrong = async (left) => {
      await typeCode(b, '77120' + left);
      await b.waitForSelector(`#lock-out.is-bad:text-is("Wrong code. ${left === 1 ? 'One try left. If it is wrong' : left + ' tries left. If they are all wrong'}, your key, contacts, messages and drafts are deleted from this browser.")`);
      assert.equal(await b.inputValue('#lock-code'), '', 'the places are empty again');
    };
    const stopped = async (code) => {
      await b.evaluate(() => { crypto.subtle.deriveKey = () => new Promise(() => {}); });
      const { tries } = await stored(b);
      await typeCode(b, code);
      for (let i = 0; i < 40 && (await stored(b)).tries === tries; i++) await pause(50);
      await b.reload();
      await b.waitForFunction(() => window.__tryAamioLoaded && document.getElementById('try-status').hidden);
    };
    await anew(b);
    await wrong(5);
    await stopped('771204');
    await b.waitForSelector('#lock-out.is-bad:text-is("4 tries left. If they are all wrong, your key, contacts, messages and drafts are deleted from this browser.")');
    await wrong(3);
    await wrong(2);
    await wrong(1);
    // Also the right code, when the page is closed before it has opened anything.
    await stopped(CODE);
    await b.waitForSelector('#keep-said:has-text("Six wrong tries.")');
    await inView(b, ['#try-switch', '#keep-said', '#start-show', '#start-scan']);
    assert.ok(await b.isHidden('#try-lock') && await b.isHidden('#talk'));
    assert.deepEqual(await stored(b), NOTHING, 'nothing of it is left');
    assert.notEqual(await b.textContent('#files-mine'), before, 'and the key is new');
    await b.reload();
    await b.waitForSelector('#start-show:visible');
    assert.ok(await b.isHidden('#try-lock') && !await b.textContent('#keep-said'));
    // Six in a row do it at once.
    await keepHere(a);
    await anew(a);
    for (let i = 5; i >= 0; i--) {
      await typeCode(a, '77121' + i);
      await a.waitForFunction((left) => (left ? document.getElementById('lock-out').textContent.includes(left === 1 ? 'One try left' : left + ' tries left')
        : document.getElementById('keep-said').textContent.startsWith('Six wrong tries.')), i);
    }
    assert.deepEqual([await stored(a), await a.isVisible('#start-show'), await a.isVisible('#try-lock')], [NOTHING, true, false]);
    return [a, b];
  },

  // Deleting what is saved is one question away, on the lock and under the messages. There it closes the inbox as well.
  async keptReset(browser) {
    const { aamio, a, b, link } = await twoMet(browser, 'phone');
    const before = await b.textContent('#files-mine');
    await keepHere(b);
    await anew(b);
    await b.click('#lock-reset');
    await inView(b, ['#lock-confirm-yes', '#lock-confirm-no']);
    await b.click('#lock-confirm-no');
    assert.ok(await b.isHidden('#lock-confirm') && (await stored(b)).mark === 'code', 'no is no');
    await b.click('#lock-reset');
    await b.click('#lock-confirm-yes');
    await b.waitForSelector('#start-show:visible');
    assert.deepEqual([await stored(b), await b.isVisible('#talk'), await b.isVisible('#try-lock')], [NOTHING, false, false]);
    const fresh = await b.textContent('#files-mine');
    assert.notEqual(fresh, before);
    await b.evaluate((hash) => { location.hash = hash; }, new URL(link).hash);
    await b.click('#start-write');
    await says(b, 'With a new key');
    await a.waitForSelector('#talk-recipients button:has-text("1 new")');
    await keepHere(b);
    const open = [...aamio.inboxes.keys()];
    await b.click('#keep-reset');
    await inView(b, ['#keep-confirm-yes', '#keep-confirm-no']);
    await b.click('#keep-confirm-no');
    assert.ok(await b.isHidden('#keep-confirm') && await b.isVisible('#keep-lock'));
    await b.click('#keep-reset');
    await Promise.all([b.waitForEvent('load'), b.click('#keep-confirm-yes')]);
    await b.waitForSelector('#start-show:visible');
    assert.deepEqual([await stored(b), await b.isVisible('#talk'), await b.isVisible('#try-lock')], [NOTHING, false, false]);
    assert.equal(open.filter((w) => !aamio.inboxes.has(w)).length, 1, 'its own inbox is closed, and no other');
    return [a, b];
  },

  // A card scanned with a phone's camera opens a tab of its own. What is kept goes to the tab where the code was typed
  // last, and the other one locks. Whoever leaves the lock alone has a tab as before.
  async keptTabs(browser) {
    const { aamio, a, b } = await twoMet(browser, 'phone');
    const me = await shownPeople(b);
    await keepHere(b);
    await b.fill('#talk-text', 'A draft that moves along');
    await b.evaluate(() => putAway(true));
    await pause(300);
    const c = await tab(b.context(), aamio, '');
    assert.ok(await c.isVisible('#try-lock') && await b.isVisible('#talk'), 'a tab that only stands at the lock takes nothing');
    await typeCode(c);
    await c.waitForSelector('#keep-lock:visible');
    await inView(c, ['#talk-log > :last-child', '#talk-text']);
    await b.waitForSelector('#try-lock:visible');
    assert.deepEqual([await shownPeople(c), await c.inputValue('#talk-text')], [me, 'A draft that moves along']);
    await says(a, 'To whichever has it');
    await reads(c, 'To whichever has it');
    await c.click('#talk-send');
    await reads(a, 'A draft that moves along');
    await typeCode(b);
    await b.waitForSelector('#keep-lock:visible');
    await c.waitForSelector('#try-lock:visible');
    assert.deepEqual(await shownWords(b), ['First', 'Hello', 'To whichever has it', 'A draft that moves along']);
    const other = await device(browser, aamio, 'computer', '');
    await other.click('#start-show');
    await other.waitForSelector('#start-card:visible');
    const link = await other.textContent('#start-url');
    await c.click('#lock-aside');
    await c.waitForSelector('#start-show:visible');
    await c.evaluate((hash) => { location.hash = hash; }, new URL(link).hash);
    await c.click('#start-write');
    await says(c, 'From a tab on its own');
    await reads(other, 'From a tab on its own');
    assert.match(await c.textContent('#keep-line'), /clears your messages and drafts\. Reload to open what is kept/);
    assert.ok(await c.isHidden('#keep-open') && await c.isHidden('#keep-lock'), 'there is one place to keep things');
    await says(b, 'Still mine');
    await reads(a, 'Still mine');
    // Deleted in one tab, it is gone from the lock of another too.
    await c.close();
    const d = await tab(b.context(), aamio, '');
    await b.click('#keep-reset');
    await Promise.all([b.waitForEvent('load'), b.click('#keep-confirm-yes')]);
    await typeCode(d);
    await d.waitForSelector('#keep-said:has-text("no longer in this browser")');
    assert.ok(await d.isVisible('#start-show') && !await d.isVisible('#try-lock'));
    d.problems.push(...b.problems);
    await other.context().close();
    return [a, d];
  },

  // Two tabs were at work when the first one kept what it has. The second takes nothing from it, and shows the way to it.
  async keptTwice(browser) {
    const { aamio, a, b, link } = await twoMet(browser, 'phone');
    const c = await tab(b.context(), aamio, new URL(link).hash);
    await c.click('#start-write');
    await says(c, 'From another tab');
    await a.waitForSelector('#talk-recipients button:has-text("1 new")');
    await keepHere(b);
    await c.evaluate(() => localStorage.removeItem('try-aamio-kept'));
    await c.click('#keep-open');
    for (let i = 0; i < 2; i++) await typeCode(c, '590317', '#keep-code');
    await c.waitForSelector('#keep-out.is-bad:has-text("Another tab has already saved contacts and messages in this browser.")');
    assert.ok(await c.isHidden('#keep-lock') && await b.isVisible('#keep-lock') && (await stored(c)).mark === 'code');
    await anew(c);
    await typeCode(c);
    await c.waitForSelector('#keep-lock:visible');
    assert.deepEqual(await shownWords(c), ['First', 'Hello']);
    c.problems.push(...b.problems);
    return [a, c];
  },

  // In a browser that cannot tell its tabs anything, a tab finds out at its next change. It writes over nothing, and locks.
  async keptUntold(browser) {
    const { aamio, a, b } = await twoMet(browser, 'phone');
    await keepHere(b);
    await b.addInitScript(() => { window.BroadcastChannel = undefined; });
    await anew(b);
    await typeCode(b);
    await b.waitForSelector('#keep-lock:visible');
    const c = await tab(b.context(), aamio, '');
    await typeCode(c);
    await c.waitForSelector('#keep-lock:visible');
    await says(c, 'From the second tab');
    await pause(700);
    assert.ok(await b.isVisible('#talk'), 'nobody has told it');
    await b.fill('#talk-text', 'Typed in the first');
    await b.waitForSelector('#try-lock:visible');
    await anew(c);
    await typeCode(c);
    await c.waitForSelector('#keep-lock:visible');
    assert.deepEqual([await shownWords(c), await c.inputValue('#talk-text')], [['First', 'Hello', 'From the second tab'], '']);
    c.problems.push(...b.problems);
    return [a, c];
  },

  // The day after both inboxes are gone. A new card from the same contact goes on where they were, on both sides. Six days
  // after the last visit it is all there, and after seven it is not.
  async keptDays(browser) {
    const { aamio, a, b } = await twoMet(browser, 'phone');
    const [mine, theirs] = await Promise.all([shownPeople(b), shownPeople(a)]);
    for (const page of [a, b]) await keepHere(page);
    for (const w of aamio.inboxes.keys()) aamio.sweep(w);
    aamio.inboxes.clear();
    await later(b, 1);
    await typeCode(b);
    await b.waitForSelector('#talk-log .is-note:last-child:has-text("Your inbox has closed.")');
    await inView(b, ['#talk-log > :last-child', '#talk-text']);
    assert.deepEqual([await shownWords(b), await shownPeople(b)], [['First', 'Hello'], mine]);
    assert.match(await b.locator('#talk-log .try-talk-how').first().innerText(), /^\d{1,2} [A-Z][a-z]{2}, \d\d:\d\d · You$/, 'a line from another day says which');
    const sent = aamio.log.length;
    await b.fill('#talk-text', 'Anyone there?');
    await b.click('#talk-send');
    await b.waitForSelector('#talk-out.is-bad:has-text("Their inbox is closed, so nothing was sent.")');
    assert.deepEqual([aamio.log.slice(sent), await b.inputValue('#talk-text')], [['open'], 'Anyone there?'], 'the words wait for a new address');
    await later(a, 1);
    await typeCode(a);
    await a.click('#start-show');
    await a.waitForSelector('#start-card:visible');
    const c = await tab(b.context(), aamio, new URL(await a.textContent('#start-url')).hash);
    assert.match(await c.innerText('#try-lock'), /The contact card you opened comes next\./);
    await typeCode(c);
    await c.waitForSelector('#start-review:visible');
    await inView(c, ['#start-write']);
    await c.click('#start-write');
    assert.equal(await c.inputValue('#talk-text'), 'Anyone there?', 'the same contact has the same draft');
    await c.click('#talk-send');
    await reads(a, 'Anyone there?');
    await says(a, 'Yes, a day later');
    await reads(c, 'Yes, a day later');
    for (const page of [a, c]) {
      assert.deepEqual(await shownWords(page), ['First', 'Hello', 'Anyone there?', 'Yes, a day later']);
      assert.ok(await page.isHidden('#talk-recipients'), 'nobody has become two');
    }
    assert.deepEqual([await shownPeople(c), await shownPeople(a)], [mine, theirs]);
    await pause(500);
    await later(c, 7.9);
    await typeCode(c);
    await c.waitForSelector('#keep-lock:visible');
    assert.equal((await shownWords(c)).length, 4);
    await later(c, 15);
    await c.waitForSelector('#keep-said:has-text("after seven days without a visit")');
    await inView(c, ['#keep-said', '#start-show']);
    assert.ok(await c.isHidden('#try-lock') && await c.isHidden('#talk'));
    assert.deepEqual(await stored(c), NOTHING);
    return [a, c];
  },

  // A keyboard can write the digits of its own script. They are the same code, also when they are mixed.
  async keptDigits(browser) {
    const { a, b } = await twoMet(browser, 'small');
    await b.click('#keep-open');
    await typeCode(b, '४८२९१५', '#keep-code');
    await b.waitForSelector('#keep-title:text-is("Type the six digits once more")');
    await typeCode(b, CODE, '#keep-code');
    await b.waitForSelector('#keep-lock:visible');
    // Hindi, some of each, Arabic, Persian, Bengali and full width.
    for (const code of ['४८२९१५', '४8२9१5', '٤٨٢٩١٥', '۴۸۲۹۱۵', '৪৮২৯১৫', '４８２９１５', CODE]) {
      await anew(b);
      await typeCode(b, code);
      await b.waitForSelector('#keep-lock:visible');
      assert.deepEqual([await shownWords(b), (await stored(b)).tries], [['First', 'Hello'], 0], code);
    }
    // A letter is no digit in any script, and an unfinished code is no try.
    await anew(b);
    await typeCode(b, 'aक५ب७');
    assert.deepEqual([await b.inputValue('#lock-code'), (await stored(b)).tries], ['57', 0]);
    return [a, b];
  },

  // Custom takes a long password as well, and keeps what is there when a new inbox opens.
  async keptPassword(browser) {
    const { aamio, a, b } = await twoMet(browser, 'phone');
    await b.click('#mode-custom');
    await b.click('#keep-open');
    assert.ok(await b.isVisible('#keep-choice') && await b.isHidden('#keep-custom'));
    assert.match(await b.innerText('#keep-form'), /asks for your code when.*the wrong code six times.*A forgotten code cannot.*can still work it out/s);
    await b.check('#keep-long');
    assert.ok(await b.isHidden('#keep-code') && await b.isVisible('#keep-password'));
    assert.match(await b.innerText('#keep-form'), /asks for your password when.*the wrong password six times.*A forgotten password cannot.*The longer the password/s);
    assert.doesNotMatch(await b.innerText('#keep-form'), /\bcode/, 'what it says is about the password');
    const [short, secret] = ['nine char', 'four tripods and Tromsø'];
    const type = async (at, text) => {
      await b.fill(at, text);
      await b.press(at, 'Enter');
    };
    await type('#keep-password', short);
    await b.waitForSelector('#keep-out.is-bad:has-text("at least 10")');
    await type('#keep-password', secret);
    await b.waitForSelector('#keep-title:text-is("Type the password once more")');
    await type('#keep-password', secret);
    await b.waitForSelector('#keep-line:text-is("Saved in this browser. Next time, your password unlocks it.")');
    await anew(b);
    assert.equal(await b.innerText('#lock-title'), 'Enter your password');
    assert.ok(await b.isHidden('#lock-code'));
    await inView(b, ['#lock-title', '#lock-password', '#lock-form button']);
    await type('#lock-password', short);
    await b.waitForSelector('#lock-out.is-bad:has-text("Wrong password. 5 tries left")');
    await type('#lock-password', secret);
    await reads(b, 'Hello');
    assert.equal(await b.getAttribute('#mode-custom', 'aria-pressed'), 'true', 'the view is the one that was left');
    assert.match(await b.innerText('#talk-log'), /You · sealed/);
    await b.click('#recv-open');
    assert.doesNotMatch(await b.innerText('#recv-confirm'), /clears/, 'nothing is cleared');
    await b.click('#recv-confirm-yes');
    await b.waitForSelector('#recv-qr:visible');
    assert.deepEqual(await shownWords(b), ['First', 'Hello']);
    await says(b, 'From the new inbox');
    await reads(a, 'From the new inbox');
    await says(a, 'It arrives there');
    await reads(b, 'It arrives there');
    assert.ok(await a.isHidden('#talk-recipients'));
    return [a, b];
  },

  // A question goes on after the lock while its time lasts, on both sides, and what has become of it stays: the answer, the
  // receipt with both signatures, and that only the same answer can be sent again.
  async keptQuestions(browser) {
    const { aamio, a, b, link } = await twoMet(browser, 'phone');
    for (const page of [a, b]) await keepHere(page);
    const open = async (page) => {
      await pause(700);
      await anew(page);
      await typeCode(page);
      await page.waitForSelector('#keep-lock:visible');
    };
    const ask = async (words) => {
      await a.click('#talk-decision');
      await a.fill('#decision-words', words);
      await a.press('#decision-words', 'Enter');
      await b.getByRole('group', { name: words, exact: true }).waitFor();
    };
    const result = a.locator('#talk-log .try-decision-result');
    await ask('Reserve four tripods?');
    await Promise.all([open(a), open(b)]);
    assert.match(await result.innerText(), /^Waiting \d:\d\d left$/);
    assert.ok(await a.isDisabled('#talk-decision'), 'one question at a time');
    await buttonsShow(b);
    assert.match(await b.innerText('.try-decision-privacy'), /save your signed answer/);
    await readQuestion();
    await answerButtons(b).first().click();
    await questionSays(b, 'You answered Yes.');
    await result.filter({ hasText: 'Yes · Signature verified' }).waitFor();
    await ask('Four more on Friday?');
    await Promise.all([open(a), open(b)]);
    assert.deepEqual(await result.allInnerTexts().then(([one, two]) => [one, two.slice(0, 7)]), ['Yes · Signature verified', 'Waiting']);
    assert.deepEqual(await answerButtons(b).allTextContents(), ['Yes', 'No'], 'the first one is answered');
    const [file] = await Promise.all([a.waitForEvent('download'), a.click('#talk-log .try-decision-download')]);
    const cli = require('node:child_process').spawnSync(process.execPath, [path.join(__dirname, 'verify-decision.cjs'), await file.path(),
      '--responder', await b.textContent('#files-mine')], { encoding: 'utf8' });
    assert.ok(cli.stdout.includes('Both signatures verified. Answer YES'), 'the receipt is whole: ' + cli.stderr);
    // The time runs out behind the lock.
    await pause(700);
    for (const page of [a, b]) await later(page, 1 / 12);
    for (const page of [a, b]) await typeCode(page);
    await questionSays(b, 'The time to answer is over.');
    assert.equal(await answerButtons(b).count(), 0);
    await a.waitForSelector('#keep-lock:visible');
    assert.deepEqual(await result.allInnerTexts(), ['Yes · Signature verified', 'Inbox closed']);
    assert.ok(await a.isEnabled('#talk-decision'));
    await b.context().close();
    await pause(700);
    // A workflow, with one answer that arrives and one that may have.
    await later(a, 0);
    await typeCode(a);
    await a.click('#start-show');
    await a.waitForSelector('#start-card:visible');
    const flow = await workflow(browser, aamio, await a.textContent('#start-url'));
    const first = await flow.ask('Check the second warehouse?');
    await a.waitForSelector('#talk-recipients button:has-text("1 new")');
    await a.click('#talk-recipients button:has-text("1 new")');
    await reads(a, 'Check the second warehouse?');
    await open(a);
    await readQuestion();
    await answerButtons(a).nth(1).click();
    await questionSays(a, 'You answered No.');
    assert.deepEqual(await flow.answers(first.w), ['NO', 1]);
    const { w } = await flow.ask('And the third?');
    await reads(a, 'And the third?');
    await a.route('https://aamio.at/' + w, async (route) => {
      const request = route.request();
      if (request.method() !== 'POST') return route.fallback();
      aamio.put(w, request.postData(), request.headers());
      return route.abort();
    });
    await readQuestion();
    await answerButtons(a).first().click();
    await questionSays(a, 'Could not confirm your answer.');
    await a.unroute('https://aamio.at/' + w);
    await open(a);
    await questionSays(a, 'Could not confirm your answer.');
    assert.deepEqual(await answerButtons(a).allTextContents(), ['Send Yes again']);
    await readQuestion();
    await answerButtons(a).click();
    await questionSays(a, 'You answered Yes.');
    assert.deepEqual(await flow.answers(w), ['YES', 2]);
    return [a, flow.page];
  },

  // Five minutes out of sight lock it, once no inbox is open. Until then what comes is taken in and kept.
  async keptAway(browser) {
    const { aamio, a, b } = await twoMet(browser, 'phone');
    // The page looks three times a minute, and here it looks more often.
    await b.addInitScript(() => {
      const real = window.setInterval;
      window.setInterval = (run, ms, ...rest) => real(run, ms === 20_000 ? 100 : ms, ...rest);
    });
    await keepHere(b);
    await anew(b);
    await typeCode(b);
    await reads(b, 'Hello');
    const goBy = (minutes) => b.evaluate((ms) => { const real = Date.now; Date.now = () => real() + ms; }, minutes * 60e3);
    await b.evaluate(() => putAway(true));
    await goBy(6);
    await says(a, 'While you were away');
    await b.waitForFunction(() => document.getElementById('talk-log').textContent.includes('While you were away'));
    await pause(400);
    assert.ok(await b.isHidden('#try-lock'), 'an open inbox still takes messages');
    await b.evaluate(() => putAway(false));
    await pause(200);
    assert.ok(await b.isVisible('#talk'));
    await expireInbox(b, aamio);
    await b.evaluate(() => putAway(true));
    await goBy(4);
    await pause(400);
    await b.evaluate(() => putAway(false));
    await pause(200);
    assert.ok(await b.isVisible('#talk'), 'four minutes are nothing');
    await b.evaluate(() => putAway(true));
    await goBy(6);
    await b.waitForSelector('#try-lock:visible');
    await b.waitForFunction(() => document.getElementById('try-status').hidden);
    assert.doesNotMatch(await b.innerText('body'), /While you were away/);
    await typeCode(b);
    await b.waitForSelector('#keep-lock:visible');
    assert.deepEqual(await shownWords(b), ['First', 'Hello', 'While you were away']);
    // The button locks at once, with the inbox open as well.
    await says(b, 'Going for lunch');
    await b.click('#keep-lock');
    await b.waitForSelector('#try-lock:visible');
    return [a, b];
  },

  // Files are not kept, and their lines say so. Before one that waits to be downloaded goes with the page, the browser asks.
  async keptFiles(browser) {
    const { a, b } = await twoMet(browser, 'phone');
    await keepHere(b);
    const send = async (name) => {
      await attach(a, { name, mimeType: 'text/plain', buffer: Buffer.from('private') });
      await a.click('#talk-send');
      await b.waitForSelector('.try-file-accept');
    };
    await send('list.txt');
    await b.click('.try-file-accept');
    await b.waitForSelector('.try-file-download');
    await send('other.txt');
    await b.evaluate(() => { window.showDirectoryPicker = undefined; });
    const asked = async () => {
      let kind = '';
      const answer = (dialog) => { kind = dialog.type(); dialog.dismiss(); };
      b.on('dialog', answer);
      await b.evaluate(() => { setTimeout(() => location.reload()); });
      await pause(900);
      b.off('dialog', answer);
      return kind;
    };
    assert.equal(await asked(), 'beforeunload', 'two files would be lost');
    await b.click('.try-file-decline');
    assert.equal(await asked(), 'beforeunload', 'and now one');
    await Promise.all([b.waitForEvent('download'), b.click('.try-file-download')]);
    assert.equal(await asked(), '', 'an open inbox is no reason to ask, since it goes on');
    await b.waitForSelector('#try-lock:visible');
    await typeCode(b);
    await b.waitForSelector('#keep-lock:visible');
    const lines = await b.locator('#talk-log .is-theirs:has(.try-file-status)').allInnerTexts();
    assert.match(lines[0], /list\.txt[^]*File checked\. Files are not kept here, so ask for it again\./);
    assert.match(lines[1], /other\.txt/);
    assert.equal(await b.locator('#talk-log button:visible:not(.try-react)').count(), 0, 'no button is left without its file');
    await send('third.txt');
    await b.click('.try-file-accept');
    await b.waitForSelector('.try-file-download');
    return [a, b];
  },

  // Several contacts have their own words, drafts and counts, and each is there when it is chosen.
  async keptContacts(browser) {
    const { aamio, a, b, link } = await twoMet(browser, 'phone');
    const c = await device(browser, aamio, 'small', new URL(link).hash);
    await keepHere(a);
    await a.fill('#talk-text', 'For the first');
    await c.click('#start-write');
    await says(c, 'Second here');
    const news = '#talk-recipients button:has-text("1 new")';
    await a.waitForSelector(news);
    const again = async () => {
      await pause(700);
      await anew(a);
      await typeCode(a);
      await a.waitForSelector('#keep-lock:visible');
    };
    await again();
    assert.deepEqual([await shownWords(a), await a.inputValue('#talk-text'), await a.locator(news).count()], [['First', 'Hello'], 'For the first', 1]);
    await a.click(news);
    assert.deepEqual([await shownWords(a), await a.inputValue('#talk-text')], [['Second here'], '']);
    await a.fill('#talk-text', 'For the second');
    await again();
    assert.deepEqual([await shownWords(a), await a.inputValue('#talk-text'), await a.locator(news).count()], [['Second here'], 'For the second', 0]);
    await a.click('#talk-send');
    await reads(c, 'For the second');
    await a.click('#talk-recipients button[aria-pressed=false]');
    assert.deepEqual([await shownWords(a), await a.inputValue('#talk-text')], [['First', 'Hello'], 'For the first']);
    await a.click('#talk-send');
    await reads(b, 'For the first');
    assert.equal(await c.locator('#talk-log .is-theirs').count(), 1, 'nothing goes to the other one');
    return [a, b, c];
  },

  // A browser that does not let the page keep anything says so, and so does one that stops doing it. Then the tab is asked
  // about before it closes, as one where nothing is kept.
  async keptRefused(browser) {
    const { a, b } = await twoMet(browser, 'phone');
    const full = (yes) => b.evaluate((on) => {
      const put = window.realPut ||= IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = on ? function (...given) {
        const asked = put.apply(this, given);
        this.transaction.abort();
        return asked;
      } : put;
    }, yes);
    await full(true);
    await b.click('#keep-open');
    for (let i = 0; i < 2; i++) await typeCode(b, CODE, '#keep-code');
    await b.waitForSelector('#keep-out.is-bad:has-text("does not let the page keep anything")');
    const { mark, empty } = await stored(b);
    assert.ok(await b.isHidden('#keep-lock') && !mark && empty, 'nothing half done is left');
    await b.click('#keep-cancel');
    await full(false);
    await keepHere(b);
    const asked = async (typed = '') => {
      let kind = '';
      b.once('dialog', (dialog) => { kind = dialog.type(); dialog.dismiss(); });
      await b.evaluate((words) => {
        const field = document.querySelector('#talk-text');
        if (words) Object.assign(field, { value: words }).dispatchEvent(new Event('input', { bubbles: true }));
        setTimeout(() => location.reload());
      }, typed);
      await pause(900);
      return kind;
    };
    await full(true);
    await says(b, 'Not kept');
    await b.waitForSelector('#keep-line.is-bad:has-text("could not be saved on this device")');
    assert.equal(await asked(), 'beforeunload');
    await b.click('#keep-lock');
    await pause(300);
    assert.ok(await b.isHidden('#try-lock') && await b.isVisible('#talk'), 'nothing is locked away unsaved');
    await full(false);
    await says(b, 'Kept again');
    await b.waitForSelector('#keep-line:not(.is-bad):has-text("Saved in this browser")');
    await pause(700);
    // What was typed a moment ago is not there yet, so the browser asks. A moment later there is nothing to ask about.
    assert.equal(await asked('Typed at the last moment'), 'beforeunload');
    await anew(b);
    await typeCode(b);
    await b.waitForSelector('#keep-lock:visible');
    assert.deepEqual([await shownWords(b), await b.inputValue('#talk-text')], [['First', 'Hello', 'Not kept', 'Kept again'], 'Typed at the last moment']);
    return [a, b];
  },

  // A break in the network, as when a phone has slept, ends nothing. The card stays, and what is written meanwhile comes
  // afterwards. A break that lasts is said beside the spinner, in every language, and nothing moves for it.
  async networkBreak(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'phone');
    const b = await device(browser, aamio, 'computer', new URL(link).hash);
    const way = await onTheWay(a);
    way.instead = breaks;
    await saysAway(a);
    assert.ok(await a.isVisible('#start-card') && await a.isHidden('#talk-empty'), 'the card is still there, and one text stands in the middle');
    await b.click('#start-write');
    await says(b, 'First');
    way.instead = null;
    await reads(a, 'First');
    await says(a, 'Hello');
    await reads(b, 'Hello');
    // One read that fails is not worth a word.
    await a.evaluate(() => {
      window.told = 0;
      new MutationObserver(() => told++).observe(document.querySelector('#talk-away'), { childList: true });
    });
    way.instead = (route) => {
      way.instead = null;
      return route.abort();
    };
    for (let i = 0; i < 60 && way.instead; i++) await pause(50);
    assert.equal(way.instead, null, 'a read has failed');
    await says(b, 'After a moment');
    await reads(a, 'After a moment');
    assert.equal(await a.evaluate(() => told), 0);
    // On the narrowest phone, in the middle of a line.
    await a.setViewportSize({ width: 320, height: 568 });
    await a.fill('#talk-text', 'Half a line');
    const places = () => a.evaluate(() => ['#talk .try-talk-box', '#talk-log > :last-child', '#talk-write'].map((id) => Math.round(document.querySelector(id).getBoundingClientRect().top)));
    await pause(700); // the log comes to rest after the screen got narrower
    const before = await places();
    way.instead = breaks;
    await saysAway(a);
    assert.deepEqual(await places(), before, 'nothing moves');
    const names = await a.locator('#try-language option').evaluateAll((all) => all.map(({ value }) => value));
    for (const name of names) {
      await speaks(a, name);
      const [words, line, spinner, box] = await a.evaluate(() => ['#talk-away', '#talk-log > :last-child', '#talk .try-spinner', '#talk .try-talk-box'].map((id) => document.querySelector(id).getBoundingClientRect().toJSON()));
      assert.ok(words.top >= line.bottom && words.bottom <= box.bottom && (words.right <= spinner.left || words.left >= spinner.right), `${name}: the words stand between the newest line and the spinner`);
      assert.equal(await a.textContent('#talk-away') === AWAY, name === 'en', `${name}: in the visitor's language`);
      assert.deepEqual(await cramped(a), [], name);
    }
    await speaks(a, 'en');
    // Nothing goes out either. The words stay in the field.
    await a.click('#talk-send');
    await a.waitForSelector('#talk-out.is-bad');
    assert.equal(await a.inputValue('#talk-text'), 'Half a line');
    await says(b, 'Are you still there?');
    await b.waitForFunction(() => document.querySelector('#talk-out').textContent === 'Delivered to inbox');
    way.instead = null;
    await reads(a, 'Are you still there?');
    assert.equal(await a.textContent('#talk-away'), '');
    await a.click('#talk-send');
    await reads(b, 'Half a line');
    return [a, b];
  },
  // A refusal is no break, so it is not asked again, and neither is an inbox that has ended meanwhile.
  async networkBreakEnds(browser) {
    const { aamio, a, b } = await twoMet(browser, 'phone');
    const way = await onTheWay(b);
    const ended = async (words) => {
      await b.waitForFunction(() => document.querySelector('#talk').dataset.state === 'still', null, { timeout: 14000 });
      assert.equal(await b.locator('#talk-log > *').last().textContent(), words + ' Your next message opens a new one.');
      assert.equal(await b.textContent('#talk-away'), '');
      way.asked = 0;
      await pause(1800);
      assert.equal(way.asked, 0, 'nothing is asked for any more');
    };
    way.instead = (route) => route.fulfill({ status: 403, headers: cors, contentType: 'application/json', body: '{"error":"Not yours"}' });
    await ended('Stopped listening. aamio.at answered 403: Not yours');
    way.instead = null;
    aamio.rules.life = 12;
    await says(b, 'Here again');
    await reads(a, 'Here again');
    way.instead = breaks;
    await saysAway(b);
    await ended('The inbox has expired.');
    assert.deepEqual(b.problems, []);
    return [a];
  },
  // Someone opens a new inbox while others still have the address of the old one. aamio.at answers a message there like
  // any other, so the page has to say that nobody would read it. With a new card the same words go out.
  async closedInbox(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'computer');
    const b = await device(browser, aamio, 'small', new URL(link).hash);
    const late = await device(browser, aamio, 'phone', new URL(link).hash);
    await b.click('#start-write');
    await late.click('#start-write');
    await says(b, 'First');
    await reads(a, 'First');
    await says(a, 'Hello');
    await reads(b, 'Hello');
    // The first line makes the box taller.
    const lifts = [{ lifted: 150 }, {}, { lifted: 150, safari: false }, { lifted: 250 }, { lifted: 150, bar: 57 }];
    // What comes while someone writes leaves the field where it can be seen, from the first moment. Safari before 27 does not
    // hold the page in place by itself.
    await b.emulateMedia({ reducedMotion: 'no-preference' });
    await b.evaluate(() => {
      document.documentElement.style.overflowAnchor = 'none';
      const field = document.querySelector('#talk-text');
      const look = () => {
        window.lowest = Math.max(window.lowest, field.getBoundingClientRect().bottom - (window.above?.bottom ?? innerHeight));
        requestAnimationFrame(look);
      };
      look();
    });
    for (const how of lifts) {
      await keyboardUp(b, 250, how);
      await b.evaluate(() => { window.lowest = -1000; });
      const words = `Are you writing? ${lifts.indexOf(how)}`;
      await says(a, words);
      await reads(b, words);
      await aboveKeyboard(b, ['#talk-text', '#talk-log > *'], `a new line, ${JSON.stringify(how)}`);
      assert.ok(await b.evaluate(() => window.lowest) <= 0, `a new line, ${JSON.stringify(how)}: the field was never behind the keyboard`);
      await pause(700);
      assert.equal(await b.evaluate(() => Math.round(above.says - document.querySelector('#talk-write').getBoundingClientRect().bottom)), 12 + (how.safari === false ? 0 : how.bar || 52),
        `a new line, ${JSON.stringify(how)}: the field stands right above the keyboard, and on an iPhone above its bar as well`);
    }
    await b.emulateMedia({ reducedMotion: 'reduce' });
    const old = await a.textContent('#recv-w');
    await a.click('#mode-custom');
    await a.click('#recv-open');
    await a.click('#recv-confirm-yes');
    await a.waitForFunction((w) => document.querySelector('#recv-w').textContent !== w, old);
    for (const how of lifts) {
      await refused(b, aamio, 'Second', [250, how]);
      // Safari drops the first wishes to scroll. The field has the focus all the time.
      await lose(b, 900);
      await refused(b, aamio, 'Second', [250, how]);
      await wasLost(b, 'the inbox is closed');
      // The emoji open right above their button, also where what stays put on the screen is counted from another top.
      await keyboardUp(late, 250, how);
      await late.evaluate((other) => { document.body.style.transform = other ? 'translateY(0)' : ''; }, how.safari !== false);
      await late.click('#talk-emoji');
      await aboveKeyboard(late, ['#talk-emojis', '#talk-emoji'], `emoji, ${JSON.stringify(how)}`);
      assert.equal(await late.evaluate(() => Math.round(document.querySelector('#talk-emoji').getBoundingClientRect().top - document.querySelector('#talk-emojis').getBoundingClientRect().bottom)), 6);
      await late.keyboard.press('Escape');
      await late.evaluate(() => { document.body.style.transform = ''; });
    }
    await refused(b, aamio, 'Second', [250, { lifted: 150, safari: false, half: true }]);
    // Send without any words says so where it can be read.
    await b.fill('#talk-text', '');
    await keyboardUp(b, 250, { lifted: 150 });
    await b.click('#talk-send');
    await b.waitForSelector('#talk-out:text-is("Write a message first.")');
    await aboveKeyboard(b, ['#talk-text', '#talk-out'], 'an empty field');
    await b.fill('#talk-text', 'Second');
    await keyboardUp(b, 250);
    await b.locator('.is-theirs .try-react').last().click();
    await b.locator('#talk-emojis button', { hasText: '👍' }).click();
    await b.waitForSelector('#talk-out.is-bad:has-text("Could not send your reaction. Their inbox is closed")');
    // The first words to a card whose inbox closed while the card was on the screen. An inbox opens for the answer, and its box
    // pushes the field down behind the keyboard. That is the page's own doing, so the page follows.
    await refused(late, aamio, 'Am I too late?', [250, { lifted: 150 }]);
    // A file waits beside the words.
    await attach(late, { name: 'late.txt', mimeType: 'text/plain', buffer: Buffer.from('Too late') });
    await late.click('#talk-send');
    await late.waitForSelector('#talk-log .is-mine:has-text("Could not offer the file.")');
    await late.waitForFunction(() => !document.querySelector('#talk-send').disabled);
    assert.deepEqual([await late.isVisible('#talk-file-draft'), await late.inputValue('#talk-text')], [true, 'Am I too late?']);
    assert.ok(!aamio.inboxes.has(old), 'no message opened the old address again');
    await a.click('#mode-auto');
    await a.click('#start-back');
    await a.click('#start-show');
    await a.waitForSelector('#start-card:visible');
    const next = await a.textContent('#start-url');
    assert.notEqual(next, link);
    await b.evaluate((hash) => { location.hash = hash; }, new URL(next).hash);
    await b.waitForSelector('#start-review:visible');
    await b.click('#start-write');
    assert.deepEqual([await b.inputValue('#talk-text'), await b.textContent('#talk-out')], ['Second', '']);
    await b.click('#talk-send');
    await reads(a, 'Second');
    return [a, b, late];
  },

  // Their inbox was open when the page looked, and closes while the message is on its way. It is stored nowhere, and the page
  // says the same as when the inbox had closed before.
  async closesOnTheWay(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'computer');
    const b = await device(browser, aamio, 'phone', new URL(link).hash);
    await b.click('#start-write');
    await says(b, 'First');
    await reads(a, 'First');
    await says(a, 'Hello');
    await reads(b, 'Hello');
    const { w, inbox, closes } = await closing(b, aamio, await a.textContent('#recv-w'));
    for (const how of ['ran out', 'closed']) {
      closes(how);
      await refused(b, aamio, 'Second');
      closes(how);
      await b.locator('.is-theirs .try-react').last().click();
      await b.locator('#talk-emojis button', { hasText: '👍' }).click();
      await b.waitForSelector('#talk-out.is-bad:has-text("Could not send your reaction. Their inbox is closed, so nothing was sent.")');
      closes(how);
      await attach(b, { name: 'late.txt', mimeType: 'text/plain', buffer: Buffer.from('Too late') });
      const before = await b.locator('#talk-log .is-mine:has-text("Could not offer the file.")').count();
      await b.click('#talk-send');
      await b.waitForFunction((count) => [...document.querySelectorAll('#talk-log .is-mine')].filter((line) => line.textContent.includes('Could not offer the file.')).length > count, before);
      await b.waitForFunction(() => !document.querySelector('#talk-send').disabled);
      assert.deepEqual([await b.isVisible('#talk-file-draft'), await b.inputValue('#talk-text')], [true, 'Second'], how);
      await b.click('#talk-file-draft button');
    }
    assert.equal(inbox.messages.length, 1, 'only the first message was stored');
    assert.ok(!aamio.inboxes.has(w), 'no message opened the address again');
    // A workflow that stops at the moment of the answer.
    const second = world();
    const { a: c, link: other } = await cardShown(browser, second, 'small');
    const flow = await workflow(browser, second, other);
    const asked = await flow.ask('Ship it?');
    await buttonsShow(c);
    await readQuestion();
    (await closing(c, second, asked.w)).closes('closed');
    await answerButtons(c).first().click();
    await questionSays(c, 'This question is closed. Your answer was not confirmed.');
    assert.ok(!second.inboxes.has(asked.w), 'the answer opened nothing');
    return [a, b, c, flow.page];
  },

  // A phone was asleep, so the message is read after the writer's inbox has run out, and the page has never seen it open.
  // The next message from there brings a new address, and the words that waited go to it.
  async expiredInbox(browser) {
    const aamio = world();
    const { a: b, link } = await cardShown(browser, aamio, 'phone');
    const a = await device(browser, aamio, 'computer', new URL(link).hash);
    let wake;
    const awake = new Promise((resolve) => { wake = resolve; });
    await b.route('https://aamio.at/*/after/**', async (route) => { await awake; return route.fallback(); });
    await pause(1300);
    await a.click('#start-write');
    await says(a, 'Are you there?');
    const old = await a.textContent('#recv-w');
    await expireInbox(a, aamio);
    wake();
    await reads(b, 'Are you there?');
    await refused(b, aamio, 'Yes, I am');
    aamio.sweep(old);
    await refused(b, aamio, 'Yes, I am');
    // Someone who has gone on to read elsewhere is left there.
    const away = () => b.evaluate(() => document.querySelector('#talk-write').getBoundingClientRect().bottom < 0);
    await b.route('https://aamio.at/*/gate', async (route) => {
      await b.evaluate(() => scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
      assert.ok(await away());
      return route.fallback();
    }, { times: 1 });
    await b.click('#talk-send');
    await b.waitForFunction(() => !document.querySelector('#talk-send').disabled);
    await pause(700);
    assert.ok(await away(), 'the page stays where the visitor went');
    await b.locator('#talk-text').scrollIntoViewIfNeeded();
    await says(a, 'Still there?');
    await reads(b, 'Still there?');
    assert.deepEqual([await b.inputValue('#talk-text'), await b.textContent('#talk-out')], ['Yes, I am', '']);
    await b.click('#talk-send');
    await reads(a, 'Yes, I am');
    return [a, b];
  },

  // An agent can wait at an address for the first message to open its inbox. Nothing is held back from it, also when that
  // inbox has run out. An address pasted too late looks the same from here, so the page says what it saw, until someone has
  // read there.
  async unopenedInbox(browser) {
    const aamio = world();
    const opened = 'No inbox was open there, so this message opened one. If no one answers, ask for a new address.';
    const a = await device(browser, aamio, 'computer', '#another-device');
    await a.click('#recv-open');
    await a.waitForSelector('#recv-w:visible');
    const agent = 'c'.repeat(20);
    aamio.put(await a.textContent('#recv-w'), JSON.stringify({ text: 'Write to me here', reply_to: agent }));
    await reads(a, 'Write to me here');
    await says(a, 'Here I am');
    assert.ok((await a.textContent('#talk-out')).endsWith(' in all. ' + opened));
    await says(a, 'More to say');
    assert.ok((await a.textContent('#talk-out')).endsWith(' in all. ' + opened));
    aamio.inboxes.get(agent).open = true;
    await says(a, 'So you are there');
    assert.match(await a.textContent('#talk-out'), /It asks for no work\.$/);
    aamio.inboxes.delete(agent);
    aamio.sweep(agent);
    await says(a, 'Are you still there?');
    assert.ok((await a.textContent('#talk-out')).endsWith(opened));
    assert.equal(aamio.inboxes.get(agent).messages.length, 1);
    // In Auto an agent has read the contact card. It says no more than that.
    const second = world();
    const { a: b, link } = await cardShown(browser, second, 'small');
    const flow = await workflow(browser, second, link);
    await flow.tell('I have read your card', 'd'.repeat(20));
    await reads(b, 'I have read your card');
    await says(b, 'Good');
    assert.equal(await b.textContent('#talk-out'), opened);
    // An inbox that was there when its owner wrote, and is gone before the first answer.
    const looked = b.waitForResponse((response) => response.url().endsWith('/gate') && response.status() === 200);
    const w = await flow.tell('Answer me here');
    await reads(b, 'Answer me here');
    await looked;
    await flow.finish(w);
    await refused(b, second, 'Here it is');
    return [a, b, flow.page];
  },

  // The time an inbox closes goes with its address, in all that the message box sends. aamio.at forgets an inbox about a
  // minute after it closed and takes what is written there all the same, so whoever answers has to be told the time.
  async replyEnds(browser) {
    const aamio = world();
    const { a, link } = await cardShown(browser, aamio, 'computer');
    const flow = await workflow(browser, aamio, link);
    const w = await flow.tell('Where do I answer?', null, { chat_id: 'k'.repeat(26) });
    await reads(a, 'Where do I answer?');
    const came = async (at, count) => {
      let all = [];
      for (let i = 0; i < 60 && all.length < count; i++) {
        all = await flow.bodies(at);
        await pause(50);
      }
      return all.map((body) => [body.reaction?.emoji ?? body.data?.files?.kind ?? body.text, body.reply_to, body.reply_to_expires_at]);
    };
    const own = await a.textContent('#recv-w');
    const { end } = aamio.inboxes.get(own);
    await says(a, 'Here');
    await a.locator('.is-theirs .try-react').first().click();
    await a.locator('#talk-emojis button', { hasText: '👍' }).click();
    await attach(a, { name: 'list.txt', mimeType: 'text/plain', buffer: Buffer.from('four tripods') });
    await a.click('#talk-send');
    assert.deepEqual(await came(w, 3), [['Here', own, end], ['👍', own, end], ['offer', own, end]]);
    const { w: asked, code } = await flow.ask('Ship it?');
    await buttonsShow(a);
    await readQuestion();
    await answerButtons(a).first().click();
    assert.deepEqual(await came(asked, 1), [[code + ' YES', own, end]]);
    // The next inbox has an end of its own. What is written goes to the newest address of the same contact.
    await expireInbox(a, aamio);
    aamio.rules.life = 900;
    await says(a, 'And later here');
    const next = await a.textContent('#recv-w');
    assert.ok(next !== own && aamio.inboxes.get(next).end > end);
    assert.deepEqual((await came(asked, 2)).at(-1), ['And later here', next, aamio.inboxes.get(next).end]);
    return [a, flow.page];
  },

  // The inbox ends in the middle of a conversation. What was said stays, and the next line goes on.
  async ends(browser) {
    const aamio = world();
    const a = await device(browser, aamio, 'computer', '#another-device');
    await a.click('#recv-open');
    await a.waitForSelector('#recv-w:visible');
    const first = await a.textContent('#recv-w');
    const b = await device(browser, aamio, 'phone', '#another-device&to=' + first);
    await b.fill('#send-text', 'Before');
    await b.click('#send-go');
    await reads(a, 'Before');
    await a.fill('#talk-text', 'Unsent words');
    aamio.inboxes.delete(first);
    await a.waitForFunction(() => document.querySelector('#talk').dataset.state === 'still');
    assert.match(await a.innerText('#talk-log'), /Before[\s\S]*The inbox has expired. Your next message opens a new one./);
    assert.equal(await a.inputValue('#talk-text'), 'Unsent words');
    const about = await a.textContent('#not-a-messaging-app');
    assert.match(about, /When your inbox expires, it stops receiving messages/);
    assert.match(about, /You can still see the earlier ones in this tab/);
    assert.doesNotMatch(about, /no message history|or when the inbox expires/);
    await says(a, 'After');
    await reads(b, 'After');
    assert.notEqual(await a.textContent('#recv-w'), first);
    // The other one wrote to the address that ended, and only that person has the inbox the answer came to.
    await says(b, 'I have your new address');
    await reads(a, 'I have your new address');
    // Scrolled away by hand: the page is not pulled back, and the notice has the words.
    await a.mouse.move(640, 500);
    for (let i = 0; i < 12 && await a.evaluate(() => document.querySelector('#talk-write').getBoundingClientRect().bottom > 60); i++) await a.mouse.wheel(0, 400);
    await pause(1000);
    // What is being read stands still. The browser moves its scroll position when something above it grows.
    await a.evaluate(() => { window.held = document.elementFromPoint(640, 500); window.heldAt = window.held.getBoundingClientRect().top; });
    await says(b, 'Out of sight');
    await notice(a).waitFor({ state: 'visible' });
    assert.ok(await a.evaluate(() => Math.abs(window.held.getBoundingClientRect().top - window.heldAt) <= 2), 'someone who left by hand is not pulled back');
    assert.ok((await notice(a).innerText()).includes('Out of sight'));
    await notice(a).locator('.try-notice-go').click();
    await reads(a, 'Out of sight');
    return [a, b];
  },

  // The link from poke.aamio.at opens Send without opening an inbox or starting a watch.
  async pokeLink(browser) {
    const aamio = world();
    const receiver = await device(browser, aamio, 'computer', '#poke');
    const link = await receiver.textContent('#poke-link');
    const [prefix, key] = link.slice('https://poke.aamio.at/'.length).split('#key=');
    const hash = '#poke&to=' + prefix + '&key=' + key;
    assert.ok(crypto.createHash('sha256').update(Buffer.from(key, 'base64url')).digest('hex').slice(0, 8) === prefix,
      'the link prefix matches the decoded key bytes');
    const leaked = [];
    let external = 0;
    const phone = await device(browser, { route: (route) => {
      const req = route.request();
      if (new URL(req.url()).origin !== origin) external++;
      if ([req.url(), JSON.stringify(req.headers()), req.postData()].some((v) => v?.includes(key))) leaked.push(req.method());
      return aamio.route(route);
    } }, 'small', hash);
    const expectForm = async () => {
      await phone.waitForSelector('#poke-review:visible');
      assert.ok(await phone.evaluate(() => location.hash === '#poke' && !location.search), 'only the shortcut remains');
      assert.ok(await phone.inputValue('#poke-target') === link, 'the intended contact is selected');
      assert.ok(await phone.textContent('#poke-key') === key, 'the full key is shown');
      assert.equal(await phone.isChecked('#poke-consent'), false);
      const rects = await phone.evaluate(() => ['poke-key', 'poke-send'].map((id) => {
        const field = document.getElementById(id);
        const { left, right, top, bottom } = field.getBoundingClientRect();
        return { left, right, top, bottom, visible: top >= document.querySelector('.site-header').getBoundingClientRect().bottom &&
          bottom <= innerHeight && left >= 0 && right <= innerWidth && field.scrollWidth <= field.clientWidth + 1 };
      }));
      assert.ok(rects.every((r) => r.visible), 'key and post button visible immediately ' + JSON.stringify(rects));
    };
    const visit = async (fragment) => {
      await phone.evaluate((value) => { location.hash = value; }, fragment);
      await phone.waitForFunction(() => location.hash === '#poke');
    };
    await expectForm();
    await phone.click('#poke-send');
    await phone.waitForSelector('#poke-out.is-bad');
    assert.deepEqual(aamio.log, [], 'no consent, no inbox');
    const self = (await phone.textContent('#poke-link')).replace('https://poke.aamio.at/', '#poke&to=').replace('#key=', '&key=');
    const wrong = prefix.slice(0, 7) + (prefix.endsWith('0') ? '1' : '0');
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const noncanonical = key.slice(0, -1) + alphabet[alphabet.indexOf(key.at(-1)) + 1];
    assert.ok(Buffer.from(noncanonical, 'base64url').equals(Buffer.from(key, 'base64url')));
    for (const bad of [hash.replace(prefix, wrong), hash + '&key=' + key, hash.replace(key, noncanonical),
      hash.replace('#poke&', '#poke?'), hash.replace('#poke&', '#poke%26'), hash.replace('#poke', '#POKE'),
      hash.replace(key, '%41' + key.slice(1)), '#poke&to=' + prefix, '#poke&key=' + key, self]) {
      await phone.check('#poke-consent');
      await visit(bad);
      assert.ok(await phone.inputValue('#poke-target') === '', 'invalid or self link clears previous target');
      assert.ok(await phone.isHidden('#poke-review'));
      assert.equal(await phone.isChecked('#poke-consent'), false);
      assert.match(await phone.textContent('#poke-out'), /Nothing has been posted/);
      await visit(hash);
      await expectForm();
    }
    assert.deepEqual(aamio.log, []);
    assert.deepEqual(leaked, [], 'full recipient key stays local');
    assert.equal(external, 0, 'no inbox, watch or external request before consent');
    await phone.check('#poke-consent');
    await phone.click('#poke-change');
    assert.ok(await phone.inputValue('#poke-target') === '', 'change clears the target');
    assert.ok(await phone.isVisible('#poke-target'));
    assert.equal(await phone.isChecked('#poke-consent'), false);
    await visit(hash);
    await phone.check('#poke-consent');
    await phone.click('#poke-send');
    await phone.waitForSelector('#poke-withdraw:visible');
    await visit(self);
    assert.ok(await phone.isHidden('#poke-form'));
    assert.ok(await phone.inputValue('#poke-target') === link, 'the intended contact is selected');
    assert.deepEqual(aamio.log, ['open', 'public post']);
    assert.deepEqual(aamio.posts[0].tags, ['poke.' + prefix]);
    assert.ok(!JSON.stringify(aamio.posts[0]).includes(key));
    assert.deepEqual(leaked, [], 'the post does not send the full recipient key either');
    return [receiver, phone];
  },

  // A contact link must not repoint a private reply, publish an address or copy a conversation draft.
  async pokeDraft(browser) {
    const aamio = world();
    const a = await device(browser, aamio, 'computer', '#another-device');
    await a.click('#recv-open');
    await a.waitForSelector('#recv-w:visible');
    const b = await device(browser, aamio, 'phone', '#another-device&to=' + await a.textContent('#recv-w'));
    await b.fill('#send-text', 'First line');
    await b.click('#send-go');
    await reads(a, 'First line');
    await a.fill('#talk-text', 'Still for the first person');
    const recipient = await a.textContent('#talk-with');
    const before = [...aamio.log];
    const key = crypto.randomBytes(32);
    const prefix = crypto.createHash('sha256').update(key).digest('hex').slice(0, 8);
    const contact = '#poke&to=' + prefix + '&key=' + key.toString('base64url');
    for (const next of [contact, contact + '&unexpected=1']) {
      await a.evaluate(value => { location.hash = value; }, next);
      await a.waitForFunction(() => location.hash === '#poke');
      assert.equal(await a.isVisible('#poke-review'), next === contact);
      assert.ok(!await a.isChecked('#poke-consent'));
      assert.ok(await a.textContent('#talk-with') === recipient);
      assert.ok(await a.inputValue('#talk-text') === 'Still for the first person');
      assert.deepEqual(aamio.log, before);
    }
    await a.press('#talk-text', 'Enter');
    await reads(b, 'Still for the first person');
    return [a, b];
  },

  // Contact by key: the poke shows up by itself, and the answer comes where the poke was sent from.
  async poke(browser) {
    const aamio = world();
    const [a, b] = await Promise.all([device(browser, aamio, 'phone', '#poke'), device(browser, aamio, 'computer', '#poke')]);
    await b.click('#poke-check');
    await a.fill('#poke-target', await b.textContent('#poke-link'));
    await a.check('#poke-consent');
    await a.click('#poke-send');
    await b.waitForSelector('#poke-list li');
    await b.waitForFunction(() => { const box = document.querySelector('#poke-list li').getBoundingClientRect(); return box.top > 60 && box.bottom <= innerHeight; });
    assert.ok(await b.isDisabled('#poke-list button'), 'the key is checked before an answer');
    assert.equal(aamio.qr.calls, 0, 'a Poke requests no QR code');
    // A stranger who read the public poke writes first. The field waits for the one who was asked.
    const mine = await a.textContent('#recv-w');
    aamio.put(mine, JSON.stringify({ text: 'I read your poke', reply_to: 'c'.repeat(20) }));
    await a.waitForFunction(() => document.querySelector('#talk-log').textContent.includes('I read your poke'));
    assert.ok(await a.isHidden('#talk-write'));
    await b.check('#poke-list input');
    await b.click('#poke-list button');
    assert.deepEqual(aamio.log, ['open', 'public post'], 'choosing to answer opens and sends nothing');
    await says(b, 'This is private.');
    await reads(a, 'This is private.');
    await says(a, 'Good to hear from you.');
    await reads(b, 'Good to hear from you.');
    assert.deepEqual(aamio.log.slice(2), ['open', 'sealed', 'sealed']);
    return [a, b];
  },

  // A contact card on a very small screen, as a Cardputer's. Auto reads it with nothing to set (Admin, 22 December 2026:
  // "auto er auto").
  async cameraSmall(browser) {
    const aamio = world();
    const { a, link, key } = await cardShown(browser, aamio, 'computer');
    const b = await device(browser, aamio, 'small', '');
    await phoneCamera(b, { text: link, square: 2.5, tall: true });
    await b.click('#start-scan');
    await b.waitForSelector('#start-review:visible');
    assert.equal(await b.textContent('#start-owner'), key);
    await inView(b, ['#start-owner', '#start-write']);
    const [{ audio, video }] = await b.evaluate(() => window.asked);
    assert.deepEqual([audio, video.width.ideal, video.height.ideal, video.facingMode.ideal], [false, 1920, 1080, 'environment']);
    assert.equal(await b.locator('#start input[type=range]').count(), 0, 'Auto has nothing to set');
    assert.deepEqual(await b.evaluate(() => window.turned), [], 'the light stays as it was');
    await cameraIsOff(b);
    return [a, b];
  },

  // The same on a screen that turns all white in the picture. Auto turns the light down by itself, and puts it back.
  async cameraGlare(browser) {
    const aamio = world();
    const { a, link, key } = await cardShown(browser, aamio, 'computer');
    const b = await device(browser, aamio, 'phone', '');
    await phoneCamera(b, { text: link, square: 3, tall: true, over: 4, stops: 4 });
    await b.click('#start-scan');
    await b.waitForSelector('#start-review:visible');
    assert.equal(await b.textContent('#start-owner'), key);
    await cameraIsOff(b);
    const turned = await b.evaluate(() => window.turned);
    assert.ok(turned[0] < 0, 'the light is turned down: ' + turned);
    assert.equal(await b.evaluate(() => window.left), 0, 'the camera is let go with the light it came with: ' + turned);
    // A camera without that setting is left alone.
    const c = await device(browser, aamio, 'phone', '');
    await phoneCamera(c, { text: link, square: 3, tall: true, over: 4 });
    await c.click('#start-scan');
    await c.waitForFunction(() => window.looks.length > 20, null, { timeout: 15000 });
    assert.ok(await c.isVisible('#start-camera'), 'the all white code cannot be read');
    assert.deepEqual(await c.evaluate(() => window.turned), []);
    await c.click('#start-camera-stop');
    await cameraIsOff(c);
    return [a, b, c];
  },

  // Zoom in Custom: the box shows exactly the part that is read, also while the slider moves, and a code outside it is
  // left alone. A contact card read here opens the same key check as in Auto.
  async cameraZoom(browser) {
    const aamio = world();
    const { a, link, key } = await cardShown(browser, aamio, 'computer');
    const b = await device(browser, aamio, 'phone', '#qrcast');
    await phoneCamera(b, { ramp: true, tall: true });
    await b.click('#qr-camera');
    await b.waitForFunction(() => window.looks.length > 1);
    assert.ok(await b.isHidden('#qr-light'), 'no Light for a camera without it');
    assert.doesNotMatch(await b.textContent('#qr-out'), /Light/);
    for (const zoom of ['1', '2.5', '4']) {
      await b.fill('#qr-zoom', zoom);
      assert.equal(await b.textContent('#qr-view output'), Number(zoom).toFixed(1) + 'x');
      const from = await b.evaluate(() => window.looks.length);
      await b.waitForFunction((n) => window.looks.length > n + 2, from);
      const looks = await b.evaluate((n) => window.looks.slice(n + 1), from);
      const whole = looks.reduce((most, look) => (look[2] > most[2] ? look : most));
      assert.ok(looks.every(([x, y, w, h]) => x >= whole[0] && y >= whole[1] && x + w <= whole[0] + whole[2] && y + h <= whole[1] + whole[3]));
      assert.ok(looks.some(([, , w, h, , , cw, ch]) => w === cw && h === ch), `a part is read as it is at ${zoom}x`);
      const shot = (await b.locator('#qr-view .try-camera-picture').screenshot()).toString('base64');
      const seen = await b.evaluate(async (data) => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + data;
        await image.decode();
        const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const spot = (x, y) => [...ctx.getImageData(x, y, 1, 1).data].slice(0, 2);
        return { width: image.width, height: image.height, first: spot(20, 20), last: spot(image.width - 21, image.height - 21) };
      }, shot);
      const expected = [
        whole[0] + whole[2] * 20.5 / seen.width, whole[1] + whole[3] * 20.5 / seen.height,
        whole[0] + whole[2] * (1 - 20.5 / seen.width), whole[1] + whole[3] * (1 - 20.5 / seen.height)];
      const got = [seen.first[0] * 1080 / 255, seen.first[1] * 1920 / 255, seen.last[0] * 1080 / 255, seen.last[1] * 1920 / 255];
      got.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 28, `${zoom}x shows what is read: ${got.map(Math.round)} for ${expected.map(Math.round)}`));
    }
    // Zoomed in on the middle, the card beside it is not in the picture and is not read. The finger moves the slider
    // back, the reading goes on under it, and the card is read before the finger lets go.
    await b.evaluate((text) => { window.scene = { ...window.scene, ramp: false, text, square: 4, at: [330, 0] }; }, link);
    const from = await b.evaluate(() => window.looks.length);
    await b.waitForFunction((n) => window.looks.length > n + 6, from);
    assert.ok(await b.isVisible('#qr-view') && await b.isHidden('#start-review'));
    const track = await b.locator('#qr-zoom').boundingBox();
    const y = track.y + track.height / 2;
    await b.mouse.move(track.x + track.width - 8, y);
    await b.mouse.down();
    for (let part = 9; part >= 0 && await b.isVisible('#qr-view'); part--) {
      const before = await b.evaluate(() => window.looks.length);
      await b.mouse.move(track.x + 8 + (track.width - 16) * part / 10, y);
      await b.waitForFunction((n) => window.looks.length > n || document.getElementById('qr-view').hidden, before);
    }
    await b.waitForSelector('#start-review:visible');
    await b.mouse.up();
    assert.equal(await b.textContent('#start-owner'), key);
    await inView(b, ['#start-owner', '#start-write']);
    await cameraIsOff(b);
    return [a, b];
  },

  // Light in Custom: a standing slider beside the picture, only when the camera can change its light.
  async cameraLight(browser) {
    const aamio = world();
    const { a, link, key } = await cardShown(browser, aamio, 'computer');
    const b = await device(browser, aamio, 'small', '#qrcast');
    await phoneCamera(b, { text: link, tall: true, over: 4, stops: 4 });
    await b.click('#qr-camera');
    await b.waitForSelector('#qr-light:visible');
    assert.match(await b.textContent('#qr-out'), /turn Light down/);
    assert.deepEqual(await b.evaluate(() => { const { min, max, step, value } = document.getElementById('qr-light'); return [min, max, step, value]; }), ['-4', '4', '0.1', '0']);
    const [picture, light, zoom] = await b.evaluate(() => ['.try-camera-picture', '#qr-light', '#qr-zoom'].map((id) => {
      const { left, right, top, bottom, width, height } = document.querySelector('#qr-view ' + id).getBoundingClientRect();
      return { left, right, top, bottom, width, height };
    }));
    assert.ok(light.height > 2 * light.width && light.left >= picture.right && light.top >= picture.top - 1 && light.bottom <= picture.bottom + 1, 'Light stands beside the picture');
    assert.ok(zoom.width > 2 * zoom.height && zoom.top >= picture.bottom && zoom.right <= picture.right, 'Zoom lies under the picture');
    await b.waitForFunction(() => window.looks.length > 12);
    assert.deepEqual(await b.evaluate(() => window.turned), [], 'Custom leaves the light to the visitor');
    assert.ok(await b.isVisible('#qr-view'), 'the all white code is not read');
    // Stopped while a slow camera is on its way back to its own light, it is let go only when it is there.
    await b.evaluate(async () => {
      const light = document.getElementById('qr-light');
      window.scene.slow = 150;
      for (const value of ['-1', '0']) { light.value = value; light.dispatchEvent(new Event('input')); }
      while (window.turned.at(-1) !== 0) await new Promise((done) => setTimeout(done, 5));
      document.getElementById('qr-cancel').click();
    });
    await cameraIsOff(b);
    assert.deepEqual(await b.evaluate(() => [window.turned, window.left]), [[-1, 0], 0], 'the light the camera is let go with');
    await b.evaluate(() => { window.scene.slow = 0; window.turned = []; });
    await b.click('#qr-camera');
    await b.waitForSelector('#qr-light:visible');
    // Down is darker, also after a touch that changed nothing.
    await b.fill('#qr-light', '0');
    await b.mouse.click(light.left + light.width / 2, light.bottom - light.height / 4);
    await b.waitForSelector('#start-review:visible');
    assert.equal(await b.textContent('#start-owner'), key);
    await cameraIsOff(b);
    const turned = await b.evaluate(() => window.turned);
    assert.ok(turned[0] < -1 && await b.evaluate(() => window.left) === 0, 'down is darker, and the camera is let go with its own light: ' + turned);
    return [a, b];
  },

  // The picture, the sliders, Stop and what to do next are on the screen together, on every size of it.
  async cameraFit(browser) {
    const aamio = world();
    // On an iPhone vh is more than the screen shows while Safari's bars are there, and no browser here tells them apart.
    const rules = fs.readFileSync(path.join(web, 'try-aamio.html'), 'utf8').match(/^.*\.try-camera.*\{.*\}$/gm);
    assert.ok(rules.length > 10 && rules.some((rule) => rule.includes('var(--screen)')));
    assert.deepEqual(rules.filter((rule) => /\dvh/.test(rule)), [], 'the camera is measured with the bars on the screen');
    // Safari goes too far when two of these come close together.
    const script = fs.readFileSync(path.join(web, 'assets/try-aamio.js'), 'utf8');
    assert.ok(!script.includes('scrollBy('), 'the page is scrolled to a place, not by a distance');
    const pages = [];
    for (const screen of ['small', 'phone', 'side', 'long', 'computer', 'tall']) {
      const page = await device(browser, aamio, screen, '#qrcast');
      await phoneCamera(page, { stops: 2, tall: screen === 'small' || screen === 'phone' });
      await page.click('#qr-camera');
      await page.waitForSelector('#qr-light:visible');
      await page.waitForFunction(() => document.getElementById('qr-out').textContent.startsWith('Aim at'));
      await inView(page, ['#qr-view .try-camera-picture', '#qr-light', '#qr-zoom', '#qr-view output', '#qr-cancel', '#qr-out']);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), screen + ': nothing sticks out');
      const [slider, button] = await page.evaluate(() => [document.getElementById('qr-zoom').offsetWidth, document.getElementById('qr-cancel').offsetHeight]);
      assert.ok(slider >= 100 && button < 60, `${screen}: Zoom is long enough to drag, ${slider} px, and the button has one line, ${button} px`);
      // After Stop the words and the button that starts it again are on the screen, also when the page has been moved.
      await page.evaluate(() => scrollBy(0, 100));
      await page.click('#qr-cancel');
      await cameraIsOff(page);
      assert.ok(await page.isHidden('#qr-view'));
      await inView(page, ['#qr-camera', '#qr-out']);
      await page.click('#mode-auto');
      await page.click('#start-scan');
      await page.waitForFunction(() => document.getElementById('start-out').textContent.startsWith('Keep the card'));
      await inView(page, ['#start-camera .try-camera-picture', '#start-camera-stop', '#start-out']);
      await page.click('#start-camera-stop');
      await cameraIsOff(page);
      // On its side the phone has just too little room for both, so the words are what counts.
      await inView(page, ['side', 'long'].includes(screen) ? ['#start-out'] : ['#start-scan', '#start-out']);
      pages.push(page);
    }
    return pages;
  },

  // Turning the phone while the camera runs moves the page away under it, and the picture comes back on the screen.
  async cameraTurn(browser) {
    const aamio = world();
    const page = await device(browser, aamio, 'phone', '#qrcast');
    await phoneCamera(page, { text: '', tall: true });
    const turn = (screen) => page.setViewportSize({ width: SCREENS[screen][0], height: SCREENS[screen][1] });
    for (const [view, start, words, stop, parts] of [
      ['#mode-custom', '#qr-camera', '#qr-out', '#qr-cancel', ['#qr-view .try-camera-picture', '#qr-zoom', '#qr-cancel', '#qr-out']],
      ['#mode-auto', '#start-scan', '#start-out', '#start-camera-stop', ['#start-camera .try-camera-picture', '#start-camera-stop', '#start-out']],
    ]) {
      if (view === '#mode-auto') await page.click(view);
      await page.click(start);
      await page.waitForFunction((id) => /^(Aim at one|Keep the card)/.test(document.querySelector(id).textContent), words);
      for (const screen of ['side', 'phone', 'side', 'phone']) {
        await turn(screen);
        await inView(page, parts);
      }
      // Safari drops every wish to scroll until the phone has turned, and a slow phone takes longer.
      await page.evaluate(() => {
        const [real, from] = [window.scrollTo, Date.now()];
        window.scrollTo = (...where) => { if (Date.now() - from > 1300) real.apply(window, where); };
        window.scrollAsBefore = () => { window.scrollTo = real; };
      });
      await turn('side');
      // A thumb that slips while the phone is turned changes nothing.
      await page.waitForTimeout(150);
      await page.evaluate(() => dispatchEvent(new Event('touchmove')));
      await inView(page, parts);
      await page.evaluate(() => window.scrollAsBefore());
      // A finger that moves the page afterwards decides.
      await turn('phone');
      await page.waitForTimeout(800);
      const moved = await page.evaluate(() => { dispatchEvent(new Event('touchmove')); scrollTo(0, 0); return scrollY; });
      await page.waitForTimeout(1200);
      assert.equal(await page.evaluate(() => scrollY), moved, 'the page stays where the finger left it');
      await page.click(stop);
      await cameraIsOff(page);
      // With the camera off the page is left alone.
      const place = await page.evaluate(() => { scrollTo(0, 0); return scrollY; });
      await turn('side');
      await turn('phone');
      await page.waitForTimeout(700);
      assert.equal(await page.evaluate(() => scrollY), place);
    }
    return [page];
  },

  // Safari also drops wishes to scroll while it fits the page to its own bars, with the phone held still. What was asked for
  // comes on the screen all the same, also when the bars have moved the page a little. The asking ends when someone moves
  // the page or presses something, and nobody who writes is moved again.
  async scrollLost(browser) {
    const aamio = world();
    const page = await device(browser, aamio, 'phone', '#qrcast');
    await phoneCamera(page, { text: '', tall: true });
    // Someone comes down the page until the button shows, and presses it there. The mouse does not move the page first.
    const press = async (button) => page.mouse.click(...await page.evaluate((id) => {
      const place = () => document.querySelector(id).getBoundingClientRect();
      scrollBy(0, place().bottom + 20 - innerHeight);
      return [place().x + place().width / 2, place().y + place().height / 2];
    }, button));
    for (const [view, start, words, stop, parts] of [
      ['#mode-custom', '#qr-camera', '#qr-out', '#qr-cancel', ['#qr-view .try-camera-picture', '#qr-zoom', '#qr-cancel', '#qr-out']],
      ['#mode-auto', '#start-scan', '#start-out', '#start-camera-stop', ['#start-camera .try-camera-picture', '#start-camera-stop', '#start-out']],
    ]) {
      if (view === '#mode-auto') await page.click(view);
      const on = async (time) => {
        await lose(page, time);
        await press(start);
        await page.waitForFunction((id) => /^(Aim at one|Keep the card)/.test(document.querySelector(id).textContent), words);
        await wasLost(page, view);
      };
      const off = async () => { await page.click(stop); await cameraIsOff(page); };
      for (const [reducedMotion, bars] of [['reduce', 40], ['no-preference', -40]]) {
        await page.emulateMedia({ reducedMotion });
        await on(1200);
        await page.evaluate((by) => scrollBy(0, by), bars);
        await inView(page, parts);
        await off();
        await pause(700);
      }
      await page.emulateMedia({ reducedMotion: 'reduce' });
      for (const hand of ['touchmove', 'pointerdown', 'input', 'the other way', 'writing']) {
        await on(700);
        const place = await page.evaluate((name) => {
          if (name === 'the other way') scrollBy(0, -200);
          else if (name === 'writing') document.body.appendChild(Object.assign(document.createElement('input'), { type: 'text', id: 'field' })).focus({ preventScroll: true });
          else dispatchEvent(new Event(name));
          return scrollY;
        }, hand);
        await pause(1500);
        assert.equal(await page.evaluate(() => scrollY), place, `${view}, ${hand}: the page stays where it is`);
        await page.evaluate(() => document.getElementById('field')?.remove());
        await off();
      }
    }
    // The contact card with its code and key.
    await lose(page, 1200);
    await press('#start-show');
    await page.waitForSelector('#start-card:visible');
    await inView(page, ['#start-qr', '#start-key']);
    await wasLost(page, 'the card');
    return [page];
  },

  // A refused camera leaves a way on in both views, and one that is allowed after Stop is let go at once. A code from
  // elsewhere is answered with what to aim at, and the words are on a small screen beside the picture.
  async cameraRefused(browser) {
    const aamio = world();
    const page = await device(browser, aamio, 'small', '#qrcast');
    await page.evaluate(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('no', 'NotAllowedError'); }; });
    await page.click('#qr-camera');
    await page.waitForFunction(() => document.getElementById('qr-out').textContent.startsWith('Could not start the camera'));
    assert.ok(await page.isHidden('#qr-view') && await page.isVisible('#qr-camera') && await page.isVisible('#qr-input-card'));
    await page.click('#mode-auto');
    await page.click('#start-scan');
    await page.waitForFunction(() => document.getElementById('start-out').textContent.startsWith('The camera could not start'));
    assert.ok(await page.isHidden('#start-camera') && await page.isVisible('#start-scan'));
    await phoneCamera(page, { text: 'https://example.com/', square: 5, tall: true });
    await page.evaluate(() => {
      const open = navigator.mediaDevices.getUserMedia;
      navigator.mediaDevices.getUserMedia = (wanted) => new Promise((resolve) => { window.allow = async () => resolve(await open(wanted)); });
    });
    await page.click('#start-scan');
    await page.click('#start-camera-stop');
    await page.evaluate(() => window.allow());
    await cameraIsOff(page);
    assert.ok(await page.isHidden('#start-camera'));
    await page.click('#start-scan');
    await page.evaluate(() => window.allow());
    await page.waitForFunction(() => document.getElementById('start-out').textContent.startsWith('That QR code is not an aamio contact card'));
    await inView(page, ['#start-camera .try-camera-picture', '#start-camera-stop', '#start-out']);
    await page.click('#start-camera-stop');
    await page.click('#mode-custom');
    await page.click('#tab-earshot');
    await page.click('#mode-qr');
    await page.click('#qr-camera');
    await page.evaluate(() => window.allow());
    await page.waitForFunction(() => document.getElementById('qr-out').textContent.startsWith('That QR code opens nothing here. Aim at a contact card'));
    await inView(page, ['#qr-view .try-camera-picture', '#qr-zoom', '#qr-cancel', '#qr-out']);
    await page.click('#qr-cancel');
    await cameraIsOff(page);
    return [page];
  },

  // Safari on a busy phone can fail to give pictures for a moment. The camera goes on and reads the next one, and stops
  // with words that help only when none can be read for five seconds.
  async cameraMiss(browser) {
    const aamio = world();
    const { a, link, key } = await cardShown(browser, aamio, 'computer');
    const page = await device(browser, aamio, 'phone', '#qrcast');
    await phoneCamera(page, { text: '', tall: true });
    await page.evaluate(() => {
      const real = CanvasRenderingContext2D.prototype.getImageData;
      // Of eleven pictures in a row, this many fail.
      window.bad = 9;
      let turn = 0;
      CanvasRenderingContext2D.prototype.getImageData = function (...rest) {
        if (turn++ % 11 < window.bad) {
          window.misses++;
          throw new DOMException('Unable to get image data from canvas', 'InvalidStateError');
        }
        return real.apply(this, rest);
      };
    });
    for (const [view, start, box, out, stop, words] of [
      ['#mode-custom', '#qr-camera', '#qr-view', '#qr-out', '#qr-cancel', 'The camera picture could not be read. Paste the link'],
      ['#mode-auto', '#start-scan', '#start-camera', '#start-out', '#start-camera-stop', "The camera picture could not be read. Use the phone's camera app"],
    ]) {
      await page.click(view);
      await page.evaluate(() => { window.bad = 9; window.misses = 0; });
      await page.click(start);
      await page.waitForFunction(() => window.misses > 20);
      assert.ok(await page.isVisible(box), `${view}: the camera goes on`);
      // Three seconds without a single one, which is far more than ten in a row.
      await page.evaluate(() => { window.bad = 11; });
      await pause(3000);
      assert.ok(await page.isVisible(box), `${view}: the camera waits for the phone`);
      await page.evaluate(() => { window.bad = 0; });
      await pause(300);
      await page.click(stop);
      await cameraIsOff(page);
      await page.evaluate(() => { window.bad = 11; });
      await page.click(start);
      await page.waitForFunction(([name, text]) => document.querySelector(name).textContent.startsWith(text), [out, words], { timeout: 9000 });
      await cameraIsOff(page);
      assert.ok(await page.isHidden(box) && await page.isVisible(start), `${view}: the camera is off, and can be started again`);
      await inView(page, [start, out]);
    }
    // A card is read from the pictures that do come.
    await phoneCamera(page, { text: link, square: 3, tall: true });
    await page.evaluate(() => { window.bad = 9; });
    await page.click('#start-scan');
    await page.waitForSelector('#start-review:visible');
    assert.equal(await page.textContent('#start-owner'), key);
    await cameraIsOff(page);
    return [a, page];
  },

  // The camera stops after 45 seconds, counted from the last touch of a slider. The clock runs faster here.
  async cameraTime(browser) {
    const aamio = world();
    const page = await device(browser, aamio, 'phone', '#qrcast');
    await phoneCamera(page, { tall: true });
    await page.evaluate(() => {
      const wait = window.setTimeout;
      window.setTimeout = (run, ms, ...rest) => wait(run, ms === 45000 ? 1500 : ms, ...rest);
    });
    await page.click('#qr-camera');
    await page.waitForFunction(() => window.looks.length > 0);
    for (let i = 0; i < 4; i++) {
      await pause(600);
      await page.fill('#qr-zoom', String(1.5 + i / 2));
      assert.ok(await page.isVisible('#qr-view'), 'the camera stays on while the slider is in use');
    }
    await page.waitForFunction(() => document.getElementById('qr-out').textContent.startsWith('Camera time is up'), null, { timeout: 4000 });
    await cameraIsOff(page);
    // The next time starts from the whole picture again.
    await page.click('#qr-camera');
    assert.equal(await page.inputValue('#qr-zoom'), '1');
    assert.equal(await page.evaluate(() => document.getElementById('qr-video').style.transform), '');
    await page.click('#qr-cancel');
    await cameraIsOff(page);
    // Someone who has gone on to read further down meanwhile is left there, also in a browser that does not hold the
    // place by itself, as Safari.
    for (const [view, start, out, words] of [['#mode-custom', '#qr-camera', '#qr-out', 'Camera time is up'], ['#mode-auto', '#start-scan', '#start-out', 'The camera stopped after']]) {
      await page.click(view);
      for (const alone of [false, true]) {
        const style = alone && await page.addStyleTag({ content: '* { overflow-anchor: none !important; }' });
        await page.click(start);
        await page.waitForFunction((id) => /^(Aim at|Keep the card)/.test(document.querySelector(id).textContent), out);
        await pause(500);
        const place = () => page.evaluate(() => Math.round(document.querySelector('.site-footer').getBoundingClientRect().top - innerHeight));
        await page.evaluate(() => scrollBy(0, document.querySelector('.site-footer').getBoundingClientRect().top - innerHeight));
        const before = await place();
        await page.waitForFunction(([id, text]) => document.querySelector(id).textContent.startsWith(text), [out, words], { timeout: 4000 });
        await pause(300);
        assert.ok(Math.abs(await place() - before) < 3, `${view}${alone ? ', alone' : ''}: the page stays: ${before}, then ${await place()}`);
        if (style) await style.evaluate((node) => node.remove());
      }
    }
    return [page];
  },
};

(async () => {
  const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(scenarios);
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_BIN || undefined, headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  try {
    // Two at a time: each has two pages, and the sound ones hash for a while.
    const left = [...names];
    await Promise.all([0, 1].map(async () => {
      for (let name = left.shift(); name; name = left.shift()) {
        const pages = await scenarios[name](browser).catch((error) => { throw new Error(`${name}: ${error.message}`, { cause: error }); });
        for (const page of pages) {
          assert.deepEqual(page.problems, [], name + ': no errors on the page');
          assert.doesNotMatch(await page.innerText('body'), /Stopped (listening|watching)/, name + ': both sides still listen');
          await page.context().close();
        }
        console.log('OK: ' + name);
      }
    }));
  } finally {
    await browser.close();
  }
})().catch((error) => {
  // A browser navigation error can contain the entire fragment. Keep keys out of test logs.
  const safe = text => String(text).replace(/[A-Za-z0-9_-]{43,}/g, '[redacted]');
  console.error(safe(error.cause?.stack || error.stack));
  console.error(safe(error.message));
  process.exitCode = 1;
});
