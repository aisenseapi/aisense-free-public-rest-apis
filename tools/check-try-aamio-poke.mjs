// node tools/check-try-aamio-poke.mjs
// Two tabs using the site's unmodified Aamio client. Only fetch and the display are stand-ins.
import assert from "node:assert/strict";
import { randomFillSync } from "node:crypto";
import { register } from "node:module";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const assets = new URL("../web/assets/", import.meta.url);
const imports = {
  aamio: new URL("aamio/aamio-0.8.15/aamio.js", assets).href,
  tweetnacl: new URL("aamio/tweetnacl-1.0.3/tweetnacl.js", assets).href,
};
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
    hidden: true, value: "", checked: false, textContent: "", children: [],
    addEventListener(event, listener) { this[event] = listener; },
    append(child) { this.children.push(child); this.value ||= child.value; },
    replaceChildren() { this.children = []; this.value = ""; }, focus() {},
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
  const { receive } = mountPoke({
    $, client, listening: () => !!thread, inbox, startInbox, setText, setWaiting: setText, bindCopy() {},
    exclusive: (run, fail) => async () => { try { await run(); } catch (error) { fail(error); } },
    describe: (error) => error.message, solver: () => null,
  });
  return { $, client, inbox, startInbox, receive, key: client.keys.public, click: (id) => $("poke-" + id).click() };
}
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
assert.ok(!isInvitation(post, a.key));
assert.equal(post.w, a.inbox().w);
assert.equal(post.text, "I would like to get in touch.");
assert.ok(post.ttl >= 60 && post.ttl <= 570);
assert.deepEqual(post.tags, ["poke." + prefix]);
for (const bad of [{ kind: "offer" }, { tags: [post.tags[0] + ".extra"] }, { key: "invalid" }, { key: b.key },
  { id: "wrong" }, { w: null }, { expire_at: now }, { scope: "c".repeat(20) }]) {
  assert.ok(!isInvitation({ ...post, ...bad }, b.key));
}
console.log("ok  explicit posting, signed invitation, matching tag, public scope and inbox lifetime");

await b.click("check");
assert.equal(b.inbox(), undefined);
assert.equal(b.$("poke-list").children.length, 1);
assert.equal(b.$("poke-inspect").textContent, "");
await b.click("show");
assert.ok(b.$("poke-inspect").textContent.includes(a.key));
b.$("poke-text").value = "Private answer";
await b.click("answer");
assert.equal(sent.length, 0);
assert.equal(b.inbox(), undefined);
board.set(post.id, { ...post, w: "x".repeat(20) });
b.$("poke-confirm").checked = true;
await b.click("answer");
assert.equal(sent.length, 0);
assert.equal(b.inbox(), undefined);
assert.equal(b.$("poke-confirm").checked, false);
board.set(post.id, post);
b.$("poke-confirm").checked = true;
await b.click("answer");
assert.equal(sent.length, 1, b.$("poke-result").textContent);
assert.ok(!sent[0].body.includes("Private answer"));
const answer = a.client.decode(sent[0], a.inbox().w);
assert.equal(answer.json.post, post.id);
assert.equal(answer.json.reply_to, b.inbox().w);
assert.equal(answer.json.text, "Private answer");
console.log("ok  inspecting opens no inbox and changed invitations cannot redirect a sealed reply");

for (const bad of [{ checked: false }, { verified: false }, { encrypted: false }, { error: "bad" }, { from: a.key },
  { conflicting: { w: "x".repeat(20) } }, { json: { ...answer.json, post: "o".repeat(20) } },
  { json: { ...answer.json, from: "wrong" } }, { json: { ...answer.json, reply_to: "garbage" } }]) {
  assert.equal(a.receive({ ...answer, ...bad }, a.inbox()), false);
}
assert.equal(a.receive(answer, b.inbox()), false);
assert.equal(a.$("poke-received").hidden, true);
assert.equal(a.receive(answer, a.inbox()), true);
assert.equal(a.$("poke-received").hidden, false);
assert.equal(a.$("poke-compose").hidden, true);
await a.click("received");
a.$("poke-text").value = "Sealed follow-up";
a.$("poke-confirm").checked = true;
a.receive({ ...answer, json: { ...answer.json, reply_to: "z".repeat(20) } }, a.inbox());
await a.click("answer");
assert.equal(sent.length, 2, a.$("poke-result").textContent);
assert.equal(sent[1].w, b.inbox().w);
const reply = b.client.decode(sent[1], b.inbox().w);
assert.ok(reply.verified && reply.checked && reply.encrypted);
assert.equal(reply.json.text, "Sealed follow-up");
assert.equal(reply.json.reply_to, a.inbox().w);
assert.equal(b.receive(reply, b.inbox()), true);
assert.equal(b.$("poke-received").hidden, false);
assert.equal(b.receive({ ...reply, from: b.key }, b.inbox()), false);
assert.equal(b.receive({ ...reply, json: { ...reply.json, post: "q".repeat(20) } }, b.inbox()), false);
await a.click("withdraw");
assert.equal(board.size, 0);
assert.equal(sent.length, 2);
console.log("ok  only the intended key, inbox and post unlock an answer, drafts stay pinned and withdrawal is signed");

// Exercise the page's actual Ask handler. Its full module also wires the audio, files and QR UI.
// Keep the lookup and inbox off the network and let the client sign, seal and check the bytes.
const { threadSigningInput, AamioError, b64url, unb64url, isKey } = await import("aamio");
const aamioFiles = await import(new URL("try-aamio-files.js", assets));
const source = readFileSync(new URL("try-aamio.js", assets), "utf8");
const start = source.indexOf("const ASK_SECONDS =");
const end = source.indexOf("\n", source.indexOf('$("ask-stop").addEventListener', start));
assert.ok(start > 0 && end > start);
const question = "A private test question";
let lookups = 0;
let opened = 0;
let offline = false;
let bits = 0;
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
    const answer = { text: "Confirmed", data: { ollama: { v: 1, kind: "answer", id: this.requestMessage.json.data.ollama.id } },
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
  $, Aamio: Peer, Keys, AamioError, AbortController, crypto, aamioFiles, b64url, unb64url, isKey,
  hashPrefix, sha256hex, threadSigningInput, parsePartner, wasmSolver: null, setWorkSolver() {},
  setText: status, setWaiting: status, describe: (error) => error.message, dismiss() {}, notify() {},
  PAGE_WORK_SECONDS: 60, expectedSeconds: () => 300, setInterval() {}, clearInterval() {},
  async fetch(url) {
    lookups++;
    assert.equal(url, "https://aamio.at/ask");
    return Response.json({ key: b.key, prefix, link });
  },
});
$("ask-key").value = link;
$("ask-key").input();
await $("ask-send").click();
assert.equal(opened, 0);
$("ask-confirm").checked = true;
$("ask-key").value = b.key;
$("ask-key").input();
assert.equal($("ask-confirm").checked, false);
$("ask-confirm").checked = true;
offline = true;
await $("ask-send").click();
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
await $("ask-send").click();
assert.equal(lookups, 1);
assert.equal($("ask-answer").textContent, "Confirmed", $("ask-out").textContent);
assert.deepEqual(deliveries, [question, question]);
console.log("ok  My bot and public bot sealed round trips, explicit switch, no fallback, bounded work and verified answers");
