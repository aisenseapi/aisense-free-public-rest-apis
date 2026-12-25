// Run node tools/check-try-aamio-desk.mjs offline. Use the same modules as the page.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { encode } from "../web/assets/aamio/qrcode-qrcast-0.5.0/symbol.js";
import { firstAnswer, pokeFields } from "../web/assets/try-aamio-earshot.js";

const jsQR = createRequire(import.meta.url)("../web/assets/aamio/qrcode-jsqr-1.4.0/jsQR.js");
const web = new URL("../web/", import.meta.url);
const read = (name) => readFileSync(new URL(name, web), "utf8");
const imports = JSON.parse(read("try-aamio.html").match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;
const local = (id) => new URL(imports[id].slice(1), web).href;
const inline = (source) => "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const module = inline(read(imports.aamio.slice(1)).replace('"tweetnacl"', JSON.stringify(local("tweetnacl"))));
const { Keys, Aamio, hashPrefix, scopeAddress } = await import(module);
const { deskCard, verifyDeskCard, isKnock, readReply } = await import(inline(read("assets/try-aamio-desk.js")
  .replace('"aamio"', JSON.stringify(module))
  .replaceAll('"./', '"' + new URL("assets/", web).href)));

const keys = new Keys(new Uint8Array(32).fill(23));
const visitor = new Keys(new Uint8Array(32).fill(54));
const scopeKey = "r".repeat(32);
const address = scopeAddress(scopeKey);
const now = 1797800000;
const expires = now + 600;
const prefix = hashPrefix(keys.public);
const state = { address, expires, prefix, own: keys.public };
const pair = deskCard(keys, address, expires);
const readCard = (card = pair.card, proof = pair.proof, at = now, me = visitor.public) => verifyDeskCard(card, proof, at, me);
const post = { ...pokeFields(readCard(), prefix), id: "c".repeat(20), w: "d".repeat(20), key: visitor.public, expire_at: expires };

test("QR matrix matches the qrcast reference in aamio-js, Python and PHP", () => {
  const code = encode("aamio:scope/k7rq2m4xw5tbz3yd6ena?n=stue-tv&t=1794150000");
  const bits = code.modules.flat().map(Number).join("");
  assert.equal(createHash("sha256").update([code.version, code.mask, bits].join(":")).digest("hex"),
    "27deb2321902abd642a7730bad86121fc1f1106985e126c834b9a74d580e35d6");
});

test("local decoder reads both QR images including quiet zone", () => {
  for (const text of [pair.card, pair.proof]) {
    const rows = encode(text).rows();
    const scale = 6;
    const size = rows.length * scale;
    const rgba = new Uint8ClampedArray(size * size * 4).fill(255);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const offset = (y * size + x) * 4;
      if (rows[Math.floor(y / scale)][Math.floor(x / scale)]) rgba.fill(0, offset, offset + 3);
    }
    assert.equal(jsQR(rgba, size, size, { inversionAttempts: "dontInvert" })?.data, text);
  }
});

test("the card names only write address, public key, name and deadline", () => {
  assert.equal(pair.card, "aamio:scope/" + address + "?n=live-desk&t=" + expires + "&k=" + keys.public);
  assert.ok(!pair.card.includes(scopeKey));
  assert.equal(pair.proof.length, 105);
  assert.equal(readCard().verified, true);
  assert.equal(readCard().key, keys.public);
  assert.throws(() => deskCard(keys, scopeKey, expires));
});

test("a wrong pair, changed card, missing proof, same tab or expired card cannot open contact", () => {
  assert.throws(() => readCard(pair.card.replace("live-desk", "changed")));
  assert.throws(() => readCard(pair.card, deskCard(visitor, address, expires).proof));
  assert.throws(() => readCard(pair.card, ""));
  assert.throws(() => readCard(pair.card, pair.proof, now, keys.public));
  assert.throws(() => readCard(pair.card, pair.proof, expires));
  assert.equal(readCard(pair.card, pair.proof, expires - 1).verified, true);
  const forever = deskCard(keys, address, null);
  assert.throws(() => readCard(forever.card, forever.proof), /expiry time/);
});

test("desk accepts only a live visitor request for this scope and exact key tag", () => {
  assert.ok(isKnock(post, state, now));
  for (const change of [{ kind: "offer" }, { scope: "x".repeat(20) }, { scope: undefined }, { key: keys.public },
    { key: "*" }, { key: "AQ" + "A".repeat(41) }, { w: "bad" }, { id: "" }, { expire_at: now }, { text: null }, { tags: ["poke." + prefix + ".extra"] }]) {
    assert.equal(isKnock({ ...post, ...change }, state, now), false);
  }
  assert.equal(isKnock({ ...post, expire_at: expires + 60 }, state, expires), false);
});

test("each first answer is sealed to its requester and fits the shared contact receiver", async () => {
  const client = new Aamio({ keys, fetch: () => { throw new Error("network forbidden"); } });
  const inbox = { w: "e".repeat(20), allow: [post.key] };
  let sent = 0;
  client.send = async (w, body, options) => {
    assert.equal(w, post.w);
    assert.equal(options.encryptTo, post.key);
    assert.ok(firstAnswer(body, post.id, prefix));
    assert.equal(body.reply_to, inbox.w);
    assert.equal(body.text, "Desk reply");
    sent++;
    return { ok: true };
  };
  await client.board.answer(post, { text: "Desk reply", from: prefix }, { inbox });
  assert.equal(sent, 1);
});

test("desk ignores forged, unsigned, unsealed, wrong-key and broken follow-ups", () => {
  const msg = { verified: true, checked: true, encrypted: true, from: visitor.public, json: { text: "Thank you" } };
  assert.equal(readReply(msg, post.key), "Thank you");
  for (const change of [{ verified: false }, { checked: false }, { encrypted: false }, { from: keys.public },
    { error: "could not decrypt" }, { json: {} }]) assert.equal(readReply({ ...msg, ...change }, post.key), null);
});
