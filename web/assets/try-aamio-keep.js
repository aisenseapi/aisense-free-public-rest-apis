// Keeps what a visitor has on this page on their own device, when they ask for it: the key, the contacts, the messages and
// the drafts. Nothing is stored for anyone else.
//
// The lock is the one the aamio extension has. PBKDF2-SHA-256 with 600,000 rounds makes an AES-256-GCM key from the code,
// and IndexedDB holds what that key has sealed. In the open beside it stand the salt, when it was last in use, how many
// codes have been tried and which tab has it open. Six wrong codes delete it all, and so does the first visit after seven
// days without one.
//
// Six digits stop someone who borrows the device. Someone who copies the browser's files can try every code somewhere else,
// in hours. The page says so, and Custom takes a long password against it.

import { failure, mark, t, together } from "./try-aamio-words.js?v=20261228c";

const NAME = "try-aamio";
const MARK = "try-aamio-kept"; // which kind of secret opens it. The page reads this before its scripts have loaded.
const ROUNDS = 600_000;
const MOST_TRIES = 6;
const UNUSED_MS = 7 * 24 * 3600_000;
const AWAY_MS = 5 * 60_000;
const SAVE_MS = 150;
const LONG = 10;

const GUESSED = mark("Six wrong tries. Your saved key, contacts, messages and drafts have been deleted from this browser, and you start with a new key.");
const UNUSED = mark("What you kept on this device was deleted after seven days without a visit. You start with a new key.");
const GONE = mark("What you kept on this device is no longer in this browser. You start with a new key.");
const UNREADABLE = mark("This browser could not reach what is kept here. Reload the page to try again.");

const $ = (id) => document.getElementById(id);
const utf8 = (text) => new TextEncoder().encode(text);
const random = (size) => crypto.getRandomValues(new Uint8Array(size));
const hasKeys = () => !matchMedia("(max-width: 760px)").matches;
// One tab has it open at a time: the one where the code was typed last.
const me = random(8).join("-");
let key = null;
let kind = "code";

// ---------------------------------------------------------------- the store --

// One transaction on the one record. work gets what is there and answers what is to be there, or null for nothing.
async function record(work = (found) => found, durability = "strict") {
  const base = await new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("kept");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const change = base.transaction("kept", "readwrite", { durability });
      const store = change.objectStore("kept");
      const read = store.get("profile");
      let next;
      read.onsuccess = () => {
        next = work(read.result);
        if (next === null) store.delete("profile");
        else if (next !== read.result) store.put(next, "profile");
      };
      change.oncomplete = () => resolve(next);
      change.onabort = () => reject(change.error);
    });
  } finally {
    base.close();
  }
}

async function lockOf(secret, salt) {
  const raw = await crypto.subtle.importKey("raw", utf8(secret), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, hash: "SHA-256", iterations: ROUNDS }, raw,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

const sealing = (iv) => ({ name: "AES-GCM", iv, additionalData: utf8(NAME) });

async function seal(lock, state) {
  const iv = random(12);
  return { iv, body: await crypto.subtle.encrypt(sealing(iv), lock, utf8(JSON.stringify(state))) };
}

async function unseal(lock, { iv, body }) {
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(sealing(iv), lock, body)));
}

// The other tabs look for themselves whether they still have it open.
function tellOthers() {
  if (!window.BroadcastChannel) return;
  const channel = new BroadcastChannel(MARK);
  channel.postMessage("");
  channel.close();
}

async function wipe() {
  key = null;
  await record(() => null);
  localStorage.removeItem(MARK);
  await new Promise((done) => {
    const gone = indexedDB.deleteDatabase(NAME);
    gone.onsuccess = gone.onerror = gone.onblocked = done;
  });
  tellOthers();
}

async function attempt(secret) {
  // A try counts before it is made, so closing the page in the middle of one gives nothing back.
  const found = await record((kept) => kept && { ...kept, tries: kept.tries + 1 });
  if (!found) return { gone: true };
  // Tabs that try at the same moment get no more than six between them.
  if (found.tries > MOST_TRIES) return { tries: found.tries };
  const lock = await lockOf(secret, found.salt);
  try {
    await unseal(lock, found);
  } catch {
    if (found.tries >= MOST_TRIES) await wipe();
    return { tries: found.tries };
  }
  // From here on this tab has it, with whatever another tab kept in the meantime.
  const newest = await record((kept) => kept && { ...kept, tries: 0, seen: Date.now(), owner: me });
  if (!newest) return { gone: true };
  key = lock;
  kind = newest.kind;
  tellOthers();
  return { state: await unseal(lock, newest) };
}

// --------------------------------------------------------------- the secret --

// The codes anyone would try first: the same one, two or three digits over again, and a row up or down.
export const easy = (code) => /^(\d{1,3})\1+$/.test(code) || "01234567890".includes(code) || "09876543210".includes(code);

// A Hindi or an Arabic keyboard can write digits of its own. In every script the ten of them stand in a row, from its zero.
const DIGIT = /\p{Nd}/u;
function plainDigit(digit) {
  let n = 0;
  while (DIGIT.test(String.fromCodePoint(digit.codePointAt(0) - n - 1))) n += 1;
  return n % 10;
}

// Six digits that are sent at the sixth, or a password and its button. The form has both, and shows one.
function secretField(form, send) {
  const code = form.querySelector(".try-code input");
  const places = [...form.querySelectorAll(".try-code i")];
  const password = form.querySelector(".try-password input");
  let busy = false;

  function draw() {
    // A Japanese keyboard can write digits of full width.
    const digits = code.value.normalize("NFKC").replace(/\p{Nd}/gu, plainDigit).replace(/\D/g, "").slice(0, places.length);
    if (code.value !== digits) code.value = digits;
    places.forEach((place, i) => { place.className = i < digits.length ? "is-set" : i === digits.length ? "is-next" : ""; });
    return digits;
  }

  // The field stays open for typing meanwhile. One that was closed for it would take the keyboard of an iPhone away.
  async function submit(secret) {
    if (busy) return;
    busy = true;
    try {
      await send(secret);
    } finally {
      busy = false;
    }
  }

  function typed(event) {
    if (event?.isComposing) return;
    const digits = draw();
    if (digits.length === places.length) submit(digits);
  }
  code.addEventListener("input", typed);
  code.addEventListener("compositionend", () => typed());
  // The digits cannot be seen, so the next one always goes behind them, wherever the field was pressed.
  for (const what of ["focus", "click", "keyup"]) code.addEventListener(what, () => code.setSelectionRange(code.value.length, code.value.length));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (form.dataset.kind === "password") submit(password.value);
  });
  draw();
  return {
    typed,
    busy: () => busy,
    clear() {
      code.value = password.value = "";
      draw();
    },
    focus: () => (form.dataset.kind === "password" ? password : code).focus({ preventScroll: true }),
  };
}

// ----------------------------------------------------------------- the lock --

// The first thing on the page, before it has a key: what was kept is opened, left alone or deleted. The answer has the state
// that was kept, or aside when it stays locked.
export async function unlock({ setText, setWaiting }) {
  try {
    if (!localStorage.getItem(MARK)) return {};
  } catch {
    return {};
  }
  const form = $("lock-form");
  const out = $("lock-out");
  const sure = $("lock-confirm");
  const warn = (tries, wrong = "") => {
    const n = MOST_TRIES - tries;
    setText(out, together(wrong, n === 1 ? t("One try left. If it is wrong, your key, contacts, messages and drafts are deleted from this browser.")
      : t("{n} tries left. If they are all wrong, your key, contacts, messages and drafts are deleted from this browser.", { n })), "is-bad");
  };
  const ready = (result) => {
    form.reset();
    $("try-lock").hidden = true;
    $("try-switch").hidden = false;
    $("keep-said").textContent = result.said ? t(result.said) : "";
    return result;
  };
  $("try-status").hidden = true;
  $("lock-next").hidden = !/^#cz01=/i.test(location.hash);
  // The browser may have gone back to where the page was left. On a small screen the lock comes up to the top.
  if (!form.contains(document.activeElement)) {
    const place = $("try-lock");
    scrollTo({ top: 0, behavior: "instant" });
    if (place.getBoundingClientRect().bottom > innerHeight) place.scrollIntoView({ block: "start", behavior: "instant" });
  }
  try {
    const found = await record();
    const guessed = found?.tries >= MOST_TRIES;
    if (!found || guessed || Date.now() - found.seen > UNUSED_MS) {
      await wipe();
      return ready({ said: guessed ? GUESSED : found ? UNUSED : GONE });
    }
    if (found.tries) warn(found.tries);
  } catch {
    setText(out, t(UNREADABLE), "is-bad");
  }
  return new Promise((resolve) => {
    const field = secretField(form, async (secret) => {
      if (!secret) return;
      sure.hidden = true;
      setWaiting(out, t("Opening..."));
      try {
        const { state, tries, gone } = await attempt(secret);
        if (state) return resolve(ready({ state }));
        if (gone) return resolve(ready({ said: GONE }));
        if (tries >= MOST_TRIES) return resolve(ready({ said: GUESSED }));
        warn(tries, t(form.dataset.kind === "password" ? mark("Wrong password.") : mark("Wrong code.")));
      } catch {
        setText(out, t(UNREADABLE), "is-bad");
      }
      field.clear();
      field.focus();
    });
    $("lock-aside").onclick = () => { if (!field.busy()) resolve(ready({ aside: true })); };
    $("lock-reset").onclick = () => {
      if (field.busy()) return;
      sure.hidden = false;
      $("lock-confirm-no").focus();
    };
    $("lock-confirm-no").onclick = () => {
      sure.hidden = true;
      field.focus();
    };
    $("lock-confirm-yes").onclick = async () => {
      try {
        await wipe();
        resolve(ready({}));
      } catch {
        setText(out, t(UNREADABLE), "is-bad");
      }
    };
    // On a phone the keyboard comes with a tap, and on a computer the field is ready at once.
    if (hasKeys()) field.focus();
    // What was typed before the scripts had loaded.
    field.typed();
  });
}

// --------------------------------------------------------------- the keeping --

// snapshot() is everything that is kept. worth() says whether there is anyone to keep, idle() that nothing is going on that
// a lock would end, and close() gives up the inbox when everything is deleted.
export function mountKeep({ talk, aside = false, snapshot, worth, custom, idle, close, exclusive, bring, setText, setWaiting }) {
  const box = $("keep");
  // The box of the messages is not on the page before a view has taken it.
  const part = (name) => box.querySelector("#keep-" + name);
  const line = part("line");
  const form = part("form");
  const out = part("out");
  const title = part("title");
  const long = part("long");
  const sure = part("confirm");
  const can = !aside && Boolean(window.indexedDB && window.crypto?.subtle);
  let first = "";
  let timer = null;
  let saved = Promise.resolve();
  let waiting = false;
  let fresh = false; // something is here that has not been handed to the store
  let writing = false;
  let failed = false;
  let leaving = false;
  let away = 0;
  talk.element.append(box);
  box.hidden = false;

  function refresh() {
    const words = !key ? together(t("Closing or reloading this tab clears your messages and drafts."), aside && t("Reload to open what is kept on this device."))
      : t(failed ? mark("The latest changes could not be saved on this device. Closing this tab clears them.")
        : kind === "password" ? mark("Saved in this browser. Next time, your password unlocks it.") : mark("Saved in this browser. Next time, your code unlocks it."));
    if (line.textContent !== words) setText(line, words, key && failed ? "is-bad" : "");
    part("open").hidden = Boolean(key) || !can || !worth() || !form.hidden;
    part("lock").hidden = part("reset").hidden = !key;
    if (!key) sure.hidden = true;
  }

  // ------------------------------------------------------------ saving --

  // Every change is kept a moment later. In a tab nobody looks at it is kept at once as well, since timers are slow there
  // and the browser may take the page away.
  function changed() {
    if (!key || leaving) return;
    fresh = true;
    timer ??= setTimeout(() => {
      timer = null;
      save();
    }, SAVE_MS);
    // Once the message or the press that led here has been dealt with to the end.
    if (document.hidden) queueMicrotask(save);
  }

  // One at a time, and never more than one waiting. What changes meanwhile goes with the one that waits.
  function save() {
    if (key && !leaving && !waiting) {
      waiting = true;
      saved = saved.then(write);
    }
    return saved;
  }

  async function write() {
    waiting = false;
    if (!key || leaving) return;
    const before = failed;
    writing = true;
    try {
      const state = snapshot();
      fresh = false;
      const sealed = await seal(key, state);
      const found = await record((kept) => (kept?.owner === me ? { ...kept, ...sealed, seen: Date.now() } : kept), "relaxed");
      failed = false;
      if (found?.owner !== me) lost(found);
    } catch {
      failed = true;
    }
    writing = false;
    if (before !== failed) refresh();
  }

  // Another tab has it open now, so this one locks. Or it was deleted there, and then this tab is as any other.
  function lost(found) {
    if (!key || leaving) return;
    key = null;
    if (found) leave();
    else refresh();
  }

  // Loading the page anew is the lock: nothing of what was open is left in it. A browser may put back what stood in a
  // field, so the fields are emptied first.
  function leave() {
    leaving = true;
    for (const field of document.querySelectorAll(".try-aamio :is(input, textarea)")) field.value = field.defaultValue;
    location.reload();
  }

  async function look() {
    if (!key || leaving) return;
    const found = await record((kept) => (kept?.owner === me ? { ...kept, seen: Date.now() } : kept)).catch(() => ({ owner: me }));
    if (found?.owner !== me) lost(found);
  }

  // What is open leaves the screen at once. It comes back only when the newest of it could not be saved.
  async function lock() {
    const page = document.documentElement.style;
    page.visibility = "hidden";
    await save();
    if (failed) page.visibility = "";
    else leave();
  }

  // Someone else may have the device by now. An open inbox still takes messages, so the lock waits until it has closed.
  const left = () => Boolean(key && away && Date.now() - away > AWAY_MS && idle());
  setInterval(() => { if (left()) lock(); }, 20_000);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      away = Date.now();
      save();
      return;
    }
    if (left()) lock();
    else look();
    away = 0;
  });
  window.addEventListener("pagehide", save);
  window.addEventListener("pageshow", look);

  function watch() {
    if (window.BroadcastChannel) new BroadcastChannel(MARK).onmessage = look;
  }

  // The clock beside a question changes every second, and that is nothing to keep.
  const log = talk.element.querySelector(".try-talk-log");
  new MutationObserver((changes) => {
    if (changes.some(({ target }) => !(target.closest ? target : target.parentElement)?.closest(".try-left"))) changed();
  }).observe(log, { childList: true, characterData: true, subtree: true });
  talk.field.addEventListener("input", changed);

  // ---------------------------------------------------------- choosing --

  const isLong = () => form.dataset.kind === "password";
  function step(again = "") {
    first = again;
    title.textContent = t(isLong() ? again ? mark("Type the password once more") : mark("Choose a password")
      : again ? mark("Type the six digits once more") : mark("Choose six digits"));
    form.querySelector(".try-password button").textContent = t(again ? mark("Keep") : mark("Next"));
    field.clear();
  }

  function end() {
    form.hidden = true;
    first = "";
    field.clear();
    setText(out, "");
    refresh();
  }

  const field = secretField(form, async (secret) => {
    if (!first) {
      if (isLong() ? secret.length < LONG : easy(secret)) {
        setText(out, isLong() ? t("Use at least {n} characters.", { n: LONG }) : t("That code is easy to guess. Choose another."), "is-bad");
        if (!isLong()) field.clear();
        return;
      }
      setText(out, "");
      step(secret);
      return;
    }
    if (secret !== first) {
      step();
      setText(out, t("You typed something different the second time. Choose again."), "is-bad");
      return;
    }
    setWaiting(out, t("Locking it on this device..."));
    try {
      await begin(secret);
      end();
      // Back to the messages, with what it says about them now.
      bring(talk.element);
      if (hasKeys()) talk.field.focus({ preventScroll: true });
    } catch (error) {
      step();
      setText(out, error?.words?.() ?? t("This browser does not let the page keep anything on the device."), "is-bad");
    }
  });

  async function begin(secret) {
    const salt = random(16);
    const lock = await lockOf(secret, salt);
    const sealed = await seal(lock, snapshot());
    const found = await record((kept) => kept ?? { version: 1, kind: form.dataset.kind, salt, ...sealed, tries: 0, seen: Date.now(), owner: me });
    // The mark is what brings the lock up, so it is set for what another tab kept as well.
    try {
      localStorage.setItem(MARK, found.kind);
    } catch (error) {
      await record((kept) => (kept?.owner === me ? null : kept));
      throw error;
    }
    if (found.owner !== me) throw failure("Another tab has already saved contacts and messages in this browser. Reload this page to unlock them.");
    // A page that is loaded anew begins at its lock, and not where it was left.
    history.scrollRestoration = "manual";
    key = lock;
    kind = found.kind;
    failed = false;
    watch();
    save();
  }

  part("open").addEventListener("click", () => {
    form.dataset.kind = "code";
    long.checked = false;
    part("choice").hidden = !custom();
    part("custom").hidden = custom();
    form.hidden = false;
    step();
    refresh();
    bring(form);
    if (hasKeys()) field.focus();
  });
  long.addEventListener("change", () => {
    form.dataset.kind = long.checked ? "password" : "code";
    setText(out, "");
    step();
    field.focus();
  });
  part("cancel").addEventListener("click", () => {
    end();
    bring(talk.element);
    part("open").focus({ preventScroll: true });
  });
  part("lock").addEventListener("click", exclusive(lock, refresh));
  part("reset").addEventListener("click", () => {
    sure.hidden = false;
    bring(sure);
    part("confirm-no").focus({ preventScroll: true });
  });
  part("confirm-no").addEventListener("click", () => {
    sure.hidden = true;
    part("reset").focus({ preventScroll: true });
  });
  part("confirm-yes").addEventListener("click", exclusive(async () => {
    await close();
    await wipe();
    history.replaceState(null, "", location.pathname);
    leave();
  }, () => setText(part("confirm-text"), t("It could not be deleted here. Clear this site's data in the browser's settings."), "is-bad")));

  if (key) watch();
  refresh();
  return {
    changed, refresh,
    on: () => Boolean(key),
    // The page is on its way to the lock, and whether the tab can close without losing the newest of what is kept.
    leaving: () => leaving,
    safe: () => Boolean(key && !failed && !fresh && !writing),
  };
}
