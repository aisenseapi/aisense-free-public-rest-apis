// Run node tools/check-try-aamio-desk.mjs offline. Use the same modules as the page.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire, register } from "node:module";
import { test } from "node:test";
import { encode } from "../web/assets/aamio/qrcode-qrcast-0.5.0/symbol.js";
import { firstAnswer, pokeFields, PROOF_PREFIX } from "../web/assets/try-aamio-earshot.js";

const jsQR = createRequire(import.meta.url)("../web/assets/aamio/qrcode-jsqr-1.4.0/jsQR.js");
const web = new URL("../web/", import.meta.url);
const read = (name) => readFileSync(new URL(name, web), "utf8");
const imports = JSON.parse(read("try-aamio.html").match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;
const nodeImports = Object.fromEntries(["aamio", "tweetnacl"].map((id) => [id, new URL(imports[id].slice(1), web).href]));
register("data:text/javascript," + encodeURIComponent(`
  const imports = ${JSON.stringify(nodeImports)};
  export function resolve(specifier, context, next) {
    return Object.hasOwn(imports, specifier) ? { shortCircuit: true, url: imports[specifier] } : next(specifier, context);
  }
`));
const { Keys, Aamio, hashPrefix, scopeAddress } = await import("aamio");
const { deskCard, verifyDeskCard, isKnock, readReply } = await import("../web/assets/try-aamio-desk.js?v=20261229a");
const { deskLink, readDeskLink } = await import("../web/assets/try-aamio-desk-link.js");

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

function scan(rows, scale = 6) {
  const size = rows.length * scale;
  const rgba = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const offset = (y * size + x) * 4;
    if (rows[Math.floor(y / scale)][Math.floor(x / scale)]) rgba.fill(0, offset, offset + 3);
  }
  return jsQR(rgba, size, size, { inversionAttempts: "dontInvert" })?.data;
}

test("local decoder reads both QR images including quiet zone", () => {
  for (const text of [pair.card, pair.proof]) assert.equal(scan(encode(text).rows()), text);
});

test("20 single QR codes decode to the exact signed desk, reject expiry and reject altered deadlines", () => {
  for (let i = 0; i < 20; i++) {
    const host = new Keys(new Uint8Array(32).fill(i + 1));
    const scope = scopeAddress(String.fromCharCode(97 + i).repeat(32));
    const signed = deskCard(host, scope, expires);
    const link = deskLink(signed);
    assert.equal(link, "https://aisense.no/try-aamio#desk1=" +
      [scope, expires, host.public, signed.proof.slice(PROOF_PREFIX.length)].join("."));
    assert.equal(Buffer.byteLength(link), 197);
    const symbol = encode(link);
    assert.equal(symbol.version, 10);
    const rows = symbol.rows();
    assert.equal(rows.length, 65);
    const decoded = scan(rows, 4);
    assert.equal(decoded, link);
    const fragment = new URL(decoded).hash;
    assert.deepEqual(readDeskLink(fragment, now, visitor.public), readCard(signed.card, signed.proof));
    assert.throws(() => readDeskLink(fragment, expires, visitor.public), { code: "expired" });
    assert.throws(() => readDeskLink(fragment.replace(String(expires), String(expires - 1)), now, visitor.public));
  }
});

const fragment = new URL(deskLink(pair)).hash;
const open = (value, at = now) => readDeskLink(value, at, visitor.public);

test("desk link lasts ten minutes, allows for a clock two minutes behind, rejects the same tab and requires the fixed card", () => {
  for (const clock of [expires - 1, now - 120]) assert.deepEqual(open(fragment, clock), readCard());
  for (const clock of [null, NaN, -1, now + 0.5]) assert.throws(() => open(fragment, clock));
  assert.throws(() => open(fragment, now - 121), { code: "clock" });
  assert.throws(() => open(new URL(deskLink(deskCard(keys, address, expires + 121))).hash), { code: "clock" });
  assert.throws(() => deskLink(deskCard(keys, address, null)));
  const card = pair.card.replace("live-desk", "another-desk");
  const proof = PROOF_PREFIX + keys.sign("aamio:card-proof/1\u0000" + card);
  assert.throws(() => deskLink({ card, proof }));
  assert.throws(() => readDeskLink(fragment, now, keys.public), { code: "own" });
});

test("only one canonical fragment, with a matching proof, can open a desk", () => {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  // Flip only unused padding bits so even a decoder that yields the same bytes must reject this spelling.
  const alias = (text) => text.slice(0, -1) + alphabet[alphabet.indexOf(text.at(-1)) + 1];
  const signature = pair.proof.slice(PROOF_PREFIX.length);
  const changed = (text) => (text[0] === "a" ? "b" : "a") + text.slice(1);
  for (const value of [
    "", null, [fragment], deskLink(pair), pair.card, pair.proof, fragment.replace("#desk1=", "#cz01="),
    fragment.slice(1), fragment.slice(0, -1), fragment + "=", fragment + "\n", fragment + "&other=1",
    fragment.replace(".", "%2E"), fragment.replace(".", "/"), fragment.replace(address, scopeKey),
    fragment.replace(address, address.toUpperCase()), fragment.replace(address, changed(address)),
    fragment.replace(String(expires), "0" + expires), fragment.replace(keys.public, visitor.public),
    fragment.replace(keys.public, alias(keys.public)), fragment.replace(signature, changed(signature)), alias(fragment),
  ]) assert.throws(() => open(value), (error) => error instanceof Error && !["expired", "own"].includes(error.code));
  // The original card permits 9 to 11 digits. The link permits only an unpadded 10.
  for (const time of ["999999999", "0999999999", "10000000000"]) {
    const signed = deskCard(keys, address, Number(time));
    assert.throws(() => deskLink(signed));
    const value = "#desk1=" + [address, time, keys.public, signed.proof.slice(PROOF_PREFIX.length)].join(".");
    assert.throws(() => open(value, Number(time) - 1));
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
