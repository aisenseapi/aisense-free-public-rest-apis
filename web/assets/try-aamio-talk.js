// One conversation in one box: what came, what went, and the field for the next line.
//
// The page keeps the box where the visitor is, so nothing that arrives has to be looked for. The same box serves the
// tab's inbox, first contact on a signed card and each request at a Live desk. What arrives comes from whoever holds
// the address, so all of it is set as text.

import { again, english, follow, mark, ours, region, t as translate, together } from "./try-aamio-words.js?v=20261228d";

const ADDRESS = /^[a-z2-7]{20}$/;
const MOST_LINES = 200;
const LONGEST_TEXT = 2000;

// ------------------------------------------------------------- who is who --

// Where an answer to a message can go. A sealed message is answered sealed, to the key that signed it. Any other is
// answered the way it came, at the address it names. A key counts only when the client checked its signature here.
export function partyOf(message) {
  const w = message?.json?.reply_to;
  if (typeof w !== "string" || !ADDRESS.test(w) || message.error || message.conflicting) return null;
  const key = message.verified === true && message.checked === true && message.from ? message.from : null;
  if (message.encrypted !== true) return { key, w, sealed: false };
  return key ? { key, w, sealed: true } : null;
}

// Two keys say who is who. An address does so only while one of the two has no key yet, as after a link with an address.
export function sameParty(a, b) {
  if (!a || !b) return false;
  if (a.key && b.key) return a.key === b.key;
  return Boolean(a.w) && a.w === b.w;
}

// The field keeps writing to whom the visitor chose. The first who can be answered is chosen when nobody is, and
// another writer never takes over. The one chosen can bring a new address, signed by the same key, but no message takes
// the key away or turns sealing off. An answer that names the post this tab put in a scope comes from who read it there.
export function nextPeer(peer, party, post = null) {
  if (!party || !peer) return peer || party;
  if (peer.card && !peer.key) return peer.postId && post === peer.postId ? party : peer;
  if (!sameParty(peer, party) || (peer.key && peer.key !== party.key)) return peer;
  return { ...party, sealed: Boolean(peer.sealed || party.sealed) };
}

// A draft belongs to one recipient. The short name on screen cannot tell two of them apart.
export function draftId(to) {
  if (!to) return "";
  return to.key ? "key:" + to.key : to.card ? "card:" + to.card.address : "to:" + to.w;
}

// The words of a post on the board. The titles this page and the aamio core write say nothing the words do not.
export const HEARD_TITLE = "Heard your card";
export const CONTACT_TITLE = "Contact request";
export function wordsOf(post) {
  const title = typeof post.title === "string" ? post.title.slice(0, 160) : "";
  return title && title !== HEARD_TITLE && title !== CONTACT_TITLE ? `${title}. ${post.text}` : post.text;
}

// ----------------------------------------------------------------- the box --

const element = (tag, className, props = {}) => Object.assign(document.createElement(tag), { className, ...props });
const clock = (at) => new Date(at * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
// A line from another day says which.
function moment(at) {
  const day = new Date(at * 1000);
  return (day.toDateString() === new Date().toDateString() ? "" : day.toLocaleDateString(region(), { day: "numeric", month: "short" }) + ", ") + clock(at);
}

// What can be seen of the page, measured as getBoundingClientRect() measures. With a phone's keyboard up, Safari counts from
// the top of what is seen, and other browsers from the top of the page behind the keyboard. There the page's own root lies as
// far from what is seen as the browser says. Safari says so a moment late when a script has moved the page.
export function seen() {
  const view = window.visualViewport;
  if (!view) return { left: 0, top: 0, width: innerWidth, height: innerHeight, bottom: innerHeight };
  const root = document.documentElement.getBoundingClientRect();
  const from = (page, start, offset) => (Math.abs(page + start - offset) < 1 ? offset : 0);
  const top = from(view.pageTop, root.top, view.offsetTop);
  return { left: from(view.pageLeft, root.left, view.offsetLeft), top, width: view.width, height: view.height, bottom: top + view.height };
}

// The box for messages is in the visitor's language. Those of the tools in Custom are in English, as the tools are.
export function makeTalk({ id, name, translated = false, placeholder, onSend, canSendEmpty = () => false, showWhy = () => {}, readable = seen, strayed = () => false, sized: sizes = false, exclusive, setText, setWaiting, describe }) {
  const t = translated ? translate : english;
  placeholder ??= t("Write a message");
  const box = element("section", "try-talk", { id, hidden: true });
  if (translated) ours(box);
  const head = element("div", "try-talk-head");
  const title = element("span", "try-inbox-label", { id: id + "-name", textContent: name });
  const whom = element("span", "try-talk-with", { id: id + "-with" });
  const until = element("span", "try-talk-until", { id: id + "-until" });
  const end = element("button", "try-talk-end", { id: id + "-end", type: "button", hidden: true });
  const frame = element("div", "try-talk-box");
  const log = element("div", "try-talk-log", { id: id + "-log", tabIndex: 0 });
  const empty = element("div", "try-talk-empty", { id: id + "-empty" });
  const away = element("div", "try-talk-away", { id: id + "-away" });
  const spinner = element("span", "try-spinner");
  const latest = element("button", "try-talk-latest", { id: id + "-latest", type: "button", hidden: true, textContent: t("New message ↓") });
  const grip = element("div", "try-talk-grip", { id: id + "-grip", tabIndex: 0, hidden: !sizes, title: t("Drag to change the height") });
  const form = element("form", "try-talk-write", { id: id + "-write", hidden: true, noValidate: true });
  const field = element("input", "", { id: id + "-text", type: "text", maxLength: 500, autocomplete: "off", dir: "auto", placeholder });
  const button = element("button", "button button-primary", { id: id + "-send", type: "submit", textContent: t("Send") });
  const hint = element("p", "try-hint", { id: id + "-hint", hidden: true });
  const out = element("p", "try-note", { id: id + "-out" });
  box.setAttribute("aria-labelledby", title.id);
  log.setAttribute("role", "log");
  log.setAttribute("aria-labelledby", title.id);
  away.setAttribute("role", "status");
  spinner.setAttribute("aria-hidden", "true");
  latest.setAttribute("aria-controls", log.id);
  for (const [name, value] of [["role", "separator"], ["aria-orientation", "horizontal"], ["aria-controls", log.id], ["aria-label", t("Height of the messages")]]) grip.setAttribute(name, value);
  field.setAttribute("aria-label", placeholder);
  field.setAttribute("enterkeyhint", "send");
  out.setAttribute("role", "status");
  button.dataset.exclusive = "";
  head.append(title, whom, until, end);
  frame.append(log, away, empty, spinner, latest);
  form.append(field, button);
  box.append(head, frame, grip, form, hint, out);
  box.dataset.state = "still";
  box.dataset.empty = "true";

  const say = (text, kind = "") => setText(out, text, kind);
  // Why nothing went out is said under the field.
  const refuse = (text) => {
    say(text, "is-bad");
    showWhy(form, out);
  };

  // The lines follow the newest, also when the box changes size with the screen. Someone who reads older lines keeps
  // their place, and a button says that there is more. A box that was closed opens at its end.
  let reading = false;
  let size = "";
  const sized = () => log.clientWidth + "x" + log.clientHeight;
  const aboveEnd = () => log.scrollHeight - log.clientHeight - log.scrollTop > 8;
  const settle = () => { if (!reading) log.scrollTop = log.scrollHeight; };
  function jump() {
    reading = false;
    latest.hidden = true;
    settle();
  }
  latest.addEventListener("click", () => {
    log.focus({ preventScroll: true });
    jump();
  });
  log.addEventListener("scroll", () => {
    // A box that has just changed size was moved by the browser, and not by someone who reads.
    if (!log.clientHeight || size !== sized()) return;
    reading = aboveEnd();
    if (!reading) latest.hidden = true;
  }, { passive: true });
  new ResizeObserver(() => {
    size = sized();
    tellHeight();
    if (log.clientHeight) settle();
    else jump();
  }).observe(log);

  // The visitor can make the box higher or lower: with the bar under it, by hand or with the arrow keys. The field stays on the
  // screen, and the newest line stays over it. Two presses on the bar give the height back to the page.
  const LOWEST = 96;
  const room = (bottom) => {
    const under = (form.hidden ? grip : form).getBoundingClientRect().bottom - frame.getBoundingClientRect().bottom;
    return Math.round(Math.max(LOWEST, bottom - readable().top - under - 24));
  };
  const highest = () => room(readable().bottom);
  // A turned phone and a smaller window have less room than when the height was chosen.
  const limit = () => box.style.setProperty("--highest", room(innerHeight) + "px");
  if (sizes) addEventListener("resize", limit);
  function tellHeight() {
    if (!sizes || !log.clientHeight) return;
    for (const [name, value] of [["valuemin", LOWEST], ["valuemax", highest()], ["valuenow", log.offsetHeight]]) grip.setAttribute("aria-" + name, Math.round(value));
  }
  function setHeight(height) {
    box.classList.toggle("is-sized", height !== null);
    limit();
    if (height !== null) box.style.setProperty("--lines", Math.round(Math.min(height, highest())) + "px");
    const by = (form.hidden ? grip : form).getBoundingClientRect().bottom + 12 - readable().bottom;
    if (by > 1) window.scrollTo({ top: scrollY + by, behavior: "instant" });
    tellHeight();
  }
  let held = null;
  grip.addEventListener("pointerdown", (event) => {
    if (event.button || !event.isPrimary) return;
    // The field keeps the focus, so the keyboard of a phone stays where it is.
    event.preventDefault();
    grip.setPointerCapture(event.pointerId);
    held = { from: event.clientY, height: log.offsetHeight };
  });
  grip.addEventListener("pointermove", ({ clientY }) => {
    if (held && Math.abs(clientY - held.from) > (held.moves ? -1 : 3)) {
      held.moves = true;
      setHeight(held.height + clientY - held.from);
    }
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) grip.addEventListener(type, () => { held = null; });
  grip.addEventListener("dblclick", () => setHeight(null));
  grip.addEventListener("keydown", (event) => {
    const height = { ArrowDown: log.offsetHeight + 32, ArrowUp: log.offsetHeight - 32, Home: LOWEST, End: highest() }[event.key];
    if (!height) return;
    event.preventDefault();
    setHeight(height);
  });

  // The lines above the field push it down. While someone writes, the page follows, so the field stays above the
  // bottom edge or the keyboard of a phone. It goes to a place, and not by a distance: of two distances that are asked
  // for right after each other, Safari 18 keeps only the last. The field stands above the bar of an iPhone's keyboard as
  // well, as far as the newest line has room. That is measured when the line has its buttons, and before it is shown.
  // Someone who has moved the page away from the field reads something else, and keeps their place.
  function holdField(complete = false) {
    if (document.activeElement !== field || strayed()) return;
    const { top, bottom, bar = 0 } = readable();
    let by = form.getBoundingClientRect().bottom + 12 - bottom;
    if (complete) {
      const newest = [...log.children].filter((line) => !line.hidden).at(-1);
      by += Math.max(0, Math.min(bar, newest ? newest.getBoundingClientRect().top - by - top - 8 : bar));
    } else if (bar) queueMicrotask(() => holdField(true));
    if (by > 1) window.scrollTo({ top: scrollY + by, behavior: "instant" });
  }

  function append(line, mine = false) {
    if (log.clientHeight && !line.hidden) reading = !mine && aboveEnd();
    if (log.childElementCount >= MOST_LINES) {
      // The oldest line goes without moving the ones someone reads, also in a browser without scroll anchoring.
      const kept = log.querySelector(":scope > :not(:first-child):not([hidden])") || log.children[1];
      const top = kept.getBoundingClientRect().top;
      log.firstElementChild.remove();
      if (reading) log.scrollTop += kept.getBoundingClientRect().top - top;
    }
    log.append(line);
    if (line.hidden) return line;
    box.dataset.empty = "false";
    latest.hidden = !reading;
    settle();
    holdField();
    return line;
  }

  // whole is a line that comes back as it was shown, so its words are not cut again.
  function add({ mine = false, who = "", text, how = "", at = Date.now() / 1000, answer = null, hidden = false, whole = false }) {
    const line = element("div", mine ? "is-mine" : "is-theirs", { hidden });
    const value = String(text ?? "");
    // Words from someone run the way their own letters do.
    const words = element("div", "try-talk-words", { dir: "auto",
      textContent: value.length > LONGEST_TEXT && !whole ? `${value.slice(0, LONGEST_TEXT)} ... ${t("(Characters not shown: {n})", { n: value.length - LONGEST_TEXT })}` : value,
    });
    line.said = { mine, who, text: words.textContent, how, at };
    const meta = element("span", "try-talk-how", { textContent: moment(at) });
    line.by = element("span", "try-talk-by", { textContent: mine ? t("You") : who });
    meta.append(" · ", line.by);
    if (how) {
      const detail = element("span", "try-talk-detail");
      detail.append(" · ", how);
      meta.append(detail);
    }
    line.append(meta, words);
    if (answer) {
      // The list of people shows it where it is needed. Shown here first, it made the line taller for a moment, and
      // Chrome moved the whole page by as much.
      const reply = element("button", "try-small-button", { type: "button", textContent: t("Answer"), hidden: true });
      reply.addEventListener("click", answer);
      line.append(reply);
      line.answer = reply;
    }
    return append(line, mine);
  }

  // One draft per recipient, in this box only and gone with it, so words for one never go to another.
  const drafts = new Map();
  const fresh = (id = "") => ({ id, revision: 0 });
  let recipient = fresh();
  // Editing and then typing the same words again starts a new draft. Switching away and back does not.
  field.addEventListener("input", () => { recipient.revision++; });
  function addressTo(id, same) {
    if (id === recipient.id) return;
    // The same recipient under a fuller name, as when an address turns out to have a key, keeps what is being written.
    if (same) {
      recipient.id = id;
      return;
    }
    if (recipient.id && field.value) drafts.set(recipient.id, { recipient, text: field.value });
    const saved = drafts.get(id);
    recipient = saved?.recipient || fresh(id);
    field.value = saved?.text || "";
    drafts.delete(id);
  }

  const submit = exclusive(async () => {
    const to = recipient;
    const revision = to.revision;
    const typed = field.value;
    if (!typed.trim() && !canSendEmpty()) {
      field.focus();
      refuse(t("Write a message first."));
      return;
    }
    await onSend(typed.trim());
    // The line is sent. What has been written since, or to someone else, stays.
    if (to.revision !== revision) return;
    if (recipient !== to) {
      const saved = drafts.get(to.id);
      if (saved?.recipient === to && saved.text === typed) drafts.delete(to.id);
    } else if (field.value === typed) field.value = "";
  }, (error) => refuse(translated ? together(t("Stopped."), describe(error)) : "Stopped. " + describe(error)));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submit();
  });
  // A press on Send leaves the field in focus, so the keyboard of a phone stays up between lines.
  button.addEventListener("mousedown", (event) => {
    if (document.activeElement === field) event.preventDefault();
  });

  // The day stands in its own language as well, and what is kept with a line is what the line says now.
  if (translated) follow(() => {
    for (const line of log.children) {
      const { said } = line;
      if (said.at) line.firstChild.firstChild.data = moment(said.at);
      // Words of the page's own, as the size of a file.
      if (line.words) said.text = line.querySelector(".try-talk-words").textContent = line.words();
      if (said.how) said.how = again(said.how);
      if (said.note) said.note = again(said.note);
    }
  });

  const tail = () => [...log.children].reverse().find((line) => !line.hidden) || frame;

  return {
    element: box, field, form, out, latest, settle, jump, holdField, say, add,
    wait: (source, values) => setWaiting(out, t(source, values)),
    note: (text) => append(element("div", "is-note", { textContent: text, said: { note: text } })),
    lines: () => [...log.children],
    // Where the newest words are, for telling whether they can be seen.
    tail,
    // What has to be seen of the box, where there is no room for all of it: the newest words, and the field.
    ends: () => [tail(), form].filter((part) => !part.hidden),
    // What is written to each recipient and not sent. fill() puts it back, for whoever the field writes to next.
    drafts: () => [...drafts].map(([to, { text }]) => [to, text]).concat(recipient.id && field.value ? [[recipient.id, field.value]] : []),
    fill(list) {
      for (const [to, text] of list) drafts.set(to, { recipient: fresh(to), text });
    },
    clear() {
      log.replaceChildren();
      jump();
      drafts.clear();
      recipient = fresh();
      box.dataset.empty = "true";
      field.value = "";
      say("");
    },
    // Listening shows the spinner: in the middle with these words while nothing has come, in the corner after.
    listening(words, ends = null) {
      box.dataset.state = "listening";
      empty.textContent = words;
      until.textContent = ends ? t(id === "talk" ? mark("Inbox until {time}") : mark("until {time}"), { time: clock(ends) }) : "";
    },
    still(words = "") {
      box.dataset.state = "still";
      empty.textContent = words;
      until.textContent = away.textContent = "";
    },
    // A break in the network that lasts. The spinner goes on, the words stand beside it, and nothing else moves.
    lost(gone) {
      away.textContent = gone ? t("No connection to aamio right now. Trying again...") : "";
    },
    // Who the field writes to, or nobody yet. A draft is put in only where the visitor has written nothing.
    write(on, { whom: to = "", recipientId = to, same = false, draft = "", send = t("Send"), help = "" } = {}) {
      addressTo(recipientId, same);
      whom.textContent = to;
      form.hidden = !on;
      button.textContent = send;
      hint.textContent = help;
      hint.hidden = !on || !help;
      if (draft && !field.value) {
        field.value = draft;
        recipient.revision++;
      }
    },
    // The way out, in a word, with the whole of it for a screen reader.
    ending(label, run, whole = label) {
      end.textContent = label;
      end.setAttribute("aria-label", whole);
      end.hidden = !label;
      end.onclick = run || null;
    },
  };
}
