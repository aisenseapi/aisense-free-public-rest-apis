// The live test at https://aisense.no/try-aamio.
//
// Six views stay mounted in one document. Links, including old QR codes,
// only select a view and prepare fields. They never send or open an inbox.
// Each visitor keeps their private keys in this tab. Use textContent for
// all fields that can come from a partner, a model or a service.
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
  describeSeconds,
  isKey,
  hashPrefix,
  verify,
  b64url,
  unb64url,
  scopeAddress,
} from "aamio";
import * as aamioFiles from "./try-aamio-files.js?v=20261221a";
import { makeCard, readCard, usableCard, decodedText, meterValue, toneState, randomScopeKey, wavFromChunks, checkCard, proofBand, pokeFields,
  firstAnswer, PROOF_PREFIX, CARD_SLACK_SECONDS, CONTACT_TEXT, CONTACT_SECONDS } from "./try-aamio-earshot.js?v=20261218f";

import { initDesk } from "./try-aamio-desk.js?v=20261221a";
import { mountPoke, parsePartner } from "./try-aamio-poke.js?v=20261221a";

window.__tryAamioLoaded = true;

const BASE = "https://aamio.at";
const PAGE = "https://aisense.no/try-aamio";
const QR_ENDPOINT = "https://aisenseapi.com/services/v1/qrcode_encode";
const TABS = ["another-device", "earshot", "files", "ask-a-model", "live-desk", "inside"];
const LAB = ["proof-of-work", "round-trip", "receipts"];
const ADDRESS = /^[a-z2-7]{20}$/;
// One key for the whole tab, as aamio has one key per agent: every inbox, the card, the answers, first contact and
// the file test sign with it, and it ends when the tab closes. The round trip and Ask a model make their own keys.
const tabKeys = Keys.generate();
const tabClient = new Aamio({ keys: tabKeys });
// The work runs on this page, and a tab that stands still for minutes looks
// broken, whatever the inbox allows.
const PAGE_WORK_SECONDS = 60;
tabClient.workBudget = PAGE_WORK_SECONDS;

const $ = (id) => document.getElementById(id);
const short = (text) => String(text).slice(0, 8) + "...";
const fmt = (ms) => (ms < 10 ? ms.toFixed(1) : Math.round(ms).toLocaleString("en")) + " ms";

function clip(text, limit = 480) {
  const value = String(text ?? "");
  return value.length > limit ? value.slice(0, limit) + ` ... (${value.length - limit} more characters)` : value;
}

function setText(element, text, kind = "") {
  element.textContent = text;
  element.classList.remove("is-ok", "is-bad");
  if (kind) element.classList.add(kind);
}

// ------------------------------------------------------------------ notices --
//
// Much here arrives on its own, often out of sight: in another view on a phone, below the fold on a computer,
// or in another tab of this page. An arrival out of sight gets a notice at the bottom of the screen that takes
// you there. One notice per kind, counting repeats. It goes when clicked, when closed, or once its place is in view.

const notices = new Map();

function inView(element) {
  if (!element || !element.getClientRects().length) return false;
  const box = element.getBoundingClientRect();
  return box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth;
}

function dismiss(kind) {
  const notice = notices.get(kind);
  if (!notice) return;
  notices.delete(kind);
  notice.box.remove();
}

function notify(kind, { one, many = one, target, go }) {
  if (document.visibilityState === "visible" && inView(target)) return;
  let notice = notices.get(kind);
  if (!notice) {
    const box = document.createElement("div");
    box.className = "try-notice";
    box.dataset.kind = kind;
    const open = document.createElement("button");
    open.type = "button";
    open.className = "try-notice-go";
    const label = document.createElement("span");
    const action = document.createElement("b");
    action.textContent = "Show";
    open.append(label, action);
    const close = document.createElement("button");
    close.type = "button";
    close.className = "try-notice-close";
    close.setAttribute("aria-label", "Dismiss this notice");
    close.textContent = "×";
    box.append(open, close);
    notice = { box, label, count: 0 };
    open.addEventListener("click", () => {
      if (busy) return;
      dismiss(kind);
      notice.go();
    });
    close.addEventListener("click", () => dismiss(kind));
    notices.set(kind, notice);
    $("try-notices").append(box);
  }
  notice.count++;
  notice.target = target;
  notice.go = go;
  notice.label.textContent = notice.count === 1 ? one : many.replace("{n}", String(notice.count));
}

// A notice goes by itself once its place is in view: after a scroll, a resize, or a change of tab, view or role.
function sweepNotices() {
  if (document.visibilityState !== "visible") return;
  for (const [kind, notice] of notices) if (inView(notice.target)) dismiss(kind);
}
addEventListener("scroll", sweepNotices, { passive: true });
addEventListener("resize", sweepNotices);
document.addEventListener("visibilitychange", sweepNotices);

// Brings a place into view: its tab, its role and, on a phone, its view. A field there gets the focus.
function reveal({ tab = "another-device", view = null, role = null, element }) {
  if (view === "earshot" || view === "files") tab = view;
  if ($("tab-" + tab).getAttribute("aria-selected") !== "true" || tab === "earshot") selectTab(tab);
  if (role) selectRole(role);
  if (view === "inbox" || view === "send") showDevice(view);
  element.scrollIntoView({ block: "center", behavior: "instant" });
  if (element.matches("textarea, input, button, select")) element.focus({ preventScroll: true });
}

// A status that is still waiting ends in three dots that pulse, still for a visitor who prefers
// less motion. Only this page's own waiting texts use it, so a text from elsewhere never pulses.
function setWaiting(element, text) {
  setText(element, text.replace(/\.\.\.$/, ""));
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

function describe(error) {
  if (error instanceof GateStop) return `${error.reason} ${error.fix}`;
  if (error instanceof AamioError) {
    const body = error.body && typeof error.body === "object" ? error.body : {};
    return `aamio.at answered ${error.status}: ${body.error ?? error.message}${body.fix ? ". " + body.fix : ""}`;
  }
  return error && error.message ? error.message : String(error);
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

// Preserve old fragment names and keep back/forward local. Only a link
// with a validated destination can prefill Send, never a normal tab click.
function selectTab(name, { focus = false, updateHash = true, replace = false } = {}) {
  const lab = LAB.includes(name) ? name : "proof-of-work";
  const tab = LAB.includes(name) ? "inside" : name === "qrcast" ? "earshot"
    : name === "messages" || name === "poke" ? "another-device" : name === "desk" ? "live-desk" : name;
  if (!TABS.includes(tab)) return;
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
    if (!qr && (!compact.matches || $("earshot-panel").dataset.role === "play")) $("device-posts").hidden = true;
  }
  if (tab === "another-device") {
    showDevice($("device-unread").hidden ? deviceTools.dataset.view || "inbox" : "inbox");
    if (name === "poke") $("poke-panel").open = true;
  }
  if (focus) tabButtons[TABS.indexOf(tab)].focus();
  if (updateHash && location.hash !== "#" + name) {
    history[replace ? "replaceState" : "pushState"](null, "", "#" + name);
  }
  sweepNotices();
}

function go(name) {
  selectTab(name, { focus: true });
  $("try-tabs").scrollIntoView({ block: "start", behavior: "instant" });
}

for (const button of document.querySelectorAll("[data-route]")) {
  button.addEventListener("click", () => selectTab(button.dataset.route));
}

tabButtons.forEach((button, index) => {
  button.addEventListener("click", () => selectTab(TABS[index]));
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
  const response = await recordingFetch(`${BASE}/${w}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ gate }),
  });
  const answer = await response.json().catch(() => ({}));
  if (response.status !== 201) throw new AamioError(response.status, answer, answer.error);
  return { id, w, expireAt: answer.expire_at, allow: answer.allow || ["*"] };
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

// The same forms and sessions stay mounted on a phone. Switch views only on a
// tap or a link, never because a message arrived while someone was typing.
const compact = matchMedia("(max-width: 760px)");
const deviceTools = $("device-tools");
const deviceButtons = [...$("device-switch").querySelectorAll("[data-view]")];
const roleButtons = [...$("earshot-panel").querySelectorAll("[data-role]")];
const header = document.querySelector(".site-header");
if (header && window.ResizeObserver) {
  new ResizeObserver(() => {
    $("try-tabs").parentElement.style.setProperty("--device-top", Math.ceil(header.getBoundingClientRect().height) + "px");
  }).observe(header);
}

function showDevice(view) {
  deviceTools.dataset.view = view;
  for (const button of deviceButtons) button.setAttribute("aria-pressed", String(button.dataset.view === view));
  for (const pane of deviceTools.querySelectorAll("[data-pane]")) pane.dataset.active = String(pane.dataset.pane === view);
  if (view === "inbox" && !$("device-unread").hidden) {
    // A hidden textarea had no height when the message arrived.
    $("recv-out").scrollTop = $("recv-out").scrollHeight;
    $("device-unread").hidden = true;
  }
  sweepNotices();
}

function switchDevice(view) {
  showDevice(view);
  if ($("another-device").hidden || location.hash.includes("&to=")) selectTab("another-device");
  if (view === "inbox" && mine) {
    $("recv-out").scrollIntoView({ block: "center", behavior: "instant" });
  } else {
    deviceTools.scrollIntoView({ block: "start", behavior: "instant" });
  }
}

function selectRole(role) {
  $("earshot-panel").dataset.role = role;
  for (const button of roleButtons) button.setAttribute("aria-pressed", String(button.dataset.role === role));
  if (role === "play") {
    $("earshot-new").hidden = true;
    $("device-posts").hidden = true;
  }
  sweepNotices();
}

for (const button of deviceButtons) button.addEventListener("click", () => switchDevice(button.dataset.view));
for (const button of roleButtons) button.addEventListener("click", () => selectRole(button.dataset.role));
showDevice("inbox");
selectRole("listen");

// ---------------------------------------------------- 3. another device: receive --

let mine = null;
let countdown = null;

function startCountdown(expireAt) {
  clearInterval(countdown);
  const tick = () => {
    const left = Math.max(0, Math.round(expireAt - Date.now() / 1000));
    $("recv-left").textContent = left > 0 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left` : "expired";
    $("earshot-player-inbox").textContent = left > 0 ? `View inbox (${$("recv-left").textContent})` : "View expired inbox";
    if (left === 0) {
      clearInterval(countdown);
      // The time is up before the next read says so: the spinner stops with the clock.
      if (mine && !mine.ended) { mine.ended = true; inboxState("ended"); }
    }
  };
  tick();
  countdown = setInterval(tick, 1000);
}

async function drawQr(w) {
  const image = $("recv-qr");
  const note = $("recv-qr-note");
  image.hidden = true;
  setWaiting(note, "Making a QR code...");
  try {
    const response = await fetch(QR_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payload: `${PAGE}#another-device&to=${w}` }),
    });
    const answer = await response.json();
    if (!response.ok || typeof answer.qrcode_image !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(answer.qrcode_image)) {
      throw new Error("no image");
    }
    if (!mine || mine.inbox.w !== w) return;
    image.src = "data:image/png;base64," + answer.qrcode_image;
    image.hidden = false;
    note.textContent = "Scan it with a phone. This page opens there with the address filled in.";
  } catch {
    if (mine && mine.inbox.w === w) note.textContent = "The QR code could not be made just now. Copy the address instead.";
  }
}

// One message as lines of the inbox: when, from whom, whether the signature held and how much work came with it,
// then the text. Everything is set as text: what arrives is from whoever holds the address.
function messageText(message) {
  const when = message.at ? new Date(message.at * 1000).toLocaleTimeString() : "now";
  const pow = `pow ${message.met?.pow ?? 0}`;
  const who = !message.from ? `an unsigned writer (unsigned, ${pow})`
    : message.verified ? `${short(message.from)} (verified, ${pow})`
    : `${short(message.from)} (signature not verified, ${pow})`;
  return `${when}, from ${who}\n${clip(textOf(message), 280)}`;
}

// The inbox listens until it ends: the spinner says so, in the middle while nothing has come, in the corner after.
function inboxState(state) {
  const box = $("recv-inbox");
  box.dataset.state = state;
  box.dataset.empty = String($("recv-out").value === "");
  if (state === "ended" && $("recv-out").value === "") $("recv-out").placeholder = "The inbox has ended.";
  updateReplyControls();
}

async function listenTo(session) {
  const area = $("recv-out");
  let count = 0;
  try {
    for await (const message of session.client.listen(session.inbox, { wait: 25, signal: session.stop.signal })) {
      if (mine !== session) return;
      const pokeReply = poke.receive(message, session.inbox);
      area.value = area.value ? `${area.value}\n----------\n${messageText(message)}` : messageText(message);
      area.scrollTop = area.scrollHeight;
      if ($("another-device").hidden || (compact.matches && deviceTools.dataset.view !== "inbox")) $("device-unread").hidden = false;
      notify("inbox", { one: "A new message in your inbox", many: "{n} new messages in your inbox", target: area,
        go: () => reveal({ view: "inbox", element: area }) });
      // Only the latest message supplies a reply address. Never change a draft on arrival.
      const address = message.json?.reply_to;
      session.replyTo = !pokeReply && !message.encrypted && typeof address === "string" && ADDRESS.test(address) ? address : null;
      $("recv-reply").hidden = !session.replyTo;
      count++;
      inboxState("listening");
      setText($("recv-state"), `${count} ${count === 1 ? "message has" : "messages have"} arrived. The newest is at the bottom.`);
    }
  } catch (error) {
    if (session.stop.signal.aborted || mine !== session) return;
    const expired = error instanceof AamioError && error.status === 410;
    session.ended = true;
    clearInterval(countdown);
    $("recv-left").textContent = expired ? "expired" : "offline";
    $("earshot-player-inbox").textContent = expired ? "View expired inbox" : "View offline inbox";
    inboxState("ended");
    setText($("recv-state"), expired ? "The inbox has expired. Open a new one to go on." : "Stopped listening. " + describe(error), expired ? "" : "is-bad");
  }
}

// An inbox that still listens is not thrown away on one click: a new one closes it, and what is written to it after
// that is lost (Admin, 13 December 2026: "da mister man den gamle og det blir surr").
const listening = () => Boolean(mine && !mine.ended && Date.now() / 1000 < mine.inbox.expireAt);

// Play already owns the exclusive lock. Both buttons use the same unwrapped inbox operation. Open a new inbox gives
// ten minutes; Play a card asks for as long as its card.
const INBOX_SECONDS = 600;
async function startInbox(seconds = INBOX_SECONDS) {
  const client = tabClient;
  const inbox = await openInbox(seconds, { signedOnly: false, gate: { advise: { pow: { bits: 16 } } } });
  $("recv-confirm").hidden = true;
  if (mine) {
    mine.stop.abort();
    mine.client.close(mine.inbox).catch(() => {});
    mine = null;
  }
  clearInterval(countdown);
  $("recv-out").value = "";
  $("recv-out").placeholder = "Waiting for messages...";
  $("recv-reply").hidden = true;
  mine = { client, inbox, stop: new AbortController(), ended: false, replyTo: null };
  $("device-unread").hidden = true;
  $("recv-w").textContent = inbox.w;
  $("recv-box").hidden = false;
  inboxState("listening");
  $("recv-open").textContent = "Open a new inbox";
  setText($("recv-state"), `Waiting for messages. Anyone with the address can write, and 16 bits of work are asked for but not required. This tab signs with the key ${short(client.keys.public)}`);
  startCountdown(inbox.expireAt);
  renderCode();
  drawQr(inbox.w);
  listenTo(mine);
}

const openNew = exclusive(startInbox, (error) => {
  setText($("recv-state"), "Could not open a new inbox. " + describe(error), "is-bad");
});

$("recv-open").addEventListener("click", () => {
  if (!listening()) { openNew(); return; }
  $("recv-confirm-w").textContent = mine.inbox.w;
  $("recv-confirm").hidden = false;
  $("recv-confirm-no").focus();
});
$("recv-confirm-yes").addEventListener("click", () => openNew());
$("recv-confirm-no").addEventListener("click", () => { $("recv-confirm").hidden = true; $("recv-open").focus(); });

$("recv-copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("recv-w").textContent);
    $("recv-copy").textContent = "Copied";
  } catch {
    $("recv-copy").textContent = "Select it and copy";
  }
  setTimeout(() => ($("recv-copy").textContent = "Copy address"), 1500);
});

// ------------------------------------------------------ 3. another device: send --

function prepareReply(address) {
  $("send-to").value = address;
  setText($("send-out"), "Check the reply address and your message before pressing Send.");
  if ($("another-device").hidden) selectTab("another-device");
  if (compact.matches) switchDevice("send");
  else $("send-to").scrollIntoView({ block: "center" });
  $("send-text").focus({ preventScroll: true });
}

$("recv-reply").addEventListener("click", () => {
  if (mine?.replyTo) prepareReply(mine.replyTo);
});

for (const id of ["send-to", "send-text"]) {
  $(id).addEventListener("input", () => {
    if ($("send-out").classList.contains("is-bad")) setText($("send-out"), "");
  });
}

$("send-go").addEventListener("click", exclusive(async () => {
  const out = $("send-out");
  const to = $("send-to").value.trim().toLowerCase();
  if (!ADDRESS.test(to)) {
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
  // The tab's key signs every answer, so it matches the card's key also after the inbox ends.
  // Only a listening inbox is offered as reply_to, below.
  const client = tabClient;
  const useWasm = $("send-wasm").checked && Boolean(wasmSolver);
  const gate = await client.gate(to);
  const bits = gate?.require?.pow?.bits ?? gate?.advise?.pow?.bits ?? 0;
  setWaiting(out, bits ? `The inbox asks for ${bits} bits of work. Working in ${useWasm ? "WebAssembly" : "JavaScript"}...` : "Sending...");
  await paint();
  setWorkSolver(useWasm ? wasmSolver : null);
  const required = gate?.require?.pow?.bits ?? 0;
  if (required > 16 && expectedSeconds(required) > PAGE_WORK_SECONDS) {
    setText(out, `The inbox requires ${required} bits of work, about ${describeSeconds(expectedSeconds(required))} in ${useWasm ? "WebAssembly" : "JavaScript"} on this device, and this page stops at a minute. Nothing was sent.${useWasm ? "" : " With WebAssembly on, the same work goes about eighteen times faster."}`, "is-bad");
    return;
  }
  const started = performance.now();
  const body = { text };
  if (listening()) body.reply_to = mine.inbox.w;
  const sent = await client.send(to, body);
  const took = performance.now() - started;
  const work = bits
    ? `It asked for ${bits} bits, the work was done in ${useWasm ? "WebAssembly" : "JavaScript"}, and aamio.at counted pow ${sent.met?.pow ?? 0}.`
    : "It asks for no work.";
  setText(out, `Delivered as message ${sent.seq}, signed as ${short(client.keys.public)}, ${fmt(took)} in all. ${work}${body.reply_to ? " It carries your inbox as reply_to." : ""}`, "is-ok");
}, (error) => setText($("send-out"), "Stopped. " + describe(error), "is-bad")));

// ------------------------------------------------- 3. another device: a file --
//
// aamio-files 0.5.0 formats 1 (direct) and 3 (encrypted Storage). This tab has an inbox only the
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
  if (!isKey(key) || b64url(unb64url(key)) !== key) throw new FileStop("Write your partner's full public key: 43 characters, as aamio whoami prints it.");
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
  await filesClient.send(fileLink.target, aamioFiles.bodyOf(frame, fileLink.inbox.w), { encryptTo: fileLink.partner });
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
  if (result.kind === "failed") {
    setText(out, "Your partner could not save and check the file.", "is-bad");
    return;
  }
  setText(out, `Saved by your partner: ${offer.name}, SHA-256 ${offer.sha256}`, "is-ok");
  notify("receipt", { one: "Your partner saved the file", target: out, go: () => reveal({ view: "files", element: out }) });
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
    large ? "AI SENSE Storage sees IP addresses, sizes and times. Only encrypted bytes go there, for up to 24 hours or three downloads. Approve this transfer only?"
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
      $("device-offer").hidden = true;
      dismiss("offer");
      yes.onclick = null;
      no.onclick = null;
      if (value === null) reject(new FileStop(signal.aborted ? "Stopped." : "The offer expired. Ask for a new one."));
      else resolve(value);
    };
    box.hidden = false;
    if (receiving) {
      $("device-offer").hidden = false;
      notify("offer", { one: "A file is offered to you", target: box, go: () => reveal({ view: "files", element: box }) });
    }
    yes.onclick = () => done(true);
    no.onclick = () => done(false);
    signal.addEventListener("abort", abort, { once: true });
    if (!receiving || inView(box)) no.focus();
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
      if (!stop.signal.aborted) notify("files", { one: "The file exchange stopped", target: out, go: () => reveal({ view: "files", element: out }) });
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
    reset = setTimeout(() => (button.textContent = label), 2000);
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
  $("code-out").textContent = CODE[codeChoice](mine ? mine.inbox.w : "<address>");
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
      throw Object.assign(new Error(`The audio endpoint answered HTTP ${response.status}.${said ? " " + said : ""}`), { status: response.status });
    }
    return response;
  } finally {
    clearTimeout(timer);
  }
}

async function cardSound(card, band) {
  const response = await audioRequest("audio_encode", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "audio/wav" },
    body: JSON.stringify({ data: card, input_encoding: "utf8", mode: band }),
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
      audio.addEventListener("error", () => reject(new Error("The browser could not play the sound.")), { once: true });
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

function watchingText(state) {
  const until = clockTime(state.expires);
  return state.seen
    ? `${state.seen} ${state.seen === 1 ? "post has" : "posts have"} arrived in the scope. Watching for more until ${until}...`
    : `The card has played. Watching the scope for posts until ${until}...`;
}

function showPost(state, post) {
  if (played !== state || !post || typeof post.text !== "string") return;
  const item = document.createElement("li");
  const line = document.createElement("p");
  const who = typeof post.key === "string" && isKey(post.key) ? short(post.key) : "A writer";
  line.textContent = `${who}: ${typeof post.title === "string" && post.title ? post.title + ". " : ""}${post.text}`;
  item.append(line);
  if (typeof post.w === "string" && ADDRESS.test(post.w)) {
    const answer = document.createElement("button");
    answer.type = "button";
    answer.className = "try-small-button";
    answer.textContent = "Answer";
    answer.addEventListener("click", () => prepareReply(post.w));
    item.append(answer);
  }
  $("earshot-posts").append(item);
  $("earshot-posts").hidden = false;
  if ($("earshot").hidden || $("earshot-panel").hidden || (compact.matches && $("earshot-panel").dataset.role !== "play")) $("device-posts").hidden = false;
  if (compact.matches) {
    if ($("earshot-panel").dataset.role !== "play") $("earshot-new").hidden = false;
  }
  state.seen++;
  setWaiting($("earshot-play-out"), watchingText(state));
  notify("posts", { one: "A new post in your card's scope", many: "{n} new posts in your card's scope", target: $("earshot-posts"),
    go: () => reveal({ view: "earshot", role: "play", element: $("earshot-posts") }) });
}

async function watchScope(state) {
  const out = $("earshot-play-out");
  state.watching = true;
  $("earshot-again").hidden = false;
  $("earshot-stop").hidden = false;
  setWaiting(out, watchingText(state));
  let after = state.after || 0;
  try {
    while (!state.stop.signal.aborted && Date.now() / 1000 < state.expires) {
      const wait = Math.max(1, Math.min(25, Math.floor(state.expires - Date.now() / 1000)));
      const page = await state.client.board.find({ scopeKey: state.scopeKey, after, wait }, { signal: state.stop.signal });
      if (state.stop.signal.aborted || played !== state) break;
      for (const post of Array.isArray(page.posts) ? page.posts : []) showPost(state, post);
      if (Number.isInteger(page.next) && page.next > after) after = state.after = page.next;
    }
    if (played === state) setText(out, state.stop.signal.aborted ? "Stopped watching the scope." : "The card has expired. Play a new one to go on.");
  } catch (error) {
    if (played === state) {
      if (state.stop.signal.aborted) setText(out, "Stopped watching the scope.");
      else setText(out, "Stopped watching the scope. " + describe(error), "is-bad");
    }
  } finally {
    state.watching = false;
    if (played === state) {
      $("earshot-stop").hidden = true;
      // After an error Play again plays the card and watches again; after Stop or the end it has nothing to do.
      if (state.stop.signal.aborted || Date.now() / 1000 >= state.expires) $("earshot-again").hidden = true;
    }
  }
}

// Play and Play again use the inbox that listens, or open one that lasts until the card ends, an hour for a new card.
// They never close an inbox that listens. The inbox's end is the card's end, so the page shows one clock.
async function playerInbox(out, until = Math.floor(Date.now() / 1000) + CARD_SECONDS) {
  if (!listening()) {
    setWaiting(out, "Opening an inbox for replies...");
    try {
      await startInbox(Math.max(60, Math.ceil(until - Date.now() / 1000)));
    } catch (error) {
      throw new Error("Could not open an inbox for replies. " + describe(error));
    }
  }
  $("earshot-player-inbox").hidden = false;
  return Math.floor(mine.inbox.expireAt);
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
      ["name", card.name], ["scope", card.address], ["expires", expiry],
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
  $("earshot-posts").replaceChildren();
  $("earshot-posts").hidden = true;
  setWaiting(out, "Playing the card...");
  await playSound(sound);
  watchScope(state);
}, (error) => setText($("earshot-play-out"), "Stopped. " + describe(error), "is-bad")));

function canReplay(state) {
  if (!state || played !== state || state.stop.signal.aborted) return false;
  if (Date.now() / 1000 >= state.expires) {
    $("earshot-again").hidden = true;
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
  if (state.watching) setWaiting($("earshot-play-out"), watchingText(state));
  else watchScope(state);
}, (error) => setText($("earshot-play-out"), "Stopped. " + describe(error), "is-bad")));

$("earshot-stop").addEventListener("click", () => {
  if (!played) return;
  played.stop.abort();
  $("earshot-stop").hidden = true;
  $("earshot-again").hidden = true;
  setText($("earshot-play-out"), "Stopped watching the scope.");
});

// The microphone through the capture worklet of the audio pages: it stops by itself a moment after
// the tones end, and the PCM goes to the decoder as WAV. Nothing is recorded before the click.
async function recordCard(out) {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !AudioContextClass || !window.AudioWorkletNode) {
    throw new Error("Listening needs HTTPS and a browser that lets a page record from the microphone.");
  }
  let context;
  try {
    context = new AudioContextClass({ sampleRate: 48000 });
  } catch {
    context = new AudioContextClass();
  }
  let stream = null;
  try {
    await context.resume();
    await context.audioWorklet.addModule("/assets/audio-capture-worklet.js?v=20261215a");
    setText(out, "Allow the microphone. Listening starts when the browser is ready.");
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false }, video: false });
    const rate = context.sampleRate;
    if (rate !== 44100 && rate !== 48000) throw new Error("This microphone does not give 44.1 or 48 kHz audio.");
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
      $("earshot-tones").dataset.state = state;
      $("earshot-tones").textContent = { none: "No tones yet", hearing: "Hearing tones", pause: "Waiting for more tones", ended: "Tones ended" }[state];
    };
    $("earshot-level").value = 0;
    $("earshot-elapsed").textContent = `0.0 / ${LISTEN_SECONDS} s`;
    showTones("none");
    $("earshot-meter").hidden = false;
    const cancelled = await new Promise((resolve) => {
      let done = false;
      const finish = (cancel) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        $("earshot-listen-stop").removeEventListener("click", stopHere);
        $("earshot-listen-cancel").removeEventListener("click", cancelHere);
        resolve(cancel);
      };
      const stopHere = () => finish(false);
      const cancelHere = () => finish(true);
      const timer = setTimeout(stopHere, LISTEN_SECONDS * 1000);
      $("earshot-listen-stop").addEventListener("click", stopHere);
      $("earshot-listen-cancel").addEventListener("click", cancelHere);
      $("earshot-listen-stop").hidden = false;
      $("earshot-listen-cancel").hidden = false;
      node.port.onmessage = (event) => {
        if (event.data.limit) return finish(false);
        if (done || !event.data.pcm) return;
        chunks.push(event.data.pcm);
        samples += event.data.pcm.length;
        $("earshot-level").value = meterValue(event.data.level || 0);
        $("earshot-elapsed").textContent = `${(samples / rate).toFixed(1)} / ${LISTEN_SECONDS} s`;
        const state = toneState(event.data.toneSamples, event.data.lastToneSample, samples, rate, QUIET_SECONDS);
        if (state !== heardState) {
          heardState = state;
          showTones(state);
          if (state === "hearing") setWaiting(out, "Hearing tones. Keep both devices still until they end...");
        }
        const ended = event.data.toneSamples >= rate && samples - event.data.lastToneSample >= rate * QUIET_SECONDS;
        if (ended || samples >= rate * LISTEN_SECONDS) finish(false);
      };
      setWaiting(out, "Listening. Play the card on the other device now...");
    });
    node.port.onmessage = null;
    source.disconnect();
    node.disconnect();
    if (heardState === "hearing" || heardState === "pause") showTones("ended");
    if (cancelled) return null;
    if (!samples) throw new Error("Nothing was recorded.");
    return wavFromChunks(chunks, rate);
  } finally {
    $("earshot-listen-stop").hidden = true;
    $("earshot-listen-cancel").hidden = true;
    if (stream) for (const track of stream.getTracks()) track.stop();
    context.close().catch(() => {});
  }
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

// Opening an inbox is a separate, explicit action. Reuse Receive's session
// without replacing a live inbox or posting anything on the visitor's behalf.
function updateReplyControls() {
  const ready = listening();
  // A signed card is knocked on the way the aamio core does it, with an inbox of the contact's own.
  const signed = Boolean(heard && heard.verified);
  // The aamio core knocks only on a signed card before its end: the two minutes of slack are for hearing it.
  $("earshot-contact").hidden = !signed || heard.ended;
  $("earshot-open").hidden = signed || ready;
  $("earshot-post").hidden = signed || !ready;
  $("earshot-inbox").hidden = signed || !mine;
  $("earshot-text-label").textContent = signed ? "Words with the contact request" : "Message into the scope";
  $("earshot-inbox-hint").textContent = signed && heard.ended
    ? "This signed card has ended. Ask its owner for a new one."
    : signed
    ? "Make contact knocks the way aamio does: a contact request in the card's scope, with an inbox of its own for an hour. Only answers signed by the card's key are shown."
    : ready ? "This post includes your inbox address for replies."
    : "Open a ten-minute inbox for replies. You decide when to post.";
}

$("earshot-open").addEventListener("click", async () => {
  if (busy || !heard || listening()) return;
  const out = $("earshot-post-out");
  if (!usableCard(heard).ok) {
    setText(out, "The card has expired. Listen for a new one.", "is-bad");
    return;
  }
  setWaiting(out, "Opening an inbox...");
  await openNew();
  updateReplyControls();
  if (listening()) setText(out, "");
  else setText(out, $("recv-state").textContent, "is-bad");
});

function viewInbox() {
  if ($("another-device").hidden) selectTab("another-device");
  if (compact.matches) switchDevice("inbox");
  else $("recv-out").scrollIntoView({ block: "center", behavior: "instant" });
  $("recv-out").focus({ preventScroll: true });
}

$("earshot-inbox").addEventListener("click", viewInbox);
$("earshot-player-inbox").addEventListener("click", viewInbox);

function listenStep(step) {
  $("earshot-heading").textContent = step === "received" ? "Card received" : "Listen for a card";
  $("earshot-setup").hidden = step !== "ready";
  $("earshot-listen").hidden = step !== "ready";
  $("earshot-meter").hidden = true;
  $("earshot-heard").hidden = step !== "received";
}

$("earshot-reset").addEventListener("click", () => {
  heard = null;
  listenStep("ready");
  setText($("earshot-listen-out"), "");
  $("earshot-listen").focus({ preventScroll: true });
});

$("earshot-listen").addEventListener("click", exclusive(async () => {
  const out = $("earshot-listen-out");
  heard = null;
  selectRole("listen");
  listenStep("recording");
  setText($("earshot-post-out"), "");
  const wav = await recordCard(out);
  if (wav === null) {
    listenStep("ready");
    setText(out, "Cancelled. The recording was discarded, and nothing was sent.");
    return;
  }
  setWaiting(out, "Reading the card...");
  const decodeHeaders = { "Content-Type": "audio/wav", Accept: "application/json" };
  const response = await audioRequest("audio_decode/auto", { method: "POST", headers: decodeHeaders, body: wav });
  const answer = await response.json();
  const again = "Play the card again, closer or a little louder.";
  let text;
  try {
    text = decodedText(answer);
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
  if (heard.verified && $("earshot-text").value === $("earshot-text").defaultValue) $("earshot-text").value = CONTACT_TEXT;
  showHeardCard(text, heard);
  $("earshot-received-details").open = false;
  $("earshot-summary").textContent = heardSummary(heard);
  updateReplyControls();
  listenStep("received");
  notify("card", { one: "A card was heard", target: $("earshot-heard"), go: () => reveal({ view: "earshot", role: "listen", element: $("earshot-heard") }) });
  const grace = heard.expires_at * 1000 <= Date.now() ? "Within the two-minute grace period. " : "";
  if (heard.verified && heard.ended) setText(out, "Signed, but the card's end has passed, so this tab does not knock: the aamio core would refuse it as well. Ask for a new card.");
  else if (heard.verified) setText(out, grace + "Signed: the proof fits the card. Make contact to knock the way aamio does.", "is-ok");
  else if (heard.proofUnknown) setText(out, grace + "The band above, where a signed card plays its proof, could not be read just now, so the proof is unknown and the card is treated as unverified.");
  else setText(out, grace + "A card on its own is unverified.");
}, (error) => {
  listenStep("ready");
  setText($("earshot-listen-out"), "Stopped. " + describe(error), "is-bad");
  notify("card", { one: "Listening ended without a card", target: $("earshot-listen-out"),
    go: () => reveal({ view: "earshot", role: "listen", element: $("earshot-listen-out") }) });
}));

$("earshot-post").addEventListener("click", exclusive(async () => {
  const out = $("earshot-post-out");
  if (!heard) throw new Error("Listen for a card first.");
  if (!usableCard(heard).ok) throw new Error("The card's end passed more than two minutes ago, so it is not used. Listen for a new card.");
  if (!listening()) {
    updateReplyControls();
    throw new Error("Open an inbox for replies first.");
  }
  const text = $("earshot-text").value.trim();
  if (!text) throw new Error("Write a message first.");
  setWorkSolver(wasmSolver || null);
  setWaiting(out, "Posting into the scope, with the work the board advises...");
  const { post } = await mine.client.board.post({ kind: "need", title: "Heard your card", text, scope: heard.address }, { inbox: mine.inbox });
  setText(out, `Posted into the scope${post && typeof post.id === "string" ? " as " + post.id : ""}. Choose View inbox to read replies.`, "is-ok");
}, (error) => setText($("earshot-post-out"), "Stopped. " + describe(error), "is-bad")));

// First contact, the hearing side (aamio-js src/node-contact.js and aamio-python runtime.py poke_send): a signed
// card is knocked on with a contact request in its scope, and an inbox of the contact's own is opened for the hour the
// service gives a thread. Only messages sealed to this tab and signed by the card's key are taken; the first names the
// request and says where to write back. No partner is made: the tab's key ends with the tab.
let contact = null;

function contactLine(who, text) {
  const item = document.createElement("li");
  const line = document.createElement("p");
  line.textContent = `${who}: ${text}`;
  item.append(line);
  const log = $("earshot-contact-log");
  if (log.childElementCount >= 20) log.firstElementChild.remove();
  log.append(item);
}

function endContact(message) {
  const state = contact;
  if (!state) return;
  contact = null;
  state.stop.abort();
  state.client.close(state.inbox).catch(() => {});
  $("earshot-contact-send").hidden = true;
  $("earshot-contact-end").hidden = true;
  setText($("earshot-contact-out"), message);
}

async function watchContact(state) {
  const out = $("earshot-contact-out");
  const until = new Date(state.until).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  try {
    while (contact === state && !state.stop.signal.aborted && Date.now() < state.until) {
      const wait = Math.max(1, Math.min(25, Math.floor((state.until - Date.now()) / 1000)));
      let page;
      try {
        page = await state.client.read(state.inbox, { after: state.after, wait, signal: state.stop.signal });
      } catch (error) {
        if (state.stop.signal.aborted) break;
        if (error instanceof AamioError && error.status === 429) {
          await fileSleep(2000);
          continue;
        }
        throw error;
      }
      if (contact !== state || state.stop.signal.aborted) break;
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
        if (typeof body.reply_to === "string" && ADDRESS.test(body.reply_to)) state.replyTo = body.reply_to;
        contactLine("They", typeof body.text === "string" && body.text.trim() ? body.text : "(a message without words)");
        notify("contact", { one: "The card's owner wrote to you", many: "{n} messages from the card's owner", target: $("earshot-contact-log"),
          go: () => reveal({ view: "earshot", role: "listen", element: $("earshot-contact-box") }) });
        $("earshot-contact-send").hidden = false;
        setText(out, `The agent answered, signed by its card's key. Write back until ${until}.`, "is-ok");
      }
    }
    if (contact === state) endContact(state.stop.signal.aborted ? "The contact has ended." : "The contact's hour is over, and its inbox is closed.");
  } catch (error) {
    if (contact === state) endContact("The contact stopped. " + describe(error));
  }
}

$("earshot-contact").addEventListener("click", exclusive(async () => {
  const out = $("earshot-post-out");
  if (!heard || !heard.verified) throw new Error("Listen for a signed card first.");
  if (heard.expires_at === null || Date.now() / 1000 >= heard.expires_at) {
    throw new Error("The card's end has passed, so this tab does not knock: the aamio core would refuse it as well. Listen for a new card.");
  }
  const selected = heard;
  const fields = pokeFields(selected, hashPrefix(selected.key), $("earshot-text").value);
  const client = tabClient;
  setWorkSolver(wasmSolver || null);
  setWaiting(out, "Opening an inbox for the contact's hour...");
  // The board takes a contact request only with an inbox that any signed key may write to, and answers 409 to one that
  // names a key. The reader below shows only verified, sealed answers from the card's own key.
  const inbox = await client.open({ ttl: CONTACT_SECONDS, allow: ["*"] });
  let post;
  try {
    if (inbox.allowAnswered !== undefined) throw new Error("The inbox did not open with the rules it was asked for.");
    const left = selected.expires_at - Math.ceil(Date.now() / 1000);
    if (heard !== selected || left < 60) throw new Error("Use the same signed card with at least a minute left. Nothing was posted.");
    setWaiting(out, "Knocking on the door, with the work the board advises...");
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
  $("earshot-contact-log").replaceChildren();
  contactLine("You", fields.text);
  $("earshot-contact-box").hidden = false;
  $("earshot-contact-send").hidden = true;
  $("earshot-contact-end").hidden = false;
  setText(out, `Knocked as ${post.id}.`, "is-ok");
  setWaiting($("earshot-contact-out"), `Waiting for an answer signed by the key that starts ${state.key.slice(0, 8)}...`);
  watchContact(state);
}, (error) => setText($("earshot-post-out"), "Stopped. " + describe(error), "is-bad")));

$("earshot-contact-send").addEventListener("click", exclusive(async () => {
  const out = $("earshot-contact-out");
  const state = contact;
  if (!state || state.stop.signal.aborted || Date.now() >= state.until) throw new Error("There is no open contact.");
  if (!state.replyTo) throw new Error("Wait for the agent's first answer, which says where to write back.");
  const text = $("earshot-contact-text").value.trim();
  if (!text) throw new Error("Write a message first.");
  setWorkSolver(wasmSolver || null);
  setWaiting(out, "Sending, sealed to the agent's key...");
  await state.client.send(state.replyTo, JSON.stringify({ from: state.own, reply_to: state.inbox.w, text }), { encryptTo: state.key });
  if (contact !== state) return;
  contactLine("You", text);
  if ($("earshot-contact-text").value.trim() === text) $("earshot-contact-text").value = "";
  setText(out, "Sent, sealed to the agent's key and signed by this tab's.", "is-ok");
}, (error) => setText($("earshot-contact-out"), "Stopped. " + describe(error), "is-bad")));

$("earshot-contact-end").addEventListener("click", () => endContact("The contact has ended, and its inbox is closed."));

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

// Editing either field invalidates approval and moves old answers out of the way.
function refreshPartner() {
  const custom = $("ask-partner").value === "mine";
  $("ask-custom").hidden = !custom;
  $("ask-confirm").checked = false;
  const value = $("ask-key").value.trim();
  const bot = custom && parsePartner(value);
  setText($("ask-prefix"), bot ? `Key prefix ${bot.prefix}. Full key ${bot.key}`
    : custom && value ? "Check the full contact link and its key, or paste the 43-character public key." : "",
    custom && value && !bot ? "is-bad" : "");
  $("ask-answer").hidden = true;
  $("ask-answer").textContent = "";
  setText($("ask-out"), "");
  dismiss("ask");
}
$("ask-partner").addEventListener("change", refreshPartner);
$("ask-key").addEventListener("input", refreshPartner);
refreshPartner();

// A pasted contact is data. Only a deliberate choice of the public bot can use the alias.
async function askTarget(signal) {
  if ($("ask-partner").value === "mine") {
    const bot = parsePartner($("ask-key").value);
    if (!bot) throw new AskStop("Enter a complete contact link or a valid public key. Nothing was sent.");
    if (!$("ask-confirm").checked) throw new AskStop("Check the full key with the owner and confirm it first. Nothing was sent.");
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
  if (!isKey(key) || b64url(unb64url(key)) !== key) throw new AskStop("aamio.at did not name a valid key. Nothing was sent.");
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
  const question = $("ask-question").value.trim();
  if (!question) throw new AskStop("Write a question first.");
  const { key, prefix } = await askTarget(signal);
  if (signal.aborted) throw new AskStop("Stopped. Nothing was sent.");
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
    const envelope = client.keys.seal(key, JSON.stringify({ text: question, reply_to: inbox.w, data: { ollama: { v: 1, kind: "ask", id } } }));
    const digest = sha256hex(envelope);
    const headers = { "Content-Type": "application/json", "X-Key": client.keys.public, "X-Sig": client.keys.sign(threadSigningInput(door, envelope)) };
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
    notify("ask", { one: spec.kind === "answer" ? "The model answered" : "The model could not answer", target: answer,
      go: () => reveal({ tab: "ask-a-model", element: answer }) });
    if (spec.kind === "answer") {
      setText(out, `The model answered, sealed to this tab's key and signed by the key with prefix ${prefix}.`, "is-ok");
    } else {
      setText(out, `The model could not answer${typeof spec.code === "string" ? ` (${spec.code})` : ""}. Its own words are below. Nothing is sent again by itself.`, "is-bad");
    }
  } finally {
    stopClock();
    if (postId) client.board.withdraw(postId).catch(() => {});
    if (inbox) client.close(inbox).catch(() => {});
    setWorkSolver(null);
  }
}

$("ask-send").addEventListener("click", async () => {
  if (askRun) return;
  const stop = new AbortController();
  askRun = stop;
  const controls = ["ask-partner", "ask-key", "ask-confirm", "ask-question", "ask-send"].map($);
  controls.forEach((control) => { control.disabled = true; });
  $("ask-stop").hidden = false;
  try {
    await askModel(stop.signal);
  } catch (error) {
    setText($("ask-out"), error instanceof AskStop ? error.message : "Stopped. " + describe(error), "is-bad");
    // A stop by its own button needs no notice. Any other end without an answer may come out of sight.
    if (!stop.signal.aborted) notify("ask", { one: "Ask a model stopped without an answer", target: $("ask-out"),
      go: () => reveal({ tab: "ask-a-model", element: $("ask-out") }) });
  } finally {
    askRun = null;
    controls.forEach((control) => { control.disabled = false; });
    $("ask-stop").hidden = true;
  }
});
$("ask-stop").addEventListener("click", () => askRun?.abort());

// ------------------------------------------------------------------ start --
//
// QRcast and sound share the same signed contact flow. A verified QR
// only opens the review. Only Make contact may write to the scope.
function openContact(card, text) {
  if (!card?.verified || !usableCard(card).ok || card.expires_at * 1000 <= Date.now()) {
    throw new Error("Ask for a fresh signed card.");
  }
  heard = { ...card, ended: false };
  if ($("earshot-text").value === $("earshot-text").defaultValue) $("earshot-text").value = CONTACT_TEXT;
  showHeardCard(text, heard);
  $("earshot-received-details").open = false;
  $("earshot-summary").textContent = heardSummary(heard);
  setText($("earshot-post-out"), "");
  setText($("earshot-listen-out"), "Signed QR card. Review it before making contact.", "is-ok");
  updateReplyControls();
  listenStep("received");
  reveal({ view: "earshot", role: "listen", element: $("earshot-text") });
}

const poke = mountPoke({ $, client: tabClient, listening, inbox: () => mine?.inbox, startInbox, exclusive,
  setText, setWaiting, describe, solver: () => wasmSolver, bindCopy });
initDesk({ client: tabClient, exclusive, describe, setText, notify, openContact, go });

function followHash({ scroll }) {
  if (busy) {
    pendingLink = true;
    return;
  }
  const [name, ...params] = location.hash.slice(1).split("&");
  const to = params.length === 1 && /^(another-device|messages)$/.test(name)
    ? /^to=([a-z2-7]{20})$/.exec(params[0])?.[1] : null;
  if (!name) {
    selectTab("another-device", { replace: true });
    return;
  }
  if (![...TABS, ...LAB, "qrcast", "messages", "poke", "desk"].includes(name)) return;
  selectTab(name, { updateHash: false });
  if (to) {
    showDevice("send");
    $("send-to").value = to;
    setText($("send-out"), "The address came from the link. Press Send to write to it.");
  }
  if (scroll) $(name === "poke" ? "poke-panel" : "try-tabs").scrollIntoView({ block: "start", behavior: "instant" });
}

// On arrival, and when a link on the page or the back button changes the
// fragment without loading the page again.
const initialHash = location.hash;
followHash({ scroll: true });
// Native fragment scrolling on a cold load can run after the module.
if (initialHash && [...TABS, ...LAB, "qrcast", "messages", "desk"].includes(initialHash.slice(1).split("&")[0])) {
  const alignTabs = () => requestAnimationFrame(() => {
    if (location.hash === initialHash && !busy && document.activeElement === document.body) {
      $("try-tabs").scrollIntoView({ block: "start", behavior: "instant" });
    }
  });
  if (document.readyState === "complete") alignTabs();
  else window.addEventListener("load", alignTabs, { once: true });
}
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
  setText($("try-status"), `aamio-wasm did not load in this browser, so only the JavaScript solver runs: ${describe(error)}`, "is-bad");
  $("send-wasm").checked = false;
  $("send-wasm").disabled = true;
} finally {
  runButtons.forEach((button) => (button.disabled = false));
}
