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
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const web = path.resolve(__dirname, '../web');
const origin = 'https://two-devices.invalid';
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, PUT, POST, DELETE' };
const now = () => Math.floor(Date.now() / 1000);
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

// A small aamio: inboxes, the board with its scopes, and a decoder that hears the card played last.
function world() {
  const inboxes = new Map();
  const posts = [];
  const log = [];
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
      const file = path.resolve(web, '.' + (url.pathname === '/try-aamio' ? '/try-aamio.html' : url.pathname));
      return file.startsWith(web + path.sep) && fs.existsSync(file) ? route.fulfill({ path: file }) : route.abort();
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const headers = req.headers();
    const [, w, action, after] = url.pathname.split('/');
    if (url.origin === 'https://aamio.at') {
      if (req.method() === 'PUT') {
        const allow = headers['x-allow']?.split(',') || [];
        inboxes.set(w, { allow, messages: [], ttl: Number(headers['x-ttl']) });
        log.push('open');
        return json({ allow, expire_at: now() + Number(headers['x-ttl']) }, 201);
      }
      if (req.method() === 'DELETE') { inboxes.delete(w); return json({}); }
      if (action === 'gate') return json({});
      const inbox = inboxes.get(w);
      if (!inbox) return json({ error: 'No such inbox' }, 410);
      if (action === 'after') {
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
    if (url.pathname.endsWith('/qrcode_encode')) return json({ qrcode_image: pixel });
    if (url.pathname.endsWith('/audio_encode')) {
      card = req.postDataJSON().data;
      return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'audio/wav' }, body: silence });
    }
    if (url.pathname.endsWith('/audio_decode/auto')) {
      const bytes = Buffer.from(card);
      return json({ data_base64: bytes.toString('base64'), byte_length: bytes.length, text: card, protocol: 'aisense-audio-v2', corrected_bits: 0, mode: 'audible', sample_rate: 48000, duration_seconds: 14 });
    }
    if (url.pathname.includes('/audio_decode/')) return json({ error: 'No intact data packet found.' }, 422);
    return route.abort();
  }
  return { route, inboxes, posts, log, put };
}

const SCREENS = { computer: [1280, 800], phone: [390, 660], small: [320, 568] };

async function device(browser, aamio, screen, hash) {
  const [width, height] = SCREENS[screen];
  const page = await browser.newPage({ viewport: { width, height }, serviceWorkers: 'block', permissions: ['microphone'], reducedMotion: 'reduce' });
  page.setDefaultTimeout(9000);
  page.problems = [];
  page.on('pageerror', (error) => page.problems.push(error.message));
  await page.addInitScript(() => {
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

const played = async (page) => {
  if (await page.isVisible('[data-role=play]')) await page.click('[data-role=play]');
  await page.click('#earshot-play');
  await page.waitForFunction(() => document.getElementById('earshot-play-out').textContent.startsWith('The card has played'));
};
const heard = async (page) => {
  await page.click('#earshot-listen');
  await pause(700);
  await page.locator('#earshot-listen-stop').click({ timeout: 1000 }).catch(() => {});
  await page.waitForSelector('#talk-write:visible');
};
const notice = (page, kind = 'talk') => page.locator(`.try-notice[data-kind=${kind}]`);

const scenarios = {
  // One plays, the other listens, and they go on where they are.
  async sound(browser, player = 'phone', listener = 'computer') {
    const aamio = world();
    const [a, b] = await Promise.all([device(browser, aamio, player, '#earshot'), device(browser, aamio, listener, '#earshot')]);
    await played(a);
    assert.ok(await a.isVisible('#talk-empty'), 'the box says that it waits');
    assert.ok(await a.isHidden('#talk-write'), 'there is no one to write to yet');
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
    const a = await device(browser, aamio, 'computer', '');
    await a.click('#recv-open');
    await a.waitForSelector('#recv-w:visible');
    const b = await device(browser, aamio, 'phone', '#another-device&to=' + await a.textContent('#recv-w'));
    assert.ok(await b.evaluate(() => { const box = document.getElementById('send-go').getBoundingClientRect(); return box.top > 0 && box.bottom <= innerHeight; }), 'the form is ready on the screen');
    assert.equal(aamio.log.length, 1, 'a link opens and sends nothing');
    await b.fill('#send-text', 'Hello from the phone');
    await b.click('#send-go');
    await reads(a, 'Hello from the phone');
    assert.ok(await a.isHidden('#recv-qr'), 'the QR code has done its work');
    await says(a, 'Hello from the computer');
    await reads(b, 'Hello from the computer');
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

  // The inbox ends in the middle of a conversation. What was said stays, and the next line goes on.
  async ends(browser) {
    const aamio = world();
    const a = await device(browser, aamio, 'computer', '');
    await a.click('#recv-open');
    await a.waitForSelector('#recv-w:visible');
    const first = await a.textContent('#recv-w');
    const b = await device(browser, aamio, 'phone', '#another-device&to=' + first);
    await b.fill('#send-text', 'Before');
    await b.click('#send-go');
    await reads(a, 'Before');
    aamio.inboxes.delete(first);
    await a.waitForFunction(() => document.querySelector('#talk').dataset.state === 'still');
    assert.match(await a.innerText('#talk-log'), /Before[\s\S]*The inbox has expired. Your next message opens a new one./);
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
          await page.close();
        }
        console.log('OK: ' + name);
      }
    }));
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error.cause?.stack || error.stack);
  console.error(error.message);
  process.exitCode = 1;
});
