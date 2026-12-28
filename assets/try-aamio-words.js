// The words of this page in the visitor's own language.
//
// English stands in the page and in its scripts, and is the key to the other languages: a list (try-aamio-words-*.js) has
// the same words in one of them. What a list does not have stays in English. A script in the page's head has found the
// language, from what was chosen here before or from the browser, and has asked for its list.
//
// Auto, the messages and what the page says about itself come in nine languages. The tools in Custom are in English.
// Only the page's own words come by here. What a contact, a model or another service has written is shown as it is.

const asked = globalThis.tryWords ?? {};
asked.t = t;
const menu = globalThis.document?.getElementById("try-language");
const CHOSEN = "try-aamio-language";
const RIGHT_TO_LEFT = ["he"];
const NO_SPACES = ["ja", "zh"];
const SPOKEN = ["aria-label", "title", "placeholder"];
// Words that belong to someone else, are the same in every language, or change by themselves.
const LEAVE = "code, svg, canvas, video, meter, select, input, textarea, [translate=no], .try-talk-words, .try-person, .try-notice-words, .try-left";
// Words inside a sentence that come and go, or are the same in many. The sentence has a place for them.
const APART = `${LEAVE}, [id], .visually-hidden`;
const MOST_GIVEN = 400;

let language = "en";
let list = {};
// The list that was in use before this one, turned around.
let before = new Map();
// What has been said that no list has as it stands, and how to say it again in another language.
const given = new Map();
const dressed = new WeakMap();
const followers = [];

// ------------------------------------------------------------- for the scripts --

// Marks words that are said later on, by t().
export const mark = (words) => words;
export const spoken = () => language;
// How dates and numbers are written. English has its own order of day and month here.
export const region = () => (language === "en" ? "en-GB" : language);

export function said(words, how) {
  given.delete(words);
  given.set(words, how);
  if (given.size > MOST_GIVEN) given.delete(given.keys().next().value);
  return words;
}

// {n} and other names in braces are filled in. Words of the page's own that go into other words come as [source, values].
// A number with a fraction gets the language's own decimal sign. A name in Latin letters keeps its own direction inside words
// that run the other way.
const fill = (words, values, own = t) => words.replace(/\{(\w+)\}/g, (all, name) => {
  let value = values[name];
  if (Array.isArray(value)) value = own(...value);
  else if (typeof value === "number" && value % 1) value = value.toLocaleString(own === t ? region() : "en");
  return RIGHT_TO_LEFT.includes(language) && own === t ? `\u2068${value}\u2069` : value;
});

// The words in the visitor's language. A language that says one and many differently has both in its list, by the names
// Intl.PluralRules gives them.
export function t(source, values) {
  let words = list[source] ?? source;
  if (words.other) words = words[new Intl.PluralRules(language).select(values.n)] ?? words.other;
  return values ? said(fill(words, values), () => t(source, values)) : words;
}

// The same in English, as the tools in Custom are.
export const english = (source, values) => (values ? fill(source, values, english) : source);
// An error in the page's own words. Its message is in English, and words() is what the visitor reads outside those tools.
export const failure = (source, values, more) => Object.assign(new Error(english(source, values)), { words: () => t(source, values) }, more);

// Words with elements in place of the names, for replaceChildren().
export const parts = (source, nodes) => (list[source] ?? source).split(/\{(\w+)\}/)
  .map((part, i) => (i % 2 ? nodes[part] : part)).filter((part) => part !== "");

// Sentences after each other, and short facts beside each other.
const joined = (between) => function join(...words) {
  const all = words.filter(Boolean);
  // One part alone is remembered as it is. Asking for it again would otherwise ask for itself.
  if (all.length < 2) return all[0] ?? "";
  return said(all.join(between()), () => join(...all.map(again)));
};
export const together = joined(() => (NO_SPACES.includes(language) ? "" : " "));
export const beside = joined(() => " · ");

// A clock that changes every second is nothing to remember.
const LEFT = mark("{time} left");
export const timeLeft = (seconds) => fill(list[LEFT] ?? LEFT, { time: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}` });

// Something said earlier, in the language that is in use now. Words that are not the page's own come back unchanged.
export const again = (words) => given.get(words)?.() ?? t(before.get(words) ?? words);

// Runs after the visitor has changed the language, for what cannot be found on the page.
export const follow = (run) => followers.push(run);

// An element a script has made, with the page's own words in it.
export function ours(element) {
  element.dataset.words = "";
  face(element);
  return element;
}

// --------------------------------------------------------------- on the page --

function face(root) {
  root.lang = language;
  if (RIGHT_TO_LEFT.includes(language)) root.dir = "rtl";
  else root.removeAttribute("dir");
}

function speak(element) {
  for (const name of SPOKEN) {
    const words = element.getAttribute(name);
    if (words) element.setAttribute(name, again(words));
  }
}

// A sentence with a link or other words of its own in it is one text, with <1>...</1> where each of them stands, and <2/> for
// what is set apart. So another language can put them in its own order, and the elements themselves stay the same.
function read(element) {
  const inside = [];
  const walk = (node) => [...node.childNodes].map((child) => {
    if (child.nodeType === Node.TEXT_NODE) return child.data;
    if (child.nodeType !== Node.ELEMENT_NODE) return "";
    const n = inside.push(child);
    return child.matches(LEAVE) ? `<${n} />` : child.matches(APART) || !child.textContent.trim() ? `<${n}/>` : `<${n}>${walk(child)}</${n}>`;
  }).join("");
  // An icon before the words and a clock after them stay where they are.
  const [lead, words, tail] = /^((?:\s|<\d+ \/>)*)([^]*?)((?:\s|<\d+ \/>)*)$/.exec(walk(element).replace(/\s+/g, " ")).slice(1)
    .map((part) => part.replaceAll(" />", "/>"));
  return { lead, words, tail, inside };
}

function write(element, words, inside) {
  const open = [{ element, children: [] }];
  for (const piece of words.split(/(<\/?\d+\/?>)/)) {
    const [, end, n, alone] = /^<(\/?)(\d+)(\/?)>$/.exec(piece) ?? [];
    if (end) {
      const done = open.pop();
      done.element.replaceChildren(...done.children);
    } else if (n) {
      open.at(-1).children.push(inside[n - 1]);
      if (!alone) open.push({ element: inside[n - 1], children: [] });
    } else if (piece) open.at(-1).children.push(piece);
  }
  element.replaceChildren(...open[0].children);
}

function dress(element) {
  speak(element);
  if (element.matches(LEAVE)) return;
  const texts = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE && node.data.trim());
  let whole = false;
  if (texts.length) {
    const now = read(element);
    // The order may be another than in English, so the elements are remembered by the numbers they had there. So are the
    // English words: two of them can be the same in another language.
    const known = dressed.get(element);
    const was = known?.now === now.words ? known : { ...now, source: before.get(now.words) ?? now.words };
    const words = given.has(now.words) ? again(now.words) : t(was.source);
    whole = known === was || words !== now.words;
    if (words !== now.words) {
      write(element, was.lead + words + was.tail, was.inside);
      dressed.set(element, { ...was, now: read(element).words });
    } else if (!whole) {
      // No words of ours as they stand together. A part of them may be, as beside someone's name.
      for (const text of texts) {
        const [, lead, said, tail] = /^(\s*)([^]*?)(\s*)$/.exec(text.data);
        const other = again(said);
        if (other !== said) text.data = lead + other + tail;
      }
    }
  }
  // In a sentence only what is set apart has words of its own.
  (function go(node) {
    for (const child of node.children) {
      if (!whole || child.matches(APART)) dress(child);
      else {
        speak(child);
        go(child);
      }
    }
  })(element);
}

async function use(name) {
  const next = name === "en" ? { default: {} } : await asked.list(name).catch(() => null);
  // Another language may have been chosen while this one was on its way.
  if (menu.value !== name) return false;
  if (!next) {
    menu.value = language;
    return false;
  }
  before = new Map(Object.entries(list).map(([source, words]) => [words, source]));
  list = next.default;
  language = name;
  for (const root of document.querySelectorAll("[data-words]")) {
    face(root);
    if (!root.parentElement?.closest("[data-words]")) dress(root);
  }
  for (const run of followers) run();
  return true;
}

// The menu changes the words where they stand. Nothing is loaded anew, so messages and an open inbox stay.
menu?.addEventListener("change", async () => {
  const name = menu.value;
  if (!await use(name)) return;
  try {
    if (name === asked.usual) localStorage.removeItem(CHOSEN);
    else localStorage.setItem(CHOSEN, name);
  } catch { /* This browser keeps nothing for the page, so the choice lasts as long as the page. */ }
});

if (menu && asked.list) {
  menu.value = asked.language;
  // Without the list the page stays in English.
  if (asked.language !== "en") await use(asked.language);
}
globalThis.document?.documentElement.classList.remove("is-translating");
