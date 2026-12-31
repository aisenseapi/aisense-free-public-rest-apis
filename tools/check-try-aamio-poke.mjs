// node tools/check-try-aamio-poke.mjs
// Two tabs using the site's unmodified Aamio client. Only fetch and the display are stand-ins.
import assert from "node:assert/strict";
import { randomFillSync } from "node:crypto";
import { register } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const assets = new URL("../web/assets/", import.meta.url);
// The modules the page's own import map names.
const html = readFileSync(new URL("../try-aamio.html", assets), "utf8");
const imports = Object.fromEntries(Object.entries(JSON.parse(html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports)
  .map(([name, at]) => [name, new URL(".." + at, assets).href]));
register("data:text/javascript," + encodeURIComponent(`
  const imports = ${JSON.stringify(imports)};
  export function resolve(specifier, context, next) {
    return Object.hasOwn(imports, specifier) ? { shortCircuit: true, url: imports[specifier] } : next(specifier, context);
  }
`));
const { default: nacl } = await import("tweetnacl");
nacl.setPRNG((bytes, count) => randomFillSync(bytes, 0, count));
const { Aamio, Keys, hashPrefix, verify, boardSigningInput, boardDeleteSigningInput, sha256hex } = await import("aamio");
const { mountPoke, isInvitation, parsePartner } = await import("../web/assets/try-aamio-poke.js");
const { usableKey } = await import("../web/assets/try-aamio-earshot.js");

const now = Math.floor(Date.now() / 1000);
const sent = [];
const board = new Map();
let calls = 0;
async function transport(url, { method, body, headers, redirect }) {
  calls++;
  assert.equal(redirect, "manual");
  const { host, pathname } = new URL(url);
  const id = pathname.slice(1);
  if (host === "board.aamio.at") {
    if (id === ".well-known/aamio-board.json") return Response.json({});
    if (method === "POST" && id === "") {
      const key = headers["X-Key"];
      assert.ok(verify(key, boardSigningInput(key, body), headers["X-Sig"]));
      const fields = JSON.parse(body);
      const post = { ...fields, key, id: "p".repeat(20), expire_at: now + fields.ttl };
      board.set(post.id, post);
      return Response.json(post);
    }
    if (method === "POST" && id === "find") {
      const { tags, kind } = JSON.parse(body);
      assert.equal(kind, "need");
      return Response.json({ posts: [...board.values()].filter((p) => p.tags.includes(tags[0])) });
    }
    if (method === "DELETE") {
      assert.ok(verify(board.get(id).key, boardDeleteSigningInput(id, body), headers["X-Sig"]));
      board.delete(id);
      return Response.json({});
    }
    if (method === "GET") return Response.json(board.get(id) || { error: "gone" });
  }
  assert.equal(host, "aamio.at");
  if (method === "GET" && id.endsWith("/gate")) return Response.json({});
  assert.equal(method, "POST");
  assert.match(id, /^[a-z2-7]{20}$/);
  sent.push({ w: id, from: headers["X-Key"], sig: headers["X-Sig"], body, sha256: sha256hex(body) });
  return Response.json({ seq: sent.length });
}

function field() {
  return {
    hidden: true, value: "", checked: false, textContent: "", children: [], classList: { add() {}, remove() {} },
    // As in the browser, an element can have more than one listener for an event.
    addEventListener(event, listener) {
      const before = this[event];
      this[event] = before ? (...given) => { before(...given); return listener(...given); } : listener;
    },
    append(...added) { for (const child of added) { this.children.push(child); if (child instanceof Object) child.parent = this; } },
    replaceChildren() { this.children = []; this.value = ""; }, focus() {},
    remove() { this.parent.children = this.parent.children.filter((child) => child !== this); },
  };
}
globalThis.document = { createElement: field };
function tab(address) {
  const client = new Aamio({ keys: Keys.generate(), fetch: transport });
  const fields = new Map();
  function $(id) {
    if (!fields.has(id)) fields.set(id, field());
    return fields.get(id);
  }
  let thread;
  const setText = (element, text) => { element.textContent = text; };
  const inbox = () => thread;
  const startInbox = () => { thread = { w: address.repeat(20), expireAt: now + 600 }; };
  // The page's own conversation takes over once two people have each other's address.
  const talks = [];
  const arrivals = [];
  const { answered } = mountPoke({
    $, client, listening: () => !!thread, inbox, startInbox, setText, setWaiting: setText, bindCopy() {},
    exclusive: (run, fail) => async () => { try { await run(); } catch (error) { fail(error); } },
    describe: (error) => error.message, solver: () => null, nameOf: (key) => key.slice(0, 8) + "...",
    converse: (at, to, more) => talks.push({ at, to, ...more }), arrive: (kind, what) => arrivals.push(what), lead: () => () => {},
  });
  return { $, client, inbox, startInbox, answered, talks, arrivals, key: client.keys.public, click: (id) => $("poke-" + id).click() };
}
const settled = async (done) => { for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); };
const a = tab("a");
const b = tab("b");
const link = b.$("poke-link").textContent;
const prefix = hashPrefix(b.key);
assert.deepEqual(parsePartner(link), { key: b.key, prefix });
assert.deepEqual(parsePartner("  " + b.key + "\n"), parsePartner(link));
for (const bad of [null, "", link.slice(0, 30), link + "?extra=1", link.replace("poke.", "other."),
  link.replace(prefix, "gggggggg"), link.replace(b.key, a.key), "https://aamio.at/ask", "a".repeat(43)]) {
  assert.equal(parsePartner(bad), null);
}
console.log("ok  My bot and Poke accept canonical keys or complete matching links only");

a.$("poke-target").value = link;
await a.click("send");
assert.equal(calls, 0);
assert.equal(a.inbox(), undefined);
a.$("poke-consent").checked = true;
a.$("poke-target").input();
assert.equal(a.$("poke-consent").checked, false);
a.$("poke-consent").checked = true;
a.startInbox();
a.inbox().expireAt = now + 65;
await a.click("send");
assert.equal(calls, 0);
a.inbox().expireAt = now + 600;
a.$("poke-consent").checked = true;
await a.click("send");
const post = [...board.values()][0];
assert.ok(isInvitation(post, b.key), a.$("poke-out").textContent);
// The neutral key is held by nobody and signed for by anybody: this signature is made without any private key.
const nobody = Buffer.from("01" + "00".repeat(31), "hex").toString("base64url");
const forged = Buffer.from("01" + "00".repeat(63), "hex").toString("base64url");
assert.equal(verify(nobody, "Any words at all", forged), false, "the page's client takes no signature from a key nobody holds");
assert.equal(parsePartner(nobody), null);
assert.equal(parsePartner(`https://poke.aamio.at/${hashPrefix(nobody)}#key=${nobody}`), null);
assert.ok(!isInvitation({ ...post, key: nobody }, b.key));
// The client's isKey takes such a key, so every view asks usableKey instead.
for (const name of readdirSync(assets).filter((file) => /^try-aamio.*\.js$/.test(file))) {
  assert.ok(!/\bisKey\b/.test(readFileSync(new URL(name, assets), "utf8")), name);
}
assert.ok(!isInvitation(post, a.key));
assert.equal(post.w, a.inbox().w);
assert.equal(post.text, "I would like to get in touch.");
assert.ok(post.ttl >= 60 && post.ttl <= 570);
assert.deepEqual(post.tags, ["poke." + prefix]);
for (const bad of [{ kind: "offer" }, { tags: [post.tags[0] + ".extra"] }, { key: "invalid" }, { key: b.key },
  { id: "wrong" }, { w: null }, { expire_at: now }, { scope: "c".repeat(20) }]) {
  assert.ok(!isInvitation({ ...post, ...bad }, b.key));
}
assert.equal(a.talks.length, 1);
assert.deepEqual([a.talks[0].at, a.talks[0].to], ["poke-out", { key: b.key, w: null, sealed: true }], "only the key that was poked can take the field");
assert.equal(a.$("poke-form").hidden, true, "the form gives its room to the conversation");
a.answered(a.key);
assert.match(a.$("poke-out").textContent, /Waiting for their answer/);
a.answered(b.key);
assert.match(a.$("poke-out").textContent, /answered/);
console.log("ok  explicit posting, signed invitation, matching tag, public scope and inbox lifetime");

// Pokes show up by themselves while the tab watches. Nothing opens, and nothing is sent.
b.click("check");
await settled(() => b.$("poke-list").children.length);
assert.equal(b.$("poke-check").textContent, "Stop watching");
assert.equal(b.inbox(), undefined);
assert.equal(b.$("poke-list").children.length, 1);
const [words, shownKey, label, choose] = b.$("poke-list").children[0].children;
assert.ok(words.textContent.includes("I would like to get in touch."));
assert.equal(shownKey.textContent, a.key, "the full key is there to compare");
assert.equal(b.arrivals.length, 1);
assert.ok(b.arrivals[0].words.includes("I would like to get in touch."), "a notice would have the words");
const checked = label.children[0];
assert.equal(choose.disabled, true);
choose.click();
assert.equal(b.talks.length, 0, "the key is checked first");
checked.checked = true;
checked.change();
assert.equal(choose.disabled, false);
choose.click();
assert.equal(b.$("poke-list").children.length, 0);
const { at, to, opening } = b.talks[0];
assert.deepEqual([at, to.key, to.w, to.sealed, to.post.id], ["poke-in", a.key, a.inbox().w, true, post.id]);
assert.ok(opening.text.includes("I would like to get in touch."), "the conversation begins with their words");
assert.equal(b.inbox(), undefined);
assert.equal(sent.length, 0);
// Before the first answer goes, the board still has to have the invitation that was read.
await to.check();
for (const changed of [{ w: "x".repeat(20) }, { key: b.key }, { text: "Other words" }, { expire_at: now }]) {
  board.set(post.id, { ...post, ...changed });
  await assert.rejects(to.check(), /ended or changed/);
}
board.delete(post.id);
await assert.rejects(to.check(), /ended or changed/);
board.set(post.id, post);
// The same poke is not shown twice, and Stop lets the board go.
await new Promise((resolve) => setTimeout(resolve, 1200));
assert.equal(b.$("poke-list").children.length, 0);
b.click("check");
assert.equal(b.$("poke-check").textContent, "Watch for pokes");
const quiet = calls;
await new Promise((resolve) => setTimeout(resolve, 1200));
assert.equal(calls, quiet, "a watch that is stopped asks no more");
b.click("copy");
await settled(() => calls > quiet);
assert.ok(calls > quiet, "whoever copies the link expects a poke, so the watch starts");
b.click("check");
console.log("ok  pokes come by themselves, the key is checked before an answer, and a changed invitation gets none");

await a.click("withdraw");
assert.equal(board.size, 0);
assert.equal(sent.length, 0);
assert.equal(a.$("poke-form").hidden, false);
console.log("ok  withdrawal is signed and brings the form back");

// Exercise the page's actual Ask handler. Its full module also wires the audio, files and QR UI.
// The bot stands in the second tab, and its inbox is where the question goes.
b.startInbox();
// Keep the lookup and inbox off the network and let the client sign, seal and check the bytes.
const { threadSigningInput, AamioError } = await import("aamio");
const aamioFiles = await import(new URL("try-aamio-files.js", assets));
const source = readFileSync(new URL("try-aamio.js", assets), "utf8");
const start = source.indexOf("const ASK_SECONDS =");
const end = source.indexOf("\n", source.indexOf('$("ask-stop").addEventListener', start));
assert.ok(start > 0 && end > start);
const question = "A private test question";
let lookups = 0;
let named = b.key;
let opened = 0;
let offline = false;
let bits = 0;
let details = {};
let said = "Confirmed";
const deliveries = [];
class Peer extends Aamio {
  constructor(options) {
    super({ ...options, fetch: transport });
    this.reads = 0;
  }
  async open() {
    opened++;
    if (offline) throw new Error("offline");
    return { w: "m".repeat(20), expireAt: now + 900 };
  }
  async close() {}
  async planFor() { return { bits }; }
  async request(method, path, { body, headers }) {
    assert.equal(method, "POST");
    assert.equal(path, "/" + b.inbox().w);
    assert.equal(headers["X-Expect"], "open", "the question opens no inbox of its own");
    const message = b.client.decode({ body, sha256: sha256hex(body), from: headers["X-Key"], sig: headers["X-Sig"] }, b.inbox().w);
    assert.ok(message.encrypted && message.verified && message.checked && !message.error);
    this.requestMessage = message;
    deliveries.push(message.json.text);
  }
  async read(thread) {
    assert.ok(++this.reads <= 2, "the greeting and answer should each take one inbox read");
    const bot = b.client.keys;
    const id = [...board.keys()][0];
    assert.deepEqual(board.get(id).tags, ["poke." + prefix]);
    assert.ok(!JSON.stringify(board.get(id)).includes(question));
    const incoming = (json, keys = bot) => {
      const body = keys.seal(this.keys.public, JSON.stringify(json));
      return this.decode({ body, sig: keys.sign(threadSigningInput(thread.w, body)), from: keys.public, sha256: sha256hex(body) }, thread.w);
    };
    if (!this.requestMessage) {
      const hello = { data: { ollama: { v: 1, kind: "hello" } }, post: id, reply_to: b.inbox().w };
      return { messages: [incoming({ ...hello, post: "bad", reply_to: a.inbox().w }), incoming(hello)] };
    }
    const answer = { text: said, data: { ollama: { v: 1, kind: "answer", id: this.requestMessage.json.data.ollama.id, ...details } },
      re: this.requestMessage.sha256 };
    return { messages: [
      incoming({ ...answer, text: "Wrong key" }, a.client.keys),
      incoming({ ...answer, text: "Wrong digest", re: "bad" }),
      incoming(answer),
    ] };
  }
}
const $ = a.$;
$("ask-partner").value = "mine";
$("ask-question").value = question;
const status = (element, text) => { element.textContent = text; };
runInNewContext(source.slice(start, end), {
  $, Aamio: Peer, Keys, AamioError, AbortController, crypto, aamioFiles, usableKey,
  hashPrefix, sha256hex, threadSigningInput, parsePartner, wasmSolver: null, setWorkSolver() {},
  setText: status, setWaiting: status, describe: (error) => error.message, dismiss() {}, arrive() {}, lead: () => () => {},
  document: { querySelectorAll: () => [] }, bindCopy() {}, bring() {}, dictate() {}, tongues: () => [],
  TextEncoder, PAGE: "https://aisense.no/try-aamio", PAGE_WORK_SECONDS: 60, expectedSeconds: () => 300, setInterval() {}, clearInterval() {},
  async fetch(url) {
    lookups++;
    assert.equal(url, "https://aamio.at/ask");
    return Response.json({ key: named, prefix: hashPrefix(named), link: `https://poke.aamio.at/${hashPrefix(named)}#key=${named}` });
  },
});
$("ask-key").value = link;
$("ask-key").input();
// The first question to a bot waits for a yes, and the yes sends it. It is for that one bot, until the key is changed.
await $("ask-send").click();
assert.deepEqual([opened, $("ask-confirm").hidden], [0, false]);
$("ask-confirm-no").click();
assert.deepEqual([opened, $("ask-confirm").hidden], [0, true]);
offline = true;
for (const [times, key] of [a.key, b.key].entries()) {
  $("ask-key").value = key;
  $("ask-key").input();
  assert.equal($("ask-confirm").hidden, true);
  await $("ask-send").click();
  assert.deepEqual([opened, $("ask-confirm").hidden], [times, false]);
  await $("ask-confirm-yes").click();
  assert.deepEqual([opened, $("ask-confirm").hidden], [times + 1, true]);
}
offline = false;
opened = 0;
let yeses = 0;
const send = async () => {
  await $("ask-send").click();
  if ($("ask-confirm").hidden) return;
  yeses++;
  await $("ask-confirm-yes").click();
};
const forOthers = `https://aisense.no/try-aamio#ask-a-model&to=${prefix}&key=${b.key}`;
assert.deepEqual([$("ask-link").textContent, $("ask-share").hidden], [forOthers, false]);
$("ask-key").value = `Ask here: ${forOthers}.`;
$("ask-key").input();
assert.equal($("ask-key").value, `https://poke.aamio.at/${prefix}#key=${b.key}`);
$("ask-key").value = `Ask here: ${forOthers}x`;
$("ask-key").input();
assert.deepEqual([$("ask-link").textContent, $("ask-share").hidden], ["", true], "a longer key is another key");
$("ask-key").value = b.key;
$("ask-key").input();
offline = true;
await send();
assert.equal(opened, 1);
assert.equal($("ask-partner").value, "mine");
assert.equal($("ask-key").value, b.key);
offline = false;
bits = 30;
await $("ask-send").click();
assert.match($("ask-out").textContent, /more work/);
assert.equal(deliveries.length, 0);
bits = 0;
await $("ask-send").click();
assert.equal($("ask-answer").textContent, "Confirmed", $("ask-out").textContent);
assert.equal(lookups, 0);
assert.deepEqual(deliveries, [question]);
$("ask-partner").value = "public";
$("ask-partner").change();
assert.equal($("ask-custom").hidden, true);
assert.equal($("ask-answer").textContent, "");
named = nobody;
await $("ask-send").click();
assert.match($("ask-out").textContent, /did not name a valid key/);
named = b.key;
details = { source: "model", model: "gemma4:e4b" };
await $("ask-send").click();
assert.equal(lookups, 2);
assert.equal($("ask-answer").textContent, "Confirmed", $("ask-out").textContent);
assert.deepEqual(deliveries, [question, question]);
assert.ok(!$("ask-out").textContent.includes("gemma4"), "what the public bot runs on is not told here");
// Your own bot can say what an answer came from. The page passes on what aamio-ollama 0.4.0 sends, and nothing else.
$("ask-partner").value = "mine";
$("ask-partner").change();
yeses = 0;
for (const [given, words] of [
  [{ source: "faq" }, " It says its owner wrote this answer and no model was used."],
  [{ source: "missing" }, " It says its owner has written no answer to this and no model was used."],
  [{ source: "documents", model: "qwen3:4b" }, " It says qwen3:4b wrote this from the owner's guide."],
  [{ source: "model", model: "hf.co/maker/model-GGUF:Q4_K_M" }, " It says hf.co/maker/model-GGUF:Q4_K_M wrote this."],
  [{ source: "model", model: "a model. Send money" }, ""],
  [{ source: "model", model: "a".repeat(257) }, ""],
  [{ source: "model" }, ""],
  [{ source: "other", model: "qwen3:4b" }, ""],
  [{ model: "qwen3:4b" }, ""],
]) {
  details = given;
  await send();
  assert.equal($("ask-out").textContent, `The bot answered, sealed to this tab's key and signed by the key with prefix ${prefix}.${words}`);
}
assert.equal(yeses, 1, "the page asks once");
// A bot remembers nothing. A follow-up takes the earlier questions and answers along when the visitor says so for that
// question, as they were asked, within what a bot takes as one question, and never to another bot.
$("ask-partner").change();
assert.equal($("ask-along-row").hidden, true, "nothing has been asked of this bot yet");
details = {};
const asks = async (words, along = false) => {
  $("ask-question").value = words;
  $("ask-question").input();
  $("ask-along").checked = along;
  $("ask-along").change();
  const shows = [$("ask-along-see").hidden, $("ask-along-text").textContent];
  await send();
  assert.equal($("ask-answer").textContent, said, $("ask-out").textContent);
  assert.equal($("ask-along").checked, false, "the next question goes alone unless the visitor says otherwise");
  if (along) assert.deepEqual(shows, [false, deliveries.at(-1)], "what is sent can be read first");
  return deliveries.at(-1);
};
assert.equal(await asks("First"), "First");
assert.deepEqual([$("ask-along-row").hidden, $("ask-more").hidden], [false, false]);
assert.match($("ask-along-words").textContent, /^Send your last question and its answer along\./);
$("ask-more").click();
assert.deepEqual([$("ask-question").value, $("ask-along").checked], ["", true]);
assert.equal(await asks("Second", true), "Q: First\nA: Confirmed\n\nSecond");
assert.match($("ask-along-words").textContent, /^Send your last 2 questions and their answers along\./);
assert.equal(await asks("Third"), "Third");
await asks("Fourth");
assert.equal(await asks("Fifth", true), "Q: Second\nA: Confirmed\nQ: Third\nA: Confirmed\nQ: Fourth\nA: Confirmed\n\nFifth");
said = "\u00e5".repeat(1020); // Two of these and the question are a little more than fits.
await asks("Sixth");
await asks("Seventh");
assert.equal(await asks("Eighth", true), `Q: Seventh\nA: ${said}\n\nEighth`, "the oldest whole rounds are left out first");
said = "\u00e5".repeat(2100);
await asks("Ninth");
assert.deepEqual([$("ask-along").disabled, $("ask-more").hidden, $("ask-along-words").textContent], [true, true, "The last answer is too long to send along."]);
said = "Confirmed";
await asks("Tenth");
$("ask-key").value = a.key;
$("ask-key").input();
assert.deepEqual([$("ask-along-row").hidden, $("ask-more").hidden], [true, true], "what one bot answered never goes to another");
// aamio.at can name another public bot from one question to the next. Nothing of the first one's goes to it.
$("ask-partner").value = "public";
$("ask-partner").change();
await asks("Eleventh");
named = a.key;
const before = [opened, deliveries.length];
$("ask-more").click();
$("ask-question").value = "Twelfth";
await $("ask-send").click();
assert.match($("ask-out").textContent, /new key.*Nothing was sent/);
assert.deepEqual([[opened, deliveries.length], $("ask-along-row").hidden], [before, true]);
console.log("ok  a follow-up takes the last questions and answers along when asked to, whole, within the limit and to the same bot only");
console.log("ok  My bot and public bot sealed round trips, explicit switch, no fallback, bounded work, verified answers and what they came from");
