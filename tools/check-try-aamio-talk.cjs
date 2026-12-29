// The conversation box of /try-aamio on its own, and on the page with made-up messages: who the field writes to, whose
// draft is whose, and where the lines stand while someone reads. No microphone, inbox or network.
// Same PLAYWRIGHT_MODULE and BROWSER_BIN as check-try-aamio-links.cjs.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const web = path.resolve(__dirname, '../web');
const moduleFile = path.join(web, 'assets/try-aamio-talk.js');
const appFile = path.join(web, 'assets/try-aamio.js');
const map = fs.readFileSync(path.join(web, 'try-aamio.html'), 'utf8').match(/<script type="importmap">[\s\S]*?<\/script>/)[0];
const origin = 'https://talk.invalid';
const fixture = '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' + map +
  '<style>.try-talk-log {height:150px; overflow:auto; overflow-anchor:none; margin:0} .try-talk-log > * {min-height:50px} p {margin:0}</style><main></main>';

async function run(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 760 }, isMobile: width < 600, hasTouch: width < 600, serviceWorkers: 'block' });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: fixture });
    if (url.pathname === '/talk.js') return route.fulfill({ contentType: 'text/javascript', path: moduleFile });
    if (url.pathname === '/try-aamio-words.js') return route.fulfill({ path: path.join(web, 'assets', url.pathname) });
    if (url.pathname === '/try-aamio') return route.fulfill({ contentType: 'text/html', path: path.join(web, 'try-aamio.html') });
    if (url.pathname === '/assets/try-aamio.js') {
      // Only this local browser receives these hooks. The page has no external network access.
      const body = fs.readFileSync(appFile, 'utf8') + '\nwindow.testTalk = { talk, heardLine, inSight, nextPeer };';
      return route.fulfill({ contentType: 'text/javascript', body });
    }
    const file = path.resolve(web, '.' + url.pathname);
    if (!file.startsWith(path.join(web, 'assets') + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.abort();
    return route.fulfill({ path: file });
  });
  await page.goto(origin);
  const result = await page.evaluate(async () => {
    // A visitor who has another language in the menu, and a list with two words of it.
    window.tryWords = { usual: 'nb', language: 'nb', list: async () => ({ default: { Send: 'Send den', 'Write a message': 'Skriv en melding' } }) };
    document.querySelector('main').insertAdjacentHTML('beforebegin', '<select id="try-language"><option>en<option>nb</select>');
    const api = await import('/talk.js');
    const ok = {};
    const key = 'A'.repeat(43), w = 'a'.repeat(20);
    const a = api.partyOf({ verified: true, checked: true, encrypted: true, from: key, json: { reply_to: w } });
    const b = { key: 'B'.repeat(42) + 'A', w: 'b'.repeat(20), sealed: true };
    const plain = api.partyOf({ encrypted: false, json: { reply_to: w } });
    const moved = { ...a, w: 'c'.repeat(20) };
    ok.first = !!a && a.sealed && api.nextPeer(null, a) === a;
    ok.other = api.nextPeer(a, b) === a;
    ok.keepKey = api.nextPeer(a, plain) === a;
    // The same key writes in the open from a new address: the address counts, and the answer stays sealed.
    const open = api.nextPeer(a, { ...moved, sealed: false });
    ok.keepMode = open.w === moved.w && open.key === a.key && open.sealed === true;
    ok.moved = api.nextPeer(a, moved).w === moved.w;
    // Someone else who names the partner's address takes neither the key nor the seal.
    ok.keepAddress = api.nextPeer(a, { key: b.key, w, sealed: true }) === a;
    ok.linkGetsKey = api.nextPeer({ key: null, w, sealed: false }, a).key === key;
    ok.poked = api.nextPeer({ key, w: null, sealed: true }, { ...a, sealed: false }).sealed === true;
    ok.pokedOther = api.nextPeer({ key, w: null, sealed: true }, b).key === key;
    ok.card = api.nextPeer({ card: {}, postId: 'post1' }, a, 'post1') === a;
    const wait = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    let finish;
    const t = api.makeTalk({ name: 'Conversation', id: 'talk', exclusive: (run, fail) => () => run().catch(fail),
      onSend: () => new Promise((resolve, reject) => { finish = success => success ? resolve() : reject(new Error('offline')); }),
      setText: (node, text) => { node.textContent = text; }, describe: e => e.message });
    // The boxes of the tools in Custom are in English, as the tools are. Only the shared one is in the visitor's language.
    const says = (box) => box.form.querySelector('[type=submit]').textContent + ', ' + box.field.placeholder;
    ok.toolInEnglish = says(t) === 'Send, Write a message' && !('words' in t.element.dataset);
    const own = api.makeTalk({ name: 'Meldinger', id: 'own', translated: true, exclusive: (run) => run });
    ok.ownLanguage = says(own) === 'Send den, Skriv en melding' && own.element.lang === 'nb';
    document.querySelector('main').append(t.element);
    t.element.hidden = false;
    const select = (party, same = false) => t.write(true, { whom: 'same short label', recipientId: api.draftId(party), same });
    select(a);
    t.field.value = 'private to A';
    select(b);
    ok.draftSeparate = t.field.value === '';
    t.field.value = 'to B';
    select(a);
    ok.draftRestored = t.field.value === 'private to A';
    t.form.requestSubmit();
    finish(false);
    await wait();
    ok.failed = t.field.value === 'private to A';
    t.form.requestSubmit();
    select(b);
    finish(true);
    await wait();
    ok.pending = t.field.value === 'to B';
    select(a);
    ok.sent = t.field.value === '';
    select(b);
    t.clear();
    select(b);
    ok.cleared = t.field.value === '';
    // Whoever played the card answers while the next line is being written: the words stay in the field.
    select({ card: { address: 'c'.repeat(20) }, key: null, w: null });
    t.field.value = 'half a sent';
    select(a, true);
    ok.draftFollows = t.field.value === 'half a sent';
    t.form.requestSubmit();
    select({ ...a, w: 'd'.repeat(20) }, true);
    finish(true);
    await wait();
    ok.sentThenMoved = t.field.value === '';
    // Hold each send until after the user has changed chats or started another draft.
    const type = text => {
      t.field.value = text;
      t.field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const sendTo = (party, text) => {
      t.clear();
      select(party);
      type(text);
      finish = null;
      t.form.requestSubmit();
    };
    sendTo(a, 'sent once');
    select(b);
    type('sent once');
    select(a);
    ok.restoredWhileSending = t.field.value === 'sent once';
    finish(true);
    await wait();
    ok.sentAfterReturn = t.field.value === '';
    select(b);
    ok.sameWordsElsewhere = t.field.value === 'sent once';
    sendTo(a, 'first');
    select(b);
    select(a);
    type('second');
    finish(true);
    await wait();
    ok.editedAfterReturn = t.field.value === 'second';
    sendTo(a, 'again');
    type('');
    type('again');
    finish(true);
    await wait();
    ok.retypedActive = t.field.value === 'again';
    sendTo(a, 'again');
    select(b);
    select(a);
    type('');
    type('again');
    select(b);
    finish(true);
    await wait();
    select(a);
    ok.retypedAway = t.field.value === 'again';
    sendTo(a, 'keep me');
    select(b);
    type('for B');
    finish(false);
    await wait();
    ok.otherAfterFailure = t.field.value === 'for B';
    select(a);
    ok.failedAway = t.field.value === 'keep me';
    sendTo(plain, 'old address');
    select(a, true);
    select(b);
    select(moved);
    finish(true);
    await wait();
    ok.upgradedAndReturned = t.field.value === '';
    sendTo(plain, 'old address');
    select(a, true);
    type('new words');
    select(b);
    finish(true);
    await wait();
    select(moved);
    ok.upgradedAndEdited = t.field.value === 'new words';
    sendTo(a, 'next inbox');
    t.clear();
    select(a);
    type('next inbox');
    select(b);
    finish(true);
    await wait();
    select(a);
    ok.freshInbox = t.field.value === 'next inbox';
    t.clear();
    const log = t.element.querySelector('[role=log]');
    const end = () => log.scrollHeight - log.scrollTop - log.clientHeight <= 2;
    for (let i = 0; i < 200; i++) t.add({ text: 'line ' + i });
    await wait();
    ok.follows = end();
    log.scrollTop = 500;
    await wait();
    const anchor = log.children[11];
    const before = anchor.getBoundingClientRect().top;
    t.add({ text: 'new one' });
    t.add({ text: 'new two' });
    t.settle();
    await wait();
    ok.reading = Math.abs(anchor.getBoundingClientRect().top - before) <= 1 && log.childElementCount === 200;
    const latest = t.element.querySelector('.try-talk-latest');
    ok.unread = !!latest && !latest.hidden && latest.getAttribute('aria-controls') === log.id;
    latest?.click();
    await wait();
    ok.resumed = end() && !!latest?.hidden;
    log.scrollTop = 20;
    await wait();
    t.add({ text: 'another' });
    log.scrollTop = log.scrollHeight;
    await wait();
    ok.manual = end() && !!latest?.hidden;
    log.scrollTop = 20;
    await wait();
    t.add({ mine: true, text: 'my own' });
    ok.ownLine = end() && latest.hidden;
    log.scrollTop = 20;
    await wait();
    t.element.hidden = true;
    await wait();
    t.add({ text: 'while closed' });
    t.element.hidden = false;
    await wait();
    ok.reopened = end() && latest.hidden;
    t.add({ text: 'last' });
    ok.followsAgain = end();
    // A phone that is turned can lay the page out twice, and the browser then moves the lines by itself.
    const height = log.style.height;
    log.style.maxHeight = 'none';
    log.style.height = '60px';
    await wait();
    log.style.height = '900px';
    void log.scrollTop;
    log.style.height = '200px';
    log.dispatchEvent(new Event('scroll'));
    await wait();
    ok.turned = end() && latest.hidden;
    log.scrollTop = 20;
    await wait();
    log.style.height = '120px';
    await wait();
    ok.turnedWhileReading = Math.abs(log.scrollTop - 20) <= 2;
    log.style.maxHeight = '';
    log.style.height = height;
    return ok;
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(origin + '/try-aamio#another-device');
  await page.waitForFunction(() => Boolean(window.testTalk), null, { timeout: 8000 })
    .catch(() => { throw new Error('Try page did not start: ' + errors.join(', ')); });
  Object.assign(result, await page.evaluate(async () => {
    const { talk, heardLine, inSight } = window.testTalk;
    const a = { key: 'A'.repeat(43), w: 'a'.repeat(20), sealed: true };
    const b = { key: 'B'.repeat(42) + 'A', w: 'b'.repeat(20), sealed: true };
    const tick = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    const receive = (party, text) => heardLine({ who: party.key[0], text, party });
    const ok = {};
    try {
      receive(a, 'First reply');
      await tick();
      ok.firstReply = !talk.form.hidden && talk.element.getClientRects().length > 0;
      talk.field.value = 'For A only';
      receive(b, 'From B');
      ok.noTakeover = talk.field.value === 'For A only';
      const button = talk.lines().at(-1).answer;
      button.click();
      ok.newRecipient = talk.field.value === '' && !talk.form.hidden;
      // Back to the first one, whose words are still there.
      receive(a, 'Still here');
      talk.lines().at(-1).answer.click();
      ok.firstDraft = talk.field.value === 'For A only';
      talk.field.value = '';
      receive(b, 'And B again');
      talk.lines().at(-1).answer.click();
      talk.field.blur();
      for (let i = 0; i < 20; i++) receive(b, 'Reading ' + i);
      await tick();
      const log = talk.element.querySelector('[role=log]');
      log.scrollTop = 0;
      await tick();
      receive(b, 'Who moved the log?');
      await tick();
      ok.innerScroll = log.scrollTop <= 1 && !inSight(talk.tail()) && talk.latest?.hidden === false;
      talk.latest?.click();
      await tick();
      ok.latest = talk.latest?.hidden === true && log.scrollHeight - log.clientHeight - log.scrollTop <= 2;

      // Two different keys with the same full short name. Neither a label nor an initial can route a reply.
      const seeded = async i => {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('label-test-' + i));
        return btoa(String.fromCharCode(...new Uint8Array(digest))).replaceAll('+', '-').replaceAll('/', '_').slice(0, 43);
      };
      const left = { ...a, key: await seeded(52) }, right = { ...b, key: await seeded(143) };
      document.getElementById('mode-auto').click();
      receive(left, 'A shared label');
      talk.lines().at(-1).answer.click();
      talk.field.value = 'Only the first person';
      receive(right, 'The same label');
      const buttons = [...document.querySelectorAll('#talk-recipients button')].filter(button => button.textContent.includes('Saga A86'));
      ok.collision = buttons.length === 2 && buttons.every((button, index) =>
        button.textContent.startsWith('Saga A86 · ' + [left, right][index].key.slice(0, 8)));
      ok.collisionWarning = document.getElementById('talk-private').textContent.includes('share a name');
      // The colour comes from other bits than the name. These two keys share the label and differ in colour.
      const colours = buttons.map(button => button.querySelector('.try-person')?.dataset.color);
      ok.collisionColour = colours.length === 2 && colours.every(Boolean) && colours[0] !== colours[1];
      buttons[1].click();
      ok.collisionDraft = talk.field.value === '';
      [...document.querySelectorAll('#talk-recipients button')].find(button => button.textContent.includes(left.key.slice(0, 8))).click();
      ok.collisionReturn = talk.field.value === 'Only the first person';
      talk.field.value = '';
    } catch (error) { ok['integration: ' + error.message] = false; }
    return ok;
  }));
  await page.close();
  assert.deepEqual(errors, []);
  const failed = Object.keys(result).filter(key => !result[key]);
  console.log(width, 'px |', Object.keys(result).length - failed.length, '/', Object.keys(result).length, failed.join(' '));
  return failed;
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_BIN || undefined, headless: true });
  try {
    const failures = await Promise.all([320, 390, 1280].map(width => run(browser, width)));
    assert.deepEqual(failures.flat(), []);
  } finally { await browser.close(); }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
