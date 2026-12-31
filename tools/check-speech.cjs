// Dictate, the speech to text button under a field: what a visitor presses, what is written in the field, and that the
// microphone is off when it should be.
//
// The pages come from this checkout over a small server on this machine. The recognizer is played by a few lines that say a
// word for every tenth of a second of sound, and the language packs are small files made here. The microphone is a tone made
// in the page, so no real one is opened. Everything else is the site's own.
//
// Run with node tools/check-speech.cjs [scenario ...]. Same PLAYWRIGHT_MODULE and BROWSER_BIN as check-try-aamio-links.cjs.
// ENGINE=firefox runs it in an installed Firefox, which BROWSER_BIN then points to.
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');
const playwright = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const web = path.resolve(__dirname, '../web');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };

// ------------------------------------------------------------------ the server --

const REV = '1'.repeat(40);
const files = {};
for (const name of Object.keys(JSON.parse(fs.readFileSync(path.join(web, 'assets/speech/models.json'), 'utf8')).files)) {
  const inside = Buffer.concat([Buffer.from(JSON.stringify(name) + '\n'), crypto.randomBytes(['engine', 'vad'].includes(name) ? 40000 : 1400000)]);
  files[name] = name === 'engine' ? inside : zlib.gzipSync(inside, { level: 1 });
}
const size = (name) => files[name].length;
const all = (pack) => size('engine') + size('vad') + size(pack);
const list = JSON.stringify({ source: 'here', rev: REV, files: Object.fromEntries(Object.entries(files).map(([name, data]) =>
  [name, { from: name, bytes: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex') }])) });

// The words it hears, one for each tenth of a second that is not silent. The last one may change until the end, and the
// first says which language and which pack it was opened with.
const engine = ({ words, slow = 0, fails = false }) => `
const WORDS = ${JSON.stringify(words)};
export function engine(wasm, pack, vad, tag, Transcript) {
  const name = JSON.parse(new TextDecoder().decode(pack).split("\\n", 1)[0]);
  const said = new Transcript();
  let loud = 0;
  const heard = (last) => {
    const count = Math.min(WORDS.length + 1, Math.floor(loud / 1600));
    const words = ["(" + tag + "/" + name + ")", ...WORDS].slice(0, count).map((text) => ({ text }));
    if (!last && words.length > 1) words.at(-1).text += "~";
    return said.update([{ type: "replace", words }]);
  };
  return {
    push(pcm) {
      if (${fails} && loud > 8000) throw new Error("broken");
      if (pcm.some((value) => Math.abs(value) > 0.01)) loud += pcm.length;
      return heard(false);
    },
    finish() {
      for (const until = performance.now() + ${slow}; performance.now() < until;);
      return heard(true);
    },
  };
}`;

function serve() {
  const rules = { words: ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'], longest: 0, cut: {}, bad: {}, rate: 0, sent: 0, asked: [] };
  const server = http.createServer(async (request, response) => {
    const where = decodeURIComponent(request.url.split(/[?#]/)[0]);
    const give = (type, body) => response.writeHead(200, { 'content-type': type }).end(body);
    if (where === '/assets/speech/models.json') return give('application/json', list);
    if (where === '/assets/speech/engine.js') return give('text/javascript', engine(rules));
    if (where === '/assets/speech/session.js' && rules.longest) {
      return give('text/javascript', fs.readFileSync(path.join(web, where), 'utf8').replace(/const LONGEST = \d+;/, `const LONGEST = ${rules.longest};`));
    }
    const pack = new RegExp(`^/assets/speech/${REV}/([a-z-]+)\\.bin$`).exec(where)?.[1];
    if (!pack) {
      let file = path.join(web, where);
      if (!path.extname(file)) file += '.html';
      if (!file.startsWith(web + path.sep) || !fs.existsSync(file)) return response.writeHead(404).end();
      return response.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(fs.readFileSync(file));
    }
    const from = Number(/^bytes=(\d+)-$/.exec(request.headers.range || '')?.[1] || 0);
    rules.asked.push([pack, from]);
    response.setMaxListeners(0);
    const data = rules.bad[pack] ? Buffer.alloc(files[pack].length, 7) : files[pack];
    response.writeHead(from ? 206 : 200, { 'content-type': 'application/octet-stream', 'content-length': data.length - from });
    // A cut ends the connection there: once for each number in a list, and every time for a number alone.
    const cut = rules.cut[pack];
    const end = (Array.isArray(cut) ? cut.shift() : cut) ?? data.length;
    for (let at = from; at < end; at += 65536) {
      const piece = data.subarray(at, Math.min(end, at + 65536));
      if (!response.write(piece)) await new Promise((done) => { response.once('drain', done); response.once('close', done); });
      if (response.destroyed) return;
      rules.sent += piece.length;
      if (rules.rate) await pause(1000 * piece.length / rules.rate);
    }
    // What has been sent is let through before the connection goes.
    if (end < data.length) setTimeout(() => response.destroy(), 50);
    else response.end();
  });
  return new Promise((ready) => server.listen(0, '127.0.0.1', () => ready({ server, rules, at: `http://localhost:${server.address().port}` })));
}

// -------------------------------------------------------------------- the page --

async function visit(browser, where, { locale = 'en-US', width = 1000, height = 900, mic = 'tone', api = null, ...rules } = {}) {
  const site = await serve();
  Object.assign(site.rules, rules);
  const context = await browser.newContext({ locale, viewport: { width, height }, reducedMotion: 'reduce', serviceWorkers: 'block' });
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  Object.assign(page, { rules: site.rules, problems: [], calls: [] });
  page.on('pageerror', (error) => page.problems.push(error.message));
  page.done = async () => {
    await context.close();
    site.server.closeAllConnections();
    site.server.close();
  };
  await page.addInitScript((kind) => {
    // The microphone, a tone of the page's own. window.mic is what it does at the next press.
    window.mic = kind;
    window.tracks = [];
    window.sounds = [];
    window.inputs = 0;
    const Own = window.AudioContext;
    window.AudioContext = class extends Own { constructor(...given) { super(...given); window.sounds.push(this); } };
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => {
      if (window.mic === 'refused') throw new DOMException('no', 'NotAllowedError');
      if (window.mic === 'missing') throw new DOMException('no', 'NotFoundError');
      if (window.mic === 'asks') await new Promise((done) => { window.allow = done; });
      const context = new Own();
      const out = context.createMediaStreamDestination();
      const tone = new OscillatorNode(context, { frequency: 220 });
      tone.connect(new GainNode(context, { gain: window.mic === 'silence' ? 0 : 0.2 })).connect(out);
      tone.start();
      window.tracks.push(...out.stream.getTracks());
      return out.stream;
    };
    document.addEventListener('input', () => { window.inputs++; });
    // What is uploaded, as Playwright does not see it in Firefox.
    const { append } = FormData.prototype;
    FormData.prototype.append = function (name, value, ...more) {
      if (value instanceof Blob) value.text().then((text) => { window.uploaded = text; });
      return append.call(this, name, value, ...more);
    };
    let hidden = false;
    Object.defineProperty(document, 'hidden', { get: () => hidden });
    window.putAway = (value) => { hidden = value; document.dispatchEvent(new Event('visibilitychange')); };
  }, mic);
  // Nothing goes past this machine. What the page asks of the API is answered here.
  await page.route((url) => url.hostname !== 'localhost', async (route) => {
    const request = route.request();
    page.calls.push(`${request.method()} ${request.url()}`);
    const answer = api && await api(request);
    return answer ? route.fulfill({ headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, ...answer }) : route.abort();
  });
  await page.goto(site.at + where);
  return page;
}
// The line under a field, and what a visitor does with it.
function under(page, field) {
  const row = page.locator(`${field} + .speech, .try-talk-write:has(${field}) + .speech`);
  const own = {
    field: page.locator(field), row, go: row.locator('.speech-go'), panel: row.locator('.speech-panel'), begin: row.locator('.speech-acts .button'),
    link: (words) => row.locator('.speech-link:visible', { hasText: words }),
    value: () => page.inputValue(field),
    said: () => row.locator('.speech-said').innerText(),
    state: (name) => row.and(page.locator(`[data-state="${name}"]`)).waitFor(),
    says: (words, timeout) => row.locator('.speech-said', { hasText: words }).waitFor({ timeout }),
    // Until the field has this in it.
    has: (words) => page.waitForFunction(([id, text]) => document.querySelector(id).value.includes(text), [field, words]),
    async first() {
      await own.go.click();
      await row.locator('.speech-acts .button:enabled').click();
      await own.state('listens');
    },
    async again() {
      await own.go.click();
      await own.state('listens');
    },
    async stop() {
      await own.go.click();
      await own.state('still');
    },
  };
  return own;
}
// Nothing listens any more: the microphone is given back, the sound is closed and the recognizer has let go of its memory.
async function off(page) {
  for (const until = Date.now() + 2000; page.workers().length && Date.now() < until;) await pause(20);
  assert.equal(page.workers().length, 0, 'the recognizer still runs');
  await page.waitForFunction(() => tracks.every((track) => track.readyState === 'ended') && sounds.every((sound) => sound.state === 'closed'), null, { timeout: 2000 })
    .catch(async () => { throw new Error('the microphone is still on: ' + JSON.stringify(await page.evaluate(() => [tracks.map((t) => t.readyState), sounds.map((s) => s.state)]))); });
}
const stored = (page) => page.evaluate(async () => ({ language: localStorage.getItem('aisense-speech-language'),
  packs: (await Promise.all((await caches.keys()).map(async (name) => (await (await caches.open(name)).keys()).map(({ url }) => url.split('/').pop())))).flat().sort() }));
// Words that are whole, and nothing of what the recognizer was still unsure of.
const WHOLE = /^\([\w-]+\/[\w-]+\)( (one|two|three|four|five|six|seven|eight|nine|ten))*$/;

const NOTE = '/speech-to-text';
const scenarios = {
  // The first time takes three presses and one download, and the next one two presses and none.
  async twice(browser) {
    const page = await visit(browser, NOTE);
    const note = under(page, '#note');
    assert.equal(page.rules.sent, 0, 'nothing is fetched before a press');
    await note.go.click();
    await note.panel.waitFor();
    await page.waitForFunction(() => document.activeElement?.matches('.speech-acts .button'), null);
    assert.equal(await note.row.locator('select').inputValue(), 'en', "the browser's language stands ready");
    assert.equal(await note.begin.innerText(), `Download ${Math.round(all('en-ru-uk') / 1e6)} MB and start`);
    assert.equal(page.rules.sent, 0, 'the size is told before anything is fetched');
    await note.begin.click();
    await note.state('listens');
    assert.equal(page.rules.sent, all('en-ru-uk'));
    assert.deepEqual(await stored(page), { language: 'en', packs: ['en-ru-uk.bin', 'engine.bin', 'vad.bin'] });
    assert.equal(await note.panel.isVisible(), false);
    await note.has('three');
    assert.equal(await page.evaluate(() => inputs), 0, 'the page hears of the words when they are done');
    await note.stop();
    const first = await note.value();
    assert.match(first, WHOLE);
    assert.ok(first.startsWith('(en/en-ru-uk) one two three'), first);
    assert.equal(await note.said(), 'Done.');
    assert.equal(await page.evaluate(() => inputs), 1, 'one input event');
    assert.ok(await page.locator('#note-copy').isEnabled(), 'the page knows of the words');
    await off(page);
    await note.again();
    await note.has(first + ' (en');
    await note.stop();
    assert.ok((await note.value()).startsWith(first + ' (en/en-ru-uk)'), 'the next words come after a space');
    assert.equal(page.rules.sent, all('en-ru-uk'), 'nothing is fetched twice');
    await off(page);
    // Undo takes away the last words only, and is gone when something else has been written.
    await note.link('Undo').click();
    assert.equal(await note.value(), first);
    assert.equal(await note.link('Undo').count(), 0);
    assert.equal(await page.evaluate(() => inputs), 3);
    await note.again();
    await note.has(first + ' (en');
    await note.stop();
    await page.locator('#note').press('End');
    await page.keyboard.type('!');
    await page.waitForFunction(() => document.querySelector('.speech-link').hidden);
    return page;
  },

  // The words go where the visitor has put the caret, with a space on both sides. A Tab through the field puts it nowhere.
  async caret(browser) {
    const page = await visit(browser, NOTE);
    const note = under(page, '#note');
    await note.field.fill('Before after');
    await note.first();
    await note.has('one');
    await note.stop();
    assert.match(await note.value(), /^Before after \(en/, 'at the end when no caret was put');
    await note.field.fill('Before after');
    await page.evaluate(() => document.querySelector('#note').setSelectionRange(6, 6));
    await note.field.dispatchEvent('pointerup');
    await note.again();
    await note.has('one');
    await note.stop();
    assert.match(await note.value(), /^Before \(en\/en-ru-uk\) one[ a-z]* after$/);
    await page.reload();
    await note.field.fill('Before after');
    await page.evaluate(() => document.querySelector('#note').setSelectionRange(0, 0));
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    assert.ok(await note.field.evaluate((field) => field === document.activeElement));
    await note.again();
    await note.has('one');
    await note.stop();
    assert.match(await note.value(), /^Before after \(en/, 'a Tab puts no caret');
    return page;
  },

  // Whoever writes in the field while it listens takes over. What stands there stays, and the microphone is off.
  async typing(browser) {
    const page = await visit(browser, NOTE);
    const note = under(page, '#note');
    await note.first();
    await note.has('two');
    await note.field.focus();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' mine');
    await note.state('still');
    await off(page);
    const mine = await note.value();
    assert.match(mine, / mine$/);
    await pause(700);
    assert.equal(await note.value(), mine, 'nothing more is written');
    // The same when the page itself puts something else there.
    await note.again();
    await note.has(mine + ' (en');
    await page.evaluate(() => { document.querySelector('#note').value = 'Another text'; });
    await note.state('still');
    await off(page);
    assert.equal(await note.value(), 'Another text');
    // A line that was on its way when Dictate was pressed is taken away by the page. The words that come go where it stood.
    await page.evaluate(() => { mic = 'asks'; });
    await note.go.click();
    await note.says('Allow the microphone.');
    await page.evaluate(() => { document.querySelector('#note').value = ''; });
    await pause(500);
    await page.evaluate(() => { mic = 'tone'; allow(); });
    await note.has('one');
    await note.stop();
    assert.match(await note.value(), WHOLE);
    await off(page);
    return page;
  },

  async escape(browser) {
    const page = await visit(browser, NOTE);
    const note = under(page, '#note');
    await note.field.fill('As it was');
    await note.first();
    await note.has('two');
    await page.keyboard.press('Escape');
    await note.state('still');
    assert.equal(await note.value(), 'As it was');
    await off(page);
    // Escape closes the panel as well, and leaves the button in focus.
    await note.link('English').click();
    await note.begin.and(page.locator(':enabled')).waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await note.panel.isVisible(), false);
    assert.ok(await note.go.evaluate((button) => button === document.activeElement));
    return page;
  },

  // Nothing said, and a microphone that gives no sound: the visitor is told while it goes on and after.
  async silence(browser) {
    const page = await visit(browser, NOTE, { mic: 'silence' });
    const note = under(page, '#note');
    await note.field.fill('Kept');
    await note.first();
    assert.equal(await note.said(), 'Listening...');
    await note.says('No sound from the microphone yet.');
    await note.stop();
    assert.match(await note.said(), /^Nothing was heard\./);
    assert.equal(await note.value(), 'Kept');
    assert.equal(await note.link('Undo').count(), 0);
    await off(page);
    return page;
  },

  // The browser says no, or there is no microphone. The button is ready again, with what to do beside it.
  async refused(browser) {
    const page = await visit(browser, NOTE, { mic: 'refused' });
    const note = under(page, '#note');
    await note.go.click();
    await note.begin.click();
    await note.says('This browser does not let the page use the microphone.');
    await note.state('still');
    await off(page);
    await page.evaluate(() => { mic = 'missing'; });
    await note.go.click();
    await note.says('No microphone answered.');
    await note.state('still');
    await off(page);
    // The question of the browser stands open. A press on Stop is an answer too.
    await page.evaluate(() => { mic = 'asks'; });
    await note.go.click();
    await note.says('Allow the microphone.');
    await note.go.click();
    await note.state('still');
    await page.evaluate(() => { mic = 'tone'; allow(); });
    await pause(300);
    await off(page);
    assert.equal(await note.said(), '');
    await note.again();
    await note.has('one');
    await note.stop();
    await off(page);
    return page;
  },

  // A download that breaks goes on from where it was. One that breaks for good says so, and the next press goes on as well.
  async breaks(browser) {
    const page = await visit(browser, NOTE, { cut: { 'en-ru-uk': [400000, 900000] } });
    const note = under(page, '#note');
    await note.first();
    assert.deepEqual(page.rules.asked, [['engine', 0], ['vad', 0], ['en-ru-uk', 0], ['en-ru-uk', 400000], ['en-ru-uk', 900000]]);
    assert.equal(page.rules.sent, all('en-ru-uk'));
    await note.stop();
    await note.link('English').click();
    page.rules.cut.ja = 300000;
    page.rules.asked.length = 0;
    await note.row.locator('select').selectOption('ja');
    await note.begin.and(page.locator(':enabled')).filter({ hasText: 'Download' }).click();
    // Firefox tries many times by itself as well.
    await note.says('The download stopped.', 25000);
    assert.equal(await note.panel.isVisible(), false);
    assert.ok(page.rules.asked.length >= 4, 'it was tried again');
    await off(page);
    delete page.rules.cut.ja;
    await note.link('English').click();
    await note.row.locator('select').selectOption('ja');
    await note.begin.and(page.locator(':enabled')).filter({ hasText: 'Download' }).click();
    await note.state('listens');
    assert.deepEqual(page.rules.asked.at(-1), ['ja', 300000], 'what had come was kept');
    await note.has('(ja/ja)');
    await note.stop();
    return page;
  },

  // A file that is not the one the list names is never opened and never kept.
  async wrongFile(browser) {
    const page = await visit(browser, NOTE, { bad: { 'en-ru-uk': true } });
    const note = under(page, '#note');
    await note.go.click();
    await note.begin.click();
    await note.says('The download stopped.');
    assert.deepEqual((await stored(page)).packs, ['engine.bin', 'vad.bin']);
    assert.equal((await stored(page)).language, null);
    page.rules.bad = {};
    await note.first();
    await note.has('one');
    await note.stop();
    await off(page);
    return page;
  },

  // Cancel while it downloads. Someone who has gone to another tab meanwhile does not find the microphone open.
  async cancel(browser) {
    const page = await visit(browser, NOTE, { rate: 900000 });
    const note = under(page, '#note');
    await note.go.click();
    await note.begin.click();
    await note.row.locator('.speech-count', { hasText: '1 of 1 MB' }).or(note.row.locator('.speech-count', { hasText: '0 of 1 MB' })).first().waitFor();
    await pause(300);
    await note.link('Cancel').click();
    assert.equal(await note.panel.isVisible(), false);
    await off(page);
    await pause(200);
    const before = page.rules.sent;
    await pause(400);
    assert.ok(page.rules.sent - before < 200000, 'the download has stopped');
    assert.equal(await page.evaluate(() => tracks.length), 0, 'no microphone was opened');
    await note.go.click();
    await note.begin.click();
    await pause(100);
    await page.evaluate(() => putAway(true));
    await note.says('Ready. Press Dictate and speak.');
    await off(page);
    assert.equal(await page.evaluate(() => tracks.length), 0, 'and none after the download');
    await page.evaluate(() => putAway(false));
    await note.again();
    // A tab that is put away while it listens keeps the words, and the microphone is off.
    await note.has('two');
    await page.evaluate(() => putAway(true));
    await note.state('still');
    assert.match(await note.value(), WHOLE);
    await off(page);
    return page;
  },

  // Another language, its own pack, and the way to remove all of it.
  async languages(browser) {
    const page = await visit(browser, NOTE, { locale: 'nb-NO' });
    const note = under(page, '#note');
    await note.first();
    await note.has('(no-Bokmål/nl-sv-no-da-is-af) one');
    // A press on the language while it listens keeps the words and asks.
    await note.link('Norsk bokmål').click();
    await note.panel.waitFor();
    await off(page);
    const kept = await note.value();
    assert.match(kept, /^\(no-Bokmål\/nl-sv-no-da-is-af\) one/);
    assert.equal(await note.link('Undo').count(), 1);
    await note.row.locator('select').selectOption('sv');
    await page.waitForFunction(() => document.querySelector('.speech-acts .button').textContent === 'Start');
    const before = page.rules.sent;
    await note.begin.click();
    await note.has('(sv/nl-sv-no-da-is-af) one');
    assert.equal(page.rules.sent, before, 'languages of one pack share it');
    await note.stop();
    await note.link('Svenska').click();
    await note.link('Remove the download').click();
    await page.waitForFunction(() => document.querySelector('.speech-acts .button').textContent.startsWith('Download'));
    assert.deepEqual(await stored(page), { language: null, packs: [] });
    await note.link('Cancel').click();
    assert.equal(await note.link('Svenska').count(), 0);
    await note.go.click();
    await note.panel.waitFor();
    return page;
  },

  // As many whole words as there is room for, and then the microphone is off by itself.
  async full(browser) {
    const page = await visit(browser, NOTE);
    const note = under(page, '#note');
    await page.evaluate(() => { document.querySelector('#note').maxLength = 26; });
    await note.go.click();
    await note.begin.click();
    await note.says('The field is full');
    await note.state('still');
    assert.equal(await note.value(), '(en/en-ru-uk) one two');
    await off(page);
    return page;
  },

  // It stops by itself after the longest time, and when the recognizer breaks. The words so far are kept both times.
  async ends(browser) {
    const page = await visit(browser, NOTE, { longest: 900 });
    const note = under(page, '#note');
    await note.go.click();
    await note.begin.click();
    await note.says('Stopped after five minutes.');
    assert.match(await note.value(), WHOLE);
    await off(page);
    await page.done();
    const broken = await visit(browser, NOTE, { fails: true });
    const other = under(broken, '#note');
    await other.go.click();
    await other.begin.click();
    await other.says('The dictation stopped by itself.');
    assert.match(await other.value(), /^\(en\/en-ru-uk\) one/);
    assert.equal(await other.link('Undo').count(), 1);
    await off(broken);
    return broken;
  },

  // On a slow device the last words take a while. A second press takes the words as they stand.
  async impatient(browser) {
    const page = await visit(browser, NOTE, { slow: 4000 });
    const note = under(page, '#note');
    await note.first();
    await note.has('three');
    await note.go.click();
    await note.says('Writing the last words...');
    await page.waitForFunction(() => tracks.every((track) => track.readyState === 'ended'), null, { timeout: 1500 });
    const from = Date.now();
    await note.go.click();
    await note.state('still');
    assert.ok(Date.now() - from < 1500, 'at once');
    assert.match(await note.value(), /^\(en\/en-ru-uk\) one two/);
    await off(page);
    return page;
  },

  // The page's own button while someone speaks: the last words are written first, and then it does what it always does.
  async upload(browser) {
    let sent = 0;
    const page = await visit(browser, '/upload', { slow: 500, api: (request) => {
      if (request.method() === 'OPTIONS') return { status: 204, body: '' };
      sent++;
      return { status: 200, contentType: 'application/json', body: JSON.stringify({ storage_url: 'https://aisenseapi.com/services/v1/storage/x', filename: 'x.txt' }) };
    } });
    const text = under(page, '#up-text');
    await text.first();
    await text.has('three');
    await page.click('#up-send');
    assert.equal(sent, 0, 'nothing goes out before the last words');
    await text.says('Writing the last words...');
    await page.waitForFunction(() => window.uploaded);
    for (const until = Date.now() + 3000; !sent && Date.now() < until;) await pause(50);
    await pause(300);
    assert.equal(sent, 1, 'then it is sent, once');
    const uploaded = await page.evaluate(() => uploaded);
    assert.match(uploaded, WHOLE, 'with the words as they ended');
    assert.match(uploaded, /one two three/);
    await off(page);
    return page;
  },

  // An example goes when someone speaks. The limit is counted in bytes there.
  async example(browser) {
    const page = await visit(browser, '/free-public-api-qr-code-encode-api-endpoint', { mic: 'silence', words: ['blåbær', 'æble', 'ørret'] });
    const box = under(page, '.try-input');
    const example = await box.value();
    assert.ok(example.startsWith('https://'));
    await box.first();
    assert.equal(await box.value(), example, 'it stands until there are words');
    await box.stop();
    assert.equal(await box.value(), example, 'and stays when nothing was said');
    await page.evaluate(() => { mic = 'tone'; });
    await box.again();
    await box.has('blåbær');
    assert.ok(!(await box.value()).includes('https://'));
    await box.stop();
    await box.link('Undo').click();
    assert.equal(await box.value(), example);
    await page.evaluate(() => { document.querySelector('.try-input').value = 'x'.repeat(1800 - ' (en/en-ru-uk) blåbær'.length - 1); });
    await box.go.click();
    await box.says('The field is full');
    assert.ok((await box.value()).endsWith('x (en/en-ru-uk)'), 'å takes two bytes, so that word is left out');
    return page;
  },

  // The keypad and Base64 take no words. The line comes and goes with the choice.
  async sound(browser) {
    const page = await visit(browser, '/free-public-api-audio-encode-api-endpoint');
    const box = under(page, '#audio-data');
    await box.go.waitFor();
    await page.selectOption('#audio-method', 'dtmf');
    await page.waitForFunction(() => document.querySelector('#audio-data + .speech').hidden);
    await page.selectOption('#audio-method', 'fsk');
    await box.go.waitFor();
    return page;
  },

  // A line shows only a part of a long text, so all of it stands below until it is sent or changed.
  async line(browser) {
    const page = await visit(browser, '/try-semantic-search', { width: 390, words: Array.from({ length: 30 }, (_, i) => 'word' + i) });
    const query = under(page, '#semantic-query');
    await page.waitForFunction(() => !document.querySelector('#semantic-query').disabled);
    await query.first();
    await query.has('word12');
    await query.stop();
    const whole = query.row.locator('.speech-whole');
    assert.equal(await whole.innerText(), await query.value());
    assert.ok(await query.field.evaluate((field) => field.scrollLeft > 0), 'the field shows the end');
    await query.field.fill('short');
    await page.waitForFunction(() => document.querySelector('.speech-whole').hidden);
    // The line stands at the bottom edge of the screen. The text that grows under it stays on the screen.
    await page.evaluate(() => { const row = document.querySelector('.speech-line'); scrollBy(0, row.getBoundingClientRect().bottom - innerHeight + 4); });
    await query.again();
    await query.has('word12');
    const boxes = await page.evaluate(() => ['#semantic-query', '.speech-go', '.speech-whole'].map((id) => document.querySelector(id).getBoundingClientRect()).map(({ top, bottom }) => [top, bottom, innerHeight]));
    assert.ok(boxes.every(([top, bottom, height]) => top >= 0 && bottom <= height + 1), JSON.stringify(boxes));
    await query.stop();
    return page;
  },

  // Nothing moves when it starts, stops and is done, and nothing is wider than the screen.
  async place(browser) {
    for (const [width, where, field, below] of [[320, NOTE, '#note', '#note-copy'], [390, '/upload', '#up-text', '#up-send'], [1280, NOTE, '#note', '#note-copy'],
      [320, '/try-aamio#ask-a-model', '#ask-question', '#ask-send']]) {
      const page = await visit(browser, where, { width, height: 700, locale: 'nb-NO' });
      const box = under(page, field);
      await box.go.waitFor();
      await pause(400);
      const top = () => page.evaluate((id) => Math.round(document.querySelector(id).getBoundingClientRect().top + scrollY), below);
      const wide = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      const before = await top();
      await box.go.click();
      await box.begin.and(page.locator(':enabled')).waitFor();
      assert.ok(await wide(), `${where} ${width}: the panel fits`);
      await page.waitForFunction((id) => { const r = document.querySelector(id).getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }, '.speech-acts .button');
      await box.begin.click();
      await box.state('listens');
      assert.equal(await top(), before, `${where} ${width}: nothing moves when it listens`);
      await box.has('two');
      await box.stop();
      assert.equal(await top(), before, `${where} ${width}: nothing moves when it is done`);
      assert.ok(await wide(), `${where} ${width}`);
      assert.deepEqual(page.problems, [], where);
      await page.done();
    }
    return null;
  },

  // A browser that lacks what is needed shows no button, and the page about it says so.
  async lacking(browser) {
    const page = await visit(browser, NOTE);
    await page.addInitScript(() => { delete window.AudioWorkletNode; });
    await page.reload();
    await page.locator('#note-lacks').waitFor();
    assert.equal(await page.locator('.speech').count(), 0);
    await page.fill('#note', 'Typed');
    assert.ok(await page.locator('#note-copy').isEnabled());
    return page;
  },
};

(async () => {
  const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(scenarios);
  const fox = process.env.ENGINE === 'firefox';
  const browser = await playwright[fox ? 'firefox' : 'chromium'].launch({ executablePath: process.env.BROWSER_BIN || undefined, headless: true,
    ...(fox ? { channel: 'moz-firefox' } : { args: ['--autoplay-policy=no-user-gesture-required'] }) });
  try {
    const left = [...names];
    await Promise.all(Array.from({ length: fox ? 2 : 4 }, async () => {
      for (let name = left.shift(); name; name = left.shift()) {
        const page = await scenarios[name](browser).catch((error) => { throw new Error(`${name}: ${error.message}`, { cause: error }); });
        assert.deepEqual(page?.problems ?? [], [], name + ': no errors on the page');
        await page?.done();
        console.log('OK: ' + name);
      }
    }));
  } finally {
    await browser.close();
  }
  process.exit(0);
})().catch((error) => {
  console.error(error.cause?.stack || error.stack);
  console.error(error.message);
  process.exit(1);
});
