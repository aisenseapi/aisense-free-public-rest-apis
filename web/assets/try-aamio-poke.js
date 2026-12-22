// Open-board contact for Messages. Watching the board, posting in public and sharing an inbox address are separate
// choices. Once two people have each other's address, they go on in the tab's conversation, right where they met.
import { b64url, unb64url, isKey, hashPrefix, setWorkSolver, BOARD_POST_MARGIN } from "aamio";
import { wordsOf, CONTACT_TITLE } from "./try-aamio-talk.js?v=20261222b";

const link = /^https:\/\/poke\.aamio\.at\/([0-9a-f]{8})#key=([A-Za-z0-9_-]{43})$/;
const WATCH_SECONDS = 600;
const address = (w) => typeof w === "string" && /^[a-z2-7]{20}$/.test(w);
const canonical = (key) => typeof key === "string" && /^[A-Za-z0-9_-]{43}$/.test(key)
  && isKey(key) && b64url(unb64url(key)) === key;
const alive = (post) => Number.isSafeInteger(post?.expire_at) && post.expire_at > Date.now() / 1000;
const tag = (key) => "poke." + hashPrefix(key);
const clock = (seconds) => new Date(seconds * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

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

export function mountPoke({ $, client, listening, inbox, startInbox, exclusive, setText, setWaiting, describe, solver, bindCopy, converse, arrive, lead, nameOf }) {
  const own = client.keys.public;
  const out = $("poke-out");
  const found = $("poke-found");
  const list = $("poke-list");
  const met = new Set();
  let published = null;
  let ending = null;
  let watching = null;
  $("poke-link").textContent = `https://poke.aamio.at/${hashPrefix(own)}#key=${own}`;
  bindCopy($("poke-copy"), $("poke-link"));

  // ------------------------------------------------------------ to be poked --

  // An invitation this visitor chose to answer must still be the one they read: the same key, address and words.
  async function unchanged(seen) {
    const post = alive(seen) ? await client.board.get(seen.id) : null;
    if (!isInvitation(post, own) || ["id", "key", "w", "title", "text", "expire_at"].some((k) => post[k] !== seen[k])) {
      throw new Error("That invitation ended or changed. Nothing was sent.");
    }
  }

  function invite(post) {
    const make = (name, props = {}) => Object.assign(document.createElement(name), props);
    const who = nameOf(post.key);
    const said = wordsOf(post);
    const item = make("li");
    const check = make("input", { type: "checkbox", autocomplete: "off" });
    const label = make("label", { className: "try-check" });
    const answer = make("button", { type: "button", className: "button button-primary", textContent: "Answer", disabled: true });
    label.append(check, " I checked this key and want to share my reply address with its owner.");
    check.addEventListener("change", () => { answer.disabled = !check.checked; });
    answer.addEventListener("click", () => {
      if (!check.checked) return;
      item.remove();
      converse("poke-in", { key: post.key, w: post.w, sealed: true, post, check: () => unchanged(post) },
        { opening: { who, text: said, how: "public poke" } });
    });
    item.append(make("p", { textContent: `${who} wrote: ${said}` }), make("code", { className: "try-address try-key", textContent: post.key }), label, answer);
    list.append(item);
    arrive("poke", { tab: "another-device", title: `${who} wants to get in touch`, words: said, action: "Open", element: item, go: lead("poke", item) });
  }

  // Pokes show up by themselves while the tab watches the board for its own tag. Watching opens no inbox and sends nothing.
  async function watch() {
    const stop = new AbortController();
    const until = Date.now() / 1000 + WATCH_SECONDS;
    watching = stop;
    $("poke-check").textContent = "Stop watching";
    setWaiting(found, `Watching for pokes until ${clock(until)}. They show up here...`);
    let after = 0;
    try {
      while (watching === stop && Date.now() / 1000 < until) {
        const asked = Date.now();
        const page = await client.board.find({ kind: "need", tags: [tag(own)], after,
          wait: Math.max(1, Math.min(25, Math.floor(until - asked / 1000))) }, { signal: stop.signal });
        if (watching !== stop) return;
        if (!Array.isArray(page?.posts)) throw new Error("The board did not return a list.");
        for (const post of page.posts.filter((item) => isInvitation(item, own) && !met.has(item.id)).reverse()) {
          met.add(post.id);
          invite(post);
        }
        if (Number.isInteger(page.next) && page.next > after) after = page.next;
        // A board that answers at once is not asked again at once.
        if (Date.now() - asked < 1000) await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      if (watching === stop) setText(found, "Ten minutes are up. Watch again to go on.");
    } catch (error) {
      if (watching === stop) setText(found, "Stopped watching. " + describe(error), "is-bad");
    } finally {
      if (watching === stop) rest();
    }
  }

  function rest() {
    watching = null;
    $("poke-check").textContent = "Watch for pokes";
  }

  $("poke-check").addEventListener("click", () => {
    if (!watching) return watch();
    watching.abort();
    rest();
    setText(found, "Stopped watching.");
  });
  // Whoever takes the link along expects a poke, so the watch starts with it.
  $("poke-copy").addEventListener("click", () => { if (!watching) watch(); });

  // ---------------------------------------------------------------- to poke --

  function ended(text) {
    published = null;
    clearTimeout(ending);
    $("poke-withdraw").hidden = true;
    $("poke-form").hidden = false;
    setText(out, text);
  }

  $("poke-target").addEventListener("input", () => { $("poke-consent").checked = false; });
  $("poke-send").addEventListener("click", exclusive(async () => {
    const partner = parsePartner($("poke-target").value);
    if (!partner || partner.key === own) throw new Error("Use someone else’s complete contact link or public key.");
    if (!$("poke-consent").checked) throw new Error("Check the key and agree to the public post first.");
    if (alive(published)) throw new Error("Withdraw your current poke before posting another.");
    $("poke-consent").checked = false;
    setWaiting(out, "Checking your reply inbox...");
    if (!listening()) await startInbox(undefined, { keep: true });
    const thread = inbox();
    if (!listening() || !address(thread?.w)) throw new Error("Open an inbox before continuing.");
    if (thread.expireAt - Date.now() / 1000 < 60 + BOARD_POST_MARGIN) {
      throw new Error("This inbox ends too soon. Open a new one before posting.");
    }
    setWorkSolver(solver() || null);
    setWaiting(out, "Posting a public invitation...");
    let post;
    try {
      ({ post } = await client.board.post({ kind: "need", title: CONTACT_TITLE, text: "I would like to get in touch.",
        tags: ["poke." + partner.prefix], ttl: 600 }, { inbox: thread }));
    } catch (error) {
      throw new Error("The board did not confirm the post. It may be public already. " + describe(error));
    }
    if (!isInvitation(post, partner.key) || post.key !== own || post.w !== thread.w) {
      throw new Error("The board did not confirm the invitation details. The post may be public already.");
    }
    published = { id: post.id, expire_at: post.expire_at, key: partner.key };
    clearTimeout(ending);
    ending = setTimeout(() => ended("The invitation has ended. Post a new one to try again."), post.expire_at * 1000 - Date.now());
    ending?.unref?.();
    $("poke-withdraw").hidden = false;
    $("poke-form").hidden = true;
    setWaiting(out, `Public poke for ${partner.prefix} until ${clock(post.expire_at)}. Waiting for their answer...`);
    // Only that key can take the field. Anyone who read the poke can write, and shows up as someone else.
    converse("poke-out", { key: partner.key, w: null, sealed: true }, { note: `You asked ${nameOf(partner.key)} to get in touch.` });
  }, (error) => setText(out, describe(error), "is-bad")));

  $("poke-withdraw").addEventListener("click", exclusive(async () => {
    if (!published) return;
    if (alive(published)) await client.board.withdraw(published.id);
    ended("The invitation has ended. Anyone who saw it can still write until the inbox expires.");
  }, (error) => setText(out, describe(error), "is-bad")));

  return {
    // The conversation has the answer. The poke says only that it came.
    answered(key) {
      if (published && key === published.key) setText(out, `${nameOf(key)} answered.`, "is-ok");
    },
  };
}
