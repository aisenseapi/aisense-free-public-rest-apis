// The parts of Dictate that need no browser: which language is asked for first, where the words go in a field, how what
// the recognizer tells becomes a text, and that models.json and the page about it say the same as the languages do.
//
// Run with node --test tools/check-speech-core.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { languages, choose, place, Transcript } from '../web/assets/speech/core.js';

const read = (name) => fs.readFileSync(new URL('../web/' + name, import.meta.url), 'utf8');
const models = JSON.parse(read('assets/speech/models.json'));
const page = read('speech-to-text.html');

test('the language of the browser is asked for first, and English when none of them can be heard', () => {
  for (const [wanted, id] of [
    [['nb-NO', 'en'], 'nb'], [['no'], 'nb'], [['nn-NO'], 'nn'], [['pt-BR'], 'pt'], [['en_GB'], 'en'], [['HE-il'], 'he'],
    [['zh'], 'zh-Hans'], [['zh-CN'], 'zh-Hans'], [['zh-TW'], 'zh-Hant'], [['zh-HK'], 'zh-Hant'], [['zh-Hans-HK'], 'zh-Hans'], [['zh-Hant'], 'zh-Hant'],
    [['fi', 'sv'], 'sv'], [['fi', 'pl'], 'en'], [[null, undefined, '', 'da'], 'da'], [[], 'en'],
  ]) assert.equal(choose(wanted).id, id, JSON.stringify(wanted));
});

test('the words get a space on each side where one is needed, and none in Chinese and Japanese', () => {
  for (const [before, spoken, after, id, text] of [
    ['', 'Hello there', '', 'en', 'Hello there'],
    ['One.', 'Two', '', 'en', ' Two'],
    ['One. ', 'Two', '', 'en', 'Two'],
    ['One\n', 'Two', '', 'en', 'Two'],
    ['One', 'two', 'three', 'en', ' two '],
    ['One', 'two', ', three', 'en', ' two'],
    ['One', 'two', ' three', 'en', ' two'],
    ['One', '  two  ', '', 'en', ' two'],
    ['你好', '世界', '你好', 'zh-Hans', '世界'],
    ['こんにちは', '世界', 'です', 'ja', '世界'],
    ['שלום', 'עולם', '', 'he', ' עולם'],
    ['One', '', 'two', 'en', ''],
    ['One', ' \n ', 'two', 'en', ''],
  ]) assert.deepEqual(place(before, spoken, after, { id }), { text, full: false }, JSON.stringify([before, spoken, after]));
});

test('a line takes no line breaks', () => {
  assert.equal(place('', 'One\ntwo \r\n three', '', { line: true }).text, 'One two three');
  assert.equal(place('', 'One\ntwo', '').text, 'One\ntwo');
});

test('as many whole words go in as there is room for', () => {
  const upTo = (length) => ({ fits: (value) => value.length <= length });
  assert.deepEqual(place('', 'one two three', '', upTo(13)), { text: 'one two three', full: false });
  assert.deepEqual(place('', 'one two three', '', upTo(12)), { text: 'one two', full: true });
  assert.deepEqual(place('Say', 'one two', 'now', upTo(11)), { text: ' one ', full: true });
  assert.deepEqual(place('Full', 'one', '', upTo(4)), { text: '', full: true });
  assert.deepEqual(place('', '一二三四', '', { id: 'zh-Hans', ...upTo(3) }), { text: '一二三', full: true });
  // A sign that takes two places is never cut in the middle.
  assert.deepEqual(place('', '一𠮷二', '', { id: 'zh-Hant', ...upTo(2) }), { text: '一', full: true });
});

test('what the recognizer tells becomes a text: words that stay, and words it may still change', () => {
  const words = (...texts) => texts.map((text) => ({ text }));
  const said = new Transcript();
  assert.equal(said.update([]), '');
  assert.equal(said.update([{ type: 'partial', open: words('Hell'), tail: words('o') }]), 'Hell o');
  assert.equal(said.update([{ type: 'partial', open: words('Hello'), tail: [] }]), 'Hello');
  assert.equal(said.update([{ type: 'commit', words: words('Hello.') }]), 'Hello.');
  assert.equal(said.update([{ type: 'partial', open: words('How'), tail: words('are') }]), 'Hello. How are');
  assert.equal(said.update([]), 'Hello. How are', 'nothing new changes nothing');
  assert.equal(said.update([{ type: 'commit', words: [{ text: 'It' }, { text: "'s", join: true }, { text: '\nfine' }] }]), "Hello. It's\nfine");
  assert.equal(said.update([{ type: 'replace', words: words('Hello,', 'it is fine.') }]), 'Hello, it is fine.');
});

test('every pack of a language is in models.json, with nothing left over, and is a file the browser can check', () => {
  const packs = new Set(languages.map(({ pack }) => pack));
  assert.deepEqual(Object.keys(models.files).sort(), ['engine', 'vad', ...packs].sort());
  assert.match(models.rev, /^[0-9a-f]{40}$/);
  for (const [name, { from, bytes, sha256 }] of Object.entries(models.files)) {
    assert.match(sha256, /^[0-9a-f]{64}$/, name);
    assert.ok(Number.isInteger(bytes) && bytes > 1000, name);
    assert.match(from, /^[\w./-]+$/, name);
  }
  assert.equal(new Set(languages.map(({ id }) => id)).size, languages.length);
});

test('the page about it tells the size, the version and the languages as they are', () => {
  const { engine, vad, ...packs } = models.files;
  for (const [name, { bytes }] of Object.entries(packs)) {
    const all = (engine.bytes + vad.bytes + bytes) / 1e6;
    assert.ok(all > 33 && all < 43, `${name} takes ${all.toFixed(1)} MB, and the page says about 40`);
  }
  assert.match(page, /about 40 MB/);
  const named = page.match(/<h2[^>]*>Languages<\/h2>\s*<p>([^<]+)<\/p>/)[1];
  const english = new Intl.DisplayNames('en', { type: 'language' });
  for (const { id } of languages) {
    const name = { nb: 'Norwegian (Bokmål', nn: 'Nynorsk)', 'zh-Hans': 'Chinese (simplified', 'zh-Hant': 'traditional)' }[id] ?? english.of(id);
    assert.ok(named.includes(name), name);
  }
  // Norwegian and Chinese have two rows each to choose from, and count once.
  const count = new Set(languages.map(({ id }) => ({ nb: 'no', nn: 'no' })[id] ?? id.split('-')[0])).size;
  assert.equal(named.split(/, | and (?=Urdu)/).length, count, named);
  assert.match(read('llms.txt'), new RegExp(`speech into text in the browser, in ${count} languages`));
});

test('no file of the speech is fetched from another site, and all of them carry the same mark', () => {
  const marks = new Set();
  for (const name of ['assets/speech-ui.js', 'assets/speech-fields.js', 'assets/speech-page.js', 'assets/speech/packs.js', 'assets/speech/session.js', 'assets/speech/worker.js',
    'assets/speech/engine.js', 'assets/speech/capture.js', 'assets/speech/core.js']) {
    const text = read(name);
    assert.doesNotMatch(text, /(?:import|fetch|Worker|URL)\W+["'`]?https?:/, name);
    for (const [, mark] of text.matchAll(/\.js\?v=(\w+)/g)) marks.add(mark);
  }
  for (const [, mark] of page.matchAll(/speech[\w-]*\.(?:js|css)\?v=(\w+)/g)) marks.add(mark);
  assert.equal(marks.size, 1, [...marks].join(', '));
});
