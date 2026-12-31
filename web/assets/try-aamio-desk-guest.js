// A visitor has a separate, temporary inbox. Opening the link only checks the signed card.
// The unlisted board gets a fixed request. The writing field opens on a sealed reply to that request.
import { hashPrefix, BOARD_POST_MARGIN } from "aamio";
import { pokeFields, firstAnswer } from "./try-aamio-earshot.js?v=20261225a";
import { readReply, messages } from "./try-aamio-desk.js?v=20261231e";
import { readDeskLink } from "./try-aamio-desk-link.js?v=20261231e";
import { t } from "./try-aamio-words.js?v=20261228d";

export const HELP_REQUEST = "I need help.";
const now = () => Math.floor(Date.now() / 1000);
const valid = (w) => typeof w === "string" && /^[a-z2-7]{20}$/.test(w);
const over = (error) => error?.status === 404 || error?.status === 410;

export function initDeskGuest({ client, exclusive, talkBox, setText, solve }) {
  const $ = (id) => document.getElementById(id);
  const view = $("desk-help");
  const ask = $("desk-ask");
  const cancel = $("desk-cancel");
  const out = $("desk-help-out");
  const info = $("desk-help-info");
  const details = $("desk-help-details");
  const box = talkBox({ id: "desk-guest-talk", name: t("Desk reply"), translated: true, onSend: reply,
    // A desk that has closed, or has ended this contact, has closed the inbox it answered from.
    describe: (error) => (over(error) ? t("The desk has closed.") : t("Please check your connection and try again.")),
    // This window stands over the page, so the page is never scrolled for what comes in it.
    strayed: () => true, showWhy: () => {} });
  $("desk-replies").append(box.element);
  let visit = null;
  const live = (s) => visit === s && now() < s.card.expires_at;

  function stop() {
    const s = visit;
    visit = null;
    if (!s) return;
    clearTimeout(s.timer);
    s.stop.abort();
    if (s.inbox) client.close(s.inbox).catch(() => {});
  }

  function dismiss() {
    stop();
    view.close();
    details.open = false;
    $("desk-help-key").textContent = "";
    box.clear();
    box.still();
    box.write(false);
    box.element.hidden = true;
  }
  cancel.addEventListener("click", dismiss);
  // Esc, and the back gesture of an Android phone, close the window only while nothing has been asked. After that they
  // lead to End request, so a slip of the hand does not throw away the contact and what is being written.
  view.addEventListener("cancel", (event) => {
    event.preventDefault();
    if (visit?.pending) cancel.focus();
    else dismiss();
  });
  // Chrome closes it anyway when it is asked twice in a row.
  view.addEventListener("close", () => {
    if (!visit?.pending || view.open) return;
    view.showModal();
    cancel.focus();
  });
  window.addEventListener("pagehide", dismiss);

  function ended(reason, bad = true) {
    stop();
    view.setAttribute("aria-describedby", "desk-help-out");
    ask.hidden = info.hidden = details.hidden = true;
    cancel.textContent = t("Close this window");
    box.write(false);
    box.still();
    setText(out, reason, bad ? "is-bad" : "");
  }
  // Never more than a desk lasts, also by a clock that is behind.
  const left = (card) => Math.min(600, card.expires_at - Math.ceil(Date.now() / 1000));
  function checkTime(s) {
    if (visit !== s) return false;
    if (now() >= s.card.expires_at) ended(t("The desk has closed."), false);
    else if (!s.post && left(s.card) < 60) ended(t("This desk closes in less than a minute. Ask for a new link."));
    return visit === s;
  }

  // What the link leads to, and the one button that sends anything. A request that could not be confirmed comes back here,
  // since the link itself is gone from the address and the visitor would have to scan the code again. The words that
  // nothing has been sent are left out then: it may have been.
  function offer(card, said = "") {
    const s = visit = { card, stop: new AbortController(), pending: false };
    if (!checkTime(s)) return;
    setText(out, said, said ? "is-bad" : "");
    view.setAttribute("aria-describedby", said ? "desk-help-out" : "desk-help-info");
    ask.hidden = details.hidden = false;
    info.hidden = Boolean(said);
    cancel.textContent = t("Cancel");
    $("desk-help-key").textContent = card.key;
    s.timer = setTimeout(() => checkTime(s), (card.expires_at - 60) * 1000 - Date.now() + 1);
  }

  function show(fragment) {
    // Even a second, invalid link must leave a pending request and any private draft intact.
    if (visit?.pending) {
      setText(out, t("This request is still open. End it before opening another desk link."), "is-bad");
      return;
    }
    dismiss();
    try {
      offer(readDeskLink(fragment, now(), client.keys.public));
    } catch (error) {
      ended(error.code === "own" ? t("This is your own desk. Open the link on another device.")
        : error.code === "expired" ? t("This desk link has expired. Ask for a new link.")
        : error.code === "clock" ? t("Check the clocks on both devices.")
        : t("This desk link is invalid. Ask for a new link."));
    }
    view.showModal();
    $("desk-help-title").focus({ preventScroll: true });
    view.scrollTop = 0;
  }

  const waiting = (s) => setText(out, s.recipient ? t("You can now write privately to the desk.")
    : t("Request sent. Keep this page open for the reply."), "is-ok");

  async function request() {
    const s = visit;
    if (!s || s.pending || !checkTime(s)) return;
    s.pending = true;
    clearTimeout(s.timer);
    s.timer = setTimeout(() => checkTime(s), s.card.expires_at * 1000 - Date.now() + 1);
    ask.hidden = info.hidden = true;
    view.setAttribute("aria-describedby", "desk-help-out");
    details.open = false;
    cancel.textContent = t("End request");
    setText(out, t("Sending..."));
    solve();
    try {
      // Board posts require an inbox open to all signed answers. Only the desk's key is accepted below.
      const inbox = await client.open({ ttl: left(s.card) + BOARD_POST_MARGIN, allow: ["*"] });
      if (visit !== s) { client.close(inbox).catch(() => {}); return; }
      s.inbox = inbox;
      if (!checkTime(s)) return;
      if (inbox.allowAnswered !== undefined) throw new Error("Unexpected inbox policy.");
      const fields = pokeFields(s.card, hashPrefix(s.card.key), HELP_REQUEST);
      const { post } = await client.board.post({ ...fields, ttl: left(s.card) }, { inbox });
      if (visit !== s) return;
      if (!valid(post?.id)) throw new Error("Missing request id.");
      s.post = post.id;
      if (!checkTime(s)) return;
      waiting(s);
      listen(s);
    } catch {
      if (visit !== s) return;
      stop();
      offer(s.card, t("Could not confirm your request. Please try again."));
    }
  }
  ask.addEventListener("click", exclusive(request, () => ended(t("Could not confirm your request. Please try again."))));

  async function listen(s) {
    const lost = (gone) => {
      if (gone) setText(out, t("No connection to aamio right now. Trying again..."), "is-bad");
      else waiting(s);
    };
    try {
      for await (const message of messages(client, s.inbox, { signal: s.stop.signal, open: () => live(s), lost })) heard(s, message);
    } catch (error) {
      if (visit !== s) return;
      // By a clock that is behind, this inbox runs out before the desk does.
      if (error.status === 410) ended(t("The desk has closed."), false);
      else ended(t("Please check your connection and try again."));
    }
  }

  function heard(s, message) {
    const text = readReply(message, s.card.key);
    if (!text?.trim()) return;
    const first = !s.recipient;
    if (first && !firstAnswer(message.json, s.post, hashPrefix(s.card.key))) return;
    if (valid(message.json.reply_to)) {
      s.recipient = message.json.reply_to;
      client.heardFrom(s.recipient, message.json);
    }
    if (first) {
      box.element.hidden = false;
      box.listening("", s.card.expires_at);
      box.write(true, { recipientId: s.card.key });
      waiting(s);
    }
    box.add({ who: "Live desk", text, how: t("sealed"), at: message.at });
    if (first) box.form.scrollIntoView({ block: "nearest" });
  }

  async function reply(text) {
    const s = visit;
    if (!s?.recipient || !live(s)) throw Object.assign(new Error("No active desk."), { status: 410 });
    solve();
    await client.send(s.recipient, { from: hashPrefix(client.keys.public), text, reply_to: s.inbox.w,
      reply_to_expires_at: s.inbox.expireAt }, { encryptTo: s.card.key });
    if (!live(s)) return;
    // What stopped the line before does not stand under one that went out.
    box.say("");
    box.add({ mine: true, text, how: t("sealed") });
  }

  return { show, active: () => Boolean(visit?.pending) };
}
