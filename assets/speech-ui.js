// Speech to text as a button under a field. What the visitor says is written in the field itself while they speak, and is
// theirs like anything else they write there. The first time, a panel asks for the language and fetches its pack.
//
// The sound is heard on this device, by speech/session.js. The page gets words and never sound, and nothing is sent by
// itself. A press on the page's own button while someone speaks writes the last words first.

import { languages, choose, place } from "./speech/core.js?v=20261231e";

const CHOSEN = "aisense-speech-language";
const QUIET = 0.004; // softer than this is a microphone that gives nothing
// The smallest module with an instruction for several numbers at once. The engine needs those.
const SIMD = [0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11];
export const able = Boolean(globalThis.isSecureContext && navigator.mediaDevices?.getUserMedia && globalThis.AudioWorkletNode
  && globalThis.DecompressionStream && globalThis.WebAssembly?.validate(new Uint8Array(SIMD)));

const parts = async () => Object.assign({}, ...await Promise.all([
  import("./speech/packs.js?v=20261231e"), import("./speech/session.js?v=20261231e")]));
const plain = (words, values = {}) => words.replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all);
const make = (tag, className, props = {}) => Object.assign(document.createElement(tag), { className, ...props });
const press = (className) => make("button", className, { type: "button" });
const megabytes = (bytes) => Math.max(1, Math.round(bytes / 1e6));

// The language is remembered for all the fields, and so is the one dictation that can be on.
let chosen = null;
try { chosen = localStorage.getItem(CHOSEN); } catch { /* This browser keeps nothing for the page. */ }
const known = () => languages.find(({ id }) => id === chosen);
const fields = new Set();
let current = null;

// The language that is spoken here is one choice for the whole page.
export const languageHere = () => known()?.id ?? null;
export const onLanguage = (run) => fields.add(run);
export function speakHere(id) {
  chosen = id;
  try { localStorage.setItem(CHOSEN, chosen); } catch { /* It lasts as long as the page. */ }
  for (const each of fields) each();
}

// Ends what is being dictated, with the words so far. For another part of the page that needs the microphone.
export const hush = () => current?.now();

// send is the button that uses the field, where it is not a form's. scope says whom the words are for: when that changes, the
// dictation is over. fits tells whether the field takes a text, and example whether what stands there is only an example.
export function dictate(field, { after = field, send = null, scope = () => null, when = () => true, fits = () => true, example = () => false,
  prefers = () => [], microphone = () => {}, tool = null, t = plain } = {}) {
  if (!able || !field) return null;
  const single = field.tagName === "INPUT";
  const room = (value) => (field.maxLength < 0 || value.length <= field.maxLength) && fits(value);

  const row = make("div", tool ? "speech is-tool" : "speech");
  const line = make("div", "speech-line");
  // As a tool, the button stands in the row with the others, and the languages come in a list over it.
  const go = press(tool ? "try-talk-tool speech-tool" : "speech-go");
  go.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/></svg><i aria-hidden="true"></i>';
  const word = make("span", "speech-word");
  const speak = make("span", "", { textContent: tool ? t("Talk") : t("Dictate") });
  const halt = make("span", "", { textContent: t("Stop") });
  word.append(speak, halt);
  go.append(word);
  const said = make("span", "speech-said");
  said.setAttribute("role", "status");
  const undo = press("speech-link");
  undo.textContent = t("Undo");
  const tongue = press("speech-link speech-tongue");
  tongue.translate = false;
  const badge = make("b", "tool-tongue", { translate: false });
  if (tool) {
    go.append(badge);
    field.before(go);
    line.append(said, undo);
  } else line.append(go, said, undo, tongue);
  const list = tool?.make({ form: field.form, button: go, t });

  const panel = make("div", "speech-panel", { hidden: true });
  const label = make("label", "");
  const select = make("select", "");
  for (const { id, name } of languages) select.append(new Option(name, id));
  label.append(make("span", "", { textContent: t("What language do you speak?") }), select);
  const once = make("p", "", { textContent: t("The download is needed once and stays in this browser.") });
  const own = make("p", "", { textContent: t("The sound never leaves this device.") });
  const acts = make("div", "speech-acts");
  const begin = press("button button-primary");
  const bar = make("progress", "");
  const count = make("span", "speech-count");
  const cancel = press("speech-link");
  cancel.textContent = t("Cancel");
  const remove = press("speech-link");
  acts.append(begin, bar, count, cancel, remove);
  panel.append(label, once, own, acts);
  const whole = make("p", "speech-whole", { hidden: true });
  whole.translate = false;
  whole.dir = "auto";
  row.append(line, ...(tool ? [] : [panel]), whole);

  let run = null; // what goes on now
  let last = null; // the field before and after the last dictation, for Undo
  let caret = false; // the visitor has put the caret where the words should go
  let watching = 0;
  let loading = null;

  function tell(words = "", kind = "") {
    said.textContent = words;
    said.className = "speech-said" + (kind && " is-" + kind);
    row.classList.toggle("is-empty", !words);
  }
  function show() {
    row.dataset.state = run?.stage ?? "still";
    microphone(Boolean(run));
    if (tool) {
      go.classList.toggle("is-on", Boolean(run));
      go.setAttribute("aria-pressed", String(Boolean(run)));
      go.setAttribute("aria-label", run ? t("Turn off the microphone") : t("Speak a message"));
      go.title = go.getAttribute("aria-label");
      badge.textContent = run ? tool.badge(run.tongue) : "";
    }
    row.hidden = !when();
    go.disabled = tongue.disabled = !run && (field.disabled || field.readOnly);
    undo.hidden = Boolean(run) || !last;
    tongue.hidden = !known() || !panel.hidden;
    tongue.textContent = known()?.name ?? "";
    tongue.title = t("Change language");
    // A line that is longer than its field is shown in full, so it can be read before it is sent.
    whole.hidden = !single || !(run || last) || field.scrollWidth <= field.clientWidth + 1;
    if (whole.textContent !== (whole.hidden ? "" : field.value)) {
      const seen = onScreen(line);
      whole.textContent = whole.hidden ? "" : field.value;
      if (seen && !whole.hidden && !onScreen(whole)) whole.scrollIntoView({ block: "end", behavior: "instant" });
    }
    if ((run || last) && !watching) watching = setInterval(watch, 300);
    if (!run && !last) watching = void clearInterval(watching);
  }
  const onScreen = (part) => {
    const { top, bottom } = part.getBoundingClientRect();
    return top >= 0 && bottom <= (window.visualViewport?.height ?? innerHeight);
  };
  const visible = () => field.isConnected && !field.disabled && !field.readOnly && field.getClientRects().length > 0;
  const mine = (note) => field.value === note.mine && scope() === note.whose;
  const changed = () => field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));

  function watch() {
    if (run && !run.keeps()) return run.leave();
    if (run && !visible()) return run.stop();
    if (run?.stage === "listens" && !run.loud && Date.now() - run.since > 5000) tell(t("No sound from the microphone yet."), "bad");
    if (!run && last && !mine(last)) {
      last = null;
      tell();
      show();
    }
  }

  // ------------------------------------------------------------ one dictation --

  // An iPhone lets the sound begin only in the press itself, so that is where it is opened.
  function sound() {
    const audio = new AudioContext();
    audio.resume().catch(() => {});
    return audio;
  }

  function listen(language, audio, files, dictation) {
    current?.now();
    const note = { stage: "opens", tongue: language.id, whose: scope(), then: null, loud: false, since: 0 };
    const hearing = () => tool ? t("Listening: {language}. Press Send when you are done.", { language: language.name }) : t("Listening...");
    let value, from, to;
    let full = false;
    function begins() {
      value = note.before = note.mine = field.value;
      [from, to] = example(value) ? [0, value.length] : Array(2).fill(caret ? field.selectionEnd : value.length);
    }
    begins();
    // A page empties the field when a line has been delivered. Before the first word, that is where the words begin.
    note.keeps = () => {
      if (mine(note)) return true;
      if (note.mine !== note.before || scope() !== note.whose) return false;
      begins();
      return true;
    };

    function write(words) {
      if (!note.keeps()) return note.leave();
      const put = place(value.slice(0, from), words, value.slice(to), { id: language.id, line: single, fits: room });
      if (put.text) list?.close();
      field.value = put.text ? value.slice(0, from) + put.text + value.slice(to) : value;
      note.mine = field.value;
      full = put.full;
      caret = false;
      if (to === value.length) {
        field.scrollTop = field.scrollHeight;
        field.scrollLeft = getComputedStyle(field).direction === "rtl" ? -field.scrollWidth : field.scrollWidth;
      }
      show();
      if (full) note.stop("full");
    }
    function over(words = "", kind = "") {
      document.removeEventListener("visibilitychange", away);
      for (const name of ["submit", "click", "keydown"]) document.removeEventListener(name, holds, true);
      if (current === note) current = null;
      run = null;
      last = note.mine === note.before ? null : note;
      list?.close();
      tell(words, kind);
      if (last) changed();
      show();
    }
    function ended(words, why) {
      if (run !== note) return;
      write(words);
      if (run !== note) return;
      const heard = note.mine !== note.before;
      if (full) over(t("The field is full, so the last words are left out."), "bad");
      else if (why === "long") over(tool ? t("Stopped after five minutes. Press the microphone to go on.") : t("Stopped after five minutes. Press Dictate to go on."));
      else if (why === "microphone") over(t("The microphone stopped. The words so far are kept."), "bad");
      else if (heard) over(t("Done."), "done");
      else over(note.stopped ? t("Nothing was heard. Check the microphone, or speak a little louder.") : "", "bad");
      note.then?.();
    }
    const session = dictation({ audio, files, tag: language.tag, words: write, ended,
      live() {
        note.stage = "listens";
        note.since = Date.now();
        tell(hearing());
        show();
      },
      level(value) {
        go.style.setProperty("--level", Math.min(1, value * 6).toFixed(2));
        if (value < QUIET || note.loud) return;
        note.loud = true;
        if (note.stage === "listens") tell(hearing());
      },
      failed(why) {
        if (run !== note) return;
        over(why === "refused" ? tool ? t("This browser does not let the page use the microphone. Allow it beside the address, then press the microphone again.") : t("This browser does not let the page use the microphone. Allow it beside the address, then press Dictate again.")
          : why === "microphone" ? tool ? t("No microphone answered. Connect one, or close what else uses it, then press the microphone again.") : t("No microphone answered. Connect one, or close what else uses it, then press Dictate again.")
          : t("The dictation stopped by itself. The words so far are kept."), "bad");
      },
    });

    note.stop = (why) => {
      if (note.stage === "ends") return;
      // Off and on again right away is how the language is changed, and nothing to say anything about.
      note.stopped = note.stage === "listens" && !(tool && Date.now() - note.since < 4000);
      note.stage = "ends";
      tell(t("Writing the last words..."));
      show();
      session.stop(why);
    };
    // Now, with the words as they stand.
    note.now = () => {
      session.cancel();
      if (run === note) over(note.mine === note.before ? "" : t("Done."), "done");
      note.then?.();
    };
    // Someone writes in the field, or the page has put something else there. It is not for a dictation to change.
    note.leave = () => {
      session.cancel();
      note.before = note.mine;
      over();
    };
    note.back = () => {
      session.cancel();
      if (mine(note)) field.value = note.mine = note.before;
      over();
    };
    const away = () => { if (document.hidden) note.stop(); };
    // The page's own button, or Enter in a line, comes after the last words.
    function holds(event) {
      const uses = event.type === "submit" ? event.target === field.form
        : field.form || !send ? false
        : event.type === "click" ? send.contains(event.target)
        : event.key === "Enter" && single && event.target === field;
      if (!uses || run !== note) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      note.then = () => (field.form ? field.form.requestSubmit() : send.click());
      note.stop();
    }
    document.addEventListener("visibilitychange", away);
    for (const name of ["submit", "click", "keydown"]) document.addEventListener(name, holds, true);

    last = null;
    run = current = note;
    if (tool) toWords();
    tell();
    show();
    setTimeout(() => {
      if (run === note && note.stage === "opens") tell(t("Allow the microphone. Listening starts when the browser is ready."));
    }, 500);
  }

  // ---------------------------------------------------------------- the panel --

  let needed = 0;
  let turn = 0;
  // What the button in the panel does: fetch and start, or only start.
  async function weigh() {
    const now = ++turn;
    begin.disabled = true;
    try {
      const { missing, stored } = await parts();
      const [bytes, here] = await Promise.all([missing(languages.find(({ id }) => id === select.value)), stored()]);
      if (now !== turn) return;
      needed = bytes;
      begin.disabled = false;
      begin.textContent = bytes ? t("Download {n} MB and start", { n: megabytes(bytes) }) : t("Start");
      once.hidden = !bytes;
      remove.hidden = !here;
      remove.textContent = t("Remove the download ({n} MB)", { n: megabytes(here) });
    } catch {
      if (now !== turn) return;
      fold();
      tell(t("The download stopped. What has come is kept. Press Dictate to go on."), "bad");
    }
  }
  function loads(on) {
    panel.dataset.state = on ? "loads" : "asks";
    select.disabled = on;
    begin.hidden = on;
    bar.hidden = count.hidden = !on;
    if (on) remove.hidden = true;
  }
  async function open(language) {
    panel.hidden = false;
    begin.textContent = t("Start");
    remove.hidden = true;
    select.value = language.id;
    loads(false);
    tell();
    show();
    await weigh();
    if (panel.hidden) return;
    begin.focus({ preventScroll: true });
    panel.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }
  function fold() {
    turn++;
    loading?.abort();
    loading = null;
    const inside = panel.contains(document.activeElement);
    panel.hidden = true;
    show();
    if (inside) go.focus({ preventScroll: true });
  }
  const guess = () => choose([chosen, ...prefers(), ...(navigator.languages ?? [])]);

  begin.addEventListener("click", async () => {
    const language = languages.find(({ id }) => id === select.value);
    const audio = sound();
    const stop = loading = new AbortController();
    const all = needed;
    let come = 0;
    const more = (bytes) => {
      come += bytes;
      bar.value = come;
      count.textContent = t("{n} of {all} MB", { n: Math.floor(come / 1e6), all: megabytes(all) });
    };
    bar.max = all || 1;
    more(0);
    loads(true);
    cancel.focus({ preventScroll: true });
    try {
      const { load, dictation } = await parts();
      const files = await load(language, { signal: stop.signal, more });
      if (loading !== stop) throw new DOMException("", "AbortError");
      loading = null;
      fold();
      speakHere(language.id);
      // Someone who has gone elsewhere meanwhile does not find the microphone open.
      if (document.hidden || !visible()) {
        audio.close();
        tell(t("Ready. Press Dictate and speak."));
      } else listen(language, audio, Promise.resolve(files), dictation);
    } catch {
      audio.close();
      if (stop.signal.aborted) return;
      fold();
      tell(t("The download stopped. What has come is kept. Press Dictate to go on."), "bad");
    }
  });
  cancel.addEventListener("click", fold);
  select.addEventListener("change", weigh);
  remove.addEventListener("click", async () => {
    remove.disabled = true;
    const { clear } = await parts();
    await clear();
    chosen = null;
    try { localStorage.removeItem(CHOSEN); } catch { /* It was never kept. */ }
    for (const each of fields) each();
    remove.disabled = false;
    await weigh();
  });

  // ------------------------------------------------------------------ presses --

  let asking = false;
  const broke = () => {
    list?.close();
    tell(tool ? t("The download stopped. What has come is kept. Press the microphone to go on.") : t("The download stopped. What has come is kept. Press Dictate to go on."), "bad");
  };

  // The choice of language. What each of them takes to fetch comes in when it is known.
  async function offer(brief, current = null) {
    list.show({ words: t("What language do you speak?"), current, brief, pick: take,
      likely: [chosen, ...tool.likely(), ...prefers(), ...(navigator.languages ?? []), "en"], below: [own] });
    const { missing, stored, clear } = await parts();
    const packs = {};
    for (const one of languages) packs[one.pack] ??= missing(one);
    const sizes = Object.fromEntries(await Promise.all(languages.map(async ({ id, pack }) => [id, await packs[pack]])));
    const here = await stored();
    list.sides((id) => (sizes[id] ? t("{n} MB the first time", { n: megabytes(sizes[id]) }) : ""), (id) => sizes[id] > 0);
    if (!here) return;
    const away = press("speech-link");
    away.textContent = t("Remove the download ({n} MB)", { n: megabytes(here) });
    away.addEventListener("click", async () => {
      list.close();
      if (run) run.back();
      await clear();
    });
    list.below(own, away);
  }
  // A press on a language: what it needs is fetched, and the listening begins.
  async function take(id) {
    if (run?.tongue === id) return list.close();
    if (run) run.back();
    const language = languages.find((one) => one.id === id);
    const audio = sound();
    const stop = loading = new AbortController();
    speakHere(id);
    try {
      const { missing, load, dictation } = await parts();
      const all = await missing(language);
      let come = 0;
      const more = (bytes) => {
        come += bytes;
        if (all && loading === stop) list.busy(come / all, t("{n} of {all} MB", { n: Math.floor(come / 1e6), all: megabytes(all) }), () => {
          stop.abort();
          list.close();
        });
      };
      more(0);
      const files = await load(language, { signal: stop.signal, more });
      if (loading !== stop) throw new DOMException("", "AbortError");
      loading = null;
      list.close();
      if (document.hidden || !visible()) {
        audio.close();
        tell(t("Ready. Press the microphone and speak."));
      } else listen(language, audio, Promise.resolve(files), dictation);
    } catch {
      audio.close();
      if (!stop.signal.aborted && loading === stop) broke();
    }
  }
  // With a mouse the caret goes to the field, so Enter sends what was said. After a finger the keyboard of a phone goes away.
  let by = "";
  for (const part of tool ? [go, list.element] : []) {
    part.addEventListener("pointerdown", ({ pointerType }) => { by = pointerType; });
    part.addEventListener("keydown", () => { by = ""; });
  }
  function toWords() {
    if (by === "mouse") field.focus({ preventScroll: true });
    else if (by) field.blur();
  }
  // One press and it listens, in the language from the last time, with the choice there for another one. One more, and it is off.
  async function toggle() {
    if (run) return run.stage === "ends" ? run.now() : run.stop();
    if (asking) return;
    if (list.shown()) return list.close();
    const language = known() ?? languages.find(({ id }) => id === tool.hears());
    if (by === "touch") toWords();
    tell();
    if (!language) return void offer(false).catch(broke);
    const audio = sound();
    asking = true;
    try {
      const { missing, load, dictation } = await parts();
      const here = !await missing(language);
      offer(here, language.id).catch(() => {});
      if (!here) return void audio.close();
      if (!known()) speakHere(language.id);
      listen(language, audio, load(language), dictation);
    } catch {
      audio.close();
      broke();
    } finally {
      asking = false;
    }
  }

  go.addEventListener("click", async () => {
    if (tool) return toggle();
    if (run) return run.stage === "ends" ? run.now() : run.stop();
    if (!panel.hidden) return fold();
    if (asking) return;
    const language = known();
    if (!language) return open(guess());
    const audio = sound();
    asking = true;
    try {
      const { missing, load, dictation } = await parts();
      if (await missing(language)) {
        audio.close();
        await open(language);
      } else listen(language, audio, load(language), dictation);
    } catch {
      audio.close();
      tell(t("The download stopped. What has come is kept. Press Dictate to go on."), "bad");
    } finally {
      asking = false;
    }
  });
  tongue.addEventListener("click", () => {
    if (run) run.now();
    open(known());
  });
  undo.addEventListener("click", () => {
    if (last && mine(last)) {
      field.value = last.before;
      changed();
    }
    last = null;
    tell();
    show();
    go.focus({ preventScroll: true });
  });
  for (const part of [row, field, ...(tool ? [go] : [])]) part.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || (!run && panel.hidden)) return;
    event.preventDefault();
    event.stopPropagation();
    if (run) run.back();
    else fold();
  });

  // Where the visitor has put the caret. A Tab through the field puts it nowhere.
  field.addEventListener("pointerup", () => { caret = true; });
  field.addEventListener("keyup", (event) => { if (event.key !== "Tab") caret = true; });
  field.addEventListener("input", () => {
    if (run && !mine(run)) run.leave();
    else if (last && !mine(last)) watch();
  });
  new MutationObserver(show).observe(field, { attributes: true, attributeFilter: ["disabled", "readonly"] });
  fields.add(show);
  after.after(row);
  tell();
  show();
  return { element: row, refresh: show };
}
