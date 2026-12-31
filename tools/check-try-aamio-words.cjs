// The words of /try-aamio in its other languages, against the English ones that stand in the page and in its scripts.
//
// Every list has to say all of it, and nothing that is no longer there. A name in braces, a link and the dots of something
// that is going on have to be in each translation as they are in English. Where a language says one and many differently, both
// are there. The page is opened once with a list that writes down what it is asked for, so what stands in the page itself
// is found the way a visitor's browser finds it. A button named in another text has the same name there.
//
// Run with node tools/check-try-aamio-words.cjs. Same PLAYWRIGHT_MODULE and BROWSER_BIN as check-try-aamio-links.cjs.
// With --list it prints the English texts as JSON, for writing one more language.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const web = path.resolve(__dirname, '../web');
const assets = path.join(web, 'assets');
const origin = 'https://words.invalid';
const page = fs.readFileSync(path.join(web, 'try-aamio.html'), 'utf8');

// The page is no messaging app, and no language says otherwise.
const NEVER = {
  nb: /\b(chat|samtale)/i,
  de: /\b(chat|gespräch|unterhaltung)/i,
  es: /\b(chat|conversaci)/i,
  pt: /\b(chat|conversa|bate-papo)/i,
  ja: /チャット|会話/,
  zh: /聊天|对话|会话/,
  hi: /चैट|बातचीत|वार्तालाप/,
  he: /צ['׳]אט|שיחה|שיחות/,
};
// Names, and words that are the same in every language.
const KEPT = ['aamio', 'AI SENSE', 'Auto', 'Custom', 'Chrome', 'Firefox', 'WebAssembly', 'JavaScript', 'Cardputer', 'MIT', 'MIT-0', 'tweetnacl', 'jsQR',
  'QRcast', 'HTTPS', 'JSON', 'LoRa', 'Python', 'CZ01', 'KiB', 'MiB', 'Live desk', 'QR & Sound', 'Open an inbox', 'Draw QR codes on this device'];

// Buttons and choices that other texts name. Whoever reads "choose Play as sound" has to find those words on the button.
const NAMED = ['Keep on this device', 'Scan a contact card', 'Connect by sound', 'Listen for a card', 'Play as sound', 'Ask yes or no', 'Download', 'Audible', 'Ultra', 'Dictate'];

// What the scripts say. mark() and failure() take the same kind of text as t().
function fromScripts() {
  const found = new Map();
  const read = (name, text) => {
    for (const [, words] of text.matchAll(/\b(?:t|mark|failure)\(\s*("(?:[^"\\\n]|\\.)+")/g)) found.set(JSON.parse(words), name);
  };
  for (const name of fs.readdirSync(assets)) {
    if (/^(?:try-aamio.*|speech-ui|speech-tongues)\.js$/.test(name) && !name.startsWith('try-aamio-words-')) read(name, fs.readFileSync(path.join(assets, name), 'utf8'));
  }
  read('try-aamio.html', page.match(/<script>[^]*?<\/script>/g).join('\n'));
  return found;
}

// What stands in the page.
async function fromPage() {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_BIN || undefined, headless: true });
  try {
    const visitor = await (await browser.newContext({ locale: 'nb-NO', serviceWorkers: 'block' })).newPage();
    const problems = [];
    visitor.on('pageerror', (error) => problems.push(error.message));
    await visitor.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      // Only the words are read here, so the rest of the page's scripts stay out.
      if (url.pathname === '/assets/try-aamio.js') return route.fulfill({ contentType: 'text/javascript', body: '' });
      if (url.pathname === '/assets/try-aamio-words-nb.js') {
        return route.fulfill({ contentType: 'text/javascript',
          body: 'export default new Proxy({}, { get: (_, words) => { (window.askedFor ||= new Set()).add(words); return `«${words}»`; } });' });
      }
      const file = path.join(web, url.pathname === '/try-aamio' ? 'try-aamio.html' : url.pathname);
      return file.startsWith(web + path.sep) && fs.existsSync(file) ? route.fulfill({ path: file }) : route.abort();
    });
    await visitor.goto(origin + '/try-aamio');
    await visitor.waitForFunction(() => window.askedFor && !document.documentElement.classList.contains('is-translating'));
    const asked = await visitor.evaluate(() => [...askedFor]);
    assert.equal(await visitor.evaluate(() => tryWords.t('{n} hours', { n: 1.5 })), '«1,5 hours»', "a fraction has the language's own decimal sign");
    assert.deepEqual(problems, [], 'no errors on the page');
    // A number, a clock or a sign alone is the same everywhere.
    return new Map(asked.filter((words) => /\p{L}{2}/u.test(words.replace(/<\/?\d+\/?>/g, ''))).map((words) => [words, 'try-aamio.html']));
  } finally {
    await browser.close();
  }
}

const names = (words) => [...words.matchAll(/\{\w+\}/g)].map(String).sort();
const tags = (words) => [...words.matchAll(/<\/?\d+\/?>/g)].map(String).sort();
const ending = (words) => (words.match(/\.\.\.$|…$/) || [''])[0];

function wrong(language, source, words) {
  const problems = [];
  const same = (what, of) => { if (String(of(source)) !== String(of(words))) problems.push(`has other ${what} than the English: ${JSON.stringify(words)}`); };
  same('names in braces', names);
  same('links and marks', tags);
  same('dots at the end', ending);
  if (words !== words.trim()) problems.push('has a space before or after it');
  if (/[\u2013\u2014]/.test(words)) problems.push('has a long dash');
  if (NEVER[language].test(words)) problems.push('speaks of a chat or a conversation: ' + words.match(NEVER[language])[0]);
  for (const name of KEPT) {
    const here = (text) => new RegExp(`(?<![\\p{Script=Latin}\\d])${name}(?![\\p{Script=Latin}\\d])`, 'u').test(text);
    if (here(source) && !here(words)) problems.push(`does not name ${name}`);
  }
  // Every element's tags open and close in order.
  const open = [];
  for (const [, end, n, alone] of words.matchAll(/<(\/?)(\d+)(\/?)>/g)) {
    if (end) { if (open.pop() !== n) problems.push(`closes <${n}> where it is not open`); } else if (!alone) open.push(n);
  }
  if (open.length) problems.push(`leaves <${open}> open`);
  return problems;
}

(async () => {
  const sources = new Map([...await fromPage(), ...fromScripts()]);
  if (process.argv.includes('--list')) {
    console.log(JSON.stringify(Object.fromEntries(sources), null, 1));
    return;
  }
  const languages = [...page.match(/<select id="try-language"[^]*?<\/select>/)[0].matchAll(/value="(\w+)"/g)].map(([, name]) => name).filter((name) => name !== 'en');
  const files = fs.readdirSync(assets).map((name) => /^try-aamio-words-(\w+)\.js$/.exec(name)?.[1]).filter(Boolean);
  assert.deepEqual([...files].sort(), [...languages].sort(), 'the menu has the languages there are lists for');
  const asked = page.match(/lists = "([^"]+)"/)[1].split(' ');
  assert.deepEqual(asked, ['en', ...languages], 'the page looks for the languages in the menu');

  const problems = [];
  for (const language of languages) {
    const file = path.join(assets, `try-aamio-words-${language}.js`);
    const list = (await import(pathToFileURL(file).href)).default;
    const say = (source, what) => problems.push(`${language}: ${JSON.stringify(source)} ${what}`);
    for (const [source, where] of sources) if (!(source in list)) say(source, `is not there (${where})`);
    const kinds = new Intl.PluralRules(language).resolvedOptions().pluralCategories;
    const taken = new Map();
    for (const [source, words] of Object.entries(list)) {
      if (!sources.has(source)) { say(source, 'is no longer on the page'); continue; }
      const given = typeof words === 'string' ? { other: words } : words;
      for (const [kind, text] of Object.entries(given)) {
        if (!kinds.includes(kind)) say(source, `has a form this language does not use: ${kind}`);
        // One of something may leave the number out, as "1 byte" or "one".
        const problem = wrong(language, source, text);
        for (const what of problem) if (kind === 'other' || !what.includes('names in braces')) say(source, what);
      }
      if (typeof words !== 'string' && !words.other) say(source, 'has no form for the most');
      for (const name of NAMED) {
        if (source !== name && new RegExp(`(?<=[a-z,>] )${name}\\b`).test(source) && !given.other?.includes(list[name])) say(source, `does not name ${name} as it is named itself`);
      }
      const before = taken.get(given.other);
      if (before && before.toLowerCase() !== source.toLowerCase()) say(source, `is said as ${JSON.stringify(before)} is: ${JSON.stringify(given.other)}`);
      taken.set(given.other, source);
    }
    // The file is read as text, not as a list, so a text that stands there twice would hide the first.
    const lines = [...fs.readFileSync(file, 'utf8').matchAll(/^ {2}("(?:[^"\\]|\\.)*"):/gm)].map(([, words]) => JSON.parse(words));
    for (const source of new Set(lines.filter((words, i) => lines.indexOf(words) !== i))) say(source, 'stands there twice');
  }
  assert.equal(problems.length, 0, '\n' + problems.join('\n'));
  console.log(`OK: ${sources.size} texts in ${languages.length} other languages`);
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
