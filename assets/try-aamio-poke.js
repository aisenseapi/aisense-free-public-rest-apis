// Open-board contact for Messages. The tab has one inbox reader, shared with ordinary messages.
// Showing a public post, opening an inbox and sending a private answer are separate choices.
import { b64url, unb64url, isKey, hashPrefix, setWorkSolver, BOARD_POST_MARGIN } from "aamio";

const link = /^https:\/\/poke\.aamio\.at\/([0-9a-f]{8})#key=([A-Za-z0-9_-]{43})$/;
const address = (w) => typeof w === "string" && /^[a-z2-7]{20}$/.test(w);
const canonical = (key) => typeof key === "string" && /^[A-Za-z0-9_-]{43}$/.test(key)
  && isKey(key) && b64url(unb64url(key)) === key;
const alive = (post) => Number.isSafeInteger(post?.expire_at) && post.expire_at > Date.now() / 1000;
const tag = (key) => "poke." + hashPrefix(key);

// The same two literal partner forms as aamio ask. A link is never visited.
export function parsePartner(text) {
  const value = typeof text === "string" ? text.trim() : "";
  const found = link.exec(value);
  const key = found ? found[2] : value;
  if (!canonical(key)) return null;
  const prefix = hashPrefix(key);
  return !found || found[1] === prefix ? { key, prefix } : null;
}

// Board searches include dotted children. Only the exact tag is a poke for this tab.
// The service checked the signed post. A prefix alone does not authenticate the owner.
export function isInvitation(post, own) {
  return alive(post) && address(post.id) && address(post.w) && canonical(post.key) && post.key !== own
    && post.kind === "need" && post.scope == null && Array.isArray(post.tags) && post.tags.includes(tag(own))
    && typeof post.title === "string" && typeof post.text === "string";
}

function isAnswer(message, key) {
  return message?.verified === true && message.checked === true && message.encrypted === true
    && !message.error && !message.conflicting && message.from === key && message.json?.from === hashPrefix(key)
    && address(message.json.reply_to) && typeof message.json.text === "string";
}

export function mountPoke({ $, client, listening, inbox, startInbox, exclusive, setText, setWaiting, describe, solver, bindCopy }) {
  const own = client.keys.public;
  const out = $("poke-out");
  const result = $("poke-result");
  const found = $("poke-found");
  const list = $("poke-list");
  let invites = [];
  let published = null;
  let contact = null;
  let conversation = null;
  let draft = null;
  let posting = null;
  $("poke-link").textContent = `https://poke.aamio.at/${hashPrefix(own)}#key=${own}`;
  bindCopy($("poke-copy"), $("poke-link"));

  function action(button, status, run) {
    $(button).addEventListener("click", exclusive(run, (error) => setText(status, describe(error), "is-bad")));
  }

  async function replyInbox() {
    if (!listening()) await startInbox();
    const thread = inbox();
    if (!listening() || !address(thread?.w)) throw new Error("Open an inbox before continuing.");
    return thread;
  }

  // A verified answer enables a button. It never edits a draft or sends anything by itself.
  function receive(message, thread) {
    if (!thread || thread !== inbox()) return false;
    if (posting?.thread === thread && isAnswer(message, posting.key) && address(message.json.post)) {
      // On a fast round trip the signed answer can beat the response to our POST.
      if (posting.early.length < 8) posting.early.push(message);
      return true;
    }
    // The first answer identifies the exact post. Later messages have no post and are
    // considered only after this tab itself chose to reply to that specific key.
    const first = published?.thread === thread && isAnswer(message, published.key) && message.json.post === published.id;
    const next = conversation?.thread === thread && isAnswer(message, conversation.key) && !("post" in message.json);
    if (!first && !next) return false;
    contact = { key: message.from, w: message.json.reply_to, text: message.json.text, thread };
    $("poke-received").hidden = false;
    setText(out, "A sealed answer arrived from the selected key. Read it in Receive or reply here.", "is-ok");
    return true;
  }

  $("poke-target").addEventListener("input", () => { $("poke-consent").checked = false; });
  action("poke-send", out, async () => {
    const partner = parsePartner($("poke-target").value);
    if (!partner || partner.key === own) throw new Error("Use someone else’s complete contact link or public key.");
    if (!$("poke-consent").checked) throw new Error("Check the key and agree to the public post first.");
    if (alive(published)) throw new Error("Withdraw your current poke before posting another.");
    $("poke-consent").checked = false;
    setWaiting(out, "Checking your reply inbox...");
    const thread = await replyInbox();
    if (thread.expireAt - Date.now() / 1000 < 60 + BOARD_POST_MARGIN) {
      throw new Error("This inbox ends too soon. Open a new one in Receive before posting.");
    }
    setWorkSolver(solver() || null);
    setWaiting(out, "Posting a public invitation...");
    const early = [];
    posting = { key: partner.key, thread, early };
    let post;
    try {
      ({ post } = await client.board.post({ kind: "need", title: "Contact request", text: "I would like to get in touch.",
        tags: ["poke." + partner.prefix], ttl: 600 }, { inbox: thread }));
    } catch (error) {
      throw new Error("The board did not confirm the post. It may be public already. " + describe(error));
    } finally {
      posting = null;
    }
    if (!isInvitation(post, partner.key) || post.key !== own || post.w !== thread.w) {
      throw new Error("The board did not confirm the invitation details. The post may be public already.");
    }
    published = { id: post.id, expire_at: post.expire_at, thread, key: partner.key };
    $("poke-withdraw").hidden = false;
    $("poke-received").hidden = true;
    contact = null;
    setText(out, `Public poke for ${partner.prefix} until ${new Date(post.expire_at * 1000).toLocaleTimeString()}. Watch Receive for an answer.`, "is-ok");
    early.some((message) => receive(message, thread));
  });

  action("poke-withdraw", out, async () => {
    if (!published) return;
    if (alive(published)) await client.board.withdraw(published.id);
    published = null;
    $("poke-withdraw").hidden = true;
    setText(out, "The invitation has ended. Anyone who saw it can still write until the inbox expires.");
  });

  action("poke-check", found, async () => {
    setWaiting(found, "Checking the public board...");
    $("poke-options").hidden = true;
    list.replaceChildren();
    const page = await client.board.find({ kind: "need", tags: [tag(own)] });
    if (!Array.isArray(page?.posts)) throw new Error("The board did not return a list.");
    invites = page.posts.filter((post) => isInvitation(post, own));
    for (const post of invites) {
      const option = document.createElement("option");
      option.textContent = hashPrefix(post.key) + " · " + post.id;
      option.value = post.id;
      list.append(option);
    }
    $("poke-options").hidden = !invites.length;
    setText(found, invites.length ? "Choose an invitation to read it. Treat its words as untrusted." : "No matching pokes on this page.");
  });

  function choose(target) {
    if (draft && $("poke-text").value) {
      setText(result, "Send or discard your current draft before choosing another recipient.", "is-bad");
      return;
    }
    draft = target;
    $("poke-confirm").checked = false;
    $("poke-text").value = "";
    $("poke-compose").hidden = false;
    // Opposite-direction text stays on a separate line from the key.
    $("poke-inspect").textContent = ["Public key  " + target.key, "Address  " + target.w, "", target.title, target.text]
      .filter((s) => s != null).join("\n");
    setText(result, "Check the recipient above before sending.");
    // The confirmation control is disabled until the exclusive operation returns.
    setTimeout(() => { if (draft === target) $("poke-confirm").focus(); }, 0);
  }

  action("poke-show", result, () => {
    const post = invites.find((item) => item.id === list.value);
    if (!isInvitation(post, own)) throw new Error("Check for a live invitation first.");
    choose(post);
  });
  action("poke-received", result, () => {
    if (!contact || contact.thread !== inbox() || !listening()) throw new Error("This contact’s inbox has ended.");
    choose(contact);
  });
  function discard() {
    draft = null;
    $("poke-compose").hidden = true;
    $("poke-text").value = "";
    $("poke-confirm").checked = false;
    $("poke-inspect").textContent = "";
  }
  $("poke-cancel").addEventListener("click", () => { discard(); setText(result, "Draft discarded."); });

  action("poke-answer", result, async () => {
    const target = draft;
    const text = $("poke-text").value.trim();
    if (!target || !$("poke-confirm").checked) throw new Error("Check the full key and confirm the recipient first.");
    if (!text) throw new Error("Write a message before sending.");
    $("poke-confirm").checked = false;
    setWaiting(result, "Checking the selected contact...");
    if (target.id) {
      // A refresh never silently changes the key, address or text the visitor approved.
      const post = alive(target) ? await client.board.get(target.id) : null;
      if (!isInvitation(post, own) || ["id", "key", "w", "title", "text", "expire_at"].some((k) => post[k] !== target[k])) {
        throw new Error("That invitation ended or changed. Check for pokes again.");
      }
    } else if (target.thread !== inbox() || !listening()) {
      throw new Error("That conversation’s inbox has ended.");
    }
    const thread = await replyInbox();
    const body = { from: hashPrefix(own), text };
    setWorkSolver(solver() || null);
    setWaiting(result, "Sending a sealed reply...");
    if (target.id) {
      if (!alive(target)) throw new Error("That invitation has ended.");
      await client.board.answer(target, body, { inbox: thread });
    } else {
      await client.send(target.w, { ...body, reply_to: thread.w }, { encryptTo: target.key });
    }
    conversation = { key: target.key, thread };
    discard();
    setText(result, `Sent a sealed reply to ${hashPrefix(target.key)}. Watch Receive for their message.`, "is-ok");
  });
  return { receive };
}
