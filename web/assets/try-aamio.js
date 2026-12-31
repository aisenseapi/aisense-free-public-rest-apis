// The live test at https://aisense.no/try-aamio.
//
// A visit without a view in the link starts with two buttons: show your
// contact card, or scan one. The six views stay mounted in the same document
// in Custom. Links, including old QR codes, only select a view and
// prepare fields. They never send or open an inbox.
// Each visitor keeps their private keys in this tab, and on the device only
// when they ask for it (try-aamio-keep.js). Use textContent for all fields
// that can come from a partner, a model or a service.
//
// The proof of work runs on the page itself rather than in a Web Worker.
// aamio asks its solver for a nonce and expects the answer at once, so a
// solver that answers later cannot take part in send(). While a test runs,
// the buttons and the tabs are locked, and the page is painted first so the
// visitor sees that it is working.

import {
  Aamio,
  AamioError,
  GateStop,
  Keys,
  newId,
  deriveAddress,
  receiptRoot,
  setWorkSolver,
  solveWork,
  sha256hex,
  threadSigningInput,
  expectedSeconds,
  hashPrefix,
  hex,
  verify,
  scopeAddress,
} from "aamio";
import * as aamioFiles from "./try-aamio-files.js?v=20261225a";
import { makeCard, readCard, usableCard, usableKey, decodedBytes, decodedText, makeDevicePacket, readDevicePacket, meterValue, toneState, randomScopeKey, wavFromChunks, checkCard, proofBand, pokeFields,
  firstAnswer, PROOF_PREFIX, CARD_SLACK_SECONDS, CONTACT_TEXT, CONTACT_SECONDS, CONTACT_FRAGMENT, contactFragment, readContactFragment } from "./try-aamio-earshot.js?v=20261225a";
import { makeTalk, seen, partyOf, sameParty, nextPeer, draftId, wordsOf, HEARD_TITLE } from "./try-aamio-talk.js?v=20261231e";
import { makePeople } from "./try-aamio-people.js?v=20261231e";
import { makeAttachments } from "./try-aamio-attachments.js?v=20261231e";
import { mountEmoji } from "./try-aamio-emoji.js?v=20261231e";
import { makeDecisions } from "./try-aamio-decision-ui.js?v=20261228d";
import { questionOf, mountQuestion } from "./try-aamio-question.js?v=20261228d";
import { fishOf, greeting, makeBablefish } from "./try-aamio-bablefish.js?v=20261231f";
import { badgeOf, makeTongues } from "./speech-tongues.js?v=20261231e";
import { openCamera } from "./try-aamio-camera.js?v=20261223b";
import { initDesk, keepListening, reads, draw as drawCode } from "./try-aamio-desk.js?v=20261231e";
import { deskLink } from "./try-aamio-desk-link.js?v=20261231e";
import { initDeskGuest, HELP_REQUEST } from "./try-aamio-desk-guest.js?v=20261231e";
import { mountPoke, parsePartner } from "./try-aamio-poke.js?v=20261231e";
import { unlock, mountKeep } from "./try-aamio-keep.js?v=20261228d";
import { dictate, hush } from "./speech-ui.js?v=20261231e";
import { again as sayAgain, beside, english, failure, follow, mark, region, said as remember, spoken, t, timeLeft, together } from "./try-aamio-words.js?v=20261228d";

window.__tryAamioLoaded = true;

const BASE = "https://aamio.at";
const PAGE = "https://aisense.no/try-aamio";
const TABS = ["another-device", "earshot", "files", "ask-a-model", "live-desk", "inside"];
const LAB = ["proof-of-work", "round-trip", "receipts"];
const ADDRESS = /^[a-z2-7]{20}$/;
// Consume even a malformed desk link. Never copy it into saved messages or replay it on reload.
function takeDeskFragment() {
  if (!/^#desk1/i.test(location.hash)) return "";
  const fragment = location.hash;
  history.replaceState(history.state, "", "#start");
  return fragment;
}
let arrivalDesk = takeDeskFragment();
// What someone asked this page to keep on their device waits behind its lock. Nothing here starts, and there is no key, before
// it has been opened, left alone or deleted.
const kept = await unlock({ setText, setWaiting });
// One key for the whole tab, as aamio has one key per agent: every inbox, the card, the answers, first contact and
// the file test sign with it, and it ends when the tab closes, unless the visitor keeps it. The round trip and Ask a model
// make their own keys.
const tabKeys = kept.state ? Keys.fromSeedHex(kept.state.seed) : Keys.generate();

const inboxClosed = () => failure("Their inbox is closed, so nothing was sent. Ask for a new contact card, or wait for their next message.", null,
  { status: 410 });

// aamio.at keeps nothing of an inbox that was closed, or that ran out some minutes ago. A message to its address opens a
// new inbox there, which nobody reads, and is answered like any other. So this tab looks for the inbox before each message,
// and a message to one it found goes into an open inbox or nowhere, since it can close while the message is on its way.
// An agent can also wait at an address for the first message to open its inbox. So a message is held back only when they are
// known to have opened the inbox themselves.
class TabClient extends Aamio {
  theirs = new Set();
  ours = new Set();

  async look(w) {
    try {
      await this.request("GET", `/${w}/gate`);
      if (!this.ours.has(w)) this.theirs.add(w);
      return true;
    } catch (error) {
      if (error.status === 404 && !this.theirs.has(w)) return false;
      if (error.status !== 404 && error.status !== 410) throw error;
      throw inboxClosed();
    }
  }

  // Someone has written, and says where to answer. A page like this one, a question with an end and an answer to a post
  // come with an inbox that has been opened, however late they are read. Others are looked for while they may be there.
  heardFrom(w, { chat_id, reply_to_expires_at, post }) {
    if (chat_id || reply_to_expires_at || post) this.theirs.add(w);
    else if (!this.theirs.has(w)) this.look(w).catch(() => {});
  }

  async send(w, body, options) {
    // The board takes a post only with an open inbox behind it.
    if (body?.post) this.theirs.add(w);
    const found = await this.look(w);
    try {
      const sent = await super.send(w, body, found ? { ...options, expect: "open" } : options);
      if (!found) this.ours.add(w);
      return { ...sent, found };
    } catch (error) {
      throw error.status === 410 || error.status === 412 ? inboxClosed() : error;
    }
  }
}
const tabClient = new TabClient({ keys: tabKeys });
// The work runs on this page, and a tab that stands still for minutes looks
// broken, whatever the inbox allows.
const PAGE_WORK_SECONDS = 60;
tabClient.workBudget = PAGE_WORK_SECONDS;

const $ = (id) => document.getElementById(id);
const short = (text) => String(text).slice(0, 8) + "...";
const fmt = (ms) => (ms < 10 ? ms.toFixed(1) : Math.round(ms).toLocaleString("en")) + " ms";

function clip(text, limit = 480, say = english) {
  const value = String(text ?? "");
  return value.length > limit ? `${value.slice(0, limit)} ... ${say(mark("(Characters not shown: {n})"), { n: value.length - limit })}` : value;
}

function setText(element, text, kind = "") {
  element.textContent = text;
  element.classList.remove("is-ok", "is-bad");
  if (kind) element.classList.add(kind);
}

// ----------------------------------------------------------------- arrivals --
//
// Much here arrives on its own, and nobody should have to look for it. What comes into the view that is open is brought
// into sight. In another view, or while the visitor writes elsewhere or has scrolled away, a notice at the bottom of
// the screen says it in words and leads there: one per kind, with the newest words. It goes when clicked, when closed,
// or once its place is in sight.

const notices = new Map();
const pageTitle = mark("Try aamio in your browser - AI SENSE");
const header = document.querySelector(".site-header");
const calm = matchMedia("(prefers-reduced-motion: reduce)");
let unseen = 0;

// The part of the screen that can be read: below what stays at the top, above the bottom edge or a phone's keyboard. An
// iPhone has a bar above the keys. Once the page has been scrolled, Safari 27 leaves it out and says that more can be seen.
function readable() {
  const view = seen();
  const views = $("device-switch").getBoundingClientRect();
  const stays = (header ? header.getBoundingClientRect().bottom : 0) + (getComputedStyle($("device-switch")).position === "sticky" ? views.height : 0);
  const bar = innerHeight - view.height > 150 && CSS.supports("-webkit-touch-callout", "none") ? 52 : 0;
  return { top: Math.max(view.top, stays), bottom: Math.min(innerHeight, view.bottom), bar };
}

// A phone's keyboard lies over the bottom of the page, and the field someone writes in stands right above it. So the
// notices stand at the top of what can be seen then. They are placed on the page behind the keyboard.
const notes = $("try-notices");
const keyboard = () => Boolean(window.visualViewport) && innerHeight - visualViewport.height * visualViewport.scale > 150;
function placeNotices() {
  const view = window.visualViewport;
  const high = keyboard();
  notes.classList.toggle("is-high", high);
  notes.style.top = high ? `${Math.round(readable().top + view.offsetTop - seen().top + 8)}px` : "";
}
for (const what of ["resize", "scroll"]) window.visualViewport?.addEventListener(what, () => {
  stray();
  if (notices.size) placeNotices();
}, { passive: true });

const shown = (element) => Boolean(element && element.getClientRects().length);

// All of it, or its end when it is taller than the screen: the newest words are at the end. Given several, all of them.
// Where they have no room together, as a long message and the field above a phone's keyboard, the last row of each will do.
function inSight(element, row = 0) {
  let { top, bottom } = readable();
  if (Array.isArray(element)) {
    if (!element.every(shown)) return false;
    const high = element.at(-1).getBoundingClientRect().bottom - element[0].getBoundingClientRect().top;
    return element.every((part) => inSight(part, high > bottom - 12 - top ? 32 : 0));
  }
  if (!shown(element)) return false;
  const box = element.getBoundingClientRect();
  let most = bottom - top;
  // A line can be scrolled out of its own conversation. One that has room there is seen whole, also when little of the
  // conversation itself is on the screen.
  const log = element.closest(".try-talk-log");
  if (log) {
    const frame = log.getBoundingClientRect();
    most = Math.min(most, frame.height);
    top = Math.max(top, frame.top);
    bottom = Math.min(bottom, frame.bottom);
  }
  return box.bottom > top + row && box.bottom <= bottom + 1 && (row > 0 || box.top >= top - 1 || box.height > most);
}

// Some of it is on the screen. Someone who has gone on to read elsewhere is left there.
function near(element) {
  const box = element.getBoundingClientRect();
  const { top, bottom } = readable();
  return box.bottom > top && box.top < bottom;
}

// To a place, and not by a distance: Safari adds a distance to wherever its own scrolling has come, so two close
// together would go too far.
function move(by, still = calm.matches) {
  if (Math.abs(by) > 1) window.scrollTo({ top: scrollY + by, behavior: still ? "instant" : "smooth" });
}

// Closes something. Someone who reads further down keeps their place: Safari does not see to that by itself.
function keep(element, close) {
  const above = element.getBoundingClientRect().bottom <= readable().top;
  const end = () => element.parentElement.getBoundingClientRect().bottom;
  const from = end();
  close();
  if (above) move(end() - from, true);
}

// Safari drops a wish to scroll while it fits the page to its own bars, and says nothing. So the way is measured and
// asked for again twice a second, for as long as the page is not there and has hardly moved: the bars themselves move it a
// little. That ends when someone moves the page, presses something, writes, or goes to a field. While a phone is turned
// Safari moves the page far and for longer, so for a few seconds after that it is asked for again whatever happens.
let again = 0;
let sought = null;
let turning = 0;
function seek(way, still = calm.matches, stood = scrollY, tries = 20) {
  if ($("decision-dialog").open) return settled();
  clearTimeout(again);
  again = 0;
  sought = keyboard() ? { way, still, until: performance.now() + 5000 } : null;
  const by = way();
  move(by, still);
  const turned = performance.now() < turning;
  if (!turned && (Math.abs(by) < 2 || !tries)) {
    stray();
    return;
  }
  again = setTimeout(() => {
    again = 0;
    if (turned || Math.abs(scrollY - stood) < 120) seek(way, still, stood, tries - 1);
    else stray();
  }, 500);
}
const settled = () => {
  clearTimeout(again);
  again = turning = 0;
  sought = null;
};
// A thumb that slips while the phone is turned decides nothing, and neither do the first letters after it.
const slips = () => turning - performance.now() > 3500;
addEventListener("pointerdown", () => { if (!slips()) settled(); }, { capture: true, passive: true });
addEventListener("input", () => { if (performance.now() >= turning) settled(); }, { capture: true, passive: true });
addEventListener("focusin", () => { if (writing()) settled(); }, { capture: true, passive: true });
// A press on a button takes the keyboard away a moment later. There is room for more then, and the site's header comes down
// where it had been lifted out, so the way that was measured above the keys is measured once more.
window.visualViewport?.addEventListener("resize", () => { if (sought && performance.now() < sought.until) seek(sought.way, sought.still); });

// Moves the page just far enough for the element to be read, down to the last one when two belong together. Where there is
// no room for all of it, as above a phone's keyboard, the parts of it that have to be read are what counts. It stands above
// the bar of an iPhone's keyboard as well, as far as there is room.
function bring(element, last = element, parts = element, still) {
  if (shown(element)) seek(() => {
    if (!shown(element)) return 0;
    const { top: edge, bottom, bar } = readable();
    const high = notes.classList.contains("is-high");
    const top = edge + (high ? notes.offsetHeight : 0);
    let floor = bottom - 12 - (high ? 0 : notes.offsetHeight);
    let from = element.getBoundingClientRect().top;
    let to = last.getBoundingClientRect().bottom;
    if (parts !== element && to - from > floor - top) {
      const boxes = [parts].flat().map((part) => part.getBoundingClientRect());
      from = boxes[0].top;
      to = boxes.at(-1).bottom;
    }
    floor -= Math.max(0, Math.min(bar, floor - top - 8 - (to - from)));
    if (to > floor || to - from > floor - top) return to - floor;
    return from < top + 8 ? Math.max(from - top - 8, to - floor) : 0;
  }, still);
}

const bringTalk = (box) => bring(box.element, box.element, box.ends());

// Places where something has arrived. Someone who has seen one and scrolled away from it by hand is not pulled back.
const places = new Map();
let touchedAt = -1e4;
let scrolledAt = -1e4;
let byHand = false;
const touched = () => {
  if (slips()) return;
  touchedAt = performance.now();
  settled();
};
addEventListener("wheel", touched, { passive: true });
addEventListener("touchmove", touched, { passive: true });
addEventListener("keydown", (event) => {
  // In a field the others move about in its words.
  if (["PageUp", "PageDown"].includes(event.key) || (["Home", "End", "ArrowUp", "ArrowDown", " "].includes(event.key) && !writing())) touched();
});
addEventListener("scroll", () => {
  const at = performance.now();
  // A flick goes on scrolling after the finger has left the screen.
  byHand = at - touchedAt < 300 || (byHand && at - scrolledAt < 200);
  scrolledAt = at;
  stray();
  sweepNotices();
}, { passive: true });

function writing() {
  if ($("decision-dialog").open) return null;
  const at = document.activeElement;
  return at && at.matches("input[type=text], textarea") && !at.readOnly ? at : null;
}

// The field someone writes in stands right above the bottom edge or a phone's keyboard, and above the bar of an iPhone's
// keyboard as far as there is room. After a turn it goes back there with a keyboard up, also when it is in sight: Safari can
// leave it at the top, and then the words above it are not.
const toField = (place) => () => {
  if (inSight(place) && !(keyboard() && performance.now() < turning)) return 0;
  const { top, bottom, bar } = readable();
  const box = place.getBoundingClientRect();
  const by = box.bottom + 12 - bottom;
  return by + Math.max(0, Math.min(bar, box.top - by - top - 8));
};

// Whoever writes sees the field, and the page follows it. That ends when the page is moved so that the field is out of sight.
// It is measured when the page has moved, and not when something above the field has grown and pushed it down, or while the
// page itself is on its way. A turned phone lays the page out anew, and Safari can leave the field behind the keyboard.
// Nobody has moved away from it then, so whoever saw it sees it again. The sides are measured: when Safari tells of the new
// size, its matchMedia() still says what was true before the turn. It can also say how little is left to see a moment before
// the page has that size, and so the field has to have been out of sight for a while, or a hand has to have moved the page.
const isUpright = () => innerHeight >= innerWidth;
let wasUpright = isUpright();
// Since when the field has been out of sight, or 0.
let strayed = 0;
function stray() {
  // Over a keyboard there is room for one row under the messages. The page is measured after that has changed.
  document.documentElement.classList.toggle("is-typing", keyboard());
  const upright = isUpright();
  if ($("decision-dialog").open) {
    wasUpright = upright;
    return settled();
  }
  const field = writing();
  const place = field?.form || field;
  if (upright !== wasUpright) {
    wasUpright = upright;
    if (place && !(strayed && performance.now() - strayed > 2000)) {
      strayed = 0;
      turning = performance.now() + 4000;
      seek(toField(place), true);
    }
  }
  if (again) return;
  if (!place || near(place)) strayed = 0;
  else strayed ||= byHand && performance.now() - scrolledAt < 300 ? 1 : performance.now();
}
addEventListener("focusin", stray);
// Whoever sends with the keyboard's own key from further up or down is back at the field, and sees what went out or why not.
addEventListener("submit", ({ target: form }) => {
  if (writing()?.form !== form || near(form)) return;
  strayed = 0;
  seek(toField(form), true);
}, true);

function dismiss(kind) {
  const notice = notices.get(kind);
  if (!notice) return;
  notices.delete(kind);
  notice.box.remove();
}

// element is the place, and end the parts of it that have to be read, when that is not the whole of it.
function arrive(kind, { tab, title, words = "", action = "Show", element, end = element, go, chat }) {
  if (document.visibilityState === "visible") {
    // Someone who reads older lines has a button to the new one, and is not moved.
    const latest = element.querySelector(".try-talk-latest:not([hidden])");
    if (latest && inSight(latest)) {
      dismiss(kind);
      return;
    }
    if (inSight(end)) {
      places.set(element, "seen");
      return;
    }
    const field = writing();
    const away = places.get(element) === "left" || (byHand && performance.now() - scrolledAt < 800);
    if (shown(element) && !latest && !away && (!field || element.contains(field))) {
      places.set(element, "seen");
      bring(element, element, end);
      return;
    }
  } else {
    document.title = `(${++unseen}) ${t(pageTitle)}`;
  }
  if (tab && $(tab).hidden) unread(tab, true);
  let notice = notices.get(kind);
  if (!notice) {
    const box = document.createElement("div");
    box.className = "try-notice";
    box.dataset.kind = kind;
    const open = document.createElement("button");
    open.type = "button";
    open.className = "try-notice-go";
    const label = document.createElement("span");
    const what = document.createElement("b");
    const said = document.createElement("span");
    said.className = "try-notice-words";
    what.dir = said.dir = "auto";
    label.append(what, said);
    const lead = document.createElement("i");
    open.append(label, lead);
    const close = document.createElement("button");
    close.type = "button";
    close.className = "try-notice-close";
    close.setAttribute("aria-label", t("Dismiss this notice"));
    close.textContent = "×";
    box.append(open, close);
    notice = { box, what, said, lead, count: 0 };
    open.addEventListener("click", () => {
      if (busy) return;
      dismiss(kind);
      places.delete(notice.element);
      notice.go();
    });
    close.addEventListener("click", () => dismiss(kind));
    notices.set(kind, notice);
    notes.append(box);
    placeNotices();
  }
  // One signpost for background chats. A second sender changes the destination to the
  // chooser until this notice is dismissed. Sender IDs stay in memory, never in the DOM.
  if (chat !== undefined) {
    notice.chat ??= chat;
    if (notice.chat !== chat) notice.mixed = true;
    if (notice.mixed) {
      title = t("New messages from several contacts");
      action = t("Show");
      end = $("talk-recipients");
      go = showChats;
    }
  }
  Object.assign(notice, { element, end, go: go || (() => bring(element, element, end)) });
  notice.count++;
  notice.what.replaceChildren(title, !notice.mixed && notice.count > 1 ? ` (${notice.count})` : "");
  notice.said.textContent = clip(words, 140, t);
  notice.said.hidden = !words;
  notice.lead.textContent = action;
}

// A notice goes by itself once its place is in sight: after a scroll, a resize, or a change of tab, view or role.
function sweepNotices() {
  if (document.visibilityState !== "visible") return;
  for (const [element, state] of places) {
    if (inSight(element)) places.set(element, "seen");
    else if (state === "seen" && byHand && shown(element)) places.set(element, "left");
  }
  for (const [kind, notice] of notices) if (inSight(notice.end)) dismiss(kind);
}

// What came while its view was closed is in sight as soon as the view opens. The same goes for a page someone returns to.
function catchUp() {
  if (document.visibilityState !== "visible") return;
  unseen = 0;
  document.title = t(pageTitle);
  for (const [kind, notice] of notices) {
    if (!shown(notice.element)) continue;
    dismiss(kind);
    if (!inSight(notice.end)) bring(notice.element, notice.element, notice.end);
  }
}
addEventListener("resize", sweepNotices);
document.addEventListener("visibilitychange", catchUp);

function unread(tab, on) {
  // The start has no tab of its own, so nothing to mark.
  const dot = $("tab-" + tab)?.querySelector(".try-unread");
  if (dot) dot.hidden = !on;
}

// A status that is still waiting ends in three dots that pulse, still for a visitor who prefers
// less motion. Only this page's own waiting texts use it, so a text from elsewhere never pulses.
function setWaiting(element, text) {
  const still = (words) => words.replace(/\.\.\.$/, "");
  setText(element, still(text) === text ? text : remember(still(text), () => still(sayAgain(text))));
  const dots = document.createElement("span");
  dots.className = "try-dots";
  dots.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 3; i++) dots.append(Object.assign(document.createElement("i"), { textContent: "." }));
  element.append(dots);
}

// A moment for the browser to draw what was just written, before a search
// holds the tab. A tab in the background gets no animation frames, so a timer
// goes on without one.
const paint = () => new Promise((resolve) => {
  let done = false;
  const go = () => {
    if (!done) {
      done = true;
      resolve();
    }
  };
  requestAnimationFrame(() => setTimeout(go, 0));
  setTimeout(go, 50);
});

const ANSWERED = mark("aamio.at answered {status}: {words}");
function describe(error, say = english) {
  if (error instanceof GateStop) return `${error.reason} ${error.fix}`;
  if (error instanceof AamioError) {
    const body = error.body && typeof error.body === "object" ? error.body : {};
    return say(ANSWERED, { status: error.status, words: `${body.error ?? error.message}${body.fix ? ". " + body.fix : ""}` });
  }
  return error && error.message ? error.message : String(error);
}

// What the modules for contact cards, questions and files refuse something with. They speak English only.
const REFUSALS = [
  mark("The link does not hold a whole contact card. Ask for the link again."),
  mark("The link does not hold a contact card. Ask for the link again."),
  mark("This contact card has expired. Ask for a new one."),
  mark("Incomplete CZ01 contact. Play it again."),
  mark("The device contact signature or address is invalid."),
  mark("This is your own contact. Use a different device."),
  mark("Check the clocks on both devices."),
  mark("This device contact has expired. Play a new one."),
  mark("The decoder did not return bytes from the Earshot sound."),
  mark("The Earshot packet size is outside the allowed range."),
  mark("The decoded byte count does not match."),
  mark("Check the question, contact and time limit."),
  mark("This question is no longer available."),
  mark("Use a short filename with letters, digits, spaces, dots, dashes or underscores."),
  mark("Choose a file of at most 16 MiB."),
  mark("Use an up-to-date browser for files over 16 KiB."),
];
// The same outside the tools in Custom, in the visitor's language. What a service or the browser says is shown as it is.
function explain(error) {
  if (error?.words) return error.words();
  const words = describe(error, t);
  return REFUSALS.includes(words) ? t(words) : words;
}

const textOf = (message) => (message.json && typeof message.json.text === "string" ? message.json.text : message.plain ?? message.body ?? "");

// Set once aamio-wasm has loaded, at the end of this file. Until then the run
// buttons are locked, so no test starts without knowing whether it has both
// solvers.
let wasm = null;
let wasmSolver = null;

// ------------------------------------------------------------------- tabs --

const tabButtons = TABS.map((name) => $("tab-" + name));
let busy = false;
let pendingLink = false;
// The start: the card this tab shows, a card read from a link or the camera until the visitor writes, and the camera.
let shownCard = null;
let cardJob = null;
let cardClock = null;
let scanned = null;
let startCamera = null;
let startAudio = null;

// Auto and Custom share one conversation. A link can switch the view without starting a new session.
function showStart(on) {
  if (!on) cancelCard();
  emoji.close();
  if (on) dismiss("talk");
  $("start").hidden = !on;
  $("try-tabs").hidden = $("try-wire").hidden = on;
  $("mode-auto").setAttribute("aria-pressed", String(on));
  $("mode-custom").setAttribute("aria-pressed", String(!on));
  if (on) home = "start";
  else if (home === "start") home = "inbox";
  showPeer();
  if (lastDelivery && [lastDelivery.said, lastDelivery.brief].includes(talk.out.textContent)) sayDelivered(on);
  $("custom-english").hidden = on || spoken() === "en";
  if (!on && (startCamera || !$("start-audio").hidden)) {
    stopScan();
    startStep("choose");
    setText(startOut, "");
  }
}

// Preserve old fragment names and keep back/forward local. Only a link
// with a validated destination can prefill Send, never a normal tab click.
function selectTab(name, { focus = false, updateHash = true, replace = false } = {}) {
  if (name === "start") {
    showStart(true);
    TABS.forEach((key, index) => {
      tabButtons[index].setAttribute("aria-selected", "false");
      tabButtons[index].tabIndex = index ? -1 : 0;
      $(key).hidden = true;
    });
    placeTalk();
    if (updateHash && location.hash !== "#start") history[replace ? "replaceState" : "pushState"](null, "", "#start");
    return;
  }
  const lab = LAB.includes(name) ? name : "proof-of-work";
  const tab = LAB.includes(name) ? "inside" : name === "qrcast" ? "earshot"
    : name === "messages" || name === "poke" ? "another-device" : name === "desk" ? "live-desk" : name;
  if (!TABS.includes(tab)) return;
  showStart(false);
  TABS.forEach((key, index) => {
    const on = key === tab;
    tabButtons[index].setAttribute("aria-selected", String(on));
    tabButtons[index].tabIndex = on ? 0 : -1;
    $(key).hidden = !on;
  });
  if (tab === "inside") {
    for (const id of LAB) {
      $(id).hidden = id !== lab;
      $("tab-" + id).setAttribute("aria-pressed", String(id === lab));
    }
  }
  if (tab === "earshot") {
    const qr = name === "qrcast";
    $("qrcast").hidden = !qr;
    $("earshot-panel").hidden = qr;
    $("mode-sound").setAttribute("aria-pressed", String(!qr));
    $("mode-qr").setAttribute("aria-pressed", String(qr));
  }
  if (tab === "another-device") {
    showDevice(deviceTools.dataset.view || "inbox");
    if (name === "poke") $("poke-panel").open = true;
  }
  unread(tab, false);
  placeTalk();
  if (focus) tabButtons[TABS.indexOf(tab)].focus();
  if (updateHash && location.hash !== "#" + name) {
    history[replace ? "replaceState" : "pushState"](null, "", "#" + name);
  }
}

function go(name) {
  selectTab(name, { focus: true });
  $("try-tabs").scrollIntoView({ block: "start", behavior: "instant" });
  catchUp();
}

// Leads to one place on the page, from a notice.
const lead = (name, element) => () => {
  if (!shown(element)) selectTab(name);
  bring(element);
};

for (const button of document.querySelectorAll("[data-route]")) {
  button.addEventListener("click", () => {
    selectTab(button.dataset.route);
    catchUp();
  });
}

tabButtons.forEach((button, index) => {
  button.addEventListener("click", () => {
    selectTab(TABS[index]);
    catchUp();
    // A conversation that has begun is what the visitor comes back for.
    if (talk.lines().length && shown(talk.element) && !inSight(talk.element)) bringTalk(talk);
  });
  button.addEventListener("keydown", (event) => {
    const moves = { ArrowRight: 1, ArrowLeft: -1 };
    if (compact.matches) Object.assign(moves, { ArrowDown: 3, ArrowUp: -3 });
    let next = null;
    if (event.key in moves) next = (index + moves[event.key] + TABS.length) % TABS.length;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = TABS.length - 1;
    if (next === null) return;
    event.preventDefault();
    if (!busy) selectTab(TABS[next], { focus: true, replace: true });
  });
});

// One test at a time: the solver is a setting of the aamio module, and a
// JavaScript search holds the tab while it runs.
function exclusive(run, onError) {
  return async () => {
    if (busy) return;
    busy = true;
    const locked = [...document.querySelectorAll("[data-exclusive]"), ...tabButtons];
    locked.forEach((element) => (element.disabled = true));
    try {
      await run();
    } catch (error) {
      onError(error);
    } finally {
      setWorkSolver(null);
      busy = false;
      locked.forEach((element) => (element.disabled = false));
      if (pendingLink) {
        pendingLink = false;
        followHash({ scroll: true });
      }
    }
  };
}

// aamio-js opens an inbox without conditions; this is the PUT it would send
// with them. The round trip takes signed messages only and requires work. The
// inbox for another device takes anyone and only advises work: aamio's MCP
// endpoint holds no keys and does no work, so an agent with only MCP tools can
// write to that inbox and is refused by the other.
async function openInbox(ttl, { signedOnly, gate }) {
  const id = newId();
  const w = deriveAddress(id);
  const headers = { "Content-Type": "application/json", "X-Read": id, "X-TTL": String(ttl) };
  if (signedOnly) headers["X-Allow"] = "*";
  const sentAt = Date.now();
  const response = await recordingFetch(`${BASE}/${w}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ gate }),
  });
  const answer = await response.json().catch(() => ({}));
  if (response.status !== 201) throw new AamioError(response.status, answer, answer.error);
  // How far this tab's clock is from the service's own. The service opened the inbox within that second, and between these
  // two moments here. After a slow answer nothing exact can be said, and a clock that may be right is believed.
  const cameAt = Date.now();
  const opened = answer.created_at * 1000;
  const mayBeRight = opened <= cameAt && opened + 1000 >= sentAt;
  const clockOffset = !Number.isInteger(answer.created_at) || (cameAt - sentAt > 2000 && mayBeRight) ? 0
    : Math.round(opened + 500 - (sentAt + cameAt) / 2);
  return { id, w, expireAt: answer.expire_at, allow: answer.allow || ["*"], clockOffset };
}

// ----------------------------------------------------------- the recorder --
//
// The round trip shows each request and each answer. The client takes its
// fetch as an option, so the recorder is handed to it rather than patched in.
// The read key is never shown, and signatures and keys are cut short.

let sink = null;

function headerLines(headers) {
  const entries = headers instanceof Headers ? [...headers.entries()] : Object.entries(headers || {});
  return entries.map(([name, value]) => {
    const key = name.toLowerCase();
    let shown = String(value);
    if (key === "x-read") shown = "(the read key, kept in this tab)";
    else if (key === "x-sig" || key === "x-key") shown = shown.slice(0, 16) + "...";
    return `  ${name}: ${shown}`;
  });
}

async function recordingFetch(input, init = {}) {
  const entry = {
    request: [`${String(init.method || "GET").toUpperCase()} ${input}`, ...headerLines(init.headers)],
    body: typeof init.body === "string" ? init.body : "",
    status: null,
    answer: "",
  };
  if (sink) sink.push(entry);
  renderSelected();
  try {
    const response = await fetch(input, init);
    entry.status = response.status;
    entry.answer = await response.clone().text().catch(() => "(the answer could not be read)");
    return response;
  } catch (error) {
    entry.status = 0;
    entry.answer = describe(error);
    throw error;
  } finally {
    renderSelected();
  }
}

function exchangeText(exchanges) {
  if (!exchanges.length) return "Nothing was sent in this step. It ran in this tab.";
  return exchanges.map((entry) => [
    ...entry.request,
    ...(entry.body ? ["  " + clip(entry.body)] : []),
    entry.status === null ? "waiting for the answer..." : entry.status === 0 ? "no answer" : `answered ${entry.status}`,
    ...(entry.answer ? ["  " + clip(entry.answer)] : []),
  ].join("\n")).join("\n\n");
}

// ---------------------------------------------------------- 1. proof of work --

function showBar(which, ms, longest) {
  $(`work-bar-${which}`).style.width = Math.max(2, Math.round((ms / longest) * 100)) + "%";
  $(`work-ms-${which}`).textContent = fmt(ms);
}

$("work-run").addEventListener("click", exclusive(async () => {
  const bits = Number($("work-bits").value);
  const note = $("work-note");
  const log = $("work-log");
  for (const which of ["js", "wasm"]) {
    $(`work-bar-${which}`).style.width = "0";
    $(`work-ms-${which}`).textContent = "-";
  }
  const w = deriveAddress(newId());
  const key = Keys.generate().public;
  const body = JSON.stringify({ test: "proof of work", bits, at: Date.now() });
  const sha = sha256hex(body);
  const lines = [
    `address  ${w}`,
    `key      ${key.slice(0, 16)}...`,
    `body     sha256 ${sha.slice(0, 16)}...`,
    `bits     ${bits}`,
    "",
  ];
  log.textContent = lines.join("\n");
  setWaiting(note, `Searching for ${bits} zero bits in JavaScript...`);
  await paint();

  setWorkSolver(null);
  let started = performance.now();
  const fromJs = String(solveWork(w, key, body, bits));
  const jsMs = performance.now() - started;
  const tries = (Number(fromJs) + 1).toLocaleString("en");
  lines.push(`JavaScript, aamio         nonce ${fromJs.padEnd(9)} ${fmt(jsMs)}`);
  log.textContent = lines.join("\n");
  showBar("js", jsMs, jsMs);

  if (!wasm) {
    setText(note, `Found after ${tries} tries. aamio-wasm did not load, so there is nothing to compare with.`);
    return;
  }

  setWaiting(note, "Searching again in WebAssembly...");
  await paint();
  started = performance.now();
  const fromWasm = String(wasm.solvePow(w, key, sha, bits));
  const wasmMs = performance.now() - started;
  lines.push(`WebAssembly, aamio-wasm   nonce ${fromWasm.padEnd(9)} ${fmt(wasmMs)}`, "", `tries    ${tries}`);
  log.textContent = lines.join("\n");
  const longest = Math.max(jsMs, wasmMs);
  showBar("js", jsMs, longest);
  showBar("wasm", wasmMs, longest);

  if (fromWasm === fromJs) {
    const times = (jsMs / Math.max(wasmMs, 0.1)).toFixed(1);
    setText(note, `The same nonce from both, after ${tries} tries. WebAssembly was ${times} times faster in this browser.`, "is-ok");
  } else {
    setText(note, `The two found different nonces, ${fromJs} and ${fromWasm}. That is a bug in one of them.`, "is-bad");
  }
}, (error) => setText($("work-note"), "Stopped. " + describe(error), "is-bad")));

// ------------------------------------------------------------- 2. round trip --

let selectedStep = null;
let currentStep = null;

function renderSelected() {
  if (!selectedStep) return;
  const text = exchangeText(selectedStep.exchanges);
  $("trip-log").textContent = selectedStep.note ? `${text}\n\n${selectedStep.note}` : text;
}

function selectStep(step) {
  document.querySelectorAll("#trip-steps .try-step").forEach((button) => button.setAttribute("aria-pressed", "false"));
  step.button.setAttribute("aria-pressed", "true");
  selectedStep = step;
  renderSelected();
}

function addStep(label) {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.className = "try-step";
  const mark = document.createElement("span");
  mark.className = "try-mark is-running";
  mark.setAttribute("aria-hidden", "true");
  const text = document.createElement("span");
  text.className = "try-step-label";
  text.textContent = label;
  const badge = document.createElement("span");
  badge.className = "try-badge";
  badge.hidden = true;
  const time = document.createElement("span");
  time.className = "try-step-time";
  const state = document.createElement("span");
  state.className = "visually-hidden";
  state.textContent = ", running";
  button.append(mark, text, badge, time, state);
  item.append(button);
  $("trip-steps").append(item);

  const step = {
    exchanges: [],
    note: "",
    button,
    finish(outcome, { badgeText = "", ms = null } = {}) {
      mark.className = "try-mark " + (outcome === "bad" ? "is-bad" : "is-ok");
      state.textContent = outcome === "bad" ? ", failed" : ", passed";
      if (badgeText) {
        badge.textContent = badgeText;
        badge.className = "try-badge" + (outcome === "bad" ? " is-bad" : outcome === "expected" ? " is-expected" : "");
        badge.hidden = false;
      }
      if (ms !== null) time.textContent = fmt(ms);
      renderSelected();
    },
  };
  button.addEventListener("click", () => selectStep(step));
  sink = step.exchanges;
  currentStep = step;
  selectStep(step);
  return step;
}

$("trip-run").addEventListener("click", exclusive(async () => {
  $("trip-steps").replaceChildren();
  $("receipt-details").hidden = true;
  setText($("receipt-state"), "Waiting for this round trip to reach the receipt step.");
  selectedStep = null;
  currentStep = null;
  $("trip-log").textContent = "";

  const holder = new Aamio({ keys: Keys.generate(), fetch: recordingFetch });
  const writer = new Aamio({ keys: Keys.generate(), fetch: recordingFetch });

  let step = addStep("Two keys made in this tab");
  step.note = `The inbox holder signs as ${holder.keys.public}\nThe writer signs as ${writer.keys.public}\nBoth secret keys stay in this tab.`;
  step.finish("ok", { badgeText: `${short(holder.keys.public)} and ${short(writer.keys.public)}` });

  step = addStep("Inbox opened for two minutes, signed messages only, 16 bits of work");
  let started = performance.now();
  const inbox = await openInbox(120, { signedOnly: true, gate: { require: { pow: { bits: 16 } } } });
  step.note = `The write address is ${inbox.w}.`;
  step.finish("ok", { badgeText: "201", ms: performance.now() - started });

  step = addStep("Signed, but without the work");
  const bare = "signed, but no work";
  started = performance.now();
  const refused = await recordingFetch(`${BASE}/${inbox.w}`, {
    method: "POST",
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Key": writer.keys.public,
      "X-Sig": writer.keys.sign(threadSigningInput(inbox.w, bare)),
    },
    body: bare,
  });
  const refusedAsExpected = refused.status === 428;
  step.note = refusedAsExpected ? "aamio.at refused the write because the inbox asks for work. That is the point of this step." : "aamio.at should have answered 428 here.";
  step.finish(refusedAsExpected ? "expected" : "bad", {
    badgeText: refusedAsExpected ? "428, as expected" : `${refused.status}, expected 428`,
    ms: performance.now() - started,
  });

  let written = 0;
  for (const [name, solver] of [["JavaScript", null], ["WebAssembly", wasmSolver]]) {
    step = addStep(`Written with the work done in ${name}`);
    if (name === "WebAssembly" && !solver) {
      step.note = "aamio-wasm did not load in this browser, so this write is skipped.";
      step.finish("bad", { badgeText: "skipped" });
      continue;
    }
    await paint();
    setWorkSolver(solver);
    started = performance.now();
    const sent = await writer.send(inbox.w, { text: `sealed, with the work done in ${name}` }, { encryptTo: holder.keys.public });
    const took = performance.now() - started;
    setWorkSolver(null);
    written++;
    const met = sent.met?.pow ?? 0;
    const good = Boolean(sent.verified && sent.sealed && met >= 16);
    step.note = `aamio.at checked it on its own side: verified ${sent.verified}, sealed ${sent.sealed}, met.pow ${met}. The time includes the network.`;
    step.finish(good ? "ok" : "bad", {
      badgeText: [sent.verified ? "verified" : "not verified", sent.sealed ? "sealed" : "not sealed", `pow ${met}`].join(", "),
      ms: took,
    });
  }

  step = addStep("Read back by the holder and opened");
  started = performance.now();
  const read = await holder.read(inbox);
  const opened = read.messages.map((message) => ({ message, text: textOf(message) }));
  const allGood = written > 0 && opened.length === written && !read.keptOut?.length
    && opened.every(({ message, text }) => message.verified && message.from === writer.keys.public && message.encrypted && text);
  step.note = opened
    .map(({ message, text }) => `message ${message.seq}: from the writer ${message.from === writer.keys.public}, verified ${message.verified}, opened "${clip(text, 120)}"`)
    .join("\n");
  step.finish(allGood ? "ok" : "bad", { badgeText: `${opened.length} of ${written} opened`, ms: performance.now() - started });

  step = addStep("Receipt root recomputed in this tab");
  started = performance.now();
  const receipt = await holder.receipt(inbox);
  // Check both the service's own receipt lines and the independently read envelopes.
  const root = receiptRoot({ messages: read.messages.map(({ seq, at, from, body }) => ({
    seq, at, from, sha256: sha256hex(body),
  })) });
  const matches = allGood && receipt.matches && root === receipt.receipt.root
    && receipt.receipt.count === written && receipt.receipt.messages?.length === written;
  $("receipt-reported").textContent = receipt.receipt.root;
  $("receipt-computed").textContent = root;
  $("receipt-count").textContent = String(receipt.receipt.count);
  $("receipt-details").hidden = false;
  setText($("receipt-state"), matches ? "The receipt matches the messages read back." :
    "The receipt, message count or signed messages did not agree.", matches ? "is-ok" : "is-bad");
  step.note = `aamio.at reports the root ${receipt.receipt.root}\nthis tab computed    ${root}\nover ${opened.length} messages read back`;
  step.finish(matches ? "ok" : "bad", {
    badgeText: matches ? "matches aamio.at" : "does not match",
    ms: performance.now() - started,
  });

  step = addStep("Inbox closed");
  started = performance.now();
  await holder.close(inbox);
  step.note = "The test inbox is closed. Inspect the receipt in this tab.";
  step.finish("ok", { ms: performance.now() - started });
  sink = null;
}, (error) => {
  if ($("receipt-details").hidden) setText($("receipt-state"), "The round trip stopped before it had a receipt.", "is-bad");
  if (currentStep) {
    currentStep.note = "Stopped. " + describe(error);
    currentStep.finish("bad", { badgeText: "stopped" });
  } else {
    $("trip-log").textContent = "Stopped. " + describe(error);
  }
  sink = null;
}));

// ------------------------------------------------------- the conversation --
//
// The tab has one inbox, so it has one conversation: what came through the inbox or a card's scope, what went, and the
// field for the next line. The box stands where the visitor last used it. A signed contact and each request at a Live
// desk have an inbox and rules of their own, and so a box of their own.

const compact = matchMedia("(max-width: 760px)");
const deviceTools = $("device-tools");
const deviceButtons = [...$("device-switch").querySelectorAll("[data-view]")];
const roleButtons = [...$("earshot-panel").querySelectorAll("[data-role]")];
if (header && window.ResizeObserver) {
  new ResizeObserver(() => {
    $("try-tabs").parentElement.style.setProperty("--device-top", Math.ceil(header.getBoundingClientRect().height) + "px");
  }).observe(header);
}

const PLACES = { inbox: "another-device", send: "another-device", "poke-in": "another-device", "poke-out": "another-device",
  play: "earshot", listen: "earshot", start: "start" };
// Why a message did not go out stands under the field, and both come into sight, also above the keyboard of a phone.
// The words for the field can be spoken as well. They are for whom the field writes to when the speaking begins.
const tongues = () => (spoken() === "en" ? [] : [spoken()]);
let bablefish = null;
const talkBox = ({ speech = true, scope, tool, microphone, ...options }) => {
  const box = makeTalk({ exclusive, setText, setWaiting, describe, readable, strayed: () => strayed,
    showWhy: (form, out) => { if (near(form) || (writing()?.form === form && !strayed)) bring(form, out); }, ...options });
  if (speech) box.speech = dictate(box.field, { after: box.form, scope, prefers: tongues, tool, microphone, t: options.translated ? t : english });
  return box;
};
const talk = talkBox({ id: "talk", name: t("Messages"), translated: true, describe: explain, onSend: sendLine, canSendEmpty: () => attachments.hasDraft(),
  sized: true, scope: () => draftId(peer), microphone: (open) => bablefish?.microphone(open),
  tool: { make: makeTongues, badge: badgeOf, hears: () => bablefish?.hears(), likely: () => [bablefish?.hears(), bablefish?.theirs()] } });
let mine = null;
// The inbox's QR code while it is on its way. It belongs to one inbox and stops when that inbox goes.
let inboxJob = null;
let countdown = null;
// Who the field writes to: a key, an address, or both, and card or post when the next line goes through one of them.
let peer = null;
let home = "inbox";
let newLetter = false;
// What the last delivery was, and in short, as Auto says it.
let lastDelivery = null;
const UNOPENED = mark("No inbox was open there, so this message opened one. If no one answers, ask for a new address.");
const sayDelivered = (auto) => talk.say(auto ? lastDelivery.brief : lastDelivery.said, "is-ok");
let displayedPeer = "";
const people = makePeople({ talk, own: tabKeys.public, select: choosePeer });
const attachments = makeAttachments({
  talk, current: () => peer, label: people.label, send: sendControl, describe: explain,
  add: ({ mine, party, text, at, id }) => {
    if (!mine) return heardLine({ party, text, at, id, how: t("sealed"), attachment: true });
    const line = outgoing(party, text, t("sealed"), id);
    talk.say("");
    return line;
  },
});
const emojiButton = document.createElement("button");
emojiButton.type = "button";
emojiButton.id = "talk-emoji";
emojiButton.className = "try-talk-tool";
emojiButton.title = t("Insert emoji");
emojiButton.setAttribute("aria-label", emojiButton.title);
emojiButton.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9.5"/><path d="M8.5 10h.2m6.6 0h.2M8 14a4.5 4.5 0 0 0 8 0"/></svg>';
talk.field.after(emojiButton);
const emoji = mountEmoji({ talk, button: emojiButton, send: sendControl, describe: explain });
const decisions = makeDecisions({
  readable, brief: () => !$("start").hidden,
  talk, keys: tabKeys, newId, verify, current: () => peer, label: people.label, exclusive, describe: explain,
  session: () => listening() ? mine : null,
  async ready() {
    if (!listening()) await startInbox(INBOX_SECONDS, { keep: true });
    return mine;
  },
  send(party, decision, valid) {
    // Other clients show only the text. It travels inside the same sealed envelope, and is in English whoever sends it.
    const text = decision.question
      ? decision.question.words + "\n\nYou can answer in your own words. The Yes and No buttons need an up-to-date Try aamio tab."
      : "Reply: " + decision.answer.choice + ". Open the original Try aamio tab to check the signatures.";
    return sendControl(party, { decision, text }, valid);
  },
  add: (to, words) => outgoing(to, words, t("signed question")),
  notify(line) {
    if (line.hidden) {
      people.received(people.latest(line.party), peer);
      people.show(peer, $("start").hidden);
      arrive("talk-other", { tab: PLACES[home], chat: draftId(line.party), title: t("Question updated"),
        action: t("Open"), element: talk.element, end: $("talk-private"),
        go: () => { choosePeer(line.party); openTalk(); } });
    } else {
      arrive("talk", { tab: PLACES[home], title: t("Question updated"), action: t("Open"),
        element: talk.element, end: line, go: openTalk });
    }
  },
});

bablefish = makeBablefish({ talk, speech: talk.speech, peer: () => peer, idOf: draftId, label: people.label, async send(to, text, shown, extra) {
  const { id, how, to: next, said } = await deliver(to, text, () => {}, null, null, extra);
  if (peer === to) peer = next;
  outgoing(to, shown, how, id, said);
},
// A translation makes its line higher and pushes the buttons down, and what is said about it stands under them. Whoever is at
// the messages sees all three, at once. Someone who reads older lines, writes elsewhere or has gone on stays where they are.
stay(under) {
  const box = talk.element;
  const parts = [...talk.ends(), ...(under.textContent && !keyboard() ? [under] : [])];
  const field = writing();
  if (!shown(box) || inSight(parts) || box.querySelector(".try-talk-latest:not([hidden])")) return;
  if (places.get(box) === "left" || (byHand && performance.now() - scrolledAt < 800) || (field && !box.contains(field))) return;
  bring(box, box, parts, true);
} });

const writable = (to) => Boolean(to && (to.w || to.card));

// The Send form gives way to the conversation, but never while it holds something the visitor wrote there.
const letterOpen = () => newLetter || !writable(peer) || $("send-to").value.trim() !== "" || $("send-text").value.trim() !== "";

function placeTalk(at = null) {
  if (at) home = at;
  let place = null;
  if (!$("another-device").hidden) {
    place = PLACES[home] === "another-device" ? home : "inbox";
    if (!place.startsWith("poke")) place = letterOpen() ? "inbox" : compact.matches ? deviceTools.dataset.view : place;
  } else if (!$("earshot").hidden && PLACES[home] === "earshot") {
    place = compact.matches ? $("earshot-panel").dataset.role : home;
  } else if (!$("start").hidden && home === "start") {
    place = "start";
  }
  const slot = place && document.querySelector(`[data-talk="${place}"]`);
  if (slot && talk.element.parentElement !== slot) {
    slot.append(talk.element);
    talk.jump();
  }
  const begun = talk.lines().length > 0 || writable(peer);
  talk.element.hidden = !begun && !(listening() && talk.element.parentElement?.dataset.talk !== "listen");
  if (place) {
    $("send-form").hidden = place === "send";
    $("send-new").hidden = place !== "send";
  }
  sweepNotices();
}

function choosePeer(party) {
  peer = people.latest(party);
  talk.say("");
  showPeer();
  dismiss("talk");
  dismiss("talk-other");
  if (!talk.form.hidden) {
    readyToWrite(talk);
    bring(talk.form);
  }
}

function showPeer({ draft = "", help = "", same = false, newcomer } = {}) {
  if (displayedPeer !== draftId(peer)) {
    emoji.close();
    dismiss("talk");
    displayedPeer = draftId(peer);
    lastDelivery = null;
  }
  const custom = $("start").hidden;
  const available = custom ? writable(peer) : Boolean(peer?.sealed && peer.key && peer.w);
  talk.write(available, { draft, help, same, recipientId: draftId(peer),
    whom: peer && !peer.w ? peer.card ? t("with the card's owner") : t("with {name}", { name: people.label(peer) }) : "" });
  people.show(peer, custom, newcomer);
  bablefish?.refresh();
  decisions.refresh();
  attachments.refresh();
  keeping.refresh();
  keeping.changed();
}

// Start with someone, or go on: the box comes to that place, and the field writes to them once they can be reached.
function converse(at, to, { note = "", opening = null, draft = "", help = "" } = {}) {
  if (note) talk.note(note).party = to;
  if (opening) talk.add(opening).party = to;
  // Someone who was asked to answer may have done so already, and then their address is known.
  peer = !to.w && !to.card && sameParty(peer, to) ? { ...to, w: peer.w, sealed: peer.sealed } : to;
  talk.say("");
  showPeer({ draft, help });
  placeTalk(at);
  bringTalk(talk);
  readyToWrite(talk);
}

// With a keyboard at hand the field is ready at once. On a phone it would cover half the screen, so it waits for a tap.
function readyToWrite(box) {
  if (!compact.matches && !box.form.hidden) box.field.focus({ preventScroll: true });
}

// The answer goes to whoever asked, and never by way of the field. So the line needs no button that leads there.
function poseQuestion(line, party, question) {
  line.answer.remove();
  mountQuestion({ ...question, line, settle: talk.settle, setWaiting, describe: explain,
    answer: question.answerDecision || ((reply) => sendControl(party, { text: reply })) });
  if (!question.answerDecision) return;
  const notice = document.createElement("div");
  notice.className = "try-decision-privacy";
  notice.textContent = t("They can save your signed answer.");
  line.querySelector(".try-question").before(notice);
  talk.settle();
}

// A line from someone else goes into the conversation, and the conversation into sight.
function heardLine({ who, text, how, at, party = null, post = null, id, attachment = false, question = null }) {
  // Someone who alone has this inbox's address is who writes to it, also from an address or a key not seen before.
  // Agents often answer from an inbox of their own for the conversation.
  const alone = peer && !peer.key && mine?.given.size === 1 && mine.given.has(draftId(peer));
  const chosen = alone && party ? party : nextPeer(peer, party, post);
  const hidden = !$("start").hidden && (!party || draftId(party) !== draftId(chosen));
  const line = talk.add({ who, text, how, at, hidden, answer: party ? () => choosePeer(party) : null });
  line.party = party;
  if (party?.sealed && !party.post) line.classList.add("is-private");
  emoji.bind(line, party, id);
  if (question) poseQuestion(line, party, question);
  const same = Boolean(peer) && chosen !== peer;
  if (chosen !== peer) talk.say("");
  const newcomer = people.received(party, chosen, peer);
  peer = chosen;
  showPeer({ same, newcomer });
  if (party) poke.answered(party.key);
  if (!party && !writable(peer)) talk.say(t("There is no address to answer in this message."));
  // The QR code has done its work. It opens again with a click, for one more device.
  if (talk.lines().length === 1) $("recv-way").open = $("start-card-way").open = false;
  placeTalk();
  // A background conversation never shows its words outside its own chat. Its name still reaches the visitor: the box
  // comes into sight with the new count, or a notice without the words opens that chat.
  if (line.hidden) {
    arrive("talk-other", { tab: PLACES[home], chat: draftId(party), title: t("New message from {name}", { name: party ? people.label(party) : who }), action: t("Open"),
      element: talk.element, end: $("talk-private"), go: () => {
        if (party) choosePeer(party);
        else selectTab("another-device");
        openTalk();
      } });
    return line;
  }
  const notify = () => arrive("talk", { tab: PLACES[home], title: t("New message from {name}", { name: party ? people.label(party) : who }), words: text, action: t("Open"),
    element: talk.element, end: talk.form.hidden ? line : [line, talk.form], go: openTalk });
  // Measure after the offer has its accept and decline controls.
  if (attachment) queueMicrotask(notify);
  else notify();
  return line;
}

function showChats() {
  const row = $("talk-recipients");
  if (!shown(row)) return openTalk();
  row.querySelector("button[aria-pressed=true]")?.focus({ preventScroll: true });
  bring(row);
}

function openTalk() {
  if (home.startsWith("poke")) $("poke-panel").open = true;
  if (!shown(talk.element)) selectTab(PLACES[home]);
  // On a phone, a letter half written keeps the Send view, and the conversation is in the other one.
  if (!shown(talk.element) && PLACES[home] === "another-device") showDevice("inbox");
  talk.jump();
  bringTalk(talk);
  readyToWrite(talk);
}

// Replies to file offers and reactions can run alongside a text send. On expiry they share one new inbox.
let openingForReplies = null;

// As aamio says how long something takes, in words that have other languages.
const lasts = (seconds) => seconds < 90 ? [mark("{n} seconds"), { n: Math.round(seconds) }]
  : seconds < 5400 ? [mark("{n} minutes"), { n: Math.round(seconds / 60) }] : [mark("{n} hours"), { n: Math.round(seconds / 360) / 10 }];
const FASTER = mark("With WebAssembly on, the same work goes about eighteen times faster.");

// Every way to write in this tab ends here. An inbox opens first when none listens, so there is always a way to answer.
// wait() says how far it has come, in the language of the place it says it in.
async function deliver(to, text, wait, control = null, valid = null, extra = null) {
  const client = tabClient;
  const own = client.keys.public;
  if (to.card && !usableCard(to.card).ok) throw failure("The card's end passed more than two minutes ago, so it is not used. Listen for a new card.");
  if (to.check) await to.check();
  if (to.device) {
    checkDeviceTime(to.device);
    // A contact card is made for an inbox that is open.
    client.theirs.add(to.w);
  }
  if (!listening()) {
    if (valid) throw failure("Inbox closed.", null, { status: 410 });
    wait(mark("Opening an inbox for the answers..."));
    // An answer to a card may come for as long as the card lasts.
    const left = to.card ? Math.floor((to.card.expires_at ?? 0) - Date.now() / 1000) : 0;
    openingForReplies ??= startInbox(Math.min(CARD_SECONDS, Math.max(INBOX_SECONDS, left)), { keep: true })
      .finally(() => { openingForReplies = null; });
    await openingForReplies;
  }
  mine.given.add(draftId(to));
  const useWasm = (!$("start").hidden || $("send-wasm").checked) && Boolean(wasmSolver);
  if (to.card && !to.w) {
    setWorkSolver(useWasm ? wasmSolver : null);
    wait(mark("Posting through the card, with the work the board advises..."));
    const { post } = await client.board.post({ kind: "need", title: HEARD_TITLE, text, scope: to.card.address }, { inbox: mine.inbox });
    return { how: t("through the card"), to: { ...to, postId: post && typeof post.id === "string" ? post.id : null }, waiting: true };
  }
  const gate = await client.gate(to.w);
  const bits = gate?.require?.pow?.bits ?? gate?.advise?.pow?.bits ?? 0;
  const solver = useWasm ? "WebAssembly" : "JavaScript";
  if (bits) wait(mark("The inbox asks for {bits} bits of work. Working in {solver}..."), { bits, solver });
  else wait(mark("Sending..."));
  await paint();
  setWorkSolver(useWasm ? wasmSolver : null);
  const required = gate?.require?.pow?.bits ?? 0;
  if (required > 16 && expectedSeconds(required) > PAGE_WORK_SECONDS) {
    const long = failure("The inbox requires {bits} bits of work, about {time} in {solver} on this device, and this page stops at a minute. Nothing was sent.",
      { bits: required, time: lasts(expectedSeconds(required)), solver });
    throw useWasm ? long : Object.assign(new Error(long.message + " " + FASTER), { words: () => together(long.words(), t(FASTER)) });
  }
  const started = performance.now();
  // A sealed line says whose key it is from, and a first answer names the post it answers, as the aamio core writes them.
  // The time the inbox closes goes with its address. Without it the aamio extension reckons with an hour, and what is
  // written after the end would be lost.
  const id = to.sealed && !control ? newId() : null;
  const body = { ...(to.sealed ? { from: hashPrefix(own) } : {}), ...(control || { text, ...extra }), ...(id ? { chat_id: id } : {}),
    ...(to.post ? { post: to.post.id } : {}), reply_to: mine.inbox.w, reply_to_expires_at: mine.inbox.expireAt };
  if (to.device) checkDeviceTime(to.device);
  if (valid && !valid()) throw failure("Question closed.", null, { status: 410 });
  const sent = await client.send(to.w, body, { encryptTo: to.sealed ? to.key : null });
  const took = performance.now() - started;
  const work = bits ? t("It asked for {bits} bits, the work was done in {solver}, and aamio.at counted pow {pow}.", { bits, solver, pow: sent.met?.pow ?? 0 })
    : t(sent.found ? mark("It asks for no work.") : UNOPENED);
  return { id, how: t(to.sealed ? mark("sealed") : mark("signed")), to: to.device ? to : { key: to.key, w: to.w, sealed: to.sealed },
    said: together(t("Delivered as message {number}, signed as {key}, {time} in all.", { number: sent.seq, key: short(own), time: Math.round(took).toLocaleString(region()) + " ms" }), work),
    brief: t(bits || sent.found ? mark("Delivered to inbox") : UNOPENED) };
}

// Answers to questions, file frames and reactions always go to the key of their own line, even after a recipient change.
async function sendControl(party, body, valid = null) {
  const to = body.reaction ? people.latest(party) : party;
  if (!party?.sealed || !to.sealed || !to.key || to.key !== party.key || !ADDRESS.test(to.w)) {
    throw failure("Choose a private contact first.");
  }
  await deliver(to, "", () => {}, body, valid);
}

function outgoing(to, text, how, id, delivery) {
  const line = talk.add({ mine: true, text, how, hidden: !$("start").hidden && draftId(to) !== draftId(peer) });
  line.delivery = delivery;
  line.party = to;
  if (to.sealed) line.classList.add("is-private");
  emoji.bind(line, to, id);
  showPeer();
  placeTalk(shown(talk.element) ? talk.element.parentElement.dataset.talk : null);
  return line;
}

async function sendLine(text) {
  const to = peer;
  if (!writable(to)) throw failure("There is no one to write to yet.");
  const auto = !$("start").hidden;
  if (auto && !(to.sealed && to.key && to.w)) throw failure("Choose a private contact first.");
  if (attachments.hasDraft()) await attachments.offer(to);
  if (!text) return;
  if (bablefish.on()) talk.wait(mark("Sending..."));
  const extra = await bablefish.goes(to, text);
  const { id, how, to: next, waiting, said, brief } = await deliver(to, text, auto ? () => talk.wait(mark("Sending...")) : talk.wait, null, null, extra);
  // An answer can arrive while the line is on its way, and then it says better than this where the next one goes.
  if (peer === to) peer = next;
  bablefish.along(outgoing(to, text, how, id, said), extra);
  if (draftId(peer) !== draftId(next)) return;
  lastDelivery = said ? { said, brief } : null;
  if (waiting && peer === next) talk.wait(mark("Sent. Waiting for an answer..."));
  else if (lastDelivery) sayDelivered(auto);
  else talk.say("");
}

// The same forms and sessions stay mounted on a phone. Views change only on a tap or a link, never because a message
// arrived while someone was writing.
function showDevice(view) {
  deviceTools.dataset.view = view;
  for (const button of deviceButtons) button.setAttribute("aria-pressed", String(button.dataset.view === view));
  for (const pane of deviceTools.querySelectorAll("[data-pane]")) pane.dataset.active = String(pane.dataset.pane === view);
  placeTalk();
  syncInboxQr();
}

function switchDevice(view) {
  if (PLACES[home] === "another-device") home = view;
  showDevice(view);
  if ($("another-device").hidden || location.hash.includes("&to=")) selectTab("another-device");
  deviceTools.scrollIntoView({ block: "start", behavior: "instant" });
  if (shown(talk.element) && !inSight(talk.element)) bringTalk(talk);
}

function selectRole(role) {
  $("earshot-panel").dataset.role = role;
  for (const button of roleButtons) button.setAttribute("aria-pressed", String(button.dataset.role === role));
  placeTalk(PLACES[home] === "earshot" ? role : null);
}

for (const button of deviceButtons) button.addEventListener("click", () => switchDevice(button.dataset.view));
for (const button of roleButtons) button.addEventListener("click", () => selectRole(button.dataset.role));
// Turning a phone can show both panes at once, and with them an inbox address whose code was never drawn.
compact.addEventListener("change", () => {
  placeTalk();
  syncInboxQr();
});
showDevice("inbox");
selectRole("listen");

// ---------------------------------------------------- 3. another device: receive --

function startCountdown(expireAt) {
  clearInterval(countdown);
  const tick = () => {
    const left = Math.max(0, Math.round(expireAt - Date.now() / 1000));
    $("recv-left").textContent = left > 0 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left` : "expired";
    // The time is up before the next read says so: the spinner stops with the clock.
    if (left === 0) inboxEnded(mine);
  };
  tick();
  countdown = setInterval(tick, 1000);
}

// Only the tab's own, explicitly displayed links may go to the service. Live desk, incoming cards and
// Share a link stay local. Auto offers no choices (Admin, 22 December 2026: "auto er auto"), so the one for drawing
// codes here stands in Custom, above Open an inbox, and covers the contact card in Auto too while this page lives.
const QR_ENDPOINT = "https://aisenseapi.com/services/v1/qrcode_encode";
const QR_WAIT_MS = 4000;
const QR_MAX_BYTES = 1024 * 1024;
const qrChoice = $("recv-local-qr");
qrChoice.addEventListener("change", () => {
  // Opting out also stops a drawing in progress. Opting back in never sends an existing address.
  if (qrChoice.checked && (inboxJob || $("recv-qr").dataset.source === "service")) {
    clearInboxQr();
    syncInboxQr();
  }
});

// The reader is about 250 KB. It starts loading with the click that leads to a code, so it can arrive while the inbox
// opens. One that fails to load is asked for again the next time.
let reader = null;
function loadReader() {
  reader ??= import("./aamio/qrcode-jsqr-1.4.0/jsQR.js").then(() => typeof window.jsQR === "function", () => {
    reader = null;
    return false;
  });
  return reader;
}

// Check the actual, flattened pixels before a picture reaches the page. A successful HTTP response
// or a readable code for somebody else's inbox is not a match.
function checkedQr(canvas, text, source) {
  const { width, height } = canvas;
  const frame = canvas.getContext("2d").getImageData(0, 0, width, height);
  const code = window.jsQR(frame.data, width, height, { inversionAttempts: "dontInvert" });
  if (code?.data !== text) throw new Error("QR code did not match.");
  canvas.dataset.source = source;
  return canvas;
}

async function serviceQr(text, signal) {
  const response = await fetch(QR_ENDPOINT, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ payload: text }),
    signal, credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer", redirect: "error",
  });
  if (!response.ok || !response.body) throw new Error("No QR image.");
  // Count decoded bytes even for a compressed or chunked response. Check the PNG dimensions before decoding.
  const chunks = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > QR_MAX_BYTES) throw new Error("QR response too large.");
    chunks.push(value);
  }
  const { qrcode_image: png } = JSON.parse(await new Blob(chunks).text());
  if (typeof png !== "string" || png.length < 32 || !/^[A-Za-z0-9+/]+={0,2}$/.test(png)) throw new Error("No PNG.");
  const header = new DataView(Uint8Array.from(atob(png.slice(0, 32)), ch => ch.charCodeAt(0)).buffer);
  const side = header.getUint32(16);
  if (header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
      header.getUint32(12) !== 0x49484452 || !side || side > 2048 || side !== header.getUint32(20)) {
    throw new Error("Invalid QR image.");
  }
  const image = new Image();
  image.src = "data:image/png;base64," + png;
  await image.decode();
  if (signal.aborted || image.naturalWidth !== side || image.naturalHeight !== side) throw new Error("Invalid QR size.");
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = side;
  canvas.getContext("2d").drawImage(image, 0, 0);
  return checkedQr(canvas, text, "service");
}

async function qrPicture(text, signal, maySend) {
  // Freeze a local choice before any wait. Recheck the view and the session just before sending.
  const local = qrChoice.checked;
  const remote = new AbortController();
  const stop = () => remote.abort();
  const stopped = new Promise(resolve => remote.signal.addEventListener("abort", () => resolve(null), { once: true }));
  signal.addEventListener("abort", stop, { once: true });
  const deadline = performance.now() + QR_WAIT_MS;
  const timer = setTimeout(stop, QR_WAIT_MS);
  try {
    // The service's picture is shown only after the reader has read it back, so without the reader in time the service
    // is not asked. Never leave the buttons locked on a stalled script or image.
    const ready = await Promise.race([loadReader(), stopped]);
    if (signal.aborted) return null;
    if (ready && !local && !qrChoice.checked && !document.hidden && maySend() && performance.now() < deadline) {
      // Aborting fetch alone cannot interrupt image.decode(). The losing job owns no visible elements.
      try {
        const picture = await Promise.race([serviceQr(text, remote.signal), stopped]);
        if (picture && performance.now() < deadline) return picture;
      } catch {
        // One local attempt for the exact same link.
      }
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    stop();
  }
  if (signal.aborted) return null;
  const canvas = document.createElement("canvas");
  drawCode(canvas, text, 8);
  // The tab's own drawing is read back too when the reader is here. On a connection too slow for the reader it is shown
  // as drawn, as before the reader came in, so the card still comes.
  if (typeof window.jsQR !== "function") {
    canvas.dataset.source = "tab";
    return canvas;
  }
  return checkedQr(canvas, text, "tab");
}

function clearInboxQr() {
  inboxJob?.abort();
  inboxJob = null;
  const image = $("recv-qr");
  image.hidden = true;
  image.removeAttribute("src");
  delete image.dataset.source;
  setText($("recv-qr-note"), "");
}

function inboxVisible() {
  return listening() && !document.hidden && $("recv-way").open && shown($("recv-way"));
}

// An open address gets its code when it comes into view: opening it, a change of view and a return to the tab all
// end here, so nobody has to open it again to see the code.
async function syncInboxQr() {
  const image = $("recv-qr");
  if (inboxJob || !image.hidden || !inboxVisible()) return;
  const session = mine;
  const job = inboxJob = new AbortController();
  // The service is asked only while the address is on screen. A code that arrives for the same inbox is kept when the
  // view has changed meanwhile, so it is there on the way back without a second request.
  const current = () => inboxJob === job && mine === session && listening();
  const note = $("recv-qr-note");
  setWaiting(note, "Making a QR code...");
  try {
    const canvas = await qrPicture(`${PAGE}#another-device&to=${session.inbox.w}`, job.signal, () => current() && inboxVisible());
    if (!canvas || !current()) return;
    image.src = canvas.toDataURL("image/png");
    image.dataset.source = canvas.dataset.source;
    image.hidden = false;
    note.textContent = "Scan it with a phone. This page opens there with the address filled in.";
  } catch {
    if (current()) note.textContent = "The QR code could not be drawn here. Copy the address instead.";
  } finally {
    if (inboxJob === job) inboxJob = null;
  }
}

// How a message came, beside its time and its writer: sealed, or whether the signature held, and how much work came
// with it. A sealed message opens only when its signature holds.
function howOf(message) {
  const signed = !message.from ? null : t(message.verified ? mark("verified") : mark("signature not verified"));
  return beside(message.encrypted ? t("sealed") : signed, `pow ${message.met?.pow ?? 0}`);
}

// The spinner stops when the inbox ends. What has been said stays, and the next line opens a new inbox.
function inboxEnded(session, error = null) {
  if (!session || mine !== session || session.ended) return;
  session.ended = true;
  decisions.ended();
  clearInterval(countdown);
  clearInboxQr();
  forgetCard(session, t(error ? mark("Your inbox is offline.") : CARD_OVER));
  $("recv-box").hidden = true;
  $("recv-copy").disabled = true;
  $("recv-w").textContent = "";
  $("recv-confirm").hidden = true;
  $("recv-confirm-w").textContent = "";
  renderCode();
  $("recv-left").textContent = error ? "offline" : "expired";
  const text = error ? together(t("Stopped listening."), explain(error)) : t("The inbox has expired.");
  talk.still(text);
  if (talk.lines().length) talk.note(together(text, writable(peer) && t("Your next message opens a new one."))).sessionNote = true;
  else setText($("recv-state"), (error ? "Stopped listening. " + describe(error) : "The inbox has expired.") + " Open a new one to go on.", error ? "is-bad" : "");
  // A box nobody wrote in has nothing left to show.
  placeTalk();
  keeping.changed();
}

async function listenTo(session) {
  const { signal } = session.stop;
  const open = () => mine === session && !session.ended && !signal.aborted;
  try {
    for await (const message of keepListening(session.client, session.inbox, { after: session.after, signal, open, lost: talk.lost })) {
      if (mine !== session) return;
      // What is kept on the device goes on after this message. Its line is there before anything is saved.
      session.after = message.seq;
      keeping.changed();
      const party = partyOf(message);
      if (decisions.receive(message, party, (question) => {
        tabClient.heardFrom(party.w, message.json);
        heardLine({ who: short(party.key), text: question.words, how: t("signed question"), at: message.at,
          party, post: message.json.post, question });
      })) continue;
      if (party) tabClient.heardFrom(party.w, message.json);
      if (attachments.receive(message, party)) continue;
      if (message.json && Object.hasOwn(message.json, "reaction")) {
        if (party?.sealed && emoji.receive(party, message.json.reaction) && draftId(party) !== draftId(peer)) {
          people.received(party, peer);
          people.show(peer, $("start").hidden);
        }
        continue;
      }
      const question = questionOf(message, party);
      const fish = fishOf(message);
      const words = message.error ? `(${message.error})` : question?.words ?? textOf(message);
      const line = heardLine({ who: message.from ? short(message.from) : party ? t("unsigned, {address}", { address: short(party.w) }) : t("unsigned"),
        text: fish?.starts ? greeting(fish.lang) : words, how: howOf(message), at: message.at, party,
        post: message.json?.post, id: message.json?.chat_id?.length === 26 ? message.json.chat_id : null, question });
      if (party?.sealed && !question && !message.error) bablefish.came(line, party, fish, words);
    }
  } catch (error) {
    if (signal.aborted) return;
    inboxEnded(session, error instanceof AamioError && error.status === 410 ? null : error);
  }
}

// An inbox that still listens is not thrown away on one click: a new one closes it, and what is written to it after
// that is lost (Admin, 13 December 2026: "da mister man den gamle og det blir surr").
function listening() {
  return Boolean(mine && !mine.ended && Date.now() / 1000 < mine.inbox.expireAt);
}

// Every way to open the inbox ends here, inside the exclusive lock its button already holds. Open an inbox gives ten
// minutes and starts a new conversation. Play a card and the first line to someone keep the conversation there is.
const INBOX_SECONDS = 600;
async function startInbox(seconds = INBOX_SECONDS, { keep = false, show = !keep } = {}) {
  const inbox = await openInbox(seconds, { signedOnly: false, gate: { advise: { pow: { bits: 16 } } } });
  $("recv-confirm").hidden = true;
  clearInboxQr();
  if (!keep || (mine && !mine.ended)) decisions.ended({ reset: !keep });
  if (mine) {
    forgetCard(mine);
    mine.stop.abort();
    mine.client.close(mine.inbox).catch(() => {});
    mine = null;
  }
  clearInterval(countdown);
  if (!keep) {
    peer = null;
    lastDelivery = null;
    people.clear();
    emoji.close();
    attachments.clear();
    talk.clear();
    dismiss("talk");
    dismiss("talk-other");
  }
  // An inbox opened for one person's answer is known to that person only, until its address goes elsewhere too.
  attend({ inbox, given: show ? ["anyone"] : [], after: 0 }, show);
}

// The tab listens to an inbox: one it has just opened, or the one that was open when what is kept here was locked.
function attend({ inbox, given, after }, show) {
  mine = { client: tabClient, inbox, stop: new AbortController(), ended: false, given: new Set(given), after };
  $("recv-w").textContent = inbox.w;
  $("recv-copy").textContent = "Copy address";
  $("recv-copy").disabled = false;
  $("recv-key").textContent = short(tabKeys.public);
  $("recv-box").hidden = false;
  $("recv-way").open = show;
  $("recv-open").textContent = "Open a new inbox";
  $("recv-open").className = "try-small-button";
  setText($("recv-state"), "");
  talk.lost(false);
  talk.listening(t("Waiting for messages..."), inbox.expireAt);
  startCountdown(inbox.expireAt);
  renderCode();
  if (show) syncInboxQr();
  listenTo(mine);
  showPeer();
  placeTalk();
}

const openNew = exclusive(async () => {
  home = "inbox";
  loadReader();
  // Someone who keeps their contacts and messages keeps them here as well.
  await startInbox(INBOX_SECONDS, { keep: keeping.on(), show: true });
}, (error) => {
  setText($("recv-state"), "Could not open a new inbox. " + describe(error), "is-bad");
});

$("recv-open").addEventListener("click", () => {
  if (!listening()) { openNew(); return; }
  $("recv-confirm-w").textContent = mine.inbox.w;
  $("recv-confirm-clears").hidden = keeping.on();
  $("recv-confirm").hidden = false;
  $("recv-confirm-no").focus();
});
$("recv-confirm-yes").addEventListener("click", () => openNew());
$("recv-confirm-no").addEventListener("click", () => { $("recv-confirm").hidden = true; $("recv-open").focus(); });

$("recv-way").addEventListener("toggle", () => {
  if ($("recv-way").open && listening()) {
    mine.given.add("anyone");
    syncInboxQr();
  } else if (inboxJob) clearInboxQr();
});
$("recv-copy").addEventListener("click", async () => {
  if (!listening()) return;
  const session = mine;
  session.given.add("anyone");
  try {
    await navigator.clipboard.writeText(session.inbox.w);
    if (mine !== session || !listening()) return;
    $("recv-copy").textContent = "Copied";
  } catch {
    if (mine !== session || !listening()) return;
    $("recv-copy").textContent = "Select it and copy";
  }
  setTimeout(() => ($("recv-copy").textContent = "Copy address"), 1500);
});

// ------------------------------------------------------ 3. another device: send --
//
// The form takes an address and the first line. Once that is delivered, the conversation takes the form's place, and
// the answer comes where the visitor is looking.

for (const id of ["send-to", "send-text"]) {
  $(id).addEventListener("input", () => {
    if ($("send-out").classList.contains("is-bad")) setText($("send-out"), "");
  });
}

$("send-go").addEventListener("click", exclusive(async () => {
  const out = $("send-out");
  const w = $("send-to").value.trim().toLowerCase();
  if (!ADDRESS.test(w)) {
    setText(out, "A write address is 20 characters of a to z and 2 to 7.", "is-bad");
    $("send-to").focus();
    return;
  }
  // The field starts empty with a hint, so an empty one is a message not yet written, never a default text.
  const text = $("send-text").value;
  if (!text.trim()) {
    setText(out, "Write the message to send.", "is-bad");
    $("send-text").focus();
    return;
  }
  const { how, to, said, brief } = await deliver({ key: null, w, sealed: false }, text, (source, values) => setWaiting(out, english(source, values)));
  if (talk.lines().length && !sameParty(peer, to)) talk.note(t("To {address}", { address: w }));
  if (!sameParty(peer, to)) peer = to;
  $("send-to").value = $("send-text").value = "";
  newLetter = false;
  setText(out, "");
  outgoing(to, text, how, null, said);
  lastDelivery = { said, brief };
  sayDelivered(false);
  placeTalk("send");
  bringTalk(talk);
}, (error) => setText($("send-out"), "Stopped. " + describe(error), "is-bad")));

$("send-new").addEventListener("click", () => {
  newLetter = true;
  $("send-form").dataset.linked = "false";
  placeTalk();
  $("send-to").focus();
});

// ------------------------------------------------- 3. another device: a file --
//
// aamio-files 0.5.2 formats 1 (direct) and 3 (encrypted Storage). This tab has an inbox only the
// partner's key may write to, and says where it is in presence, as the program does while it waits. Every frame is
// sealed to the partner, signed, and names that inbox as reply_to, and a frame is taken only when it is verified,
// sealed, from the partner's key, new, and names where to answer. A file is taken only into a folder the visitor
// chose, so "saved" means what it means in the program: written, put in place and read back.

const FILE_SECONDS = 180; // per step, the program's default --timeout
const OFFER_SECONDS = 600; // the longest the program can be told to wait for an offer
const canTake = typeof window.showDirectoryPicker === "function";
const filesClient = new Aamio({ keys: tabKeys });
filesClient.workBudget = PAGE_WORK_SECONDS;
const fileLink = { inbox: null, partner: null, after: 0, seen: new Set(), target: null, timer: null };
let fileFolder = null;
let fileRun = null;

class FileStop extends Error {}

const fileSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

$("files-mine").textContent = filesClient.keys.public;
if (!canTake) {
  $("files-take").hidden = true;
  $("files-take-none").hidden = false;
}

function partnerKey() {
  const key = $("files-partner").value.trim();
  if (!usableKey(key)) throw new FileStop("Write your partner's full public key: 43 characters, as aamio whoami prints it.");
  if (key === filesClient.keys.public) throw new FileStop("That is this tab's own key. Write your partner's key.");
  return key;
}

async function publishFilesPresence() {
  const inbox = fileLink.inbox;
  if (!inbox || inbox.expireAt - Date.now() / 1000 < 10) return;
  await filesClient.presence.publish({ w: inbox.w, tags: [], ttl: 120 });
}

// One inbox per partner, for half an hour, that only the partner's key may write to. Presence names it for two
// minutes at a time and is said again every minute while the inbox lives.
async function filesInbox(partner) {
  const left = fileLink.inbox ? fileLink.inbox.expireAt - Date.now() / 1000 : 0;
  if (fileLink.inbox && fileLink.partner === partner && left > OFFER_SECONDS + 4 * FILE_SECONDS) return fileLink.inbox;
  if (fileLink.inbox) filesClient.close(fileLink.inbox).catch(() => {});
  clearInterval(fileLink.timer);
  fileLink.inbox = null;
  const inbox = await filesClient.open({ ttl: 1800, allow: [partner] });
  if (inbox.allowAnswered !== undefined) {
    filesClient.close(inbox).catch(() => {});
    throw new FileStop("The inbox did not confirm your partner's key. No file was offered.");
  }
  Object.assign(fileLink, { inbox, partner, after: 0, seen: new Set(), target: null });
  try {
    await publishFilesPresence();
  } catch (error) {
    fileLink.inbox = null;
    filesClient.close(inbox).catch(() => {});
    throw error;
  }
  fileLink.timer = setInterval(() => publishFilesPresence().catch(() => {}), 60_000);
  return inbox;
}

async function sendFileFrame(frame) {
  try {
    await filesClient.send(fileLink.target, aamioFiles.bodyOf(frame, fileLink.inbox.w), { encryptTo: fileLink.partner, expect: "open" });
  } catch (error) {
    throw error.status === 410 || error.status === 412 ? new FileStop("Your partner's inbox has closed. Start again when your partner is online.") : error;
  }
}

// What is in the inbox when a take starts came before it: an offer there is passed over, as the program passes it
// over, since its sender may have given up. Returns the transfers passed over.
async function drainFileInbox(signal) {
  const passed = [];
  for (;;) {
    signal.throwIfAborted();
    const page = await filesClient.read(fileLink.inbox, { after: fileLink.after, wait: 0, signal });
    const messages = page.messages || [];
    if (!messages.length) return passed;
    for (const message of messages) {
      if (Number.isInteger(message.seq) && message.seq > fileLink.after) fileLink.after = message.seq;
      const entry = aamioFiles.entryOf(message, fileLink.seen);
      if (message.sha256) fileLink.seen.add(message.sha256);
      const frame = aamioFiles.matchingFrame(entry, fileLink.partner, ["offer"]);
      if (frame) passed.push(frame.id);
    }
  }
}

// The next frame of kinds from the partner, read as the program reads it. A frame is answered where it asks.
async function nextFileFrame(kinds, seconds, agreement, signal) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    if (signal.aborted) throw new FileStop("Stopped.");
    let page;
    try {
      page = await filesClient.read(fileLink.inbox, { after: fileLink.after, wait: Math.max(1, Math.min(5, Math.floor((end - Date.now()) / 1000))), signal });
    } catch (error) {
      if (error instanceof AamioError && error.status === 429) {
        await fileSleep(2000);
        continue;
      }
      if (error instanceof AamioError && error.status === 410) throw new FileStop("This tab's inbox has ended. Start again for a new one.");
      throw error;
    }
    if (signal.aborted) throw new FileStop("Stopped.");
    for (const message of page.messages || []) {
      if (Number.isInteger(message.seq) && message.seq > fileLink.after) fileLink.after = message.seq;
      // Each message is read once: its hash joins seen as soon as its entry is made, since entryOf never adds it.
      const entry = aamioFiles.entryOf(message, fileLink.seen);
      if (typeof message.sha256 === "string") fileLink.seen.add(message.sha256);
      const frame = aamioFiles.matchingFrame(entry, fileLink.partner, kinds, agreement);
      const reply = aamioFiles.replyAddress(entry);
      if (!frame || !reply) continue;
      fileLink.target = reply;
      return frame;
    }
  }
  throw new FileStop(`Nothing came from your partner in ${seconds >= 120 ? Math.round(seconds / 60) + " minutes" : seconds + " seconds"}.`);
}

async function sendFile(signal) {
  const out = $("files-send-out");
  const partner = partnerKey();
  const file = $("files-file").files[0];
  if (!file) throw new FileStop("Choose the file to send.");
  aamioFiles.nameOnDisk(file.name);
  const wire = aamioFiles.protocol(file.size);
  setWaiting(out, "Checking the file on this device...");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const offer = await wire.offer(file.name, bytes);
  setText(out, "Check the full key with your partner before offering this file.");
  if (!await reviewFile(offer, partner, signal, false)) {
    setText(out, "Cancelled before sending an offer.");
    return;
  }
  const options = offer.v === 3 ? aamioFiles.approveStorage(offer, partner, signal) : undefined;
  setWaiting(out, "Opening this tab's inbox and looking your partner up...");
  await filesInbox(partner);
  const target = await filesClient.presence.find(partner);
  if (!target) {
    throw new FileStop("Your partner is not online right now. Start aamio-files receive there, or Wait for an offer on the other page, then offer again.");
  }
  fileLink.target = target;
  signal.throwIfAborted();
  await sendFileFrame(offer);
  setWaiting(out, `Offer sent: ${offer.name} (${offer.size.toLocaleString("en")} bytes), transfer ${offer.id}. Waiting for your partner's answer...`);
  const decision = await nextFileFrame(options ? ["accept", "decline", "saved"] : ["accept", "decline"], FILE_SECONDS, offer, signal);
  if (decision.kind === "decline") {
    setText(out, "Your partner declined. No file content was sent.", "is-bad");
    return;
  }
  if (decision.kind === "saved") {
    setText(out, `Your partner already has a checked copy of ${offer.name}. Nothing was uploaded. SHA-256 ${offer.sha256}`, "is-ok");
    return;
  }
  setWaiting(out, options ? "Accepted. Encrypting and uploading to AI SENSE Storage..." : "Accepted. Sealing the file...");
  let packet;
  try {
    signal.throwIfAborted();
    packet = await wire.pack(bytes, offer, options);
    signal.throwIfAborted();
  } catch (error) {
    await sendFileFrame(wire.control("cancel", offer)).catch(() => {});
    if (options) throw new FileStop("Could not finish the encrypted upload. No file key was sent.");
    throw error;
  }
  await sendFileFrame(packet);
  setWaiting(out, options ? "Uploaded. The storage reference and file key were sent sealed. Waiting for the receipt..."
    : "Sent, sealed to your partner's key. Waiting for the receipt...");
  let result;
  try {
    result = await nextFileFrame(["saved", "failed"], FILE_SECONDS, offer, signal);
  } catch (error) {
    throw new FileStop(`The file content was sent. Saving is unconfirmed. ${error.message}`);
  }
  const saved = result.kind === "saved";
  const look = saved ? "is-ok" : "is-bad";
  const words = saved ? `Saved by your partner: ${offer.name}, SHA-256 ${offer.sha256}.` : "Your partner could not save and check the file.";
  setText(out, words, look);
  if (saved) arrive("receipt", { tab: "files", title: "Your partner saved the file", words: offer.name, element: out, go: lead("files", out) });
  // The partner has answered, and fetches the encrypted copy no more.
  if (options) setText(out, `${words} ${aamioFiles.copyWords(await aamioFiles.removeCopy(packet))}`, look);
}

function reviewFile(offer, partner, signal, receiving) {
  signal.throwIfAborted();
  const large = offer.v === 3;
  const prefix = receiving ? "files-offer" : "files-review";
  const box = $(prefix);
  const yes = $(receiving ? "files-save" : "files-approve");
  const no = $(receiving ? "files-decline" : "files-cancel");
  $(prefix + "-text").textContent = [
    (receiving ? "From " : "To ") + partner, `${offer.name} · ${offer.size.toLocaleString("en")} bytes`,
    "SHA-256 " + offer.sha256, "Transfer " + offer.id,
    ...(receiving ? [`Save to ${fileFolder.name}/${offer.name}`] : []),
    large ? "AI SENSE Storage sees IP addresses, sizes and times. Only encrypted bytes go there, for up to 24 hours or three downloads."
      + (receiving ? "" : " When your partner's device confirms receipt, this tab tries to delete them.") + " Approve this transfer only?"
      : "Direct, through the sealed inbox.",
  ].join("\n");
  yes.textContent = large ? (receiving ? "Approve and save" : "Approve and offer")
    : (receiving ? "Save the file" : "Offer the file");
  return new Promise((resolve, reject) => {
    const abort = () => done(null);
    const timer = receiving ? setTimeout(abort, FILE_SECONDS * 1000) : null;
    const done = (value) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      box.hidden = true;
      unread("files", false);
      dismiss("offer");
      yes.onclick = null;
      no.onclick = null;
      if (value === null) reject(new FileStop(signal.aborted ? "Stopped." : "The offer expired. Ask for a new one."));
      else resolve(value);
    };
    box.hidden = false;
    if (receiving) {
      arrive("offer", { tab: "files", title: "A file is offered to you", words: `${offer.name}, ${offer.size.toLocaleString("en")} bytes`,
        element: box, go: lead("files", box) });
    } else bring(box);
    yes.onclick = () => done(true);
    no.onclick = () => done(false);
    signal.addEventListener("abort", abort, { once: true });
    if (!receiving || inSight(box)) no.focus({ preventScroll: true });
  });
}

async function takeFile(signal) {
  const out = $("files-take-out");
  if (!fileFolder) throw new FileStop("Choose the folder the file goes to first.");
  // Asked first, while the click still counts as the visitor's.
  if ((await fileFolder.queryPermission({ mode: "readwrite" })) !== "granted"
      && (await fileFolder.requestPermission({ mode: "readwrite" })) !== "granted") {
    throw new FileStop("The browser did not let this page write to the folder.");
  }
  const partner = partnerKey();
  setWaiting(out, "Opening this tab's inbox and saying where it is...");
  await filesInbox(partner);
  const passed = await drainFileInbox(signal);
  setText(out, `Waiting up to ten minutes for an offer from ${short(partner)}, and your partner can find this tab now.`
    + (passed.length ? ` ${passed.length === 1 ? "An offer that" : passed.length + " offers that"} came before you started waiting ${passed.length === 1 ? "was" : "were"} passed over; the sender can offer again.` : ""));
  const offer = aamioFiles.inspectOffer(await nextFileFrame(["offer"], OFFER_SECONDS, null, signal));
  const wire = aamioFiles.protocol(offer.size);
  if (offer.v === 3 && offer.provider !== "aisense") {
    await sendFileFrame(wire.control("decline", offer));
    throw new FileStop("Declined. For large files this page supports only AI SENSE Storage.");
  }
  setText(out, "An offer has come. Save the file, or decline it.");
  if (!await reviewFile(offer, partner, signal, true)) {
    await sendFileFrame(wire.control("decline", offer));
    setText(out, "Declined. Your partner has been told, and no file content was sent.");
    return;
  }
  let options, present;
  try {
    if (offer.v === 3) options = aamioFiles.approveStorage(offer, partner, signal);
    present = await aamioFiles.alreadySaved(fileFolder, offer);
    signal.throwIfAborted();
  } catch (error) {
    await sendFileFrame(wire.control("decline", offer)).catch(() => {});
    throw error;
  }
  if (options && present) {
    await sendFileFrame(wire.control("saved", offer));
    setText(out, "Your existing file matched. A signed receipt was sent without downloading another copy.", "is-ok");
    return;
  }
  await sendFileFrame(wire.control("accept", offer));
  setWaiting(out, "Accepted. Waiting for the file...");
  const packet = await nextFileFrame(["data", "cancel"], FILE_SECONDS, offer, signal);
  if (packet.kind === "cancel") throw new FileStop("The sender stopped before the file content was sent.");
  let stored;
  try {
    if (options) setWaiting(out, "Downloading and checking the encrypted file...");
    const opened = await wire.unpack(offer, packet, options);
    signal.throwIfAborted();
    stored = await aamioFiles.store(fileFolder, offer, options ? opened : opened.bytes, signal);
    signal.throwIfAborted();
  } catch (error) {
    await sendFileFrame(wire.control("failed", offer)).catch(() => {});
    if (options && !(error instanceof aamioFiles.Invalid)) throw new FileStop("Could not download, save and check the encrypted file.");
    throw error;
  }
  try {
    await sendFileFrame(wire.control("saved", offer));
  } catch {
    throw new FileStop("The file was saved and checked, but the receipt could not be confirmed.");
  }
  setText(out, `${stored.again ? "The same file was already there: " : "Saved and checked: "}${fileFolder.name}/${offer.name}, SHA-256 ${offer.sha256}. The receipt has gone to your partner.`, "is-ok");
}

// One transfer at a time in this tab. The other tests stay open: a wait for an offer can last ten minutes.
function fileRunner(out, stopButton, flow) {
  return async () => {
    if (fileRun) return;
    const stop = new AbortController();
    fileRun = { stop };
    const controls = [$("files-partner"), $("files-file"), $("files-folder")];
    for (const control of controls) control.disabled = true;
    $("files-send").disabled = true;
    $("files-wait").disabled = true;
    stopButton.hidden = false;
    setText(out, "");
    try {
      await flow(stop.signal);
    } catch (error) {
      const said = stop.signal.aborted ? "Stopped. Check with your partner before retrying."
        : error instanceof FileStop || error instanceof aamioFiles.Invalid ? error.message : "Stopped. " + describe(error);
      setText(out, said, "is-bad");
      if (!stop.signal.aborted) arrive("files", { tab: "files", title: "The file exchange stopped", words: said, element: out, go: lead("files", out) });
    } finally {
      fileRun = null;
      for (const control of controls) control.disabled = false;
      stopButton.hidden = true;
      $("files-offer").hidden = true;
      dismiss("offer");
      $("files-send").disabled = false;
      $("files-wait").disabled = !fileFolder;
    }
  };
}

$("files-send").addEventListener("click", fileRunner($("files-send-out"), $("files-send-stop"), sendFile));
$("files-wait").addEventListener("click", fileRunner($("files-take-out"), $("files-wait-stop"), takeFile));
for (const id of ["files-send-stop", "files-wait-stop"]) $(id).addEventListener("click", () => fileRun?.stop.abort());

$("files-folder").addEventListener("click", async () => {
  try {
    const chosen = await window.showDirectoryPicker({ id: "aamio-files", mode: "readwrite" });
    if (fileRun) return;
    fileFolder = chosen;
    $("files-folder-name").textContent = fileFolder.name;
    $("files-wait").disabled = Boolean(fileRun);
  } catch (error) {
    if (error?.name !== "AbortError") setText($("files-take-out"), "The folder could not be opened. " + (error?.message ?? ""), "is-bad");
  }
});

// Keep the original value selectable even when the browser denies clipboard access.
function bindCopy(button, source, reveal) {
  const label = button.textContent;
  let reset;
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(source.textContent);
      button.textContent = "Copied";
    } catch {
      if (reveal) reveal();
      const range = document.createRange();
      range.selectNodeContents(source);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      button.textContent = "Copy manually";
    }
    clearTimeout(reset);
    reset = setTimeout(() => (button.textContent = button.dataset.copyLabel || label), 2000);
  });
}
bindCopy($("files-copy"), $("files-mine"));

// ---------------------------------------------------- 3. from your own code --

const CODE = {
  agent: (w) => [
    "# Any MCP client that takes a remote server. No account, no API key:",
    "https://aamio.at/mcp",
    "",
    "# In Claude Code:",
    "claude mcp add --transport http aamio https://aamio.at/mcp",
    "",
    "# Then ask the agent:",
    `Use the aamio_send tool to send "hello from an agent" to the aamio address ${w}.`,
    "",
    "# The message arrives above as unsigned, pow 0. aamio's MCP endpoint holds no",
    "# keys and does no work, so an agent with only MCP tools can write to an inbox",
    "# that advises work, like this one, and is refused by one that requires it.",
  ].join("\n"),
  node: (w) => [
    'import { Aamio, Keys } from "aamio";',
    "",
    "const me = new Aamio({ keys: Keys.generate() });",
    `const sent = await me.send("${w}", { text: "hello from Node" });`,
    "console.log(sent.met); // { pow: 16 }, the work was done before sending",
  ].join("\n"),
  php: (w) => [
    "use Aamio\\Client;",
    "use Aamio\\Keys;",
    "",
    "$client = new Client('https://aamio.at', Keys::generate());",
    `$sent = $client->send('${w}', ['text' => 'hello from PHP'], true);`,
    "// $sent['body']['met']['pow'] is 16, the work was done in PHP before sending",
  ].join("\n"),
  curl: (w) => [
    `curl -X POST https://aamio.at/${w} \\`,
    "  -H 'Content-Type: text/plain' \\",
    "  -d 'hello from curl'",
    "",
    "# Unsigned and without work. This inbox asks for work but refuses no one,",
    "# so the message arrives and shows as unsigned, pow 0.",
  ].join("\n"),
  install: () => [
    "npm install aamio                        # JavaScript",
    "pip install aamio                        # Python",
    "composer require aisenseapi/aamio        # PHP 8.1",
    "go get github.com/aisenseapi/aamio-go    # Go 1.26",
    "cargo add aamio                          # Rust",
    "at.aamio:aamio                           # Maven Central: Java, Kotlin, Scala",
    "dotnet add package Aamio                 # .NET 8 and later: C#, F#, Visual Basic",
  ].join("\n"),
};
let codeChoice = "agent";

function renderCode() {
  $("code-out").textContent = CODE[codeChoice](listening() ? mine.inbox.w : "<address>");
  document.querySelectorAll("#code-tabs button").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.code === codeChoice));
  });
}

document.querySelectorAll("#code-tabs button").forEach((button) => {
  button.addEventListener("click", () => {
    codeChoice = button.dataset.code;
    renderCode();
  });
});
renderCode();


// ---------------------------------------------------------------- earshot --
//
// Pairing by sound with the card of the Earshot add-on (https://aamio.at/docs/addons#card): the
// write address of a scope, an end that is the end of the inbox for replies, and this tab's public key, made into sound by the
// AI SENSE audio endpoints with frequency hopping in the band the visitor picks, and heard in any of
// the three. The scope's key stays in this tab. Whoever hears the card can post into the scope, and
// this tab reads the scope with the key and shows the posts as text. A card on its own is unverified.

const AUDIO = "https://aisenseapi.com/services/v1/";
const CARD_SECONDS = 3600;
// A card is never made for an inbox that ends sooner than this: the listener needs time to hear it and post.
const MIN_CARD_SECONDS = 120;
const clockTime = (seconds) => new Date(seconds * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
// A signed card plays for up to 17 seconds, a second of quiet, then its proof in the band above for about 15 more,
// so listening runs to 40 seconds and waits 2.5 seconds of quiet before it stops, past the gap before the proof.
const LISTEN_SECONDS = 40;
const QUIET_SECONDS = 2.5;
// The words offered for the first line to whoever played the card.
const HEARD_WORDS = "Hello, I heard your card.";
let played = null;
let heard = null;

const bandHelp = $("earshot-help");
function showBandHelp(open) {
  bandHelp.setAttribute("aria-expanded", String(open));
  $("earshot-band-help").hidden = !open;
}
bandHelp.addEventListener("click", () => showBandHelp($("earshot-band-help").hidden));
$("earshot-player").addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("earshot-band-help").hidden) {
    showBandHelp(false);
    bandHelp.focus();
  }
});

async function audioRequest(path, options) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (options.signal?.aborted) cancel();
  options.signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(AUDIO + path, { ...options, signal: controller.signal, credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer" });
    if (!response.ok) {
      let said = "";
      try {
        const body = await response.json();
        said = [body.error, body.fix].filter((part) => typeof part === "string").join(" ");
      } catch {
        said = "";
      }
      throw failure("The audio endpoint answered HTTP {status}.{words}", { status: response.status, words: said && " " + said }, { status: response.status });
    }
    return response;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", cancel);
  }
}

async function cardSound(card, band, encoding = "utf8") {
  const response = await audioRequest("audio_encode", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "audio/wav" },
    body: JSON.stringify({ data: card, input_encoding: encoding, mode: band }),
  });
  return response.blob();
}

async function playSound(sound) {
  const url = URL.createObjectURL(sound);
  const audio = new Audio(url);
  try {
    await audio.play();
    await new Promise((resolve, reject) => {
      audio.addEventListener("ended", resolve, { once: true });
      audio.addEventListener("error", () => reject(failure("The browser could not play the sound.")), { once: true });
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

// What has been done takes less room, so the conversation has it: the card's controls until it has played, the way to
// play it again until someone answers, and after that one line above the conversation.
function playerStep(step) {
  $("earshot-player").dataset.step = step;
  $("earshot-player-tools").open = step !== "talking";
}

const watchingText = (state) => state.seen ? "" : `The card has played. Waiting for one or more other devices until ${clockTime(state.expires)}...`;

function showWatching(state) {
  const text = watchingText(state);
  if (text) setWaiting($("earshot-play-out"), text);
  else setText($("earshot-play-out"), "");
}

function showPost(state, post) {
  if (played !== state || !post || typeof post.text !== "string") return;
  const key = usableKey(post.key) ? post.key : null;
  state.seen++;
  playerStep("talking");
  showWatching(state);
  // The first answer to a post is sealed to the key that signed it.
  heardLine({ who: key ? short(key) : t("unsigned"), text: wordsOf(post), how: t("through your card"), party: key && ADDRESS.test(post.w) ? { key, w: post.w, sealed: true, post } : null });
}

async function watchScope(state) {
  const out = $("earshot-play-out");
  state.watching = true;
  $("earshot-again").hidden = false;
  $("earshot-stop").hidden = false;
  if (!state.seen) playerStep("waiting");
  showWatching(state);
  let after = state.after || 0;
  const find = (soon) => state.client.board.find({ scopeKey: state.scopeKey, after,
    wait: soon ? 1 : Math.max(1, Math.min(25, Math.floor(state.expires - Date.now() / 1000))) }, { signal: state.stop.signal });
  const lost = (gone) => {
    if (gone) setText(out, "No connection to aamio right now. Trying again...", "is-bad");
    else showWatching(state);
  };
  try {
    for await (const page of reads(find, () => played === state && !state.stop.signal.aborted && Date.now() / 1000 < state.expires, lost)) {
      for (const post of Array.isArray(page.posts) ? page.posts : []) showPost(state, post);
      if (Number.isInteger(page.next) && page.next > after) after = state.after = page.next;
    }
    if (played === state) setText(out, state.stop.signal.aborted ? "Stopped watching the card's scope." : "The card has expired. Play a new one to go on.");
  } catch (error) {
    if (played === state) {
      if (state.stop.signal.aborted) setText(out, "Stopped watching the card's scope.");
      else setText(out, "Stopped watching the card's scope. " + describe(error), "is-bad");
    }
  } finally {
    state.watching = false;
    if (played === state) {
      $("earshot-stop").hidden = true;
      // After an error Play again plays the card and watches again; after Stop or the end it has nothing to do.
      if (state.stop.signal.aborted || Date.now() / 1000 >= state.expires) {
        $("earshot-again").hidden = true;
        playerStep("ready");
      }
    }
  }
}

const NO_INBOX = mark("Could not open an inbox for replies.");
// Auto and QR & Sound share what follows. Each place has it in its own language.
const wordsAt = (place) => (place.closest("[data-words]") ? t : english);

// Play and Play again use the inbox that listens, or open one that lasts until the card ends, an hour for a new card.
// They never close an inbox that listens. The inbox's end is the card's end, so the page shows one clock.
async function playerInbox(out, until = Math.floor(Date.now() / 1000) + CARD_SECONDS) {
  if (!listening()) {
    setWaiting(out, wordsAt(out)(mark("Opening an inbox for replies...")));
    try {
      await startInbox(Math.max(60, Math.ceil(until - Date.now() / 1000)), { keep: true });
    } catch (error) {
      throw Object.assign(new Error(`${NO_INBOX} ${describe(error)}`), { words: () => together(t(NO_INBOX), explain(error)) });
    }
  }
  return Math.floor(mine.inbox.expireAt);
}

// The card has played or is shown, so the box waits there for whoever heard or scanned it. Someone from before is not
// written to by mistake.
function awaitListener(at = "play") {
  if (!listening()) return;
  mine.given.add("anyone");
  if (talk.lines().length) talk.note(t(at === "start" ? mark("You showed your contact card.") : mark("You played a card.")));
  peer = null;
  showPeer();
  talk.say("");
  talk.listening(t("Waiting for one or more other devices..."), mine.inbox.expireAt);
  placeTalk(at);
}

// Show the parsed fields by default. Never reconstruct the original card from them.
function cardDetails(raw) {
  const box = raw.closest(".try-snippet");
  const fields = box.querySelector("dl");
  const [showFields, showRaw] = box.querySelectorAll("[aria-pressed]");
  function switchView(asRaw) {
    fields.hidden = asRaw;
    raw.hidden = !asRaw;
    showFields.setAttribute("aria-pressed", String(!asRaw));
    showRaw.setAttribute("aria-pressed", String(asRaw));
  }
  showFields.addEventListener("click", () => switchView(false));
  showRaw.addEventListener("click", () => switchView(true));
  bindCopy(box.querySelector(".try-copy"), raw, () => switchView(true));

  return (text, card) => {
    showRaw.textContent = card.device ? "Poke link" : "Raw";
    const button = box.querySelector(".try-copy");
    button.textContent = button.dataset.copyLabel = card.device ? "Copy poke link" : "Copy card";
    // Wrap at field boundaries without adding whitespace to the original URI.
    raw.replaceChildren(...text.split(/(?=[?&])/).map((part) => {
      const split = part.search(/[\/=]/) + 1;
      const group = document.createElement("span");
      const prefix = document.createElement("b");
      prefix.textContent = part.slice(0, split);
      group.append(prefix, part.slice(split));
      return group;
    }));
    fields.replaceChildren();
    const expiry = new Date(card.expires_at * 1000).toISOString().slice(0, 19).replace("T", " ") + " UTC";
    for (const [field, value] of [
      ["name", card.name], [card.device ? "inbox" : "scope", card.address], ["expires", expiry],
      ["via", card.via?.join(", ")], ["key", card.key],
    ]) {
      if (!value) continue;
      const label = document.createElement("dt");
      const content = document.createElement("dd");
      label.textContent = field;
      content.dataset.field = field;
      content.textContent = value;
      fields.append(label, content);
    }
    switchView(false);
  };
}
const showSentCard = cardDetails($("earshot-card"));
const showHeardCard = cardDetails($("earshot-heard-card"));

// A CZ01 goes straight to an inbox. It never creates a board scope or a public post.
$("earshot-device-play").addEventListener("click", exclusive(async () => {
  const out = $("earshot-play-out");
  selectRole("play");
  const end = await playerInbox(out, Math.floor(Date.now() / 1000) + 600);
  const thread = mine.inbox;
  const expires = Math.min(end, Math.floor(Date.now() / 1000) + 600);
  if (expires - Date.now() / 1000 < MIN_CARD_SECONDS) throw new Error("Open a new inbox before playing a device contact.");
  const packet = makeDevicePacket(tabClient.keys, thread.w, expires);
  setWaiting(out, "Preparing the signed device contact...");
  mine.given.add("anyone");
  const sound = await cardSound(btoa(String.fromCharCode(...packet)), $("earshot-band").value, "base64");
  if (!listening() || mine.inbox !== thread) throw new Error("The inbox has ended. Play a fresh contact.");
  if (expires <= Date.now() / 1000) throw new Error("The device contact has expired. Play a fresh one.");
  if (played) played.stop.abort();
  played = null;
  $("earshot-again").hidden = $("earshot-stop").hidden = true;
  playerStep("ready");
  showSentCard($("poke-link").textContent, { name: "CZ01", device: true, address: thread.w, key: tabClient.keys.public, expires_at: expires });
  $("earshot-sent-details").hidden = false;
  $("earshot-sent-details").open = true;
  setWaiting(out, "Playing the signed contact...");
  awaitListener();
  await playSound(sound);
  setText(out, "CZ01 played. Compare the key on each device. The contact expires at " + clockTime(expires) + ".", "is-ok");
}, (error) => setText($("earshot-play-out"), "Stopped. " + describe(error), "is-bad")));

$("earshot-play").addEventListener("click", exclusive(async () => {
  const out = $("earshot-play-out");
  selectRole("play");
  showBandHelp(false);
  // The card names the tab's key, which signs the answers too, and ends when the inbox for replies ends.
  const expires = await playerInbox(out);
  if (expires - Date.now() / 1000 < MIN_CARD_SECONDS) {
    throw new Error(`Your inbox ends at ${clockTime(expires)}, too soon for a new card. Open a new inbox, then play.`);
  }
  const client = tabClient;
  const scopeKey = randomScopeKey();
  const made = makeCard({ address: scopeAddress(scopeKey), name: "try-aamio", expires, key: client.keys.public });
  if (!made.card) throw new Error(`The card could not be made (${made.refused}).`);
  const band = $("earshot-band").value;
  setWaiting(out, "Turning the card into sound...");
  const sound = await cardSound(made.card, band);
  const state = { client, scopeKey, expires, card: made.card, sound, band, stop: new AbortController(), seen: 0 };
  if (!listening()) throw new Error("The inbox has ended. Play a new card to open one for replies.");
  if (played) played.stop.abort();
  played = state;
  showSentCard(made.card, readCard(made.card).card);
  $("earshot-sent-details").hidden = false;
  $("earshot-sent-details").open = false;
  setWaiting(out, "Playing the card...");
  await playSound(sound);
  awaitListener();
  watchScope(state);
}, (error) => setText($("earshot-play-out"), "Stopped. " + describe(error), "is-bad")));

function canReplay(state) {
  if (!state || played !== state || state.stop.signal.aborted) return false;
  if (Date.now() / 1000 >= state.expires) {
    $("earshot-again").hidden = true;
    playerStep("ready");
    setText($("earshot-play-out"), "The card has expired. Play a new one to go on.");
    return false;
  }
  return true;
}

$("earshot-again").addEventListener("click", exclusive(async () => {
  const state = played;
  if (!canReplay(state)) return;
  // A card can outlive its inbox. Reopen only on a click, with the key on the card.
  await playerInbox($("earshot-play-out"), state.expires);
  if (!canReplay(state)) return;
  const band = $("earshot-band").value;
  if (band !== state.band) {
    setWaiting($("earshot-play-out"), "Turning the card into sound in the new band...");
    state.sound = await cardSound(state.card, band);
    if (!canReplay(state)) return;
    state.band = band;
  }
  setWaiting($("earshot-play-out"), "Playing the card again...");
  await playSound(state.sound);
  if (!canReplay(state)) return;
  if (!state.seen) talk.listening(t("Waiting for one or more other devices..."), mine.inbox.expireAt);
  if (state.watching) showWatching(state);
  else watchScope(state);
}, (error) => setText($("earshot-play-out"), "Stopped. " + describe(error), "is-bad")));

$("earshot-stop").addEventListener("click", () => {
  if (!played) return;
  played.stop.abort();
  $("earshot-stop").hidden = true;
  $("earshot-again").hidden = true;
  playerStep("ready");
  setText($("earshot-play-out"), "Stopped watching the card's scope.");
});

// The microphone through the capture worklet of the audio pages: it stops by itself a moment after
// the tones end, and the PCM goes to the decoder as WAV. Nothing is recorded before the click.
async function recordCard(out, prefix = "earshot", signal) {
  hush();
  const control = (part) => $(prefix + "-" + part);
  const say = wordsAt(out);
  const stop = control("listen-stop");
  const cancel = control("listen-cancel");
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !AudioContextClass || !window.AudioWorkletNode) {
    throw failure("Listening needs HTTPS and a browser that lets a page record from the microphone.");
  }
  let context;
  try {
    context = new AudioContextClass({ sampleRate: 48000 });
  } catch {
    context = new AudioContextClass();
  }
  let stream = null;
  const release = () => {
    if (stream) for (const track of stream.getTracks()) track.stop();
    if (context.state !== "closed") context.close().catch(() => {});
  };
  signal?.addEventListener("abort", release, { once: true });
  try {
    await context.resume();
    await context.audioWorklet.addModule("/assets/audio-capture-worklet.js?v=20261215a");
    if (signal?.aborted) return null;
    setText(out, say(mark("Allow the microphone. Listening starts when the browser is ready.")));
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false }, video: false });
    // The visitor can leave Auto while the browser's permission prompt is still open.
    if (signal?.aborted) return null;
    const rate = context.sampleRate;
    if (rate !== 44100 && rate !== 48000) throw failure("This microphone does not give 44.1 or 48 kHz audio.");
    const node = new AudioWorkletNode(context, "audio-data-capture", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { method: "fsk", mode: "auto" } });
    const source = context.createMediaStreamSource(stream);
    const mute = context.createGain();
    mute.gain.value = 0;
    source.connect(node);
    node.connect(mute);
    mute.connect(context.destination);
    const chunks = [];
    let samples = 0;
    let heardState = "none";
    const showTones = (state) => {
      control("tones").dataset.state = state;
      control("tones").textContent = say({ none: mark("No tones yet"), hearing: mark("Hearing tones"), pause: mark("Waiting for more tones"), ended: mark("Tones ended") }[state]);
    };
    control("level").value = 0;
    control("elapsed").textContent = `0.0 / ${LISTEN_SECONDS} s`;
    showTones("none");
    control("meter").hidden = false;
    const cancelled = await new Promise((resolve) => {
      let done = false;
      const finish = (discard) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        stop.removeEventListener("click", stopHere);
        cancel.removeEventListener("click", cancelHere);
        signal?.removeEventListener("abort", cancelHere);
        resolve(discard);
      };
      const stopHere = () => finish(false);
      const cancelHere = () => finish(true);
      const timer = setTimeout(stopHere, LISTEN_SECONDS * 1000);
      stop.addEventListener("click", stopHere);
      cancel.addEventListener("click", cancelHere);
      signal?.addEventListener("abort", cancelHere);
      stop.hidden = cancel.hidden = false;
      node.port.onmessage = (event) => {
        if (event.data.limit) return finish(false);
        if (done || !event.data.pcm) return;
        chunks.push(event.data.pcm);
        samples += event.data.pcm.length;
        control("level").value = meterValue(event.data.level || 0);
        control("elapsed").textContent = `${(samples / rate).toFixed(1)} / ${LISTEN_SECONDS} s`;
        const state = toneState(event.data.toneSamples, event.data.lastToneSample, samples, rate, QUIET_SECONDS);
        if (state !== heardState) {
          heardState = state;
          showTones(state);
          if (state === "hearing") setWaiting(out, say(mark("Hearing tones. Keep both devices still until the sound stops...")));
        }
        const ended = event.data.toneSamples >= rate && samples - event.data.lastToneSample >= rate * QUIET_SECONDS;
        if (ended || samples >= rate * LISTEN_SECONDS) finish(false);
      };
      setWaiting(out, say(mark("Listening. Play the card on the other device now...")));
      if (prefix === "start") bring(out);
    });
    node.port.onmessage = null;
    source.disconnect();
    node.disconnect();
    if (heardState === "hearing" || heardState === "pause") showTones("ended");
    if (cancelled) return null;
    if (!samples) throw failure("Nothing was recorded.");
    return wavFromChunks(chunks, rate);
  } finally {
    if (!signal?.aborted) stop.hidden = cancel.hidden = true;
    signal?.removeEventListener("abort", release);
    release();
  }
}

const decodeHeaders = { "Content-Type": "audio/wav", Accept: "application/json" };
async function decodeRecording(wav, signal) {
  const response = await audioRequest("audio_decode/auto", { method: "POST", headers: decodeHeaders, body: wav, signal });
  return response.json();
}

function heardSummary(card) {
  const parts = [];
  if (card.ended) parts.push("The expiry time has passed. Allow two minutes for differences between clocks.");
  const other = (card.via || []).filter((medium) => medium.split(":")[0] !== "internet");
  if (other.length) parts.push(`It also names ${other.map((medium) => medium.split(":")[0]).join(" and ")}, which this tab cannot use.`);
  parts.push(card.verified ? "It carries a proof that its key made it."
    : card.proofUnknown ? "The proof could not be checked, so this card is unverified."
    : card.key ? "No proof was heard, so this card is unverified." : "It names no key, so it is unverified.");
  return parts.join(" ");
}

function listenStep(step) {
  $("earshot-heading").textContent = step === "received" ? "Card received" : "Listen for a card";
  $("earshot-setup").hidden = step !== "ready";
  $("earshot-listen").hidden = step !== "ready";
  $("earshot-meter").hidden = true;
  $("earshot-heard").hidden = step !== "received";
  $("device-check").hidden = step !== "received" || !heard?.device;
  if (step !== "received") $("device-owner").textContent = "";
}

$("earshot-reset").addEventListener("click", () => {
  heard = null;
  // The words for a card nobody answered go with the card. A conversation that has begun stays.
  if (peer?.device || (peer?.card && !peer.postId)) {
    peer = null;
    if (talk.field.value === HEARD_WORDS) talk.field.value = "";
    showPeer();
    placeTalk();
  }
  closeReview("sound");
  listenStep("ready");
  setText($("earshot-listen-out"), "");
  $("earshot-listen").focus({ preventScroll: true });
});

function checkDeviceTime(contact) {
  if (contact.expires_at > Date.now() / 1000) return;
  throw contact.scanned ? failure("This contact card has expired. Ask for a new one.") : failure("Device contact expired. Listen for a new one.");
}

$("device-write").addEventListener("click", exclusive(async () => {
  if (!heard?.device) throw new Error("Listen for a device contact first.");
  checkDeviceTime(heard);
  $("device-check").hidden = true;
  converse("listen", { key: heard.key, w: heard.address, sealed: true, device: heard }, {
    help: t("Your message goes sealed to the Cardputer. The device gets an address for replies.") });
}, (error) => setText($("earshot-listen-out"), describe(error), "is-bad")));

$("earshot-listen").addEventListener("click", exclusive(async () => {
  const out = $("earshot-listen-out");
  heard = null;
  selectRole("listen");
  closeReview("sound");
  listenStep("recording");
  const wav = await recordCard(out);
  if (wav === null) {
    listenStep("ready");
    setText(out, "Cancelled. The recording was discarded, and nothing was sent.");
    return;
  }
  setWaiting(out, "Reading the card...");
  const answer = await decodeRecording(wav);
  const bytes = decodedBytes(answer);
  const device = readDevicePacket(bytes, verify, tabClient.keys.public);
  if (device) {
    heard = device;
    const link = "https://poke.aamio.at/" + hashPrefix(device.key) + "#key=" + device.key;
    showHeardCard(link, device);
    $("earshot-received-details").open = false;
    $("earshot-summary").textContent = "CZ01 gives a short-lived inbox. Save the public poke link separately if the device keeps this key and listens for pokes.";
    $("device-owner").textContent = device.key;
    listenStep("received");
    $("earshot-heading").textContent = "Signed device contact";
    setText(out, "CZ01 signature verified. The contact expires at " + clockTime(device.expires_at) + ".", "is-ok");
    arrive("card", { tab: "earshot", title: "Signed device contact", words: "Compare the key before writing.", action: "Open",
      element: $("device-check"), go: leadToReceiver });
    return;
  }
  const again = "Play the card again, closer or a little louder.";
  let text;
  try {
    text = decodedText(bytes);
  } catch (error) {
    const heardAs = answer && typeof answer.mode === "string" && Number.isInteger(answer.byte_length)
      ? ` It was heard in the ${answer.mode} band as ${answer.byte_length} bytes.` : "";
    throw new Error(`${error.message}${heardAs} ${again}`);
  }
  const read = readCard(text);
  if (!read.card) throw new Error(`What was heard is not an Earshot card (${read.notUnderstood}). ${again}`);
  const use = usableCard(read.card);
  if (!use.ok) {
    throw new Error(use.refused === "no_end" ? "The card names no end, so it is not used."
      : "The card's end passed more than two minutes ago, so it is not used.");
  }
  // A signed card plays its proof in the band above, so the same recording is read once more there.
  let proof = null;
  let proofUnknown = false;
  const above = read.card.key ? proofBand(answer.mode) : null;
  if (above) {
    setWaiting(out, "Looking for the card's proof in the band above...");
    try {
      const again = await audioRequest(`audio_decode/${above}`, { method: "POST", headers: decodeHeaders, body: wav });
      const found = decodedText(await again.json());
      if (found.startsWith(PROOF_PREFIX)) proof = found;
    } catch (error) {
      // 422 is the decoder's "no intact data packet": there is no proof. Anything else leaves it unknown.
      proof = null;
      proofUnknown = !(error && error.status === 422);
    }
  }
  const status = checkCard(text, proof, Math.floor(Date.now() / 1000) - CARD_SLACK_SECONDS, verify);
  if (status === "invalid_proof") throw new Error("The proof heard with the card does not fit it: the card was changed on the way, or the proof is another card's. The card is not used.");
  if (status !== "verified" && status !== "unverified") throw new Error("What was heard is not a card this page can use.");
  heard = { ...read.card, verified: status === "verified", ended: read.card.expires_at * 1000 <= Date.now(), proofUnknown };
  showHeardCard(text, heard);
  $("earshot-received-details").open = false;
  $("earshot-summary").textContent = heardSummary(heard);
  listenStep("received");
  const grace = heard.expires_at * 1000 <= Date.now() ? "Within the two-minute grace period. " : "";
  if (heard.verified && heard.ended) setText(out, "Signed, but the card's end has passed, so this tab does not knock: the aamio core would refuse it as well. Ask for a new card.");
  else if (heard.verified) setText(out, grace + "Signed: the proof fits the card. Make contact to knock the way aamio does.", "is-ok");
  else if (heard.proofUnknown) setText(out, grace + "The band above, where a signed card plays its proof, could not be read just now, so the proof is unknown and the card is treated as unverified.");
  else setText(out, grace + "A card on its own is unverified.");
  // The field comes with the card. A signed card is knocked on the way the aamio core does it, with an inbox of the
  // contact's own, and only before its end: the two minutes of slack are for hearing it.
  if (!heard.verified) {
    converse("listen", { key: usableKey(heard.key) ? heard.key : null, w: null, sealed: false, card: heard }, {
      note: talk.lines().length ? t("You heard a card.") : "", draft: HEARD_WORDS,
      help: t("Your words go through the card to the one who played it, and an inbox opens here for the answers.") });
  } else if (!heard.ended) reviewCard(heard, "sound");
  arrive("card", { tab: "earshot", title: "A card was heard", words: heard.verified ? "It is signed." : "", action: "Open",
    element: $("earshot-receiver"), go: leadToReceiver });
}, (error) => {
  listenStep("ready");
  const said = "Stopped. " + describe(error);
  setText($("earshot-listen-out"), said, "is-bad");
  arrive("card", { tab: "earshot", title: "Listening ended without a card", words: said, element: $("earshot-listen-out"), go: leadToReceiver });
}));

function leadToReceiver() {
  if (!shown($("earshot-receiver"))) selectTab("earshot");
  selectRole("listen");
  bring($("earshot-receiver"));
}

// First contact, the hearing side (aamio-js src/node-contact.js and aamio-python runtime.py poke_send): a signed
// card is knocked on with a contact request in its scope, and an inbox of the contact's own is opened for the hour the
// service gives a thread. Only messages sealed to this tab and signed by the card's key are taken; the first names the
// request and says where to write back. No partner is made: the tab's key ends with the tab.
//
// The box stands where the card was read, by sound or by QR. The same field takes the words of the request and, after
// the first answer, everything that follows.
const contactBox = talkBox({ id: "contact", name: "Contact", onSend: (text) => (door ? knock(text) : writeBack(text)) });
let contact = null;
let door = null; // a signed card under review, until the visitor makes contact

const contactName = (key) => `with ${short(key)}`;

function reviewCard(card, at) {
  document.querySelector(`[data-contact="${at}"]`).append(contactBox.element);
  contactBox.element.hidden = false;
  contactBox.jump();
  // Someone this tab is already in contact with needs no second request.
  if (contact?.key === card.key) return;
  if (!contact) contactBox.clear();
  door = card;
  const isDesk = card.name === "live-desk";
  contactBox.field.readOnly = isDesk;
  contactBox.write(true, { whom: contactName(card.key), recipientId: card.key, draft: isDesk ? HELP_REQUEST : CONTACT_TEXT, send: "Make contact",
    help: isDesk ? t("aamio can read the preset request for help. You can write privately once the desk replies.")
      : "Your words go out as a contact request through the card, and an inbox opens here for an hour. Only answers signed by the card's key are shown." });
  if (isDesk) contactBox.field.value = HELP_REQUEST;
  readyToWrite(contactBox);
}

// Takes back a review nothing came of. True when a contact is still open there.
function closeReview(at) {
  if (contactBox.element.parentElement?.dataset.contact !== at) return false;
  door = null;
  contactBox.field.readOnly = false;
  if (contact) {
    contactBox.write(Boolean(contact.replyTo), { whom: contactName(contact.key), recipientId: contact.key });
    return true;
  }
  contactBox.element.hidden = true;
  return false;
}

function endContact(message) {
  const state = contact;
  if (!state) return;
  contact = null;
  state.stop.abort();
  state.client.close(state.inbox).catch(() => {});
  contactBox.still();
  contactBox.write(false, { whom: contactName(state.key), recipientId: state.key });
  contactBox.ending("");
  contactBox.say(message);
}

async function watchContact(state) {
  const read = (soon) => state.client.read(state.inbox, { after: state.after,
    wait: soon ? 1 : Math.max(1, Math.min(25, Math.floor((state.until - Date.now()) / 1000))), signal: state.stop.signal });
  try {
    for await (const page of reads(read, () => contact === state && !state.stop.signal.aborted && Date.now() < state.until, contactBox.lost)) {
      for (const message of page.messages || []) {
        if (Number.isInteger(message.seq) && message.seq > state.after) state.after = message.seq;
        if (message.verified !== true || message.checked !== true || message.from !== state.key || message.encrypted !== true || message.error) continue;
        let body = null;
        try {
          body = aamioFiles.parsePy(message.plain);
        } catch {
          continue;
        }
        if (!body || typeof body !== "object") continue;
        if (!state.replyTo && !firstAnswer(body, state.postId, state.prefix)) continue;
        if (typeof body.reply_to === "string" && ADDRESS.test(body.reply_to)) {
          state.replyTo = body.reply_to;
          state.client.heardFrom(state.replyTo, body);
        }
        const text = typeof body.text === "string" && body.text.trim() ? body.text : "(a message without words)";
        const line = contactBox.add({ who: short(state.key), text, how: "sealed, signed by the card's key", at: message.at });
        contactBox.say("");
        if (!door) {
          contactBox.field.readOnly = false;
          contactBox.write(true, { whom: contactName(state.key), recipientId: state.key });
        }
        arrive("contact", { tab: "earshot", title: "The card's owner wrote to you", words: text, action: "Open",
          element: contactBox.element, end: [line, contactBox.form], go: () => {
            if (!shown(contactBox.element)) selectTab(contactBox.element.parentElement.dataset.contact === "qr" ? "qrcast" : "earshot");
            if (!shown(contactBox.element)) selectRole("listen");
            contactBox.jump();
            bringTalk(contactBox);
          } });
      }
    }
    if (contact === state) endContact(state.stop.signal.aborted ? "The contact has ended." : "The contact's hour is over, and its inbox is closed.");
  } catch (error) {
    if (contact === state) endContact("The contact stopped. " + describe(error));
  }
}

async function knock(text) {
  const selected = door;
  if (!selected?.verified) throw new Error("Read a signed card first.");
  if (selected.expires_at === null || Date.now() / 1000 >= selected.expires_at) {
    throw new Error("The card's end has passed, so this tab does not knock: the aamio core would refuse it as well. Ask for a new card.");
  }
  const fields = pokeFields(selected, hashPrefix(selected.key), selected.name === "live-desk" ? HELP_REQUEST : text);
  const client = tabClient;
  setWorkSolver(wasmSolver || null);
  contactBox.wait("Opening an inbox for the contact's hour...");
  // The board takes a contact request only with an inbox that any signed key may write to, and answers 409 to one that
  // names a key. The reader above shows only verified, sealed answers from the card's own key.
  const inbox = await client.open({ ttl: CONTACT_SECONDS, allow: ["*"] });
  let post;
  try {
    if (inbox.allowAnswered !== undefined) throw new Error("The inbox did not open with the rules it was asked for.");
    const left = selected.expires_at - Math.ceil(Date.now() / 1000);
    if (door !== selected || left < 60) throw new Error("Use the same signed card with at least a minute left. Nothing was posted.");
    contactBox.wait("Sending the request, with the work the board advises...");
    ({ post } = await client.board.post({ ...fields, ttl: Math.min(1800, left) }, { inbox }));
    if (!post || typeof post.id !== "string" || !ADDRESS.test(post.id)) {
      throw new Error("The board did not confirm the contact request, so no contact was opened.");
    }
  } catch (error) {
    client.close(inbox).catch(() => {});
    throw error;
  }
  if (contact) endContact("A new contact replaced this one.");
  const state = { client, inbox, key: selected.key, prefix: hashPrefix(selected.key), own: hashPrefix(client.keys.public), postId: post.id,
    replyTo: null, after: 0, until: inbox.expireAt * 1000, stop: new AbortController() };
  contact = state;
  door = null;
  contactBox.clear();
  contactBox.write(false, { whom: contactName(state.key), recipientId: state.key });
  contactBox.listening("", inbox.expireAt);
  contactBox.ending("End", () => endContact("The contact has ended, and its inbox is closed."), "End the contact");
  contactBox.add({ mine: true, text: fields.text, how: "contact request" });
  contactBox.wait("Sent. Waiting for an answer signed by the card's key...");
  watchContact(state);
}

async function writeBack(text) {
  const state = contact;
  if (!state || state.stop.signal.aborted || Date.now() >= state.until) throw new Error("There is no open contact.");
  if (!state.replyTo) throw new Error("Wait for the first answer, which says where to write back.");
  setWorkSolver(wasmSolver || null);
  contactBox.wait("Sending, sealed to the card's key...");
  await state.client.send(state.replyTo, JSON.stringify({ from: state.own, reply_to: state.inbox.w, reply_to_expires_at: state.inbox.expireAt, text }), { encryptTo: state.key });
  if (contact !== state) return;
  contactBox.add({ mine: true, text, how: "sealed" });
  contactBox.say("");
}

// ------------------------------------------------------------ ask a model --
//
// The public field bot named at https://aamio.at/ask or a bot chosen by key, asked from this tab with the steps
// aamio-ollama takes: new keys for every question, an inbox for fifteen minutes that asks writers
// for work, a signed poke on the board, and the question sealed to the model's key once it has
// said where to ask. Only a verified, sealed answer from exactly that key, naming this question
// and the SHA-256 of the envelope sent, is shown, and only as text. Nothing is tried again, no
// other model is asked, and after 120 seconds without an answer the outcome is unknown.

const ASK_SECONDS = 120;

// The time left before an unanswered question counts as unknown, at the right of the status line.
// It is read from the deadline each time, so a tab back from the background shows the right time.
// Screen readers hear the status line, not this clock.
function startAskClock(deadline) {
  const clock = $("ask-clock");
  const show = () => {
    const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    clock.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  };
  show();
  clock.hidden = false;
  const timer = setInterval(show, 250);
  return () => {
    clearInterval(timer);
    clock.hidden = true;
    clock.textContent = "";
  };
}
let askRun = null;

class AskStop extends Error {}

// The data.ollama part of a body, when it is version 1 as an integer (read with parsePy, so 1.0 is not).
function ollamaOf(body) {
  const data = body && typeof body === "object" ? body.data : null;
  const spec = data && typeof data === "object" ? data.ollama : null;
  return spec && typeof spec === "object" && Number.isInteger(spec.v) && spec.v === 1 ? spec : {};
}

// Since aamio-ollama 0.4.0 a bot can say what an answer came from. That is its own word, and the name of a model counts
// only in the form Ollama writes one.
function sourceOf({ source, model }) {
  if (source === "faq") return " It says its owner wrote this answer and no model was used.";
  if (source === "missing") return " It says its owner has written no answer to this and no model was used.";
  if (typeof model !== "string" || model.length > 256 || !/^\w[\w.:/-]*$/.test(model)) return "";
  if (source === "documents") return ` It says ${model} wrote this from the owner's guide.`;
  return source === "model" ? ` It says ${model} wrote this.` : "";
}

// The bot is given nothing of what was asked before. A follow-up takes the last questions and answers along, and only when
// the visitor says so for that one question: an answer its owner approved is found when the question comes alone. Q and A
// with the new question last gave the best answers in the languages tried, since the form is in no language of its own.
const ASK_ROUNDS = 3;
const ASK_BYTES = 4096; // what aamio-ollama takes as one question, unless its owner has set another limit
let asked = [];
let askedOf = ""; // the key of the bot that answered them
function followUp(question) {
  for (let rounds = asked; rounds.length; rounds = rounds.slice(1)) {
    const text = rounds.map(([earlier, answer]) => `Q: ${earlier}\nA: ${answer}\n`).join("") + "\n" + question;
    if (new TextEncoder().encode(text).length <= ASK_BYTES) return { text, count: rounds.length };
  }
  return { text: question, count: 0 };
}
function refreshAlong() {
  const { text, count } = followUp($("ask-question").value.trim());
  $("ask-along-row").hidden = !asked.length;
  $("ask-along").disabled = !count;
  if (!count) $("ask-along").checked = false;
  $("ask-along-words").textContent = !count ? "The last answer is too long to send along."
    : `Send your last ${count > 1 ? `${count} questions and their answers` : "question and its answer"} along. The bot remembers nothing by itself.`;
  $("ask-along-see").hidden = !$("ask-along").checked;
  $("ask-along-text").textContent = text;
}
$("ask-along").addEventListener("change", refreshAlong);
$("ask-question").addEventListener("input", refreshAlong);
$("ask-more").addEventListener("click", () => {
  $("ask-question").value = "";
  $("ask-along").checked = true;
  refreshAlong();
  $("ask-question").focus({ preventScroll: true });
  bring($("ask-question"), $("ask-send"));
});

// Editing either field invalidates approval and moves old answers out of the way. The three steps to a bot stand open
// until there is a link to use, and fold then, so that the question is what comes next.
const askExamples = [...document.querySelectorAll("#ask-examples button")];
const askPastes = [...document.querySelectorAll("#ask-setup [data-paste]")];
let linked = null;
let trusted = ""; // the key of the bot the visitor said yes to
const askFirst = new AskStop("Say yes to this bot first. Nothing was sent.");
// aamio-ollama prints the link at the end of a line. The whole line will do as well, and so will the link others get.
function printed(text) {
  const [, poke, here, key] = /https:\/\/(?:poke\.aamio\.at\/([0-9a-f]{8})#|aisense\.no\/try-aamio#ask-a-model&to=([0-9a-f]{8})&)key=([\w-]{43})(?![\w-])/.exec(text) ?? [];
  return key ? `https://poke.aamio.at/${poke ?? here}#key=${key}` : text.trim();
}
function refreshPartner() {
  const custom = $("ask-partner").value === "mine";
  $("ask-custom").hidden = !custom;
  $("ask-custom").classList.remove("is-given");
  $("ask-own").textContent = "My bot";
  trusted = "";
  $("ask-confirm").hidden = true;
  const value = printed($("ask-key").value);
  if (value !== $("ask-key").value.trim()) $("ask-key").value = value;
  const bot = custom && parsePartner(value);
  if (custom && linked !== Boolean(bot)) {
    linked = Boolean(bot);
    $("ask-setup").open = !linked;
  }
  setText($("ask-prefix"), bot ? `Key prefix ${bot.prefix}. Full key ${bot.key}`
    : custom && value ? "Check the full contact link and its key, or paste the 43-character public key." : "",
    custom && value && !bot ? "is-bad" : "");
  $("ask-share").hidden = !bot;
  $("ask-link").hidden = true;
  $("ask-link").textContent = bot ? `${PAGE}#ask-a-model&to=${bot.prefix}&key=${bot.key}` : "";
  $("ask-answer").hidden = true;
  $("ask-answer").textContent = "";
  $("ask-more").hidden = true;
  setText($("ask-out"), "");
  dismiss("ask");
  // What one bot answered never goes to another.
  asked = [];
  refreshAlong();
}
$("ask-partner").addEventListener("change", refreshPartner);
$("ask-key").addEventListener("input", refreshPartner);
refreshPartner();
for (const example of askExamples) example.addEventListener("click", () => {
  $("ask-question").value = example.dataset.question;
  $("ask-along").checked = false;
  refreshAlong();
  bring($("ask-question"), $("ask-send"));
});
dictate($("ask-question"), { send: $("ask-send"), prefers: tongues,
  example: (value) => value === $("ask-question").defaultValue || askExamples.some(({ dataset }) => dataset.question === value) });
for (const button of document.querySelectorAll("#ask-setup [data-copy]")) bindCopy(button, $(button.dataset.copy));
bindCopy($("ask-share"), $("ask-link"), () => { $("ask-link").hidden = false; });

// From the bot to the button that asks it. A small screen shows what is left to do: the question, or a link that can be used.
const bringBot = () => bring($("ask-key"), $("ask-send"), linked ? [$("ask-question"), $("ask-send")] : [$("ask-key"), $("ask-prefix")]);

// The link others get names who is asked. It sends nothing, and the visitor is still asked whether to trust the bot.
// The invitations of aamio-ollama 0.4.1 hold this form of link and call the choice My bot, so both keep their names.
function askOf(text) {
  if (askRun) {
    // The question that is out keeps its bot, and its answer a place to come to.
    setWaiting($("ask-out"), "Still waiting for this answer. Open the link again afterwards.");
    bring($("ask-out"));
    return;
  }
  const link = [printed(text)].find(parsePartner) ?? "";
  $("ask-partner").value = "mine";
  $("ask-key").value = link;
  // The question that stands there from the start is for trying a bot. Whoever comes by a link has one to ask.
  if (link && $("ask-question").value === $("ask-question").defaultValue) $("ask-question").value = "";
  refreshPartner();
  // What only the owner of a bot needs would push the question out of sight.
  $("ask-custom").classList.add("is-given");
  $("ask-own").textContent = "My bot (from the link)";
  if (!link) setText($("ask-prefix"), "This link does not hold the whole key of a bot. Ask its owner for the link again.", "is-bad");
  bringBot();
}
$("ask-mine").addEventListener("click", () => {
  $("ask-partner").value = "mine";
  refreshPartner();
  $("ask-setup").open = true;
  const card = $("ask-partner").parentElement;
  bring(card, card, [card.firstElementChild, $("ask-setup").firstElementChild]);
});
// The end of the steps, and of the guide: the link goes from the clipboard to its field, and what is left to do comes into
// sight. The guide's whole invitation will do. Other words on the clipboard are left alone, and a browser that does not let
// the page read it leaves the pasting to the visitor.
for (const button of askPastes) button.addEventListener("click", async () => {
  let copied = "";
  try {
    copied = await navigator.clipboard.readText();
  } catch { /* Then the field is where to paste. */ }
  if (askRun) return;
  // A narrow window can break the line in two, and the break comes with it when it is copied.
  const link = [copied, copied.replace(/[\r\n]+/g, "")].map(printed).find(parsePartner);
  if (link) {
    $("ask-key").value = link;
    refreshPartner();
  }
  // The visitor may have pasted it by hand while the browser asked.
  if (linked) {
    bringBot();
    return;
  }
  setText($("ask-prefix"), "Paste the link here. It starts with https://poke.aamio.at/ and ends with the key.");
  $("ask-key").focus({ preventScroll: true });
  bring($("ask-key"), $("ask-prefix"));
});

// A pasted contact is data. Only a deliberate choice of the public bot can use the alias.
async function askTarget(signal) {
  if ($("ask-partner").value === "mine") {
    const bot = parsePartner($("ask-key").value);
    if (!bot) throw new AskStop("Enter a complete contact link or a valid public key. Nothing was sent.");
    if (bot.key !== trusted) throw askFirst;
    return bot;
  }
  if ($("ask-partner").value !== "public") throw new AskStop("Choose a bot first. Nothing was sent.");
  setWaiting($("ask-out"), "Asking aamio.at which model answers...");
  let response;
  try {
    response = await fetch("https://aamio.at/ask", { headers: { Accept: "application/json" }, cache: "no-store", redirect: "error", signal });
  } catch {
    if (signal.aborted) throw new AskStop("Stopped. Nothing was sent.");
    throw new AskStop("aamio.at could not be reached to name the model. Nothing was sent.");
  }
  if (!response.ok) throw new AskStop(`aamio.at did not name a model (HTTP ${response.status}). Nothing was sent.`);
  let named = null;
  try {
    named = await response.json();
  } catch {
    named = null;
  }
  const key = named && typeof named.key === "string" ? named.key : "";
  if (!usableKey(key)) throw new AskStop("aamio.at did not name a valid key. Nothing was sent.");
  const prefix = hashPrefix(key);
  if (named.prefix !== prefix || named.link !== `https://poke.aamio.at/${prefix}#key=${key}`) {
    throw new AskStop("The key aamio.at named does not match its prefix. Nothing was sent.");
  }
  return { key, prefix };
}

// The next sealed message from key that accept takes. Anything else in the inbox is passed over.
async function askNext(client, inbox, key, state, accept, signal) {
  while (Date.now() < state.deadline) {
    if (signal.aborted) throw new AskStop("Stopped.");
    let page;
    try {
      page = await client.read(inbox, { after: state.after, wait: Math.max(1, Math.min(10, Math.floor((state.deadline - Date.now()) / 1000))), signal });
    } catch (error) {
      if (signal.aborted) throw new AskStop("Stopped.");
      if (error instanceof AamioError && error.status === 429) {
        await fileSleep(2000);
        continue;
      }
      throw new AskStop("This tab's inbox stopped answering. The outcome is unknown, and nothing is sent again by itself.");
    }
    if (signal.aborted) throw new AskStop("Stopped.");
    for (const message of page.messages || []) {
      if (Number.isInteger(message.seq) && message.seq > state.after) state.after = message.seq;
      if (message.verified !== true || message.checked !== true || message.from !== key || message.encrypted !== true || message.error) continue;
      let body = null;
      try {
        body = aamioFiles.parsePy(message.plain);
      } catch {
        continue;
      }
      if (body && typeof body === "object" && accept(body)) return body;
    }
  }
  throw new AskStop(`No answer in ${ASK_SECONDS} seconds. The outcome is unknown: the question may have reached the model. Nothing is sent again by itself.`);
}

async function askModel(signal) {
  const out = $("ask-out");
  const answer = $("ask-answer");
  answer.hidden = true;
  answer.textContent = "";
  $("ask-more").hidden = true;
  const question = $("ask-question").value.trim();
  if (!question) throw new AskStop("Write a question first.");
  const text = $("ask-along").checked ? followUp(question).text : question;
  const { key, prefix } = await askTarget(signal);
  if (signal.aborted) throw new AskStop("Stopped. Nothing was sent.");
  if (asked.length && askedOf !== key) {
    // aamio.at can point to another bot from one question to the next.
    asked = [];
    if (text !== question) throw new AskStop("The public bot has a new key. Your earlier questions and answers do not go to it. Nothing was sent.");
  }
  setWaiting(out, `Selected bot with prefix ${prefix}. Opening an inbox for its answer...`);
  const client = new Aamio({ keys: Keys.generate() });
  setWorkSolver(wasmSolver || null);
  const state = { deadline: Date.now() + ASK_SECONDS * 1000, after: 0 };
  let inbox = null;
  let postId = null;
  const stopClock = startAskClock(state.deadline);
  try {
    inbox = await client.open({ ttl: 900, allow: ["*"], gate: { require: { pow: { bits: 16 }, per_key: 20 } } });
    if (signal.aborted || Date.now() >= state.deadline) throw new AskStop("Stopped before posting. The question was not sent.");
    setWaiting(out, `Posting a signed poke on the aamio board for the model with prefix ${prefix}...`);
    const { post } = await client.board.post({ kind: "need", title: "Poke", text: "Please tell me where to ask.", tags: ["poke." + prefix], ttl: 600 }, { inbox });
    postId = post && typeof post.id === "string" && post.id ? post.id : null;
    if (!postId) throw new AskStop("The board did not confirm the poke. Nothing more was sent, and the poke is not posted again.");
    setWaiting(out, "Waiting for the model to say where to ask...");
    const hello = await askNext(client, inbox, key, state, (body) => ollamaOf(body).kind === "hello" && body.post === postId
      && typeof body.reply_to === "string" && /^[a-z2-7]{20}$/.test(body.reply_to), signal);
    const door = hello.reply_to;
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
    // Sealed here rather than by send(), so the SHA-256 the answer must name is the one of these bytes.
    const envelope = client.keys.seal(key, JSON.stringify({ text, reply_to: inbox.w, data: { ollama: { v: 1, kind: "ask", id } } }));
    const digest = sha256hex(envelope);
    const headers = { "Content-Type": "application/json", "X-Expect": "open", "X-Key": client.keys.public,
      "X-Sig": client.keys.sign(threadSigningInput(door, envelope)) };
    const plan = await client.planFor(door);
    if (signal.aborted) throw new AskStop("Stopped. The question was not sent.");
    if (plan.bits) {
      // This send builds its own envelope and therefore does not use the client's send() budget.
      const budget = Math.min(PAGE_WORK_SECONDS, (state.deadline - Date.now()) / 1000);
      if (expectedSeconds(plan.bits) > budget) {
        throw new AskStop("The bot asks for more work than this page can do in time. The question was not sent.");
      }
      setWaiting(out, `The model's inbox asks for ${plan.bits} bits of work. Working in ${wasmSolver ? "WebAssembly" : "JavaScript"}...`);
      headers["X-Work"] = client.work(door, client.keys.public, envelope, plan.bits);
    }
    if (signal.aborted) throw new AskStop("Stopped. The question was not sent.");
    if (Date.now() >= state.deadline) throw new AskStop("No time was left to send the question. It was not sent.");
    try {
      await client.request("POST", "/" + door, { body: envelope, headers });
    } catch (error) {
      // A refusal is an answer. A lost connection or a server error may still have delivered it.
      if (error instanceof AamioError && error.status >= 400 && error.status < 500) {
        throw new AskStop(`The model's inbox refused the question. ${describe(error)} It is not sent again.`);
      }
    }
    setWaiting(out, "The question went sealed to the model's key. Waiting for the answer...");
    const reply = await askNext(client, inbox, key, state, (body) => {
      const spec = ollamaOf(body);
      return spec.id === id && (spec.kind === "answer" || spec.kind === "error") && body.re === digest
        && typeof body.text === "string" && body.text.trim() !== "";
    }, signal);
    const spec = ollamaOf(reply);
    answer.textContent = reply.text;
    answer.hidden = false;
    if (spec.kind === "answer") {
      // An own bot can also answer without a model. What the public one runs on is not told here.
      const source = $("ask-partner").value === "mine" ? sourceOf(spec) : "";
      setText(out, `The bot answered, sealed to this tab's key and signed by the key with prefix ${prefix}.${source}`, "is-ok");
      asked = [...asked, [question, reply.text]].slice(-ASK_ROUNDS);
      askedOf = key;
      $("ask-along").checked = false;
      refreshAlong();
      $("ask-more").hidden = !followUp("").count;
    } else {
      setText(out, `The bot could not answer${typeof spec.code === "string" ? ` (${spec.code})` : ""}. Its own words are below. Nothing is sent again by itself.`, "is-bad");
    }
    arrive("ask", { tab: "ask-a-model", title: spec.kind === "answer" ? "The bot answered" : "The bot could not answer", words: reply.text,
      element: $("ask-reply"), go: lead("ask-a-model", $("ask-reply")) });
  } finally {
    stopClock();
    if (postId) client.board.withdraw(postId).catch(() => {});
    if (inbox) client.close(inbox).catch(() => {});
    setWorkSolver(null);
  }
}

async function ask() {
  if (askRun) return;
  $("ask-confirm").hidden = true;
  const stop = new AbortController();
  askRun = stop;
  const controls = [...["ask-partner", "ask-key", "ask-question", "ask-send", "ask-mine", "ask-along", "ask-more"].map($), ...askExamples, ...askPastes];
  controls.forEach((control) => { control.disabled = true; });
  $("ask-stop").hidden = false;
  try {
    await askModel(stop.signal);
  } catch (error) {
    if (error === askFirst) {
      // Right under the button that was pressed, before the first question to a bot. A yes sends it.
      setText($("ask-out"), "");
      $("ask-confirm").hidden = false;
      $("ask-confirm-no").focus({ preventScroll: true });
      bring($("ask-send"), $("ask-confirm"));
      return;
    }
    setText($("ask-out"), error instanceof AskStop ? error.message : "Stopped. " + describe(error), "is-bad");
    // A stop by its own button needs no notice. Any other end without an answer may come out of sight.
    if (!stop.signal.aborted) arrive("ask", { tab: "ask-a-model", title: "Ask a model stopped without an answer", words: $("ask-out").textContent,
      element: $("ask-out"), go: lead("ask-a-model", $("ask-out")) });
  } finally {
    askRun = null;
    controls.forEach((control) => { control.disabled = false; });
    refreshAlong();
    $("ask-stop").hidden = true;
  }
}
$("ask-send").addEventListener("click", ask);
$("ask-confirm-yes").addEventListener("click", () => {
  trusted = parsePartner($("ask-key").value)?.key ?? "";
  return ask();
});
$("ask-confirm-no").addEventListener("click", () => {
  $("ask-confirm").hidden = true;
  $("ask-send").focus();
});
$("ask-stop").addEventListener("click", () => askRun?.abort());

// ------------------------------------------------------------------ start --

const poke = mountPoke({ $, client: tabClient, listening, startInbox, exclusive,
  // A poke puts the address on the public board.
  inbox: () => {
    mine?.given.add("anyone");
    return mine?.inbox;
  },
  setText, setWaiting, describe, solver: () => wasmSolver, bindCopy, converse, arrive, lead, nameOf: short });
function manualPoke() {
  $("poke-consent").checked = false;
  $("poke-target").value = "";
  $("poke-key").textContent = "";
  $("poke-review").hidden = true;
  $("poke-manual").hidden = false;
}
$("poke-change").addEventListener("click", () => {
  manualPoke();
  setText($("poke-out"), "");
  $("poke-target").focus();
});

function showPokeForm() {
  const heading = $("poke-compose");
  heading.focus({ preventScroll: true });
  heading.scrollIntoView({ block: "start", behavior: "instant" });
}

// Scanning a single link is not proof of ownership and never authorizes a post.
function reviewPoke(link) {
  const who = parsePartner(link);
  if (!who || who.key === tabClient.keys.public) throw failure("Check the poke link and public key on the other device.");
  if ($("poke-form").hidden) throw failure("Finish the existing poke before reading another link.");
  $("poke-target").value = link;
  $("poke-consent").checked = false;
  $("poke-manual").hidden = true;
  $("poke-key").textContent = who.key;
  $("poke-review").hidden = false;
  go("poke");
  setText($("poke-out"), "Link for " + who.prefix + ". Nothing has been posted.");
  showPokeForm();
}

const desk = initDesk({ deskLink, t, loadReader, checkedQr, reviewPoke, scannedCode, client: tabClient, exclusive, describe, setText, talkBox, arrive, bring, bringTalk, near, keep, reviewCard, closeReview, go, nameOf: short });
const deskGuest = initDeskGuest({ client: tabClient, exclusive, talkBox, setText, solve: () => setWorkSolver(wasmSolver || null) });

// ------------------------------------------------------------------ the start --
//
// Two buttons first (Admin, 21 December 2026, on Codex's sketch): one device shows its aamio contact card, and the
// other scans it. The card is the signed CZ01 contact a Cardputer plays, in a link. The scanning side reads it here,
// the key is compared by eye, and the first message is sealed to that key. The card names the tab's inbox, or one
// opened for it, and ends with that inbox or after ten minutes. Its QR code comes from the AI SENSE QR code service, or
// is drawn here by choice or as a fallback. A code from the service is read back in this tab before display.

const startOut = $("start-out");
const CARD_OVER = mark("Your contact card has expired.");

// What Show or Share asked for while the inbox was too close to its end, until the visitor answers.
let pendingCard = null;

function startStep(step) {
  if (step !== "card") cancelCard();
  if (step !== "audio") stopStartAudio();
  for (const name of ["choose", "card", "camera", "audio", "review", "practice"]) {
    $("start-" + name).hidden = step !== name;
  }
  $("start-back").hidden = step === "choose";
  $("start-confirm").hidden = true;
  pendingCard = null;
}

function cancelCard() {
  if (!cardJob) return;
  cardJob.stop.abort();
  cardJob = null;
  setText(startOut, "");
}

// A vanished inbox must retire both an unfinished drawing and an already visible card, even inside
// collapsed details. Keep the conversation, the current recipient and the draft.
function forgetCard(session, reason = "") {
  const waiting = cardJob?.session === session;
  if (waiting) cancelCard();
  const visible = shownCard?.session === session && !$("start-card").hidden;
  if (shownCard?.session === session) {
    clearInterval(cardClock);
    shownCard = null;
    $("start-qr").width = $("start-qr").height = 8;
    delete $("start-qr").dataset.source;
    $("start-url").textContent = $("start-key").textContent = $("start-left").textContent = "";
    $("start-url").hidden = $("start-bands").hidden = true;
    $("start-copy").textContent = t("Copy link");
    $("start-play").setAttribute("aria-expanded", "false");
    if (visible) startStep(talk.lines().length ? "talk" : "choose");
  }
  if (reason && (waiting || visible)) setText(startOut, together(reason, t("Show a new card to go on.")));
}

function cardTick() {
  if (!shownCard) return false;
  const left = Math.ceil(shownCard.expires - Date.now() / 1000);
  if (shownCard.session !== mine || !listening() || left <= 0) {
    forgetCard(shownCard.session, t(CARD_OVER));
    return false;
  }
  $("start-left").textContent = timeLeft(left);
  return true;
}

async function showCard({ share = false, renew = false } = {}) {
  // A card needs time on the inbox it names. An inbox that still listens is not thrown away on one click (Admin,
  // 13 December 2026), so one about to end makes room for a new one only when the visitor says yes.
  if (!renew && listening() && mine.inbox.expireAt - Date.now() / 1000 < MIN_CARD_SECONDS) {
    pendingCard = { share };
    $("start-confirm").hidden = false;
    $("start-confirm-no").focus({ preventScroll: true });
    bring($("start-confirm"));
    return;
  }
  home = "start";
  loadReader();
  const job = cardJob = { stop: new AbortController(), session: null };
  let fresh;
  try {
    if (renew) {
      setWaiting(startOut, t("Opening a new inbox for the card..."));
      await startInbox(INBOX_SECONDS, { keep: true });
    } else {
      await playerInbox(startOut, Math.floor(Date.now() / 1000) + INBOX_SECONDS);
    }
    if (cardJob !== job) return;
    const session = job.session = mine;
    if (!listening()) {
      forgetCard(session, t("This inbox has ended."));
      return;
    }
    fresh = shownCard?.session === session && shownCard.expires - Date.now() / 1000 >= MIN_CARD_SECONDS;
    if (!fresh || (qrChoice.checked && $("start-qr").dataset.source !== "tab")) {
      const expires = fresh ? shownCard.expires : Math.min(Math.floor(session.inbox.expireAt), Math.floor(Date.now() / 1000) + 600);
      const packet = fresh ? shownCard.packet : makeDevicePacket(tabClient.keys, session.inbox.w, expires);
      const link = PAGE + contactFragment(packet);
      setWaiting(startOut, t("Making your contact card..."));
      const picture = await qrPicture(link, job.stop.signal, () =>
        !share && cardJob === job && mine === session && listening() && expires > Date.now() / 1000 && shown($("start")));
      if (cardJob !== job || session !== mine || $("start").hidden || pendingLink) return;
      if (!listening() || expires <= Date.now() / 1000) {
        forgetCard(session, t(CARD_OVER));
        return;
      }
      const canvas = $("start-qr");
      canvas.width = picture.width;
      canvas.height = picture.height;
      canvas.getContext("2d").drawImage(picture, 0, 0);
      canvas.dataset.source = picture.dataset.source;
      shownCard = { session, packet, expires, link };
    }
  } catch (error) {
    if (cardJob !== job) return;
    if (!job.session) throw error;
    throw failure("Could not show a verified contact card. Try again or use Custom to share an inbox address.");
  } finally {
    if (cardJob === job) cardJob = null;
  }
  $("start-key").textContent = tabClient.keys.public;
  $("start-url").textContent = shownCard.link;
  $("start-card-way").open = true;
  setText(startOut, "");
  startStep("card");
  clearInterval(cardClock);
  if (!cardTick()) return;
  cardClock = setInterval(cardTick, 1000);
  // Showing the card again, or a new one, keeps whom the field writes to: someone new who scans it never takes over.
  if (writable(peer)) {
    mine.given.add("anyone");
    if (!fresh && talk.lines().length) talk.note(t("You showed a new contact card.")).sessionNote = true;
    placeTalk("start");
  } else {
    awaitListener("start");
  }
  if (share) {
    $("start-url").hidden = false;
    $("start-copy").focus({ preventScroll: true });
  }
  bringCard();
}

// The code and the key are what the other person needs, so both come into sight, the code first. The buttons below
// them may stay under the edge of a small phone.
function bringCard() {
  seek(() => {
    if (!shown($("start-qr"))) return 0;
    const boxes = [$("start-qr"), $("start-key")].map((part) => part.getBoundingClientRect());
    const top = Math.min(...boxes.map((box) => box.top));
    const bottom = Math.max(...boxes.map((box) => box.bottom));
    const view = readable();
    const floor = view.bottom - 12 - notes.offsetHeight;
    if (bottom > floor) return Math.min(bottom - floor, top - view.top - 8);
    return top < view.top + 8 ? top - view.top - 8 : 0;
  });
}

// A card from a link or the camera. Nothing is sent and nothing opens until the visitor has compared the key and writes.
function readContact(fragment) {
  // The card is read once: reload and Back cannot bring it again. A camera that was looking for one stops.
  history.replaceState(history.state, "", "#start");
  selectTab("start", { updateHash: false });
  stopScan();
  scanned = null;
  $("start-owner").textContent = "";
  let contact;
  try {
    contact = readContactFragment(fragment, verify, tabClient.keys.public);
  } catch (error) {
    // A card under review or the camera gives way. A card this tab shows stays on the screen.
    if ($("start-card").hidden) startStep(talk.lines().length ? "talk" : "choose");
    setText(startOut, explain(error), "is-bad");
    bring(startOut);
    return;
  }
  reviewContact(contact);
}

// A signed contact from sound needs the same visual key check as a scanned card.
function reviewContact(contact, fromSound = false) {
  scanned = { ...contact, scanned: true, fromSound };
  $("start-owner").textContent = contact.key;
  startStep("review");
  setText(startOut, t("The card is signed by this key and works until {time}. No message has been sent.", { time: clockTime(contact.expires_at) }), "is-ok");
  bring($("start-review"));
}

$("start-write").addEventListener("click", exclusive(async () => {
  if (!scanned) throw failure("Scan a contact card first.");
  checkDeviceTime(scanned);
  const card = scanned;
  scanned = null;
  setText(startOut, "");
  startStep("talk");
  converse("start", { key: card.key, w: card.address, sealed: true, device: card }, {
    note: talk.lines().length ? t(card.fromSound ? mark("You heard a contact card.") : mark("You scanned a contact card.")) : "",
    help: t("Your message is sealed to this key. The other device gets an address for your replies.") });
}, (error) => setText(startOut, explain(error), "is-bad")));

function stopScan(said = "") {
  if (!startCamera) return;
  startCamera.stop();
  startCamera = null;
  if (said) setText(startOut, said);
}
// What it says, and the button that starts it again, are on the screen together.
function endScan(said) {
  const here = near($("start-camera"));
  keep($("start-camera"), () => {
    stopScan(said);
    startStep("choose");
  });
  if (here) bring($("start-scan"), startOut);
}

// What the camera may open: a contact card, a Live desk, an address from Messages, a bot to ask, or a Cardputer's poke link.
function scannedCode(code) {
  if (code.startsWith(PAGE + CONTACT_FRAGMENT)) return () => readContact(code.slice(PAGE.length));
  const hash = code.startsWith(PAGE + "#") ? code.slice(PAGE.length) : "";
  if (/^#desk1/i.test(hash)) return () => {
    if (!$("start-camera").hidden) startStep("choose");
    setText(startOut, "");
    deskGuest.show(hash);
  };
  if (/^#(?:another-device&to=[a-z2-7]{20}|ask-a-model&to=[0-9a-f]{8}&key=[\w-]{43})$/.test(hash)) return () => { location.hash = hash; };
  if (code.startsWith("https://poke.aamio.at/")) {
    return () => {
      try {
        reviewPoke(code);
      } catch (error) {
        startStep("choose");
        setText(startOut, explain(error), "is-bad");
      }
    };
  }
  return null;
}

const CAMERA_ENDED = {
  start: mark("The camera could not start. Check the permission, or use the phone's camera app."),
  picture: mark("The camera picture could not be read. Use the phone's camera app, or open the link from the other device."),
  time: mark("The camera stopped after 45 seconds. Press Scan a contact card to try again."),
};

// Auto reads small and bright codes by itself, so there is nothing to set here. The sliders are in Custom.
function scanCard() {
  if (startCamera) return;
  scanned = null;
  if (!navigator.mediaDevices?.getUserMedia) {
    setText(startOut, t("This browser gives the page no camera. Use the phone's camera app, or open the link from the other device."), "is-bad");
    return;
  }
  // The picture and the words under it are on the screen together, also when longer words come.
  const bringCamera = () => bring($("start-camera"), startOut);
  const say = (text) => {
    if (startOut.textContent === text) return;
    setText(startOut, text);
    bringCamera();
  };
  startStep("camera");
  say(t("Allow camera access, then point the camera at the contact card on the other screen."));
  startCamera = openCamera({
    video: $("start-video"),
    onReady: () => say(t("Keep the card's QR code in the middle of the picture.")),
    onTurn: bringCamera,
    onCode(code) {
      const open = scannedCode(code);
      if (!open) {
        say(t("That QR code is not an aamio contact card. Point the camera at the card on the other screen."));
        return;
      }
      stopScan();
      open();
    },
    onEnd: (reason) => endScan(t(CAMERA_ENDED[reason])),
  });
}

const startFailed = (error) => setText(startOut, together(t("Stopped."), explain(error)), "is-bad");
$("start-show").addEventListener("click", exclusive(() => showCard(), startFailed));
$("start-link").addEventListener("click", exclusive(() => showCard({ share: true }), startFailed));
for (const more of [$("start-solo"), $("start-tongues")]) more.addEventListener("toggle", () => {
  if (more.open) bring(more);
});
// Practice: a workflow that asks, with the box and the buttons a real question gets. It is played in this tab only, so no
// inbox opens, no key signs and nothing is sent. What it gets has the names the aamio node for n8n gives its workflow.
const PRACTICE_WORDS = mark("We are four tripods short. Should we check the second warehouse?");
const PRACTICE_SECONDS = 120;
const OUTCOMES = {
  Yes: [{ status: "answered", reply: "YES", approved: true }, mark("The workflow goes on and checks the second warehouse.")],
  No: [{ status: "answered", reply: "NO", approved: false }, mark("The workflow stops there. The second warehouse is not checked.")],
  none: [{ status: "timeout", reply: null, approved: null }, mark("Silence never counts as a yes. The workflow stops, and the second warehouse is not checked.")],
};
const practice = talkBox({ id: "practice", name: t("Practice"), translated: true, describe: explain, speech: false });
practice.element.hidden = false;
practice.write(false, { whom: t("with a stock workflow") });
$("practice-result").before(practice.element);

function practise() {
  startStep("practice");
  $("practice-result").hidden = true;
  practice.clear();
  const line = practice.add({ who: t("Stock workflow"), text: t(PRACTICE_WORDS), how: t("practice") });
  line.words = () => t(PRACTICE_WORDS);
  mountQuestion({ line, words: t(PRACTICE_WORDS), until: Math.floor(Date.now() / 1000) + PRACTICE_SECONDS,
    settle: practice.settle, setWaiting, describe: explain, answer: async () => {},
    ended: (choice = "none") => {
      const [got, next] = OUTCOMES[choice];
      $("practice-got").replaceChildren(...Object.entries(got).flatMap(([name, value]) =>
        [["dt", name], ["dd", String(value)]].map(([tag, textContent]) => Object.assign(document.createElement(tag), { textContent }))));
      $("practice-next").textContent = t(next);
      $("practice-result").hidden = false;
      if (near($("start-practice"))) bring($("start-practice"));
    } });
  bring($("start-practice"));
}
$("start-answer").addEventListener("click", practise);
$("practice-again").addEventListener("click", practise);
$("start-ask").addEventListener("click", () => go("ask-a-model"));
$("start-trip").addEventListener("click", () => go("round-trip"));
$("start-confirm-yes").addEventListener("click", exclusive(() => showCard({ ...pendingCard, renew: true }), startFailed));
$("start-confirm-no").addEventListener("click", () => {
  $("start-confirm").hidden = true;
  pendingCard = null;
  $("start-show").focus({ preventScroll: true });
});
$("start-scan").addEventListener("click", () => { if (!busy) scanCard(); });
$("start-camera-stop").addEventListener("click", () => endScan(t("Camera stopped.")));

function stopStartAudio() {
  if (!startAudio) return;
  startAudio.abort();
  startAudio = null;
  $("start-meter").hidden = $("start-listen-stop").hidden = $("start-listen-cancel").hidden = true;
  $("start-listen").hidden = false;
}

$("start-sound").addEventListener("click", () => {
  startStep("audio");
  setText(startOut, "");
  $("start-listen").focus({ preventScroll: true });
  bring($("start-audio"));
});
$("start-listen-cancel").addEventListener("click", () => {
  stopStartAudio();
  setText(startOut, t("Cancelled. The recording was discarded, and nothing was sent."));
  $("start-listen").focus({ preventScroll: true });
});
$("start-listen").addEventListener("click", async () => {
  if (startAudio) return;
  const run = new AbortController();
  startAudio = run;
  $("start-listen").hidden = true;
  $("start-listen-cancel").hidden = false;
  setWaiting(startOut, t("Starting the microphone..."));
  try {
    const wav = await recordCard(startOut, "start", run.signal);
    if (!wav || run.signal.aborted) return;
    setWaiting(startOut, t("Reading the contact card..."));
    const answer = await decodeRecording(wav, run.signal);
    if (run.signal.aborted) return;
    const contact = readDevicePacket(decodedBytes(answer), verify, tabClient.keys.public);
    if (!contact) throw failure("Use Play as sound on a contact card. For other cards, use QR & Sound in Custom.");
    reviewContact(contact, true);
  } catch (error) {
    if (run.signal.aborted) return;
    setText(startOut, error.name === "NotAllowedError" ? t("Allow the microphone to listen, or scan the contact card instead.") : explain(error), "is-bad");
    bring(startOut);
  } finally {
    if (startAudio === run) stopStartAudio();
  }
});
for (const [id, tab] of [["mode-auto", "start"], ["mode-custom", "another-device"]]) {
  $(id).addEventListener("click", () => {
    if ($(id).getAttribute("aria-pressed") === "true") return;
    selectTab(tab);
    if (shown(talk.element) && writable(peer)) bringTalk(talk);
    else $("try-switch").scrollIntoView({ block: "start", behavior: "instant" });
    catchUp();
  });
}
$("start-back").addEventListener("click", () => {
  stopScan();
  scanned = null;
  setText(startOut, "");
  startStep("choose");
  $("start-show").focus({ preventScroll: true });
});
$("start-copy").addEventListener("click", async () => {
  if (!cardTick()) return;
  const card = shownCard;
  mine.given.add("anyone");
  try {
    await navigator.clipboard.writeText(card.link);
    if (card !== shownCard) return;
    $("start-copy").textContent = t("Copied");
  } catch {
    if (card !== shownCard) return;
    $("start-url").hidden = false;
    $("start-copy").textContent = t("Select the link and copy it");
  }
  setTimeout(() => ($("start-copy").textContent = t("Copy link")), 1500);
});
$("start-share").hidden = typeof navigator.share !== "function";
$("start-share").addEventListener("click", () => {
  if (!cardTick()) return;
  mine.given.add("anyone");
  navigator.share({ url: shownCard.link }).catch(() => {});
});
// Play as sound opens the three bands right under it (Admin, 21 December 2026: "kan man ikke trykke på den, så
// velg?"), with Audible as the clear blue choice. A band is a press, and the sound plays at once.
$("start-play").addEventListener("click", () => {
  if (!cardTick()) return;
  const open = $("start-bands").hidden;
  $("start-bands").hidden = !open;
  $("start-play").setAttribute("aria-expanded", String(open));
  if (open) bring($("start-bands"));
});
const bandButtons = [...$("start-bands").querySelectorAll("[data-band]")];
const BANDS = { audible: mark("Audible"), high: mark("High"), ultrasound: mark("Ultra") };
for (const button of bandButtons) {
  button.addEventListener("click", exclusive(async () => {
    if (!cardTick() || shownCard.expires - Date.now() / 1000 < 30) throw failure("Show a new contact card first.");
    const card = shownCard;
    const band = button.dataset.band;
    // The tab plays in one band, so QR & Sound starts from the same one.
    $("earshot-band").value = band;
    for (const other of bandButtons) other.setAttribute("aria-pressed", String(other === button));
    setWaiting(startOut, t("Turning the card into sound in the {band} band...", { band: [BANDS[band]] }));
    const sound = await cardSound(btoa(String.fromCharCode(...card.packet)), band, "base64");
    if (card !== shownCard || !cardTick() || $("start-card").hidden || pendingLink) return;
    setWaiting(startOut, t("Playing the card. Other devices listen under Connect by sound..."));
    await playSound(sound);
    if (card !== shownCard || !cardTick() || $("start-card").hidden || pendingLink) return;
    setText(startOut, band === "audible" ? t("The card has played.")
      : t("The card has played in the {band} band. If a device did not hear it, choose Audible.", { band: [BANDS[band]] }), "is-ok");
  }, startFailed));
}
function checkExpiry() {
  if (mine && !listening()) inboxEnded(mine);
  cardTick();
}
window.addEventListener("pageshow", checkExpiry);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    checkExpiry();
    syncInboxQr();
  }
  if (document.hidden && startCamera) endScan(t("Camera stopped."));
  if (document.hidden && startAudio) {
    stopStartAudio();
    setText(startOut, t("Listening stopped when you left the page."));
  }
});
// What goes with the tab whatever is kept on the device.
const going = () => Boolean(contact || desk.isOpen() || deskGuest.active() || fileRun || askRun || (keeping.on() && attachments.holds()));
// A tab that is closed or loaded anew loses its messages and drafts, and nobody can answer it any more. So the browser asks
// first, in its own words, for as long as anything is open here. Safari on an iPhone has no such question.
window.addEventListener("beforeunload", (event) => {
  if (keeping.leaving() || !(going() || (listening() && !keeping.safe()))) return;
  event.preventDefault();
  event.returnValue = true;
});
window.addEventListener("pagehide", () => {
  cancelCard();
  if (inboxJob) clearInboxQr();
  stopScan();
  stopStartAudio();
});

function followHash({ scroll }) {
  const fragment = takeDeskFragment();
  if (fragment) {
    deskGuest.show(fragment);
    return;
  }
  if (busy) {
    cancelCard();
    pendingLink = true;
    return;
  }
  // A contact card in a link is read here, and the fragment goes at once.
  if (/^#cz01=/i.test(location.hash)) {
    readContact(location.hash);
    return;
  }
  const [name, ...params] = location.hash.slice(1).split("&");
  // A malformed handoff must also clear an earlier recipient and permission.
  // The bare #poke shortcut keeps its ordinary navigation behavior.
  if (/^#poke[&?%]/i.test(location.hash)) {
    // Only a fragment can carry a contact. Consume it here so reload and Back
    // cannot replay the handoff. Never replace a live invitation.
    const match = /^#poke&to=([a-f0-9]{8})&key=([A-Za-z0-9_-]{43})$/.exec(location.hash);
    history.replaceState(history.state, "", "#poke");
    if ($("poke-form").hidden) {
      selectTab("poke", { updateHash: false });
      setText($("poke-out"), "Your current invitation is still active. Finish it before opening another contact.");
      bring($("poke-out"));
      return;
    }
    manualPoke();
    try {
      reviewPoke(match ? `https://poke.aamio.at/${match[1]}#key=${match[2]}` : "");
    } catch {
      selectTab("poke", { updateHash: false });
      setText($("poke-out"), "Check the contact link and full public key. Nothing has been posted.", "is-bad");
      showPokeForm();
    }
    return;
  }
  // The link to a bot leaves the address at once too, so that neither a reload nor Back brings it again.
  if (/^#ask-a-model[&?%]/i.test(location.hash)) {
    const link = PAGE + location.hash;
    history.replaceState(history.state, "", "#ask-a-model");
    selectTab("ask-a-model", { updateHash: false });
    askOf(link);
    return;
  }
  const to = params.length === 1 && /^(another-device|messages)$/.test(name)
    ? /^to=([a-z2-7]{20})$/.exec(params[0])?.[1] : null;
  // A visit without a view in the link starts with the two buttons.
  if (!name || name === "start") {
    selectTab("start", { replace: true });
    if (scroll) $("try-switch").scrollIntoView({ block: "start", behavior: "instant" });
    catchUp();
    return;
  }
  if (![...TABS, ...LAB, "qrcast", "messages", "poke", "desk"].includes(name)) return;
  selectTab(name, { updateHash: false });
  if (to) {
    $("send-to").value = to;
    $("send-form").dataset.linked = "true";
    showDevice("send");
    setText($("send-out"), "The address came from the link. Write a message and press Send.");
  }
  if (scroll) $(name === "poke" ? "poke-panel" : "try-tabs").scrollIntoView({ block: "start", behavior: "instant" });
  // Whoever scanned a QR code came to write.
  if (to && !inSight($("send-go"))) bring($("send-form"));
  catchUp();
}

// ------------------------------------------------------------------- kept --
//
// What a visitor keeps on the device: the key, whom they have met, the lines, what they have written and not sent, and the
// inbox for the minutes it has left. A line says itself what belongs to it beside its words. Notes about an inbox that has
// come and gone are left out.

const known = (party) => (party?.w ? { key: party.key, w: party.w, sealed: party.sealed } : null);

function snapshot() {
  const { id, w, expireAt, allow, clockOffset, instance } = mine?.inbox ?? {};
  return {
    version: 1,
    seed: hex(tabKeys.seed),
    people: people.list().filter(({ party }) => known(party))
      .map(({ party, count }) => ({ party: known(party), count, theirs: tabClient.theirs.has(party.w) || Boolean(party.device) })),
    peer: known(peer),
    home: PLACES[home] === "earshot" ? home : "inbox",
    lines: talk.lines().filter((line) => !line.sessionNote).map((line) => ({ ...line.said, party: known(line.party),
      sealed: line.classList.contains("is-private"), delivery: line.delivery, marks: emoji.marks(line), ...line.extra?.() })),
    drafts: talk.drafts(),
    inbox: listening() ? { inbox: { id, w, expireAt, allow, clockOffset, instance }, given: [...mine.given], after: mine.after } : null,
  };
}

function relive({ party, sealed, delivery, marks, question, decision, asked, file, ...said }) {
  if (said.note) return void (talk.note(said.note).party = party);
  const line = talk.add({ ...said, whole: true, answer: party && !said.mine ? () => choosePeer(party) : null });
  line.party = party;
  line.delivery = delivery;
  line.classList.toggle("is-private", sealed);
  emoji.bind(line, party, marks?.id, marks);
  if (question) poseQuestion(line, party, { ...(decision ? decisions.again.received(party, decision) : question), was: question });
  if (asked) decisions.again.asked(line, asked);
  if (file) attachments.again(line, file);
}

function comeBack({ people: met, peer: last, lines, drafts, inbox, home: place }) {
  home = place;
  // On the page first: a question that waits for its answer is given up when its line is not there.
  document.querySelector('[data-talk="start"]').append(talk.element);
  for (const { party, count, theirs } of met) {
    people.put(party, count);
    if (theirs) tabClient.theirs.add(party.w);
  }
  talk.fill(drafts);
  peer = last && people.latest(last);
  // The inbox comes first, since a question that is still open goes on in it.
  if (inbox && inbox.inbox.expireAt > Date.now() / 1000) attend(inbox, false);
  for (const line of lines) {
    // One line that cannot be shown here does not keep the others away.
    try { relive(line); } catch { /* It is left out. */ }
  }
  if (!listening() && lines.length) {
    talk.note(t("Your inbox has closed. An inbox lasts only a few minutes. Show or scan a contact card to go on.")).sessionNote = true;
  }
  showPeer();
  startStep(listening() ? "talk" : "choose");
}

const keeping = mountKeep({ talk, aside: kept.aside, snapshot, exclusive, bring, setText, setWaiting,
  worth: () => people.list().length > 0,
  custom: () => $("start").hidden,
  idle: () => !(busy || listening() || going()),
  close: async () => { if (listening()) await tabClient.close(mine.inbox).catch(() => {}); } });
if (kept.state) comeBack(kept.state);

// The visitor has chosen another language. What stands on the page has it already, and this is what scripts put together.
follow(() => {
  for (const line of talk.lines()) if (line.delivery) line.delivery = sayAgain(line.delivery);
  if (lastDelivery) lastDelivery = { said: sayAgain(lastDelivery.said), brief: sayAgain(lastDelivery.brief) };
  $("custom-english").hidden = !$("start").hidden || spoken() === "en";
  people.show(peer, $("start").hidden);
  decisions.refresh();
  attachments.refresh();
  keeping.refresh();
  cardTick();
});

// On arrival, and when a link on the page or the back button changes the
// fragment without loading the page again.
const toBot = /^#ask-a-model[&?%]/i.test(location.hash);
const initialHash = toBot || /^#poke[&?%]/i.test(location.hash) ? "" : location.hash;
followHash({ scroll: true });
if (arrivalDesk && location.hash === "#start") deskGuest.show(arrivalDesk);
arrivalDesk = "";
// Whoever opened what is kept here sees it, unless a link they came by asks for something first.
if (!$("desk-help").open && kept.state && talk.lines().length && $("start-review").hidden && shown(talk.element)) {
  bringTalk(talk);
  readyToWrite(talk);
}
// Native fragment scrolling on a cold load can run after the module, and what stands above the tabs can still change its
// height. The tabs keep their place below the site header until the visitor does something.
function alignTabs() {
  // Someone who has opened a lock is at their messages by now.
  if (kept.state) return;
  const auto = !initialHash || initialHash === "#start";
  if (!auto && ![...TABS, ...LAB, "qrcast", "messages", "desk"].includes(initialHash.slice(1).split("&")[0])) return;
  requestAnimationFrame(() => {
    if (busy || touchedAt > 0 || document.activeElement !== document.body) return;
    // A link to a bot has left the view's own name in the address, and that is where the browser goes once it has loaded.
    if (toBot && location.hash === "#ask-a-model") bringBot();
    if (location.hash !== (initialHash || "#start")) return;
    $("try-switch").scrollIntoView({ block: "start", behavior: "instant" });
    if ($("send-form").dataset.linked === "true" && !inSight($("send-go"))) bring($("send-form"));
  });
}
if (document.readyState === "complete") alignTabs();
else window.addEventListener("load", alignTabs, { once: true });
window.addEventListener("hashchange", () => followHash({ scroll: true }));

// ------------------------------------------------------------ WebAssembly --

const runButtons = [...document.querySelectorAll("[data-exclusive]")];
runButtons.forEach((button) => (button.disabled = true));
try {
  wasm = await import("aamio-wasm");
  wasmSolver = { thread: wasm.solvePow, board: wasm.solveBoardPow };
  $("try-status").hidden = true;
  setText($("try-status"), `aamio-wasm ${wasm.version()} is loaded, so both solvers run.`, "is-ok");
} catch (error) {
  setText($("try-status"), t("aamio-wasm did not load in this browser, so only the JavaScript solver runs: {words}", { words: describe(error) }), "is-bad");
  $("send-wasm").checked = false;
  $("send-wasm").disabled = true;
} finally {
  runButtons.forEach((button) => (button.disabled = false));
  alignTabs();
}
