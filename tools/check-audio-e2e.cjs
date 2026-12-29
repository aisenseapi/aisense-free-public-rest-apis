'use strict';
/*
 * Optional local integration check. No production request is allowed.
 * Start the local site on port 18768 and the audio PHP test adapter on 18769,
 * or set AUDIO_TEST_SITE and AUDIO_TEST_API to their loopback origins.
 * Set PLAYWRIGHT_MODULE to the installed playwright package and BROWSER_BIN
 * to a Chromium executable. All audio input is from an API-generated WAV,
 * supplied as a fake microphone or a file. Physical devices remain untested.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const site = process.env.AUDIO_TEST_SITE || 'http://127.0.0.1:18768';
const api = process.env.AUDIO_TEST_API || 'http://127.0.0.1:18769';
for (const url of [site, api]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Only loopback test servers are permitted');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aisense-audio-e2e-'));
const launch = { executablePath: process.env.BROWSER_BIN || undefined, headless: true };
const failures = [];
const methods = ['fsk', 'chirp', 'ook', 'afsk', 'morse', 'dtmf'];
const modes = ['audible', 'high', 'ultrasound'];

async function prepare(page) {
  page.on('pageerror', error => failures.push(error.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === new URL(site).origin) return route.continue();
    if (url.origin !== 'https://aisenseapi.com') return route.abort();
    assert.ok(url.pathname.startsWith('/services/v1/audio_'));
    if (route.request().method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type' } });
    }
    const response = await route.fetch({ url: api + url.pathname, timeout: 60000, maxRedirects: 0 });
    await route.fulfill({ response, headers: { ...response.headers(), 'Access-Control-Allow-Origin': '*' } });
  });
}

async function run(mode, method) {
  const id = method + '-' + mode;
  const text = method === 'dtmf' ? '#' : method === 'morse' ? 'e' : method === 'fsk'
    ? mode === 'audible' ? '<b>Hello \u00e6\u00f8\u00e5</b>' : 'High-frequency test.' : 'A';
  const expected = method === 'morse' ? text.toUpperCase() : text;
  const sound = path.join(directory, id + '.wav');
  const sender = await chromium.launch(launch);
  let bytes;
  try {
    const page = await sender.newPage({ viewport: { width: 320, height: 860 } });
    await prepare(page);
    await page.goto(site + '/free-public-api-audio-encode-api-endpoint.html#try');
    await page.locator('#audio-method').selectOption(method);
    assert.equal(await page.locator('#audio-input-encoding').isDisabled(), method === 'morse' || method === 'dtmf');
    if (method === 'dtmf') {
      await page.getByRole('button', { name: 'Clear', exact: true }).click();
      await page.getByRole('button', { name: '#', exact: true }).click();
    } else {
      await page.locator('#audio-data').fill(text);
    }
    await page.locator('#audio-mode').selectOption(mode);
    await page.getByRole('button', { name: 'Play sound', exact: true }).click();
    await page.getByRole('button', { name: 'Stop', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    const pending = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Download WAV', exact: true }).click();
    await (await pending).saveAs(sound);
    bytes = fs.readFileSync(sound);
    assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
    assert.equal(bytes.readUInt16LE(34), 16);
  } finally { await sender.close(); }

  const duration = bytes.readUInt32LE(40) / bytes.readUInt32LE(28);
  // The fake microphone loops its source. Add the quiet gap a user leaves
  // after playing the sound so the real browser auto-stop path can run.
  const padded = Buffer.concat([bytes, Buffer.alloc(bytes.readUInt32LE(28) * 2)]);
  padded.writeUInt32LE(padded.length - 8, 4);
  padded.writeUInt32LE(padded.length - 44, 40);
  fs.writeFileSync(sound, padded);
  const receiver = await chromium.launch({ ...launch, args: [
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=' + sound
  ] });
  try {
    const page = await receiver.newPage({ viewport: { width: 390, height: 844 } });
    await prepare(page);
    await page.goto(site + '/free-public-api-audio-decode-api-endpoint.html#try');
    await page.locator('#audio-method').selectOption(method);
    await page.getByRole('button', { name: 'Start listening', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#audio-status').textContent.startsWith('Listening.'));
    await page.waitForFunction(() => !document.querySelector('#audio-output').hidden ||
      document.querySelector('#audio-status').dataset.error === 'true', null, { timeout: 60000 });
    assert.equal(await page.locator('#audio-output').isVisible(), true, id + ' ' + await page.locator('#audio-status').textContent());
    // Auto-stop needs 1.2 s without tones, so it must end the recording inside
    // the first 2 s gap, before the loop plays the sound again. A recording that
    // ran to the 40 s limit also decodes, and must not pass as an automatic stop.
    const stoppedAt = parseFloat(await page.locator('#audio-elapsed').textContent());
    assert.ok(stoppedAt < duration + 2, mode + ': the recording stopped at ' + stoppedAt + ' s, after the first quiet gap of a ' + duration.toFixed(2) + ' s sound');
    assert.equal(await page.locator('#audio-result-text').textContent(), expected);
    assert.equal(await page.locator('#audio-result-base64').textContent(), Buffer.from(expected, 'utf8').toString('base64'));
    const meta = await page.locator('#audio-result-meta').textContent();
    assert.ok(meta.includes(mode));
    assert.match(meta, method === 'morse' || method === 'dtmf' ? /No checksum/ : /Integrity check passed/);
    assert.equal(await page.locator('#audio-result-text b').count(), 0, 'Decoded HTML is text, never markup');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    console.log('ok ' + id + ': sender WAV -> browser microphone/worklet -> automatic stop at ' + stoppedAt.toFixed(1) + ' s -> decoder -> expected UTF-8, ' + duration.toFixed(2) + ' s audio');
  } finally { await receiver.close(); }
}

// Explicit-band file uploads complement the automatic-band microphone path.
// Check embedded zero bytes, repeated keys and uppercase Scandinavian text.
async function files() {
  const browser = await chromium.launch(launch);
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 770 } });
    await prepare(page);
    for (const method of ['chirp', 'ook', 'afsk', 'morse', 'dtmf']) {
      const binary = method !== 'dtmf' && method !== 'morse';
      const mode = binary ? 'high' : method === 'morse' ? 'audible' : 'ultrasound';
      const text = binary ? Buffer.alloc(128).toString('base64') : method === 'morse' ? 'h\u00e6 \u00f8\u00e5' : '0123456789ABCD*#'.repeat(8);
      const expected = binary ? text : Buffer.from(text.toUpperCase()).toString('base64');
      await page.goto(site + '/free-public-api-audio-encode-api-endpoint.html#try');
      await page.locator('#audio-method').selectOption(method);
      await page.locator('#audio-mode').selectOption(mode);
      if (binary) await page.locator('#audio-input-encoding').selectOption('base64');
      await page.locator('#audio-data').fill(text);
      const sent = page.waitForResponse(r => r.url().endsWith('/audio_encode'));
      await page.getByRole('link', { name: 'Download WAV' }).click();
      const encoded = await sent;
      assert.equal(encoded.status(), 200, method);
      const buffer = await encoded.body();
      await page.goto(site + '/free-public-api-audio-decode-api-endpoint.html#try');
      await page.locator('#audio-method').selectOption(method);
      await page.locator('#audio-mode').selectOption(mode);
      await page.locator('.audio-file-box summary').click();
      await page.locator('#audio-file').setInputFiles({ name: 'signal.wav', mimeType: 'audio/wav', buffer });
      const received = page.waitForResponse(r => r.url().endsWith('/audio_decode/' + mode + '/' + method));
      await page.getByRole('button', { name: 'Decode file' }).click();
      assert.equal((await received).status(), 200, method);
      await page.locator('#audio-output').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#audio-result-base64').textContent(), expected);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      console.log('ok ' + method + '-' + mode + ': file upload, ' + Buffer.from(expected, 'base64').length + ' bytes');
    }
  } finally { await browser.close(); }
}

(async () => {
  try {
    for (const mode of modes) for (const method of methods) await run(mode, method);
    await files();
    assert.deepEqual(failures, []);
    console.log('Audio browser integration: 6 methods in 3 bands passed. Physical devices remain untested.');
  } finally {
    // Delete only files created by this test in its own new temporary directory.
    for (const mode of modes) for (const method of methods) {
      const file = path.join(directory, method + '-' + mode + '.wav');
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    fs.rmdirSync(directory);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
