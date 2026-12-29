// Run with node tools/check-answer-in-view.cjs [phone|laptop|rule|part of a page name]. Same PLAYWRIGHT_MODULE and BROWSER_BIN
// as check-audio-e2e.cjs. phone, laptop and rule are the three parts of a whole run and can go side by side.
// Presses the button of every page that gives an answer, when the button has just come in at the bottom of the screen, and
// asks for the answer to be on the screen without the visitor looking for it. The pages and their assets come from web/, and
// the API is played here, so nothing is sent or stored anywhere.
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '../web');
const site = 'https://aisense.no';
const api = 'https://aisenseapi.com/services/v1/';
const screens = { phone: [390, 664], laptop: [1280, 720] }; // the phone glides to its answers, the laptop has asked for less motion
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const read = (name) => fs.readFileSync(path.join(root, name));
const hex = (length) => crypto.randomBytes(length / 2).toString('hex');
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

// ---------- the answers ----------

const picture = read('assets/aisense-blink-receiver-qr.png');
const wav = Buffer.alloc(44 + 3 * 16000); // three seconds of silence
wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
const expires = Math.floor(Date.now() / 1000) + 86400;
const rows = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, name: 'Row ' + (i + 1) }));
const json = (body, status = 200) => ({ status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** One object with what the Try boxes and the tool pages read in an answer, whichever of them asked. */
function anything(name) {
  const stored = { storage_url: api + 'storage/' + name, filename: 'result', bytes: 900, input_bytes: 1800, expire_timestamp: expires, format: 'png', input_format: 'png', width: 490, height: 490, input_width: 980, input_height: 980 };
  return { ...stored, removed: ['EXIF'], kept: [], findings: ['Camera'], count: 8, dominant: '#4682B4', average: '#4682B4', valid: true, rows: 12, columns: ['id', 'name'] };
}
const report = JSON.stringify({ rows, colors: Array.from({ length: 8 }, () => ({ hex: '#4682B4', share: 0.125 })), average: { hex: '#4682B4' }, privacy: [{ item: 'Camera', level: 'medium', why: 'it names the device' }],
  matched: [{ left_index: 0, right_index: 0 }], only_left: [1], only_right: [1], ambiguous: [] }, null, 2);
const states = ['offered', 'accepted', 'working', 'done'];

function answer(request, name, box) {
  const body = () => request.postDataJSON();
  if (box && name.startsWith('captcha_verify')) return json({ valid: true });
  if (box && box.captcha !== undefined) return json({ id: 'abc', level: 'normal', proof_of_work: { salt: 'x', bits: 8 }, click: { question: 'Click the star, the moon and the sun', image: 'data:image/png;base64,' + picture.toString('base64'), width: 320, height: 200, count: 3 } });
  if (box) return json({ rows, ...(box.image && { [box.image]: picture.toString('base64') }), ...(box.audio && { [box.audio]: wav.toString('base64') }), ...(box.download && { [box.download]: 'SGVsbG8=' }), ...(box['html-answer'] && { [box['html-answer']]: '<p>Hello</p>' }) });
  if (name.startsWith('storage/')) return /image_|favicon/.test(name) && !/colors|metadata/.test(name) ? { headers: { 'content-type': 'image/png' }, body: picture } : { headers: { 'content-type': 'application/json' }, body: report };
  if (name === 'storage') return json({ storage_id: crypto.randomUUID(), storage_url: api + 'storage/' + crypto.randomUUID(), sha256_hash: hex(64), bytes: 5, expire_timestamp: expires, delete_token: hex(64) });
  if (name.startsWith('email_validate')) return json({ email: 'a@example.com', valid: true });
  if (name === 'secret') return json({ secret_id: hex(32), read_token: hex(64), receipt_token: hex(64), expire_datetime: new Date(expires * 1000).toISOString(), expire_timestamp: expires }, 201);
  if (name === 'audio_encode') return { headers: { 'content-type': 'audio/wav' }, body: wav };
  if (name.startsWith('audio_decode')) return json({ data_base64: 'SGVsbG8=', byte_length: 5, text: 'Hello', mode: 'audible' });
  if (name === 'blink_encode') return json({ morse: '. -', timing: [200, 200, 600], duration_ms: 1000, unit_ms: 200, skipped: [] });
  if (name.startsWith('mock_response')) return json({ error: 'Service Unavailable' }, 503);
  if (name === 'decide') return json({ id: 'x', answers: Object.fromEntries(Object.entries(body().questions).map(([key, q]) => [key, { type: 'choice', answer: 'x', choice: Object.keys(q.options || { x: 1 })[0], scores: { x: 1 } }])) });
  if (name === 'handoff') return json({ handoff_id: hex(16), owner_token: hex(16), receiver_token: hex(16), state: 'offered', version: 1 }, 201);
  if (name.startsWith('handoff/')) return request.method() === 'GET' ? json({ state: 'done', ended: true, history: states.map((state) => ({ state, by: 'owner', at: 1800000000 })) })
    : body().nonce === 'a-early' ? json({ error: 'The handoff is accepted, not offered.' }, 409) : json({ state: name.split('/').pop(), version: 2 });
  if (name === 'semantic_search') return json({ ok: true, collection_id: hex(32), model: body().model, read_token: hex(64), write_token: hex(64), created_at_timestamp: expires - 86400, expire_timestamp: expires, notes: 0, notes_added: 0, notes_max: 1000 }, 201);
  const id = name.split('/')[1];
  if (/^semantic_search\/\w+\/notes$/.test(name)) return json({ ok: true, collection_id: id, added: body().notes.map((note) => ({ note_id: hex(32), key: note.key === undefined ? null : note.key })), notes: body().notes.length, notes_added: body().notes.length, expire_timestamp: expires }, 201);
  if (/^semantic_search\/\w+\/search$/.test(name)) return json({ ok: true, collection_id: id, model: 'bge-m3', notes: 5, expire_timestamp: expires, results: [0.9, 0.8, 0.7].map((score) => ({ note_id: hex(32), key: null, text: 'A note that matches the search', score })) });
  return json(anything(name));
}

// ---------- the pages ----------

// press: the button. ready: the answer has come. see: what has to be on the screen then. leaves: the button may go off it.
const pick = async (page) => {
  await page.setInputFiles('#tool-file', { name: 'photo.png', mimeType: 'image/png', buffer: picture });
  await page.waitForFunction(() => !document.querySelector('#tool-form [type=submit]').disabled);
  if (await page.locator('#tool-width').count()) await page.fill('#tool-width', '200');
};
const own = {
  'free-image-color-palette-api': '.tool-palette', 'free-image-metadata-viewer-api': '.tool-findings', 'free-table-matching-api': '.tool-counts',
  'free-favicon-generator-api': '.tool-actions', 'free-image-vectorizer-api': '.tool-actions',
};
const pages = [
  { name: 'free-public-api-audio-encode-api-endpoint', press: '#audio-play', ready: '[data-playing=true]', see: '#audio-player' },
  { name: 'free-public-api-audio-decode-api-endpoint', press: '#audio-listen', ready: '#audio-stop:enabled', see: '#audio-stop', then: { press: '#audio-stop', stay: true, ready: '#audio-output:not([hidden])', see: '#audio-result-text', leaves: true } },
  { name: 'free-public-api-blink-encode-api-endpoint', press: '#blink-start', ready: '[data-playing=true]', see: '.blink-lamp' },
  { name: 'free-public-api-blink-decode-api-endpoint', press: '#blink-camera', ready: '[data-live=true]', see: '.blink-view' },
  { name: 'free-public-api-decide-api-endpoint', press: '#decide-run', ready: '#decide-result:not([hidden])', see: '#decide-result' },
  { name: 'free-public-api-mock-response-api-endpoint', press: '#mock-run', ready: '#mock-result:not([hidden])', see: '#mock-result' },
  { name: 'free-tools-for-agents-working-together', press: '.handoff-run', ready: '.handoff-receipt:not([hidden])', see: '.handoff-steps' },
  { name: 'index', press: '#api-tabs [data-frame=email_validate]', ready: '#api-tabs [data-frame=email_validate][aria-pressed=true]', see: '#api-response' },
  { name: 'one-time-secret', before: (page) => page.fill('#secret-input', 'Hello'), press: '#create-button', ready: '#share-panel:not([hidden])', see: '#share-link', leaves: true },
  { name: 'try-decide', press: '#decide-send', ready: '#decide-plain .decide-result', see: '#decide-plain .decide-result' },
  { name: 'try-semantic-search', press: '#semantic-create', ready: '#semantic-status.is-ok', see: '#semantic-status',
    then: { before: (page) => page.locator('#semantic-examples button').first().click(), press: '#semantic-search', ready: '#semantic-results li', see: '#semantic-results li', leaves: true } },
  { name: 'upload', before: (page) => page.fill('#up-text', 'Hello'), press: '#up-send', ready: '.up-item input', see: '.up-item' },
];
for (const file of fs.readdirSync(root).filter((name) => name.endsWith('.html')).sort()) {
  const html = read(file).toString();
  const name = file.slice(0, -5);
  const card = /<[^>]*\bdata-try-endpoint=[^>]*>/.exec(html);
  if (card) {
    const box = Object.fromEntries([...card[0].matchAll(/data-try-([a-z-]+)(?:="([^"]*)")?/g)].map((found) => [found[1], found[2] || '']));
    pages.push(box.captcha !== undefined ? { name, box, press: '.try-run', ready: '.try-captcha img', see: '.try-captcha-picture', whole: true }
      : { name, box, press: '.try-run', ready: '.try-result:not([hidden])', see: '.try-audio:not([hidden]) audio, .try-image:not([hidden]) img, .try-out' });
  } else if (html.includes('/assets/aisense-tools.js')) {
    const takesPicture = html.includes('T.imageDrop(');
    const see = own[name] || (takesPicture ? '.tool-image-preview' : '.tool-preview');
    pages.push({ name, before: takesPicture ? pick : null, press: '#tool-form [type=submit]', ready: see, see });
  }
}

// ---------- the visitor ----------

async function open(browser, screen, job, options = {}) {
  const [width, height] = screens[screen];
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: screen === 'phone', reducedMotion: screen === 'phone' ? 'no-preference' : 'reduce', permissions: ['microphone', 'camera'] });
  const calls = [];
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === 'blob:' || url.protocol === 'data:') return route.continue();
    if (url.origin === site) {
      const file = [url.pathname, url.pathname + '.html'].map((name) => path.join(root, decodeURIComponent(name === '/index' ? '/index.html' : name))).find((name) => name.startsWith(root) && fs.existsSync(name) && fs.statSync(name).isFile());
      return file ? route.fulfill({ path: file }) : route.fulfill({ status: 404, body: '' });
    }
    if (!url.href.startsWith(api)) return route.abort();
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const name = url.pathname.slice(new URL(api).pathname.length);
    calls.push(name);
    if (options.slow) await pause(options.slow);
    const played = answer(route.request(), name, job.box);
    return route.fulfill({ status: 200, ...played, headers: { ...cors, ...played.headers } });
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(site + '/' + job.name, { waitUntil: 'load' });
  return { page, calls, errors, close: () => context.close() };
}

/** The button has just come in at the bottom, as when somebody has read down to it. */
const arrive = (page, button, gap = 20) => page.locator(button).first().evaluate((node, room) => window.scrollBy({ top: node.getBoundingClientRect().bottom - innerHeight + room, behavior: 'instant' }), gap);

/** A press where the button is, with no scrolling by the test. */
async function press(page, button, count = 1) {
  const box = await page.locator(button).first().boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { clickCount: count, delay: 20 });
}

/** How much of the first of these that shows is on the screen, below the header that stays there: [seen, height]. */
const seen = (page, what) => page.evaluate((selector) => {
  const node = [...document.querySelectorAll(selector)].find((one) => one.getClientRects().length);
  if (!node) { return [0, 0]; }
  const box = node.getBoundingClientRect();
  const header = document.querySelector('.site-header');
  return [Math.round(Math.min(box.bottom, innerHeight) - Math.max(box.top, header ? header.getBoundingClientRect().bottom : 0)), Math.round(box.height)];
}, what);

/** The page has come to rest. It waits a moment before it moves, for a double click, so this waits longer. */
async function still(page) {
  await pause(400);
  for (let last = null, same = 0; same < 3; await pause(80)) {
    const now = await page.evaluate(() => Math.round(scrollY));
    same = now === last ? same + 1 : 0;
    last = now;
  }
}

async function visit(browser, screen, job) {
  const { page, errors, close } = await open(browser, screen, job);
  try {
    for (const step of [job, job.then].filter(Boolean)) {
      const where = `${screen} ${job.name} ${step.press}`;
      if (step.before) await step.before(page);
      if (step.stay) await pause(700); else await arrive(page, step.press);
      await press(page, step.press);
      await page.waitForSelector(step.ready, { state: 'attached', timeout: 15000 });
      await still(page);
      const [shown, height] = await seen(page, step.see);
      assert.ok(shown >= Math.min(height, step.whole ? height : 72) && height > 0, `${where}: ${shown} of ${height} px of the answer is on the screen`);
      if (!step.leaves) { const [on, all] = await seen(page, step.press); assert.ok(on >= all - 1, `${where}: the button has gone off the screen`); }
    }
    assert.deepEqual(errors, [], job.name);
  } finally { await close(); }
}

// ---------- the rule itself, on one box ----------

const box = (name) => pages.find((job) => job.name === name);
const top = (page) => page.evaluate(() => Math.round(scrollY));
const rule = {
  async 'nothing moves when the answer is in sight already'(browser) {
    const { page, close } = await open(browser, 'laptop', box('free-public-api-uuid-api-endpoint'));
    await arrive(page, '.try-run', 560);
    const before = await top(page);
    await press(page, '.try-run');
    await page.waitForSelector('.try-result:not([hidden])');
    await still(page);
    const [shown, height] = await seen(page, '.try-card, [data-try-endpoint]');
    if (shown === height) assert.equal(await top(page), before); else assert.ok(await top(page) - before <= height - shown + 14);
    await close();
  },
  async 'a visitor who scrolls while the answer is on its way is left alone'(browser) {
    const { page, close } = await open(browser, 'laptop', box('free-public-api-uuid-api-endpoint'), { slow: 900 });
    await arrive(page, '.try-run');
    await press(page, '.try-run');
    await still(page);
    await page.mouse.wheel(0, -400);
    await still(page);
    const chosen = await top(page);
    await page.waitForSelector('.try-result:not([hidden])');
    await still(page);
    assert.equal(await top(page), chosen);
    await close();
  },
  async 'a double click, and a press more while the button waits, are one press'(browser) {
    const { page, calls, close } = await open(browser, 'phone', box('free-public-api-uuid-api-endpoint'), { slow: 1200 });
    await arrive(page, '.try-run');
    await press(page, '.try-run', 2);
    await pause(500);
    await press(page, '.try-run');
    await page.waitForSelector('.try-result:not([hidden])');
    await still(page);
    assert.ok((await seen(page, '.try-out'))[0] >= 40);
    assert.equal(calls.length, 1);
    await close();
  },
  async 'a double click on a button that plays does not stop the sound'(browser) {
    const { page, calls, close } = await open(browser, 'phone', box('free-public-api-audio-encode-api-endpoint'));
    await arrive(page, '#audio-play');
    await press(page, '#audio-play', 2);
    await page.waitForSelector('[data-playing=true]');
    await pause(700);
    assert.equal(await page.textContent('#audio-play'), 'Stop');
    assert.equal(calls.length, 1);
    await close();
  },
  async 'a box with sound plays it, stops it and plays it again with one call'(browser) {
    const { page, calls, close } = await open(browser, 'phone', box('free-public-api-spell-api-endpoint') || pages.find((job) => job.box && job.box.audio));
    const says = (text) => page.waitForFunction((wanted) => document.querySelector('.try-run').textContent === wanted, text, { timeout: 8000 });
    const label = await page.textContent('.try-run');
    await arrive(page, '.try-run');
    // A double click counts as one press, on the way in and on the way out.
    for (const word of ['Stop', label, 'Stop']) {
      await press(page, '.try-run', 2); await says(word);
      await pause(700);
      assert.equal(await page.textContent('.try-run'), word);
    }
    await says(label); // the sound is three seconds long
    assert.equal(calls.length, 1);
    await close();
  },
};

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_BIN || undefined, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  const jobs = [...Object.keys(rule).map((name) => ['rule: ' + name, () => rule[name](browser)]),
    ...Object.keys(screens).flatMap((screen) => pages.map((job) => [`${screen} ${job.name}`, () => visit(browser, screen, job)]))]
    .filter(([name]) => !process.argv[2] || name.includes(process.argv[2]));
  const failed = [];
  const count = jobs.length;
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (let job; (job = jobs.shift());) await job[1]().catch((error) => failed.push(`${job[0]}: ${String(error.message || error).split('\n')[0]}`));
  }));
  await browser.close();
  assert.ok(count > 0, 'no page has that name');
  if (failed.length) { console.error(failed.map((line) => 'FAIL ' + line).join('\n')); process.exitCode = 1; } else console.log(`OK: ${count} presses bring their answer onto the screen.`);
})().catch((error) => { console.error(error); process.exitCode = 1; });
