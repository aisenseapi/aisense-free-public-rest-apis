// node tools/check-try-aamio-files.mjs
//
// The browser's aamio-files frames on try-aamio against the cases aamio-files 0.4.4 tests in its Node and Python
// editions (aamio-js/addons/files/test, MIT-0): which names a file may have, which offers and data packets are
// refused and why, the four-key control frames, and saving without replacing another file.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import * as files from "../web/assets/try-aamio-files.js";

let passed = 0;
const failed = [];
function check(label, run) {
  try {
    run();
    passed++;
  } catch (error) {
    failed.push(`${label}: ${error.message}`);
  }
}
async function checkAsync(label, run) {
  try {
    await run();
    passed++;
  } catch (error) {
    failed.push(`${label}: ${error.message}`);
  }
}

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const bytesOf = (text) => new TextEncoder().encode(text);
const refusedFor = (reason) => (error) => error instanceof files.Invalid && error.reason === reason;
const ID = "0123456789abcdef0123456789abcdef";
const KEY = "K".repeat(43);

// Names, from parity-python.test.mjs: taken by the editions, and refused by them.
for (const name of ["rapport.txt", "Øvelse 1.txt", "日本語.txt", "a".repeat(96), "x-y_z.tar.gz", "0"]) {
  check(`name taken: ${name.slice(0, 16)}`, () => assert.equal(files.nameOnDisk(name), name));
}
for (const name of ["CON.txt", "con .txt", "Nul .tar.gz", "lpt9", "COM¹.txt", "CONIN$.log", ".skjult", "x.", "x ",
  "a+b.txt", "a\u{1f600}.txt", "a".repeat(97), "ø".repeat(91), "", "a/b", "a\\b", "-a"]) {
  check(`name refused: ${JSON.stringify(name.slice(0, 16))}`, () => assert.throws(() => files.nameOnDisk(name), refusedFor("invalid_name")));
}
check("a name that is no string is refused", () => assert.throws(() => files.nameOnDisk(5), refusedFor("invalid_name")));

// Offers.
const content = bytesOf("hei\n".repeat(100));
const good = files.offer("rapport.txt", content, digest, ID);
check("an offer says the name, the size and the SHA-256", () => assert.deepEqual(good,
  { v: 1, kind: "offer", id: ID, name: "rapport.txt", size: 400, sha256: digest(content) }));
check("an empty file and one of 16384 bytes may be offered", () => {
  assert.equal(files.offer("tom.txt", new Uint8Array(0), digest, ID).size, 0);
  assert.equal(files.offer("full.bin", new Uint8Array(16384), digest, ID).size, 16384);
});
check("16385 bytes are not offered", () => assert.throws(() => files.offer("over.bin", new Uint8Array(16385), digest, ID), refusedFor("file_limit")));
check("a bad name is refused before the size is looked at", () => assert.throws(() => files.offer("CON", new Uint8Array(16385), digest, ID), refusedFor("invalid_name")));
check("a good offer passes inspect", () => assert.equal(files.inspect(good), good));
const badOffers = {
  "size -1": { ...good, size: -1 },
  "size 16385": { ...good, size: 16385 },
  "size as text": { ...good, size: "400" },
  "size 1.5": { ...good, size: 1.5 },
  "extra key": { ...good, more: 1 },
  "no sha256": (({ sha256, ...rest }) => rest)(good),
  "id upper": { ...good, id: ID.toUpperCase() },
  "id short": { ...good, id: "ab" },
  "sha short": { ...good, sha256: "ab" },
  "kind data": { ...good, kind: "data" },
  "v 2": { ...good, v: 2 },
};
for (const [label, frame] of Object.entries(badOffers)) {
  check(`offer refused: ${label}`, () => assert.throws(() => files.inspect(frame), refusedFor("invalid_offer")));
}
check("an offer with a bad name is refused for the name", () => assert.throws(() => files.inspect({ ...good, name: "x." }), refusedFor("invalid_name")));

// Data packets.
const packet = files.pack(good, content, digest);
check("the packet is the four control keys and base64", () => assert.deepEqual(packet,
  { v: 1, kind: "data", id: ID, sha256: good.sha256, base64: Buffer.from(content).toString("base64") }));
check("its bytes come back unchanged", () => assert.deepEqual(files.unpack(good, packet, digest), content));
check("changed bytes are not packed", () => assert.throws(() => files.pack(good, bytesOf("annet"), digest), refusedFor("content_changed")));
check("a packet of another transfer", () => assert.throws(() => files.unpack(good, { ...packet, id: "cd".repeat(16) }, digest), refusedFor("wrong_transfer")));
check("a packet with more in it", () => assert.throws(() => files.unpack(good, { ...packet, more: 1 }, digest), refusedFor("wrong_transfer")));
check("a packet cut short", () => assert.throws(() => files.unpack(good, { ...packet, base64: packet.base64.slice(4) }, digest), refusedFor("bad_length")));
check("a packet with characters base64 does not have", () => assert.throws(() => files.unpack(good, { ...packet, base64: "!" + packet.base64.slice(1) }, digest), refusedFor("bad_encoding")));
check("a packet whose bytes are not the offer's", () => {
  const other = Buffer.from(content);
  other[0] ^= 1;
  assert.throws(() => files.unpack(good, { ...packet, base64: other.toString("base64") }, digest), refusedFor("content_changed"));
});
check("an empty file packs to empty base64", () => {
  const empty = files.offer("tom.txt", new Uint8Array(0), digest, ID);
  assert.deepEqual(files.unpack(empty, files.pack(empty, new Uint8Array(0), digest), digest), new Uint8Array(0));
});
check("base64 matches Node's for every size up to the limit", () => {
  for (const size of [1, 2, 3, 4, 8191, 8192, 8193, 16384]) {
    const data = randomBytes(size);
    assert.equal(files.base64Of(new Uint8Array(data)), data.toString("base64"));
  }
});

// Frames as the aamio client reads them.
const accept = files.control("accept", good);
const message = (frame, more = {}) => ({ verified: true, encrypted: true, from: KEY, json: files.bodyOf(frame, "abcdefghijklmnopqrst"), ...more });
check("a control frame has exactly four keys", () => assert.deepEqual(Object.keys(accept), ["v", "kind", "id", "sha256"]));
check("the body is the editions' body over an inbox", () => assert.deepEqual(files.bodyOf(accept, "abcdefghijklmnopqrst"),
  { text: "aamio-files accept", data: { files: accept }, reply_to: "abcdefghijklmnopqrst" }));
check("a sealed, verified frame from the partner is taken", () => assert.deepEqual(files.frameOf(message(accept), KEY, ["accept"], good), accept));
check("not a readable one", () => assert.equal(files.frameOf(message(accept, { encrypted: false }), KEY, ["accept"], good), null));
check("not an unverified one", () => assert.equal(files.frameOf(message(accept, { verified: false }), KEY, ["accept"], good), null));
check("not one that did not open", () => assert.equal(files.frameOf(message(accept, { error: "envelope does not open" }), KEY, ["accept"], good), null));
check("not one from another key", () => assert.equal(files.frameOf(message(accept), "L".repeat(43), ["accept"], good), null));
check("not a small frame with more in it", () => assert.equal(files.frameOf(message({ ...accept, more: 1 }), KEY, ["accept"], good), null));
check("not one of another transfer", () => assert.equal(files.frameOf(message(accept), KEY, ["accept"], { id: "c".repeat(32), sha256: good.sha256 }), null));
check("not one of a kind not waited for", () => assert.equal(files.frameOf(message(accept), KEY, ["saved", "failed"], good), null));
check("an offer is taken without an agreement", () => assert.deepEqual(files.frameOf(message(good), KEY, ["offer"]), good));
check("the reply address is read and checked", () => {
  assert.equal(files.replyAddress(message(accept)), "abcdefghijklmnopqrst");
  assert.equal(files.replyAddress({ json: { reply_to: "ABC" } }), null);
  assert.equal(files.replyAddress({ json: {} }), null);
});

// Saving, with a folder like the one a browser hands over.
function folder(start = {}) {
  const entries = new Map(Object.entries(start).map(([name, text]) => [name, bytesOf(text)]));
  const notFound = () => Object.assign(new Error("not found"), { name: "NotFoundError" });
  return {
    entries,
    async getFileHandle(name, { create = false } = {}) {
      if (!entries.has(name)) {
        if (!create) throw notFound();
        entries.set(name, new Uint8Array(0));
      }
      return {
        async getFile() {
          const data = entries.get(name);
          return { size: data.length, arrayBuffer: async () => data.slice().buffer };
        },
        async createWritable() {
          let staged = null;
          return {
            async write(data) { staged = new Uint8Array(data); },
            async close() { entries.set(name, staged); },
            async abort() {},
          };
        },
      };
    },
  };
}
await checkAsync("a taken file is written under its name", async () => {
  const dir = folder();
  assert.deepEqual(await files.store(dir, good, content), { again: false });
  assert.deepEqual(dir.entries.get("rapport.txt"), content);
});
await checkAsync("the same file already there is taken as saved", async () => {
  const dir = folder();
  await files.store(dir, good, content);
  assert.deepEqual(await files.store(dir, good, content), { again: true });
});
await checkAsync("another file of that name keeps it, and nothing is overwritten", async () => {
  const dir = folder({ "rapport.txt": "noe annet" });
  await assert.rejects(files.store(dir, good, content), refusedFor("name_in_use"));
  assert.equal(new TextDecoder().decode(dir.entries.get("rapport.txt")), "noe annet");
});

console.log(failed.length ? failed.map((line) => "FAIL " + line).join("\n") : "");
console.log(`check-try-aamio-files: ${passed} passed / ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
