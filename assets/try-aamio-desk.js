// A short-lived, unlisted door. No presence, saved identity or automatic answers.
// The board sees the scope read key in POST /find and the visitor's introduction.
// Only write addresses and public keys go on cards and in the sealed replies.
import { hashPrefix, scopeAddress, verify } from "aamio";
import { makeCard, readCard, checkCard, usableKey, PROOF_PREFIX, randomScopeKey } from "./try-aamio-earshot.js?v=20261225a";
import { encode } from "./aamio/qrcode-qrcast-0.5.0/symbol.js";
import { wordsOf } from "./try-aamio-talk.js?v=20261228c";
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
  if (status === "expired") throw new Error("That card has expired. Ask for a new pair.");
  if (status !== "verified") throw new Error("Check both codes. A signed card and its matching proof are required.");
  const { card } = readCard(text);
  if (card.expires_at === null) throw new Error("This demo requires a card with an expiry time.");
  if (card.key === ownKey) throw new Error("This is your card. Read it on a second device or in another tab.");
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

// Live desk's codes are drawn here in the tab, so the scope key they carry goes nowhere before it is shown. The contact
// card and inbox also use this drawing by choice or if the service picture cannot be verified.
export function draw(canvas, text, scale = 8) {
  const rows = encode(text).rows();
  canvas.width = canvas.height = rows.length * scale;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "black";
  rows.forEach((row, y) => row.forEach((dark, x) => {
    if (dark) ctx.fillRect(x * scale, y * scale, scale, scale);
  }));
}

export function initDesk({ client, exclusive, describe, setText, talkBox, arrive, bring, bringTalk, near, keep, reviewCard, closeReview, reviewPoke, scannedCode, go, nameOf }) {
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

  function closeDesk(reason = "Desk closed. This tab has stopped listening.") {
    if (!desk) return;
    const s = desk;
    desk = null;
    s.stop.abort();
    clearTimeout(s.timer);
    for (const inbox of s.inboxes) client.close(inbox).catch(() => {});
    list.replaceChildren();
    $("desk").dataset.open = "false";
    $("desk-open").hidden = false;
    $("desk-stop").hidden = $("qr-pair").hidden = $("desk-visitors").hidden = true;
    $("qr-card-text").value = $("qr-proof-text").value = "";
    $("qr-card").width = $("qr-proof").width = 0;
    setText(deskOut, reason);
  }

  function status(s) {
    setText(deskOut, "Desk open until " + until(s.expires) + ". " + s.seen.size + " of " + LIMIT + " requests received."
      + (s.seen.size === LIMIT ? " Reopen for a new card and more requests." : " Listening for knocks."), "is-ok");
    $("desk-none").hidden = list.childElementCount > 0;
  }

  // The codes and the requests stand side by side in one view, so the host never has to choose between them.
  function startDesk() {
    if (!desk) {
      const scopeKey = randomScopeKey();
      const own = client.keys.public;
      const address = scopeAddress(scopeKey);
      const expires = now() + 600;
      const pair = deskCard(client.keys, address, expires);
      draw($("qr-card"), pair.card);
      draw($("qr-proof"), pair.proof);
      $("qr-card-text").value = pair.card;
      $("qr-proof-text").value = pair.proof;
      $("qr-key").textContent = own;
      $("desk").dataset.open = "true";
      $("desk-open").hidden = true;
      $("desk-stop").hidden = $("qr-pair").hidden = $("desk-visitors").hidden = false;
      const s = { scopeKey, address, expires, own, prefix: hashPrefix(own),
        seen: new Set(), inboxes: new Set(), stop: new AbortController() };
      desk = s;
      s.timer = setTimeout(() => { if (desk === s) closeDesk("Ten minutes are up. Open a new desk to continue."); }, expires * 1000 - Date.now());
      status(s);
      watch(s);
    }
    bring($("qr-codes"));
  }

  async function watch(s) {
    let after = 0;
    try {
      while (active(s) && s.seen.size < LIMIT) {
        const page = await client.board.find({ scopeKey: s.scopeKey, kind: "need", tags: ["poke." + s.prefix],
          after, wait: Math.max(1, Math.min(25, s.expires - now())) }, { signal: s.stop.signal });
        if (!active(s)) return;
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
      const gone = () => { throw new Error("The inbox for this visitor ended or was replaced."); };
      try {
        for await (const message of client.listen(inbox, { signal: stop.signal, onGone: gone, onReset: gone })) {
          if (!current()) break;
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
  document.addEventListener("visibilitychange", () => { if (document.hidden) stopCamera(); });
  window.addEventListener("pagehide", () => { stopCamera(); closeDesk(); });
  return { stopCamera, closeDesk, isOpen: () => Boolean(desk) };
}
