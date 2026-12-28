// A separate composer keeps the ordinary draft and attachments intact.
// Every control frame travels between the same two private contacts.
import { FORMAT, validWords, ask, answer, readQuestion, readAnswer } from "./try-aamio-decision.js?v=20261226a";

// This offset is for this exchange only. A peer cannot provide it, and the duration is still bounded.
const offset = (own) => own?.inbox.clockOffset ?? 0;
const now = (own) => Math.floor((Date.now() + offset(own)) / 1000);
const USUAL_SECONDS = 120;
// The buttons close a little before the one who asked stops waiting. An answer needs that time to get there, and the two
// clocks never agree completely.
const TRAVEL_SECONDS = 2;
// The bar above the keys of an iPhone, which Safari does not always count.
const KEY_BAR = 68;
const el = (tag, className, textContent) => Object.assign(document.createElement(tag), { className, textContent });
const $ = (id) => document.getElementById(id);

function download(receipt) {
  const data = new Blob([JSON.stringify(receipt, null, 2) + "\n"], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(data);
  link.download = "decision-" + receipt.question.id + ".json";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

export function makeDecisions({ readable, brief, talk, keys, newId, verify, current, label, ready, session, send, add, notify, exclusive, describe }) {
  const dialog = $("decision-dialog");
  const words = $("decision-words");
  const seconds = $("decision-seconds");
  const reason = $("decision-error");
  const limits = $("decision-limits");
  const choose = limits.textContent;
  const open = $("talk-decision");
  talk.element.querySelector(".try-talk-head").append(open);
  const waiting = new Map();
  const received = new Map();
  let selected = null;
  const eligible = (p) => p?.sealed && p.w && p.key && p.key !== keys.public;
  const same = (a, b) => eligible(a) && eligible(b) && a.key === b.key && a.w === b.w;

  // A fixed modal sits over the page. Scroll its fields, never the page underneath.
  function fit() {
    if (!dialog.open) return;
    const view = window.visualViewport;
    const high = view?.height ?? innerHeight;
    const room = high - Math.min(readable().bar && KEY_BAR, Math.max(0, high - 124));
    dialog.style.top = (view?.offsetTop ?? 0) + "px";
    dialog.style.bottom = (innerHeight - (view?.offsetTop ?? 0) - room) + "px";
    dialog.style.setProperty("--room", Math.floor(room) + "px");
    const field = document.activeElement;
    if (field !== words && field !== seconds) return;
    const wrap = field.closest(".decision-fields");
    const box = field.getBoundingClientRect();
    const edge = wrap.getBoundingClientRect();
    // All of the field, or its beginning when it is taller than the room.
    if (box.bottom > edge.bottom) wrap.scrollTop += Math.min(box.bottom - edge.bottom, box.top - edge.top);
    else if (box.top < edge.top) wrap.scrollTop += box.top - edge.top;
  }
  for (const what of ["scroll", "resize"]) window.visualViewport?.addEventListener(what, fit);
  window.addEventListener("resize", fit);
  dialog.addEventListener("focusin", fit);
  // The question is one line, and Enter sends it, as in the message field.
  words.addEventListener("keydown", (e) => {
    if (e.isComposing || e.key !== "Enter") return;
    e.preventDefault();
    if (!e.shiftKey && !e.repeat) $("decision-form").requestSubmit();
  });
  words.addEventListener("beforeinput", (e) => {
    if (!e.isComposing && ["insertLineBreak", "insertParagraph"].includes(e.inputType)) e.preventDefault();
  });

  function refresh() {
    const p = current();
    open.hidden = !eligible(p) || talk.form.hidden;
    const has = waiting.has(p?.key);
    open.disabled = has;
    open.textContent = has ? "Awaiting answer" : "Ask yes or no";
    open.setAttribute("aria-label", open.textContent + (eligible(p) ? " · " + label(p) : ""));
  }

  open.addEventListener("click", () => {
    if (!eligible(current()) || waiting.has(current().key)) return;
    selected = { ...current() };
    $("decision-to").textContent = label(selected);
    $("decision-key").textContent = selected.key;
    words.value = "";
    seconds.value = String(USUAL_SECONDS);
    reason.textContent = "";
    $("decision-time").hidden = brief();
    limits.textContent = brief() ? "They have up to two minutes to answer. Keep this tab open." : choose;
    dialog.showModal();
    fit();
  });
  $("decision-cancel").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    selected = null;
    words.value = "";
  });

  // The line of a question asked here says what has become of it.
  function follow(line, q, own, end, words) {
    const result = el("div", "try-decision-result", words);
    const count = el("span", "try-left", "");
    count.setAttribute("aria-live", "off");
    result.setAttribute("role", "status");
    result.append(" ", count);
    line.append(result);
    const entry = { q, line, session: own, result, count, end, receipt: null };
    line.extra = () => ({ asked: { q, over: waiting.get(q.to) === entry ? "" : result.textContent, receipt: entry.receipt } });
    return entry;
  }

  function close(entry, message, receipt) {
    entry.result.replaceChildren(message);
    entry.receipt = receipt;
    if (!receipt) return;
    const button = el("button", "try-small-button try-decision-download", "Download receipt");
    button.type = "button";
    button.title = "Plain JSON with the question, answer, public keys and signatures";
    button.addEventListener("click", () => download(receipt));
    entry.line.append(button);
  }

  function finish(entry, message, receipt = null) {
    const { q, line } = entry;
    if (waiting.get(q.to) !== entry) return;
    waiting.delete(q.to);
    clearInterval(entry.clock);
    close(entry, message, receipt);
    refresh();
    if (line.isConnected) {
      talk.settle();
      if (receipt || message === "Time expired") notify(line);
    }
  }

  // Use both clocks. A delayed timer in a background tab never extends the time to answer.
  function tick(entry) {
    const left = Math.ceil(Math.min(entry.q.until * 1000 - Date.now() - offset(entry.session), entry.end - performance.now()) / 1000);
    if (!entry.line.isConnected || session() !== entry.session) finish(entry, "Inbox closed");
    else if (left <= 0) finish(entry, "Time expired");
    else {
      entry.count.textContent = Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0") + " left";
      return true;
    }
    return false;
  }

  async function request() {
    const to = selected;
    if (!dialog.open) return;
    if (!same(to, current())) throw new Error("The contact changed. Close this window and choose again.");
    if (waiting.has(to.key)) throw new Error("You already have a question open for this contact.");
    // Words that were pasted can have more than one line.
    const text = words.value.replace(/\s+/g, " ").trim();
    let ttl = brief() ? USUAL_SECONDS : seconds.valueAsNumber;
    if (!validWords(text)) {
      reason.textContent = "Write one question, up to 500 characters.";
      words.focus();
      return;
    }
    if (!Number.isInteger(ttl) || ttl < 10 || ttl > 300) {
      reason.textContent = "Use a whole number of seconds from 10 to 300.";
      seconds.focus();
      return;
    }
    reason.textContent = "Checking your inbox...";
    const own = await ready();
    if (selected !== to || !dialog.open) return;
    if (!own || !same(to, current())) throw new Error("The contact changed. Close this window and choose again.");
    const issued = now(own);
    const max = own.inbox.expireAt - issued - 2;
    if (brief() && max >= 10) ttl = Math.min(ttl, max);
    if (ttl > max) throw new Error(max < 10 ? "Your inbox is about to close. Send again in a few seconds, and a new one opens." :
      "Your inbox closes soon. Choose " + max + " seconds or less.");
    const q = ask(keys, newId(), to.key, text, issued, ttl);
    dialog.close();
    // Register before sending. A quick reply can arrive ahead of the HTTP acknowledgement.
    const entry = follow(add(to, text), q, own, performance.now() + ttl * 1000, "Sending");
    const { result } = entry;
    expect(entry);
    talk.settle();
    try {
      await send(to, { format: FORMAT, question: q }, () => waiting.get(q.to) === entry && tick(entry));
      if (waiting.get(q.to) === entry) result.firstChild.data = "Waiting";
    } catch (error) {
      if (waiting.get(q.to) !== entry) return;
      // An uncertain delivery is never sent again automatically.
      if (error instanceof TypeError) result.firstChild.data = "Delivery uncertain. Waiting";
      else finish(entry, "Question not confirmed. " + describe(error));
    }
  }

  function expect(entry) {
    waiting.set(entry.q.to, entry);
    entry.clock = setInterval(() => tick(entry), 500);
    tick(entry);
    refresh();
  }

  const sendOne = exclusive(request, (error) => {
    if (dialog.open) reason.textContent = describe(error);
    else talk.say(describe(error), "is-bad");
  });
  $("decision-form").addEventListener("submit", (event) => {
    event.preventDefault();
    sendOne();
  });

  // A signed question to this tab, as its line shows it. The answer is signed once and can only be sent again as it is.
  function pose(q, party, own, signed = null) {
    const until = q.until - TRAVEL_SECONDS;
    const end = performance.now() + Math.min((until - q.issued) * 1000, until * 1000 - Date.now() - offset(own));
    const valid = () => Boolean(own) && session() === own && now(own) < until && performance.now() < end;
    return { words: q.words, until: until - offset(own) / 1000, closed: () => !valid(), extra: () => ({ decision: { q, signed } }),
      answerDecision: async (choice) => {
        if (!valid()) throw Object.assign(new Error("Question closed."), { status: 410 });
        signed ??= answer(keys, q, choice, Math.max(q.issued, now(own)));
        if (signed.choice !== choice) throw new Error("Only the original answer can be sent again.");
        await send(party, { format: FORMAT, answer: signed }, valid);
      } };
  }

  // Lines that were kept on this device. A question goes on while its time and the inbox it is answered in last.
  const again = {
    asked(line, { q, over, receipt }) {
      const own = session();
      const entry = follow(line, q, own, performance.now() + q.until * 1000 - Date.now() - offset(own), "Waiting");
      over ||= !own ? "Inbox closed" : q.until <= now(own) ? "Time expired" : "";
      if (over) close(entry, over, receipt);
      else expect(entry);
    },
    received(party, { q, signed }) {
      received.set(q.from + "/" + q.id, q.until);
      return pose(q, party, session(), signed);
    },
  };

  function receive(message, party, hear) {
    // Other clients may legitimately send a field named decision alongside ordinary text.
    if (message.json?.decision?.format !== FORMAT) return false;
    // A malformed, late or repeated frame is never reinterpreted as an ordinary message or a workflow prompt.
    const own = session();
    if (!own) return true;
    const q = readQuestion(message, party, keys.public, now(own), verify);
    if (q) {
      const id = q.from + "/" + q.id;
      for (const [key, until] of received) if (until <= now(own)) received.delete(key);
      if (received.has(id) || received.size >= 200) return true;
      received.set(id, q.until);
      hear(pose(q, party, own));
    } else {
      const entry = waiting.get(party?.key);
      if (!entry || !tick(entry)) return true;
      const receipt = readAnswer(message, party, entry.q, now(own), verify);
      if (receipt) finish(entry, (receipt.answer.choice === "YES" ? "Yes" : "No") + " · Signature verified", receipt);
    }
    return true;
  }

  function ended({ reset = false } = {}) {
    for (const entry of waiting.values()) finish(entry, "Inbox closed");
    // An unsent draft has no return address yet. Only an explicit reset discards it.
    if (!dialog.open) return;
    if (reset) dialog.close();
    else reason.textContent = "Your inbox closed. Sending this question will open a new one.";
  }

  refresh();
  return { refresh, receive, ended, again };
}
