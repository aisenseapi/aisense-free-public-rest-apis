// aamio bablefish: two people, each in their own language. With the loudspeaker on, what comes is translated to the language
// that was chosen and read aloud, by itself, until it is turned off.
//
// The browser translates, on this device. One browser of the two that can is enough: it translates both ways, and sends the
// words in the other language along with the line. Each line says which language it is in, and which one its sender wants to
// hear, in its field bablefish. The signed words stand as they came, and the translation stands with them.

import { choose, languages } from "./speech/core.js?v=20261231e";
import { languageHere, onLanguage } from "./speech-ui.js?v=20261231e";
import { badgeOf, makeTongues, nameOf } from "./speech-tongues.js?v=20261231e";
import { spoken, t } from "./try-aamio-words.js?v=20261228d";

const HEARD = "aisense-hear-language"; // the language to hear, and how: a voice of the device, an online voice, or the text only
const TRANSLATOR = { nb: "no", nn: "no", "zh-Hans": "zh" };
const VOICES = { nb: ["nb-no", "nb", "no"], nn: ["nn-no", "nb-no", "no"], "zh-Hans": ["zh-cn", "zh"], "zh-Hant": ["zh-tw", "zh-hk"], en: ["en-us", "en-gb"], pt: ["pt-br", "pt-pt"] };
const PART = 180; // Chrome goes silent in the middle of a long text, so it is read in parts
const FRESH = 60000; // what is older than this when it is understood is shown, and not read by itself, unless it is the newest
// Measured on 31 December 2026: a new Edge says nothing for almost a minute before a language begins to come, and Chrome for 8 s.
const FIRST = 12000; // after this without a word from the browser, the page says that the first time takes longer
const STUCK = 150000; // and after this that it does not come
const UNPACKS = 60000; // how long a language that is all here can take before it is ready
const PATIENCE = 6000; // how long a line waits for its translation before it goes without
const code = (id) => TRANSLATOR[id] ?? id;
const make = (tag, className = "", props = {}) => Object.assign(document.createElement(tag), { className, ...props });
const press = (className) => make("button", className, { type: "button" });
const EAR = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 9.5v5h3.5l4.5 4v-13l-4.5 4z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11"/></svg>';
const known = (id) => languages.some((one) => one.id === id);

// What a line says about its language, or null. It comes from someone else, so only what is known is used.
export function fishOf(message) {
  const field = message?.json?.bablefish;
  if (!field || typeof field !== "object" || !known(field.lang)) return null;
  const along = typeof field.text === "string" && field.text && known(field.to);
  return { lang: field.lang, hears: known(field.hears) ? field.hears : field.lang, can: [1, 2].includes(field.can) ? field.can : 0,
    starts: field.starts === true, ...(along ? { to: field.to, text: field.text.slice(0, 2000) } : {}) };
}
export const greeting = (lang) => t("aamio bablefish is on. My language: {language}.", { language: nameOf(lang) });

// peer() is whom the field writes to, idOf() tells people apart, and label() is what they are called here. send() sends a line
// with a field of its own. stay() keeps the newest line and the buttons on the screen, with what is said under them.
export function makeBablefish({ talk, speech, peer, idOf, label, send, stay = () => {} }) {
  const synth = globalThis.speechSynthesis;
  let on = false;
  let talked = false; // the microphone has been used in this tab, so what is written has a language
  let trouble = "";
  let hear = null;
  let way = "own";
  try {
    const [lang, how] = (localStorage.getItem(HEARD) ?? "").split(":");
    if (known(lang)) [hear, way] = [lang, how];
  } catch { /* This browser keeps nothing for the page. */ }
  const agreed = new Set(way === "online" ? [hear] : []); // languages an online voice may read, for the visitor has seen what that means
  // The language that was chosen first, for the one or the other, is the one both begin with.
  const hears = () => hear ?? languageHere();
  const speaks = () => languageHere() ?? hear;
  const others = new Map(); // whom, to the language they write in, the one they want to hear, and whether they translate
  const told = new Map(); // whom, to what they have been told about this device
  const declined = new Set();
  const them = () => others.get(idOf(peer()));

  // --------------------------------------------------------- the translation --

  const made = new Map();
  const ready = new Set();
  const slow = new Set(); // what a line has waited for in vain, and does not wait for again
  const coming = new Map(); // what the browser is still getting ready, and when it last moved
  const cannot = new Set(); // languages the browser has said that it does not translate between
  let clock = 0;
  const pair = (from, to) => code(from) + ">" + code(to);
  const differ = ([from, to]) => code(from) !== code(to);
  const unable = (from, to) => !globalThis.Translator || cannot.has(pair(from, to));
  // A browser that has to fetch a language first does it only in a press.
  function translator(from, to) {
    const key = pair(from, to);
    if (made.has(key)) return made.get(key);
    const { Translator } = globalThis;
    if (!Translator) return Promise.reject(new DOMException("", "NotSupportedError"));
    const set = { sourceLanguage: code(from), targetLanguage: code(to) };
    const one = (async () => {
      if (!navigator.userActivation?.isActive) {
        const state = await Translator.availability(set);
        if (state !== "available") throw new DOMException("", state === "unavailable" ? "NotSupportedError" : "NotAllowedError");
      }
      return Translator.create({ ...set, monitor: (monitor) => monitor.addEventListener("downloadprogress", ({ loaded }) => {
        if (coming.has(key)) coming.set(key, { from, to, loaded, moved: Date.now() });
        show();
      }) });
    })();
    made.set(key, one);
    coming.set(key, { from, to, loaded: 0, moved: Date.now() });
    clock ||= setInterval(show, 1000);
    one.then(() => ready.add(key), ({ name }) => {
      made.delete(key);
      if (name === "NotSupportedError") cannot.add(key);
    }).then(() => {
      coming.delete(key);
      if (!coming.size) clock = void clearInterval(clock);
      show();
      tell();
    });
    return one;
  }
  async function translate(text, from, to) {
    if (!differ([from, to])) return text;
    const words = await (await translator(from, to)).translate(text);
    if (typeof words !== "string" || !words.trim()) throw new Error("no words");
    return words.trim();
  }
  // 0 is a browser that cannot translate, 1 one that can when it has the language, and 2 one that is ready.
  const can = (to = them()) => !globalThis.Translator || (to && unable(to.lang, hears())) ? 0 : to && ready.has(pair(to.lang, hears())) ? 2 : 1;
  // What this browser has to be able to, and cannot yet. Where the other one translates, that is nothing.
  function needs(to = them()) {
    if (!to || !hears()) return [];
    return (to.can === 2 ? [] : [[to.lang, hears()], [speaks(), to.hears]]).filter((one) => differ(one) && !unable(...one) && !made.has(pair(...one)));
  }
  // Any press in the box does for what a press is needed for, so nobody is asked for one more.
  talk.element.addEventListener("click", () => {
    if (trouble) {
      trouble = "";
      show();
    }
    if (on) for (const [from, to] of needs()) translator(from, to).catch(() => {});
  }, true);

  // --------------------------------------------------------------- the voice --

  const tagOf = (one) => one.lang.replaceAll("_", "-").toLowerCase();
  function voiceFor(lang, online) {
    const all = synth?.getVoices().filter((one) => online || one.localService) ?? [];
    const tags = VOICES[lang] ?? [lang];
    const own = (navigator.languages ?? []).map((one) => one.toLowerCase()).filter((one) => tags.some((tag) => one.split("-")[0] === tag.split("-")[0]));
    for (const tag of [...own, ...tags, tags[0].split("-")[0]]) {
      const found = all.find((one) => tagOf(one) === tag) ?? all.find((one) => tagOf(one).startsWith(tag + "-"));
      if (found) return found;
    }
    // An Android phone reads in a language it is told, also when it lists no voices.
    return !synth?.getVoices().length && /Android/.test(navigator.userAgent) && synth ? { lang: tags[0] } : null;
  }
  const voice = () => (hear && way !== "text" ? voiceFor(hear, way === "online") : null);
  const wayOf = (lang) => (voiceFor(lang, false) ? "own" : voiceFor(lang, true) ? "online" : "text");
  const makerOf = (lang) => voiceFor(lang, true)?.name?.split(" ")[0] ?? "";
  const voicesHere = () => new Promise((done) => {
    if (!synth || synth.getVoices().length) return done();
    synth.addEventListener("voiceschanged", done, { once: true });
    setTimeout(done, 1200);
  });

  const queue = [];
  let reading = null;
  let talking = false;
  // Whole sentences where they are short enough, and otherwise whole words.
  function parts(words) {
    const all = [];
    for (const piece of words.match(/[^.!?。！？।\n]+[.!?。！？।\n]*\s*/g) ?? [words]) {
      for (const bit of piece.length > PART ? piece.match(/.{1,180}(?:\s|$)|.{1,180}/gs) : [piece]) {
        if (all.length && (all.at(-1) + bit).length <= PART) all[all.length - 1] += bit;
        else all.push(bit);
      }
    }
    return all.filter((one) => one.trim());
  }
  const silent = () => {
    trouble = t("The voice did not answer. Press the loudspeaker beside the words to try again.");
    show();
  };
  function next() {
    if (reading || talking || !queue.length) return;
    const one = reading = queue.shift();
    const left = parts(one.words);
    one.show(true);
    const go = () => {
      clearTimeout(one.late);
      if (reading !== one) return;
      const words = left.shift();
      if (!words) return over(one);
      const read = speak(words, go, () => {
        if (reading !== one) return;
        over(one);
        silent();
      });
      // A voice that never says it is done does not hold the next one back.
      if (read) one.late = setTimeout(go, 9000 + words.length * 150);
      else over(one);
    };
    go();
  }
  // Chrome can lose what it is asked to read right after something was stopped. What has not begun is asked for once more.
  const saying = new Set();
  function speak(words, done, failed = () => {}, again = false) {
    const by = voice();
    if (!by) return false;
    const said = new SpeechSynthesisUtterance(words);
    if (by.name) said.voice = by;
    said.lang = by.lang;
    saying.add(said);
    let begun = false;
    let late = 0;
    const end = (then) => {
      clearTimeout(late);
      if (saying.delete(said)) then();
    };
    said.onstart = () => { begun = true; };
    said.onend = () => end(done);
    said.onerror = ({ error }) => end(["interrupted", "canceled"].includes(error) ? () => {} : () => failed(error));
    late = setTimeout(() => {
      if (begun) return;
      end(() => {});
      synth.cancel();
      if (again) failed("silent");
      else speak(words, done, failed, true);
    }, 4000);
    synth.resume();
    synth.speak(said);
    return true;
  }
  function over(one) {
    clearTimeout(one.late);
    if (reading !== one) return;
    reading = null;
    one.show(false);
    next();
  }
  function quiet() {
    const one = reading;
    reading = null;
    if (saying.size) {
      saying.clear();
      synth.cancel();
    }
    if (!one) return;
    clearTimeout(one.late);
    one.show(false);
  }
  function aloud(one) {
    if (!on || !voice()) return;
    queue.push(one);
    next();
  }

  // --------------------------------------------------------------- the lines --

  function settle() {
    talk.settle();
    stay(status);
  }
  function put(line, words, lang, { own = false, along = false } = {}) {
    line.querySelector(".fish-line")?.remove();
    const box = make("div", "fish-line");
    const how = make("span", "try-talk-how");
    how.append(make("bdi", "", { textContent: nameOf(lang) }), " · ", along ? t("translated by the other device") : t("translated on this device"));
    const text = make("div", "fish-words", { textContent: words, dir: "auto", lang });
    box.append(text, how);
    line.classList.add(own ? "has-along" : "has-fish");
    line.querySelector(".try-talk-words").after(box);
    if (own) return void settle();
    return reader(line, words, box);
  }
  const readers = new Set();
  function reader(line, words, box) {
    const one = { words };
    const read = press("fish-read");
    read.innerHTML = EAR;
    one.show = (loud) => {
      read.setAttribute("aria-label", loud ? t("Stop") : t("Read aloud"));
      read.title = read.getAttribute("aria-label");
      line.classList.toggle("is-read", loud);
    };
    one.show(false);
    read.hidden = !voice();
    readers.add(read);
    read.addEventListener("click", () => {
      if (reading === one) return quiet();
      quiet();
      queue.unshift(one);
      next();
    });
    if (box === line) line.querySelector(".try-talk-words").after(read);
    else box.append(read);
    settle();
    return one;
  }

  // The last lines from them. Those that came before the loudspeaker was turned on are understood when it is.
  const recent = [];
  let turn = Promise.resolve();
  let round = 0; // a new one begins when the loudspeaker is turned on or off, and what waited in the old one is over
  function inTurn(entry) {
    const mine = round;
    turn = turn.then(() => understand(entry, mine));
  }
  async function understand(entry, mine) {
    const { line, party, field, text } = entry;
    const lang = hear;
    let one;
    if (mine !== round) return;
    if (!differ([field.lang, lang])) {
      for (const old of line.querySelectorAll(".fish-line, :scope > .fish-read")) old.remove();
      line.classList.remove("has-fish");
      one = reader(line, text, line);
    } else {
      let words = field.text && !differ([field.to, lang]) ? field.text : null;
      const along = words !== null;
      if (words === null) {
        try {
          words = await translate(text, field.lang, lang);
        } catch {
          if (mine === round) offer(entry);
          return;
        }
      }
      if (!line.isConnected || mine !== round) return;
      one = put(line, words, lang, { along });
    }
    if (idOf(party) === idOf(peer()) && (entry === recent.at(-1) || Date.now() - entry.at < FRESH)) aloud(one);
  }
  // Where a press is needed first, for the loudspeaker or for a language the browser has to fetch, the line has a button for it.
  function offer(entry) {
    const { line } = entry;
    if (line.querySelector(".fish-ask") || (on && unable(entry.field.lang, hear))) return;
    const button = press("try-small-button fish-ask");
    button.textContent = t("Translate and read aloud");
    button.addEventListener("click", () => {
      if (!on) return ask();
      entry.at = Date.now();
      button.remove();
      translator(entry.field.lang, hear).catch(() => {}).then(() => inTurn(entry));
    });
    line.append(button);
    settle();
  }

  // A language this visitor has not chosen, and that the browser does not name among theirs.
  const strange = (lang) => (hears() ? [hears()] : [...(navigator.languages ?? []), spoken()].map((one) => choose([one]).id)).every((one) => differ([lang, one]));

  function came(line, party, field, text) {
    const whom = idOf(party);
    if (!whom) return;
    if (field) others.set(whom, { lang: field.lang, hears: field.hears, can: field.can });
    const entry = { line, party, text, at: Date.now(), field: field ?? { lang: others.get(whom)?.lang ?? null } };
    if (!field?.starts) {
      recent.push(entry);
      if (recent.length > 5) recent.shift();
    }
    if (on) {
      entry.field.lang ??= hear;
      if (!field?.starts) inTurn(entry);
      if (field) tell();
    } else if (field && strange(field.lang)) {
      // What it takes to understand it comes to where the visitor is, once. After that, each line has a button.
      if (whom === idOf(peer()) && !declined.has(whom) && !talking && !talk.form.hidden) invite(whom, field.lang);
      else if (!field.starts) offer(entry);
    }
    show();
  }
  function invite(whom, lang) {
    if (list.shown()) return;
    ask({ words: t("{name} speaks {language}. What language do you want to hear?", { name: label(peer()), language: nameOf(lang) }),
      gone() {
        declined.add(whom);
        for (const entry of recent) if (entry.line.isConnected && strange(entry.field.lang)) offer(entry);
      } });
  }

  // What goes along with a line from here.
  async function goes(to, text) {
    const lang = speaks();
    if (!lang || !(on || talked)) return null;
    const other = others.get(idOf(to));
    const field = { lang, hears: hears(), can: can(other) };
    if (other && other.can < 2 && !unable(lang, other.hears) && differ([lang, other.hears])) {
      const key = pair(lang, other.hears);
      try {
        const late = new Promise((done, fail) => setTimeout(() => fail(slow.add(key)), slow.has(key) && !ready.has(key) ? 0 : PATIENCE));
        Object.assign(field, { to: other.hears, text: await Promise.race([translate(text, lang, other.hears), late]) });
      } catch {
        if (!unable(lang, other.hears)) trouble = t("The last line went without a translation.");
      }
    }
    told.set(idOf(to), hears());
    return { bablefish: field };
  }
  const along = (line, extra) => {
    if (extra?.bablefish.text) put(line, extra.bablefish.text, extra.bablefish.to, { own: true });
  };
  // Where only the other browser can translate, it has to know which language is wanted here. It is told once. No one wrote that
  // line, so it says that a program did: a bot at the other end would answer it as a question. What the visitor writes has no such mark.
  function tell() {
    const to = peer();
    const whom = idOf(to);
    if (!on || can() || them()?.can === 0 || !to?.w || told.get(whom) === hear) return;
    told.set(whom, hear);
    const text = `aamio bablefish is on. My language: ${nameOf(hear)}. Press the loudspeaker in Try aamio, and you hear me in your own language.`;
    send(to, text, greeting(hear), { auto: "generated", bablefish: { lang: speaks(), hears: hear, can: 0, starts: true } }).catch(() => told.delete(whom));
  }

  // --------------------------------------------------------- the loudspeaker --

  const ear = press("try-talk-tool talk-ear");
  ear.innerHTML = EAR;
  const badge = make("b", "tool-tongue", { translate: false });
  ear.append(badge);
  ear.hidden = !synth && !globalThis.Translator;
  talk.field.before(ear);
  const list = makeTongues({ form: talk.form, button: ear, t });
  const status = make("p", "fish-status");
  status.setAttribute("role", "status");
  (speech?.element ?? talk.form.parentElement.insertBefore(make("div", "speech is-tool is-empty"), talk.form.nextSibling)).append(status);

  function say(words = "", kind = "") {
    const news = words && status.textContent !== words;
    if (status.textContent !== words) status.textContent = words;
    status.className = "fish-status" + (kind && " is-" + kind);
    if (news) stay(status);
  }
  function show() {
    ear.classList.toggle("is-on", on);
    ear.setAttribute("aria-pressed", String(on));
    ear.setAttribute("aria-label", on ? t("Turn off reading aloud") : t("Hear messages in your language"));
    ear.title = ear.getAttribute("aria-label");
    badge.textContent = on ? badgeOf(hear) : "";
    speech?.refresh();
    const other = them();
    const apart = other && on && differ([other.lang, hear]);
    const work = apart && coming.get(pair(other.lang, hear));
    if (trouble) say(trouble, "bad");
    else if (!on) say();
    else if (work) {
      const still = Date.now() - work.moved;
      if (still > (work.loaded === 1 ? UNPACKS : STUCK)) {
        say(t("This browser does not get its translator started. Restart the browser, or open this page in {other}.", { other: /Edg\//.test(navigator.userAgent) ? "Chrome" : "Edge" }), "bad");
      } else if (work.loaded > 0 && work.loaded < 1) say(t("Fetching the translation from {from} to {to}: {n} %", { from: nameOf(other.lang), to: nameOf(hear), n: Math.floor(work.loaded * 100) }));
      else if (still > FIRST) say(t("The browser fetches the language. The first time can take a few minutes."));
      else say(t("Getting ready to translate from {from} to {to}...", { from: nameOf(other.lang), to: nameOf(hear) }));
    } else if (apart && !can() && !other.can) {
      say(t("Neither browser can translate between {from} and {to}. One of you needs Chrome or Edge on a computer. Edge knows the most languages.", { from: nameOf(other.lang), to: nameOf(hear) }), "bad");
    }
    else if (apart) {
      const [from, to] = [nameOf(other.lang), nameOf(hear)];
      // In Hebrew the line goes the other way, and so does the arrow.
      say(getComputedStyle(status).direction === "rtl" ? `aamio bablefish: \u2068${from}\u2069 \u2190 \u2068${to}\u2069` : `aamio bablefish: ${from} \u2192 ${to}`);
    }
    else say(voice() ? t("Reading aloud: {language}.", { language: nameOf(hear) }) : t("Translating to {language}.", { language: nameOf(hear) }));
  }

  // The choice of language. An online voice costs the words it reads, so that is said before the press.
  const mute = make("input", "", { type: "checkbox" });
  const only = make("label", "tongues-only");
  only.append(mute, " ", t("Show the text only"));
  async function ask({ words = t("What language do you want to hear?"), brief = false, gone } = {}) {
    await voicesHere();
    mute.checked = way === "text" && Boolean(voiceFor(hears() ?? "en", true));
    const makers = [...new Set(languages.filter(({ id }) => wayOf(id) === "online").map(({ id }) => makerOf(id)))].join(", ");
    list.show({ words, brief, gone, current: on ? hear : null, likely: [hear, languageHere(), ...(navigator.languages ?? []), spoken(), "en"],
      side: (id) => ({ own: "", online: makerOf(id), text: t("text only") })[wayOf(id)],
      costs: (id) => wayOf(id) === "online" && !agreed.has(id) && !mute.checked,
      below: [...(makers ? [make("p", "", { textContent: t("A language marked {maker} is read by the browser's online voice. The words it reads are then sent to {maker}.", { maker: makers }) })] : []), only],
      pick: (id) => {
        list.close();
        start(id, mute.checked ? "text" : wayOf(id));
      } });
  }
  // In the press itself: what the browser has to fetch, and the voice, which says the language so that it can be heard. The
  // newest line is read as well, for that is what the press was for.
  function start(lang, how) {
    quiet();
    [hear, way, on, trouble] = [lang, how, true, ""];
    if (how === "online") agreed.add(lang);
    try { localStorage.setItem(HEARD, lang + ":" + how); } catch { /* It lasts as long as the page. */ }
    declined.delete(idOf(peer()));
    for (const [from, to] of needs()) translator(from, to).catch(() => {});
    speak(nameOf(lang), () => {}, silent);
    for (const read of readers) read.hidden = !voice();
    for (const button of talk.element.querySelectorAll(".fish-ask")) button.remove();
    show();
    tell();
    round++;
    turn = Promise.resolve();
    queue.length = 0;
    const here = recent.filter(({ line, party }) => line.isConnected && idOf(party) === idOf(peer()));
    for (const entry of here) {
      entry.at = entry === here.at(-1) ? Date.now() : 0;
      entry.field.lang ??= lang;
      inTurn(entry);
    }
  }
  function stop() {
    quiet();
    queue.length = 0;
    round++;
    on = false;
    trouble = "";
    // Whoever has turned it off is not asked again. Each line has a button for it.
    declined.add(idOf(peer()));
    list.close();
    show();
  }
  // One press and it reads, in the language from the last time, with the choice there for another one. One more, and it is off.
  ear.addEventListener("click", () => {
    if (on) return stop();
    if (list.shown()) return list.close();
    const lang = hears();
    const how = lang && (lang === hear && way === "text" ? "text" : wayOf(lang));
    // An online voice, or no voice at all, is something to choose, once.
    const brief = Boolean(how) && (how === "own" || (lang === hear && how === way));
    if (brief) start(lang, how);
    ask({ brief });
  });

  onLanguage(show);
  show();
  voicesHere();
  synth?.addEventListener("voiceschanged", () => {
    for (const read of readers) if (read.isConnected) read.hidden = !voice();
      else readers.delete(read);
  });
  return { on: () => on, hears, theirs: () => them()?.lang, came, goes, along, refresh: show,
    microphone(open) {
      if (talking === open) return;
      talking = open;
      talked ||= open;
      if (open) quiet();
      else next();
    } };
}
