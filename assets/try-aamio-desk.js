// A short-lived, unlisted door. No presence, saved identity or automatic answers.
// The board sees the scope read key in POST /find and the visitor's introduction.
// Only write addresses and public keys go on cards and in the sealed replies.
import { hashPrefix, scopeAddress, verify } from "aamio";
import { makeCard, readCard, checkCard, usableKey, PROOF_PREFIX, randomScopeKey } from "./try-aamio-earshot.js?v=20261225a";
import { encode } from "./aamio/qrcode-qrcast-0.5.0/symbol.js";
import { wordsOf } from "./try-aamio-talk.js?v=20261231e";
import { openCamera } from "./try-aamio-camera.js?v=20261223b";

const ADDRESS = /^[a-z2-7]{20}$/;
const LIMIT = 8;
const CONVERSATIONS = 3;
const now = () => Math.floor(Date.now() / 1000);
const until = (seconds) => new Date(seconds * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const validAddress = (value) => typeof value === "string" && value.length === 20 && ADDRESS.test(value);

export function deskCard(keys, address, expires) {
  const { card } = makeCard({ name: "live-desk", key: keys.public, address, expires });
  if (!card) throw new Error("Unable to make this desk card.");
  return { card, proof: PROOF_PREFIX + keys.sign("aamio:card-proof/1\u0000" + card) };
}

export function verifyDeskCard(text, proof, at, ownKey) {
  const status = checkCard(text, proof || null, at, verify);
  if (status === "expired") throw Object.assign(new Error("That card has expired. Ask for a new pair."), { code: "expired" });
  if (status !== "verified") throw new Error("Check both codes. A signed card and its matching proof are required.");
  const { card } = readCard(text);
  if (card.expires_at === null) throw new Error("This demo requires a card with an expiry time.");
  if (card.key === ownKey) throw Object.assign(new Error("This is your card. Read it on a second device or in another tab."), { code: "own" });
  if (card.via && !card.via.includes("internet")) throw new Error("This card asks for a local transport. Use a card with an internet route.");
  return { ...card, verified: true, ended: false, proofUnknown: false };
}

// Signed card knocks are exact-tag needs, not other posts from that scope or
// child tags that the board's tag query can also match.
export function isKnock(post, state, at) {
  return Boolean(post && post.kind === "need" && post.scope === state.address
    && Array.isArray(post.tags) && post.tags.includes("poke." + state.prefix)
    && validAddress(post.id) && validAddress(post.w) && usableKey(post.key) && post.key !== state.own
    && Number.isSafeInteger(post.expire_at) && post.expire_at > at && state.expires > at
    && typeof post.text === "string" && typeof post.title === "string");
}

export function readReply(message, key) {
  if (!message || message.from !== key || message.verified !== true || message.checked !== true
    || message.encrypted !== true || message.error || typeof message.json?.text !== "string") return null;
  return message.json.text.slice(0, 2000);
}

// A read that a break in the network does not end, as when a phone has slept or a room has lost its wifi for a moment: what
// came meanwhile is waiting. It is asked again for as long as something is open, soon after a break with a short wait, so
// the end of it is seen at once. lost(true) says that a break lasts, and lost(false) that it is over. A refusal is no
// break and is thrown.
const RETRY_MS = 1500;
function steady(read, open, lost = () => {}) {
  let missed = 0;
  return async (...asked) => {
    for (;;) {
      try {
        const page = await read(missed > 0, ...asked);
        if (missed > 2 && open()) lost(false);
        missed = 0;
        return page;
      } catch (error) {
        if (!open() || (error.status && error.status !== 429 && error.status < 500)) throw error;
        missed += 1;
        if (missed === 3) lost(true);
        await new Promise((done) => setTimeout(done, RETRY_MS));
        if (!open()) throw error;
      }
    }
  };
}

// One such read after the other, until nothing is open any more.
export async function* reads(read, open, lost) {
  const next = steady(read, open, lost);
  while (open()) {
    let page;
    try {
      page = await next();
    } catch (error) {
      if (!open()) return;
      throw error;
    }
    if (!open()) return;
    yield page;
  }
}

// aamio's own listener, with its rules for an inbox that was opened again at the same address. Only its reads go on.
export function keepListening(client, inbox, { after, signal, open, lost }) {
  const own = Object.create(client);
  own.read = steady((soon, thread, asked) => client.read(thread, soon ? { ...asked, wait: 1 } : asked), open, lost);
  return own.listen(inbox, { after, wait: 25, signal });
}

// The messages of an inbox, until it is no longer open here. One that is gone, or was opened again at the same address
// after a restart there, may have lost some of them, so that is an error.
export async function* messages(client, inbox, { signal, open, lost }) {
  let after = 0;
  for await (const page of reads((soon) => client.read(inbox, { after, wait: soon ? 1 : 25, signal }), open, lost)) {
    if (page.exists === false || page.reset || (page.instance && inbox.instance && page.instance !== inbox.instance)) {
      throw new Error("The inbox ended or was replaced.");
    }
    for (const message of page.messages) {
      if (!open()) return;
      yield message;
    }
    if (Number.isInteger(page.next)) after = page.next;
  }
}

// The desk codes are drawn locally. Only the public scope address is on them, never the scope read key. The contact
// card and inbox also use this drawing by choice or if the service picture cannot be verified.
export function draw(canvas, text, scale = 8) {
  paint(canvas, encode(text).rows(), scale, false);
}

// Same blue as the AI SENSE QR service. Round only exposed corners, so neighbouring cells
// still touch. Leave every module centre and all four white margins intact.
function paint(canvas, rows, scale, rounded) {
  canvas.width = canvas.height = rows.length * scale;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = rounded ? "#1D588D" : "black";
  const r = scale * 0.46;
  ctx.beginPath();
  rows.forEach((row, y) => row.forEach((dark, x) => {
    if (!dark) return;
    if (!rounded) return ctx.fillRect(x * scale, y * scale, scale, scale);
    const up = rows[y - 1][x], down = rows[y + 1][x];
    const left = row[x - 1], right = row[x + 1];
    ctx.roundRect(x * scale, y * scale, scale, scale,
      [up || left ? 0 : r, up || right ? 0 : r, down || right ? 0 : r, down || left ? 0 : r]);
  }));
  if (rounded) ctx.fill();
}

// Show a usable code immediately. A slow decoder must never repaint a closed or replaced desk.
export function drawDeskQr(canvas, text, options) {
  const rows = encode(text).rows();
  paint(canvas, rows, 8, false);
  canvas.dataset.style = "plain";
  return checkBlue(canvas, rows, text, options);
}

async function checkBlue(canvas, rows, text, { loadReader, checkedQr, current }) {
  try {
    if (!await loadReader() || !current()) return;
    const blue = document.createElement("canvas");
    paint(blue, rows, 8, true);
    checkedQr(blue, text, "tab");
    if (!current()) return;
    canvas.getContext("2d").drawImage(blue, 0, 0);
    canvas.dataset.style = "rounded";
  } catch {
    // An older canvas, a missing reader or a failed read leaves the original qrcast drawing in place.
  }
}

export function initDesk({ client, exclusive, describe, setText, talkBox, arrive, bring, bringTalk, near, keep, reviewCard, closeReview, reviewPoke, scannedCode, go, nameOf, deskLink, t, loadReader, checkedQr }) {
  const $ = (id) => document.getElementById(id);
  const deskOut = $("desk-out");
  const qrOut = $("qr-out");
  const list = $("desk-requests");
  const video = $("qr-video");
  const input = $("qr-input-card");
  const proof = $("qr-input-proof");
  const node = (tag, value, className) => {
    const item = document.createElement(tag);
    item.textContent = value;
    if (className) item.className = className;
    return item;
  };
  let desk = null;
  let camera = null;
  let expiryTimer;
  const active = (s) => desk === s && s.expires > now();
  const inviting = (s) => active(s) && s.seen.size < LIMIT && s.expires - Math.ceil(Date.now() / 1000) >= 60;

  function closeDesk(reason = "Desk closed. This tab has stopped listening.") {
    if (!desk) return;
    const s = desk;
    desk = null;
    s.stop.abort();
    clearTimeout(s.timer);
    clearTimeout(s.lastMinute);
    for (const inbox of s.inboxes) client.close(inbox).catch(() => {});
    list.replaceChildren();
    $("desk").dataset.open = "false";
    $("desk-open").hidden = false;
    $("desk-stop").hidden = $("qr-pair").hidden = $("desk-visitors").hidden = true;
    $("qr-card-text").value = $("qr-proof-text").value = "";
    $("desk-link").value = $("qr-key").textContent = "";
    $("desk-advanced").open = false;
    $("desk-qr").width = $("qr-card").width = $("qr-proof").width = 0;
    delete $("desk-qr").dataset.style;
    setText($("desk-copy-out"), "");
    setText(deskOut, reason);
  }

  function status(s) {
    // Board requires at least a minute. Visitors already in contact can keep writing.
    $("qr-pair").hidden = !inviting(s);
    setText(deskOut, "Desk open until " + until(s.expires) + ". " + s.seen.size + " of " + LIMIT + " requests received."
      + (inviting(s) ? " Waiting for requests." : " No new requests. Reopen the desk for a new code."), "is-ok");
    $("desk-none").hidden = list.childElementCount > 0 || !inviting(s);
  }

  // A share sheet and the phone's normal camera both open the exact same signed link.
  function selectLink(s) {
    if (!inviting(s)) return;
    $("desk-advanced").open = true;
    $("desk-link").focus();
    $("desk-link").select();
    setText($("desk-copy-out"), t("The link is ready to copy."));
  }
  $("desk-copy").addEventListener("click", async () => {
    const s = desk;
    if (!s || !inviting(s)) return;
    try {
      await navigator.clipboard.writeText(s.link);
      if (active(s)) setText($("desk-copy-out"), t("Desk link copied."), "is-ok");
    } catch { selectLink(s); }
  });
  $("desk-share").hidden = typeof navigator.share !== "function";
  $("desk-advanced").addEventListener("toggle", () => {
    if (desk && !$("desk-advanced").open && near($("desk-advanced"))) bring($("qr-codes"));
  });
  $("desk-share").addEventListener("click", async () => {
    const s = desk;
    if (!s || !inviting(s)) return;
    try { await navigator.share({ url: s.link }); }
    catch (error) { if (error?.name !== "AbortError") selectLink(s); }
  });

  // The two original codes are retained under Advanced for older readers.
  function startDesk() {
    if (!desk) {
      const scopeKey = randomScopeKey();
      const own = client.keys.public;
      const address = scopeAddress(scopeKey);
      const expires = now() + 600;
      const pair = deskCard(client.keys, address, expires);
      const link = deskLink(pair);
      drawDeskQr($("desk-qr"), link, { loadReader, checkedQr, current: () => desk?.link === link && active(desk) });
      $("desk-link").value = link;
      draw($("qr-card"), pair.card);
      draw($("qr-proof"), pair.proof);
      $("qr-card-text").value = pair.card;
      $("qr-proof-text").value = pair.proof;
      $("qr-key").textContent = own;
      $("desk").dataset.open = "true";
      $("desk-open").hidden = true;
      $("desk-stop").hidden = $("qr-pair").hidden = $("desk-visitors").hidden = false;
      const s = { scopeKey, address, expires, own, link, prefix: hashPrefix(own),
        seen: new Set(), inboxes: new Set(), stop: new AbortController() };
      desk = s;
      s.lastMinute = setTimeout(() => { if (desk === s) status(s); }, (expires - 60) * 1000 - Date.now() + 1);
      s.timer = setTimeout(() => { if (desk === s) closeDesk("Ten minutes are up. Open a new desk to continue."); }, expires * 1000 - Date.now());
      status(s);
      watch(s);
    }
    bring($("qr-codes"));
  }

  async function watch(s) {
    let after = 0;
    const find = (soon) => client.board.find({ scopeKey: s.scopeKey, kind: "need", tags: ["poke." + s.prefix],
      after, wait: soon ? 1 : Math.max(1, Math.min(25, s.expires - now())) }, { signal: s.stop.signal });
    const lost = (gone) => {
      if (gone) setText(deskOut, "No connection to aamio right now. Trying again...", "is-bad");
      else status(s);
    };
    try {
      for await (const page of reads(find, () => active(s) && s.seen.size < LIMIT, lost)) {
        if (!Array.isArray(page.posts) || !Number.isSafeInteger(page.next) || page.next < after) {
          throw new Error("The board did not return a usable cursor.");
        }
        after = page.next;
        for (const post of page.posts.slice().reverse()) {
          if (s.seen.size >= LIMIT) break;
          if (isKnock(post, s, now()) && !s.seen.has(post.id)) {
            s.seen.add(post.id);
            request(s, post);
            status(s);
          }
        }
      }
    } catch (error) {
      if (desk === s) closeDesk("Could not keep watching the desk. " + describe(error));
    }
  }

  // Each visitor has a box of their own: the words they knocked with, the answers, and the field to write in.
  function request(s, post) {
    const number = s.seen.size;
    const who = nameOf(post.key);
    const card = node("div", "", "try-request");
    const talk = talkBox({ id: "request-" + number, name: "Visitor " + number, placeholder: "Your reply", onSend: reply });
    const check = node("details", "");
    check.append(node("summary", "Check who this is"), node("p", "Unknown sender. Compare this key with your visitor."),
      node("code", post.key, "try-address try-key"));
    card.append(talk.element, check);
    list.append(card);
    talk.element.hidden = false;
    talk.write(true, { whom: who });
    talk.ending("Dismiss", finish);
    talk.say("Request expires at " + until(post.expire_at) + ".");
    const lead = () => { go("live-desk"); talk.jump(); bringTalk(talk); };
    const came = (text, how, title) => {
      const line = talk.add({ who, text, how });
      arrive("desk", { tab: "live-desk", title, words: text, action: "Open", element: talk.element, end: [line, talk.form], go: lead });
    };
    came(wordsOf(post), "knocked", "Visitor " + number + " knocked at your desk");

    let recipient = post.w;
    let inbox = null;
    let ended = false;
    const stop = new AbortController();
    const current = () => active(s) && !ended;
    function finish() {
      ended = true;
      stop.abort();
      if (inbox && s.inboxes.delete(inbox)) client.close(inbox).catch(() => {});
      s.stop.signal.removeEventListener("abort", finish);
      card.remove();
      if (active(s)) status(s);
    }
    s.stop.signal.addEventListener("abort", finish, { once: true });

    async function listen() {
      try {
        for await (const message of messages(client, inbox, { signal: stop.signal, open: current })) {
          const text = readReply(message, post.key);
          if (text === null) continue;
          if (validAddress(message.json.reply_to)) recipient = message.json.reply_to;
          talk.say("");
          came(text, "sealed", "Visitor " + number + " wrote");
        }
      } catch (error) {
        if (current()) {
          talk.write(false, { whom: who });
          talk.still();
          talk.say("Contact interrupted. " + describe(error), "is-bad");
        }
      }
    }

    async function reply(text) {
      if (!current()) throw new Error("The desk is closed.");
      if (!inbox) {
        if (s.inboxes.size >= CONVERSATIONS) throw new Error("End contact with one visitor to answer another request.");
        if (now() >= post.expire_at) throw new Error("This request has expired.");
        talk.wait("Opening an inbox for this visitor...");
        const opened = await client.open({ ttl: 600, allow: [post.key] });
        if (!current() || now() >= post.expire_at || opened.allowAnswered !== undefined) {
          client.close(opened).catch(() => {});
          throw new Error("The request ended or its inbox could not be restricted.");
        }
        inbox = opened;
        s.inboxes.add(inbox);
        try {
          await client.board.answer(post, { from: s.prefix, text, reply_to_expires_at: inbox.expireAt }, { inbox });
        } catch (error) {
          if (s.inboxes.delete(inbox)) client.close(inbox).catch(() => {});
          inbox = null;
          throw error;
        }
        if (!current()) return;
        talk.ending("End", finish, "End contact with this visitor");
        talk.listening("", s.expires);
        listen();
      } else {
        await client.send(recipient, { from: s.prefix, text, reply_to: inbox.w, reply_to_expires_at: inbox.expireAt }, { encryptTo: post.key });
      }
      if (!current()) return;
      talk.add({ mine: true, text, how: "sealed" });
      talk.say("Sent. Listening until the desk closes.", "is-ok");
    }
  }

  // ------------------------------------------------------- reading the codes --

  // Once a card is read, the way to read one gives its room to the contact.
  function step(read) {
    $("qr-start").hidden = $("qr-paste").hidden = read;
    $("qr-again").hidden = $("qr-compare").hidden = !read;
  }

  // A contact that is open stays where it began, also when its codes are taken away.
  function resetCheck() {
    clearTimeout(expiryTimer);
    step(false);
    $("qr-owner").textContent = "";
    $("qr-review").hidden = !closeReview("qr");
    setText(qrOut, "");
  }

  // Nothing is sent when a card is read. The words and Make contact come up right under it.
  function check() {
    resetCheck();
    try {
      const text = input.value.trim();
      if (text.startsWith("https://aisense.no/try-aamio#desk1")) {
        if (proof.value.trim()) throw new Error("Paste the desk link on its own.");
        const open = scannedCode(text);
        if (!open) throw new Error("Check the desk link.");
        input.value = "";
        open();
        return;
      }
      if (text.startsWith("https://poke.aamio.at/")) {
        if (proof.value.trim()) throw new Error("Use a poke link on its own, without a card proof.");
        reviewPoke(text);
        input.value = "";
        return;
      }
      const card = verifyDeskCard(text, proof.value.trim(), now(), client.keys.public);
      setText(qrOut, "Card received and its signature verified. Valid until " + until(card.expires_at) + ".", "is-ok");
      $("qr-owner").textContent = card.key;
      $("qr-review").hidden = false;
      step(true);
      reviewCard(card, "qr");
      bring($("qr-read"));
      const delay = Math.min(2147483000, Math.max(1, card.expires_at * 1000 - Date.now()));
      expiryTimer = setTimeout(check, delay);
    } catch (error) {
      setText(qrOut, describe(error), "is-bad");
    }
  }

  function stopCamera(message = "Camera stopped.") {
    if (!camera) return;
    const here = near($("qr-view"));
    keep($("qr-view"), () => {
      camera.stop();
      camera = null;
      $("qr-view").hidden = true;
      $("qr-camera").hidden = false;
      input.readOnly = proof.readOnly = $("qr-check").disabled = false;
      setText(qrOut, message);
    });
    // What it says, and the button that starts it again, are on the screen together.
    if (message && here) bring($("qr-camera"), qrOut);
  }

  // Without a camera the two fields are the way in, so they open by themselves.
  function paste(message) {
    if (camera) stopCamera(message);
    else setText(qrOut, message);
    $("qr-paste").open = true;
  }

  // The picture, its sliders and what to aim at next are on the screen together while the camera runs.
  function aim(text) {
    if (qrOut.textContent === text) return;
    setText(qrOut, text);
    bring($("qr-scan"));
  }

  // A contact card, an inbox address and a poke link stand alone. A signed card and its proof are two codes.
  function seen(code) {
    if (!input.value && !proof.value) {
      if (code.startsWith("https://poke.aamio.at/")) {
        stopCamera();
        input.value = code;
        check();
        return;
      }
      const open = scannedCode(code);
      if (open) {
        stopCamera("");
        open();
        return;
      }
    }
    if (code.startsWith("aamio:scope/") && code.length <= 128) {
      if (!input.value) {
        input.value = code;
        aim("Card read. Aim at the proof.");
      }
    } else if (code.startsWith(PROOF_PREFIX) && code.length === 105) {
      if (!proof.value) {
        proof.value = code;
        aim("Proof read. Aim at the card.");
      }
    } else {
      aim("That QR code opens nothing here. Aim at " +
        (input.value ? "the proof." : proof.value ? "the card." : "a contact card, a poke link or a signed card."));
    }
    if (input.value && proof.value) {
      stopCamera();
      check();
    }
  }

  function scan() {
    if (camera) return;
    resetCheck();
    if (!navigator.mediaDevices?.getUserMedia) {
      paste("Camera access is unavailable. Paste the link or both codes instead.");
      return;
    }
    $("qr-camera").hidden = true;
    $("qr-view").hidden = false;
    input.readOnly = proof.readOnly = $("qr-check").disabled = true;
    aim("Allow camera access or stop and paste the link or both codes.");
    camera = openCamera({
      video,
      zoom: $("qr-zoom"),
      light: $("qr-light"),
      onReady(withLight) {
        input.value = proof.value = "";
        aim("Aim at one QR code at a time. Zoom in on a small one" + (withLight ? ", and turn Light down if the screen glares." : "."));
      },
      onCode: seen,
      onTurn: () => bring($("qr-scan")),
      onEnd(reason) {
        if (reason === "time") stopCamera("Camera time is up. Scan again or paste the link or both codes.");
        else if (reason === "start") paste("Could not start the camera. Check permission or paste the link or both codes.");
        else paste("The camera picture could not be read. Paste the link or both codes instead.");
      },
    });
  }

  function openDesk() {
    try { startDesk(); }
    catch (error) { setText(deskOut, describe(error), "is-bad"); }
  }
  $("desk-open").addEventListener("click", openDesk);
  $("qr-show").addEventListener("click", () => { go("live-desk"); openDesk(); });
  $("desk-stop").addEventListener("click", () => closeDesk());
  $("desk-visit").addEventListener("click", () => { go("qrcast"); $("qr-camera").focus(); });
  $("qr-camera").addEventListener("click", scan);
  $("qr-cancel").addEventListener("click", () => stopCamera());
  for (const field of [input, proof]) field.addEventListener("input", resetCheck);
  $("qr-check").addEventListener("click", check);
  $("qr-again").addEventListener("click", () => {
    input.value = proof.value = "";
    resetCheck();
    bring($("qr-start"));
    $("qr-camera").focus({ preventScroll: true });
  });
  const panel = $("qrcast");
  const changed = new MutationObserver(() => { if (panel.closest("[hidden]")) stopCamera(); });
  for (const part of [panel, panel.closest(".try-panel")]) {
    if (part) changed.observe(part, { attributes: true, attributeFilter: ["hidden"] });
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopCamera();
    else if (desk) status(desk);
  });
  window.addEventListener("pagehide", () => { stopCamera(); closeDesk(); });
  return { stopCamera, closeDesk, isOpen: () => Boolean(desk) };
}
