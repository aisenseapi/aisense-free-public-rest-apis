// Run with node tools/check-try-aamio-earshot.mjs. The Earshot card of try-aamio against the shared
// card vectors of aamio-python (tools/aamio-card-vectors.json, copied unchanged), offline.
import assert from "node:assert/strict";
import fs from "node:fs";
import { CARD_MAX_BYTES, CARD_SLACK_SECONDS, makeCard, readCard, usableCard, decodedText, meterValue, toneState, randomScopeKey, wavFromChunks,
  checkCard, proofBand, pokeFields, firstAnswer, usableKey, readDevicePacket, PROOF_PREFIX, CONTACT_TITLE, CONTACT_TEXT } from "../web/assets/try-aamio-earshot.js";
// The tweetnacl the page loads, so the Ed25519 check here is the one in the browser.
import nacl from "../web/assets/aamio/tweetnacl-1.0.3/tweetnacl.js";

const vectors = JSON.parse(fs.readFileSync(new URL("./aamio-card-vectors.json", import.meta.url), "utf8"));
let passed = 0;
let failed = 0;
const check = (name, run) => {
  try { run(); passed++; } catch (error) { failed++; console.log("FAIL " + name + ": " + error.message); }
};

check("the card limit is the vectors' limit", () => assert.equal(CARD_MAX_BYTES, vectors.max_bytes));
for (const vector of vectors.make) {
  check("make: " + vector.about, () => {
    const made = makeCard({ address: vector.address, name: vector.name, expires: vector.expires, via: vector.via, key: vector.key });
    if (vector.card) assert.deepEqual(made, { card: vector.card, bytes: vector.bytes });
    else assert.deepEqual(made, { refused: vector.refused });
  });
}
for (const vector of vectors.read) {
  check("read: " + vector.about, () => {
    const read = readCard(vector.text);
    if (vector.card) assert.deepEqual(read, { card: vector.card });
    else assert.deepEqual(read, { notUnderstood: vector.not_understood });
  });
}
check("an early end is written as nine digits, as the read vector of a clock near 1970 has it", () => {
  assert.deepEqual(makeCard({ address: "k7rq2m4xw5tbz3yd6ena", expires: 3600 }), { card: "aamio:scope/k7rq2m4xw5tbz3yd6ena?t=000003600", bytes: 44 });
  assert.deepEqual(makeCard({ address: "k7rq2m4xw5tbz3yd6ena", expires: 1e12 }), { refused: "invalid_expiry" });
});
const b64 = (text) => Uint8Array.from(Buffer.from(text, "base64url"));
const verify = (key, text, signature) => nacl.sign.detached.verify(new TextEncoder().encode(text), b64(signature), b64(key));
for (const vector of vectors.proof.cases) {
  check("proof: " + vector.id, () => assert.equal(checkCard(vector.card, vector.proof, vector.now, verify), vector.status));
}
check("a proof made with the vectors' seed is the vectors' proof", () => {
  const pair = nacl.sign.keyPair.fromSeed(Uint8Array.from(Buffer.from(vectors.proof.seed_hex, "hex")));
  assert.equal(Buffer.from(pair.publicKey).toString("base64url"), vectors.proof.public_key);
  for (const vector of vectors.proof.cases.filter((item) => item.reissue)) {
    const signed = nacl.sign.detached(new TextEncoder().encode("aamio:card-proof/1\u0000" + vector.card), pair.secretKey);
    assert.equal(vectors.proof.proof_prefix + Buffer.from(signed).toString("base64url"), vector.proof);
  }
});
check("a key nobody holds, another spelling of a key and what is no key at all are refused, and a key somebody holds is taken", () => {
  // Both signs of it: half of all keys have the last bit set.
  for (const sign of [0, 0x80]) assert.ok(usableKey(Buffer.from(b64(vectors.proof.public_key).map((byte, i) => i === 31 ? byte & 0x7f | sign : byte)).toString("base64url")));
  // The points of small order in both signs, and a number that is not below the prime.
  const points = ["00".repeat(32), "01" + "00".repeat(31), "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
    "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a", "ec" + "ff".repeat(30) + "7f", "ed" + "ff".repeat(30) + "7f", "ee" + "ff".repeat(30) + "7f"];
  for (const point of [...points, "f5" + "ff".repeat(30) + "7f"]) {
    for (const sign of [0, 0x80]) {
      const bytes = Buffer.from(point, "hex");
      bytes[31] |= sign;
      assert.equal(usableKey(bytes.toString("base64url")), false, bytes.toString("hex"));
    }
  }
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const twin = vectors.proof.public_key.slice(0, -1) + alphabet[alphabet.indexOf(vectors.proof.public_key.at(-1)) + 1];
  assert.deepEqual(b64(twin), b64(vectors.proof.public_key));
  for (const bad of [twin, vectors.proof.public_key + "A", "", null, undefined, 7, {}]) assert.equal(usableKey(bad), false);
});
check("a card and a device contact signed for a key nobody holds are refused, whatever the Ed25519 check says", () => {
  // Made without a private key: for the neutral key, the base point and the number one fit every text.
  const key = "AQ" + "A".repeat(41);
  const signature = Buffer.from("58" + "66".repeat(31) + "01" + "00".repeat(31), "hex");
  assert.equal(verify(key, "Any words at all", signature.toString("base64url")), true);
  const address = "k7rq2m4xw5tbz3yd6ena";
  const now = 1797800000;
  const { card } = makeCard({ address, key, expires: now + 600 });
  assert.equal(checkCard(card, PROOF_PREFIX + signature.toString("base64url"), now, verify), "invalid_proof");
  const packet = new Uint8Array(124);
  packet.set(Buffer.from("CZ01"));
  new DataView(packet.buffer).setUint32(4, now + 600);
  packet.set(Buffer.from(address), 8);
  packet.set(Buffer.from(key, "base64url"), 28);
  packet.set(signature, 60);
  assert.throws(() => readDevicePacket(packet, verify, vectors.proof.public_key, now), /signature or address is invalid/);
});
check("a proof plays in the band above, and a card in ultrasound is never signed", () => {
  assert.deepEqual([proofBand("audible"), proofBand("high"), proofBand("ultrasound"), proofBand("x")], ["high", "ultrasound", null, null]);
});
check("a medium may start with a digit and hold an underscore, as the reference reads it, and a key shaped as a scope key is refused", () => {
  assert.deepEqual(readCard("aamio:scope/k7rq2m4xw5tbz3yd6ena?v=5g_x:a.b&k=ebVWLo_mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ").card.via, ["5g_x:a.b"]);
  assert.deepEqual(readCard("aamio:scope/k7rq2m4xw5tbz3yd6ena?k=" + "a".repeat(43)), { notUnderstood: "invalid_key" });
});
check("the poke and the first answer have the core's shape", () => {
  const card = { address: "k7rq2m4xw5tbz3yd6ena", key: vectors.proof.public_key };
  assert.deepEqual(pokeFields(card, "abcd1234"), { kind: "need", title: CONTACT_TITLE, text: CONTACT_TEXT, tags: ["poke.abcd1234"], scope: card.address });
  assert.equal(pokeFields(card, "abcd1234", "  Hello  ").text, "Hello");
  assert.equal(firstAnswer({ post: "p1", reply_to: "bcdefghijklmnopqrstu", from: "abcd1234", text: "Hi" }, "p1", "abcd1234"), true);
  assert.equal(firstAnswer({ post: "p2", reply_to: "bcdefghijklmnopqrstu", from: "abcd1234" }, "p1", "abcd1234"), false);
  assert.equal(firstAnswer({ post: "p1", reply_to: "bad", from: "abcd1234" }, "p1", "abcd1234"), false);
  assert.equal(firstAnswer({ post: "p1", reply_to: "bcdefghijklmnopqrstu", from: "ffff0000" }, "p1", "abcd1234"), false);
});
check("every card made is read back the same", () => {
  for (const vector of vectors.make.filter((item) => item.card)) {
    const { card } = readCard(vector.card);
    assert.equal(card.address, vector.address);
    assert.equal(card.name, vector.name);
    assert.equal(card.expires_at, vector.expires);
    assert.equal(card.key, vector.key ?? undefined);
  }
});
check("a heard card needs an end and is used until two minutes past it", () => {
  const card = (expires_at) => ({ kind: "scope", address: "k7rq2m4xw5tbz3yd6ena", name: null, expires_at });
  assert.equal(CARD_SLACK_SECONDS, 120);
  assert.deepEqual(usableCard(card(null), 1000), { refused: "no_end" });
  assert.deepEqual(usableCard(card(1000), 1000), { ok: true });
  assert.deepEqual(usableCard(card(1000), 1119), { ok: true });
  assert.deepEqual(usableCard(card(1000), 1120), { refused: "past_its_end" });
  assert.deepEqual(usableCard(readCard("aamio:scope/k7rq2m4xw5tbz3yd6ena?t=1794153600").card, 1794153600 + 121), { refused: "past_its_end" });
});
check("the decoder's answer for FSK is read by its protocol, as aisenseapi.com answered on 18 December 2026", () => {
  const card = "aamio:scope/k7rq2m4xw5tbz3yd6ena?n=try-aamio&t=1797582104";
  const answer = { data_base64: btoa(card), byte_length: card.length, text: card, protocol: "aisense-audio-v2", corrected_bits: 0, mode: "audible", sample_rate: 48000, duration_seconds: 9.7 };
  assert.equal(decodedText(answer), card);
  assert.throws(() => decodedText({ ...answer, protocol: undefined }));
  assert.throws(() => decodedText({ ...answer, byte_length: card.length + 1 }));
  assert.throws(() => decodedText({ ...answer, data_base64: btoa("\xff\xfe"), byte_length: 2, text: null }), /but as data and not as text, so it is not an Earshot card/);
});
check("the level meter reads -60 to 0 dBFS, as on the audio pages", () => {
  assert.deepEqual([meterValue(0), meterValue(-1), meterValue(NaN), meterValue(0.001), meterValue(0.0316), meterValue(1), meterValue(2)].map((v) => Math.round(v * 100) / 100),
    [0, 0, 0, 0, 0.5, 1, 1]);
});
check("tones are none, heard or ended, and a click is not a card", () => {
  const rate = 48000;
  assert.equal(toneState(0, 0, rate, rate), "none");
  assert.equal(toneState(rate * 0.05, rate, rate * 1.01, rate), "none");
  assert.equal(toneState(rate * 0.2, rate, rate * 1.2, rate), "hearing");
  assert.equal(toneState(rate * 2, rate, rate * 1.6, rate), "ended");
  // With 2.5 seconds of quiet allowed, the second between a signed card and its proof is a pause, not the end.
  assert.equal(toneState(rate * 2, rate, rate * 2, rate, 2.5), "pause");
  assert.equal(toneState(rate * 2, rate, rate * 3.6, rate, 2.5), "ended");
  assert.equal(toneState(rate * 2, rate, rate * 1.2, rate, 2.5), "hearing");
});
check("a scope key is 32 characters of a to z and 0 to 9", () => {
  const keys = new Set(Array.from({ length: 50 }, () => randomScopeKey()));
  assert.equal(keys.size, 50);
  for (const key of keys) assert.match(key, /^[a-z0-9]{32}$/);
});
check("bytes from 252 up are skipped, so no character is drawn more often", () => {
  const bytes = [255, 252, ...Array.from({ length: 32 }, (_, i) => i)];
  assert.equal(randomScopeKey((buffer) => { buffer.set(bytes.slice(0, buffer.length)); return buffer; }), "abcdefghijklmnopqrstuvwxyz012345");
});
check("the WAV is mono PCM16 with the samples after a 44 byte header", () => {
  const wav = new DataView(wavFromChunks([Int16Array.of(1, -2), Int16Array.of(3)], 48000));
  const text = (offset) => String.fromCharCode(...Array.from({ length: 4 }, (_, i) => wav.getUint8(offset + i)));
  assert.deepEqual([text(0), text(8), text(12), text(36)], ["RIFF", "WAVE", "fmt ", "data"]);
  assert.deepEqual([wav.getUint16(22, true), wav.getUint32(24, true), wav.getUint16(34, true), wav.getUint32(40, true)], [1, 48000, 16, 6]);
  assert.deepEqual([wav.getInt16(44, true), wav.getInt16(46, true), wav.getInt16(48, true)], [1, -2, 3]);
  assert.throws(() => wavFromChunks([], 22050));
});

console.log("check-try-aamio-earshot: " + passed + " passed / " + failed + " failed");
process.exitCode = failed ? 1 : 0;
