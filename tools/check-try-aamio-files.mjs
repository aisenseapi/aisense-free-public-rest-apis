// node tools/check-try-aamio-files.mjs
//
// The aamio-files frames on try-aamio. Formats 1 and 3 from upstream aamio-files 0.5.2 in
// web/assets/aamio/aamio-files-0.5.2. First, that the copies are the files SOURCES.txt names, byte for byte, and the
// vectors aamio-files ships, run against the page's copy. Then the cases aamio-files tests in its Node and Python
// editions (aamio-js/addons/files/test, MIT-0): which names a file may have, which offers and data packets are refused
// and why, the four-key control frames. Last, the page's part: the entry the core's entryOf makes from this page's
// aamio client's message, numbers read as Python reads them, the reply address, and saving without replacing a file.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomFillSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { isDeepStrictEqual } from "node:util";

// Mirror the site's import map for the unmodified browser module. No npm dependency or real network.
const naclURL = new URL("../web/assets/aamio/tweetnacl-1.0.3/tweetnacl.js", import.meta.url);
register("data:text/javascript," + encodeURIComponent(`
  export function resolve(specifier, context, next) {
    return specifier === "tweetnacl" ? { shortCircuit: true, url: ${JSON.stringify(naclURL.href)} } : next(specifier, context);
  }
`));
const { default: nacl } = await import(naclURL);
nacl.setPRNG((bytes, count) => randomFillSync(bytes, 0, count));
const files = await import("../web/assets/try-aamio-files.js");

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
const ADDR = "abcdefghijklmnopqrst";

// The copies are the published files.
const assets = new URL("../web/assets/aamio/", import.meta.url);
const sourceLines = readFileSync(new URL("SOURCES.txt", assets), "utf8").split("\n").map((line) => line.trim());
for (const name of ["core.js", "json.js", "accept-rules.js", "storage.js", "storage-http.js", "LICENSE"]) {
  check(`aamio-files-0.5.2/${name} is the file SOURCES.txt names`, () => {
    const path = name === "LICENSE" ? name : "src/" + name;
    const at = sourceLines.findIndex((line) => line.startsWith(`aamio-files-0.5.2/${name} `) && line.endsWith(`package/${path}`));
    assert.ok(at >= 0, "not listed");
    const listed = sourceLines[at + 1];
    assert.ok(listed.startsWith("sha256 "), "no checksum under it");
    assert.equal(digest(readFileSync(new URL(`aamio-files-0.5.2/${name}`, assets))), listed.slice(7));
  });
}
check("the page module hands on the whole core", () => {
  for (const name of ["offer", "inspect", "control", "message", "frameOf", "frameOfEntry", "entryOf", "pack", "unpack", "parsePy", "nameOnDisk", "encodeBase64"]) {
    assert.equal(typeof files[name], "function", name);
  }
  assert.equal(files.LIMIT, 16384);
});

// The vectors aamio-files 0.5.2 ships (vectors/format1.json, written by the Python edition, copied unchanged into
// tools/aamio-files-format1.json), run against the page's copy of the core: every editions' answer, offline.
const vectorText = readFileSync(new URL("./aamio-files-format1.json", import.meta.url));
check("the vectors are the ones aamio-files 0.5.2 ships", () => assert.equal(digest(vectorText), "5db03956a68a5d6a7713afbdf922717ea8010d495537707a6478ec11178269f1"));
const vectors = JSON.parse(vectorText.toString("utf8"));
check("the vectors are for format 1 and its limit", () => {
  assert.equal(vectors.format, 1);
  assert.equal(vectors.limit, files.LIMIT);
});
// A vector writes content as base64, or as one byte value repeated count times.
const contentBytes = (content) => content.base64 !== undefined ? new Uint8Array(Buffer.from(content.base64, "base64")) : new Uint8Array(content.count).fill(content.repeat);
const outcome = async (run) => {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return error instanceof files.Invalid ? { ok: false, reason: error.reason, fix: error.message } : { ok: false, reason: "thrown " + error.name };
  }
};
const vectorFailures = [];
const expectOutcome = (label, got, want) => {
  if (want.ok !== got.ok || (!want.ok && (got.reason !== want.reason || (want.fix !== undefined && got.fix !== want.fix)))) {
    vectorFailures.push(`${label}: expected ${JSON.stringify({ ok: want.ok, reason: want.reason })}, got ${JSON.stringify({ ok: got.ok, reason: got.reason })}`);
    return false;
  }
  return true;
};
let vectorCount = 0;
for (const item of vectors.names) {
  vectorCount++;
  expectOutcome(`name ${JSON.stringify(item.name).slice(0, 30)}`, await outcome(() => files.nameOnDisk(item.name)), item);
}
for (const item of vectors.offers) {
  vectorCount++;
  expectOutcome(`offer ${item.label}`, await outcome(() => files.inspect(files.parsePy(item.frame_json))), item);
}
for (const item of vectors.offers_from_bytes) {
  vectorCount++;
  const got = await outcome(() => files.offer(item.name, contentBytes(item.content), { id: item.id }));
  if (item.reason !== undefined) expectOutcome(`offer of ${item.name}`, got, { ok: false, reason: item.reason });
  else if (!got.ok || !isDeepStrictEqual(got.value, item.frame)) vectorFailures.push(`offer of ${item.name}: ${JSON.stringify(got)}`);
}
for (const item of vectors.controls) {
  vectorCount++;
  const made = files.control(item.kind, { id: item.frame.id, sha256: item.frame.sha256 });
  if (!isDeepStrictEqual(made, item.frame) || files.message(made).text !== item.text) vectorFailures.push(`control ${item.kind}`);
}
for (const item of vectors.frames) {
  vectorCount++;
  const entry = files.parsePy(item.entry_json);
  const want = item.frame ?? null;
  const got = files.frameOfEntry(entry, item.key, item.kinds, item.agreement);
  if (!isDeepStrictEqual(got, want)) vectorFailures.push(`frame ${item.label}: the entry gave ${JSON.stringify(got)}`);
  if (item.body_only && !isDeepStrictEqual(files.frameOf(entry.body, item.kinds, item.agreement), want)) vectorFailures.push(`frame ${item.label}: the body alone gave another answer`);
}
for (const item of vectors.packets) {
  vectorCount++;
  const got = await outcome(() => files.unpack(item.agreement, files.parsePy(item.packet_json)));
  if (!expectOutcome(`packet ${item.label}`, got, item)) continue;
  if (item.ok && (!isDeepStrictEqual(got.value.bytes, contentBytes(item.content)) || !isDeepStrictEqual(got.value.receipt, item.receipt))) {
    vectorFailures.push(`packet ${item.label}: the bytes or the receipt differ`);
  }
}
for (const item of vectors.rules.texts) {
  vectorCount++;
  let rule;
  try {
    rule = files.parseRule(item.text);
  } catch (error) {
    if (item.error === undefined || error.message !== item.error) vectorFailures.push(`rule ${item.text}: refused with ${error.message}`);
    continue;
  }
  if (item.error !== undefined) {
    vectorFailures.push(`rule ${item.text}: taken, the editions refuse it`);
    continue;
  }
  if (!isDeepStrictEqual(rule, item.rule)) {
    vectorFailures.push(`rule ${item.text}: read as ${JSON.stringify(rule)}`);
    continue;
  }
  vectors.rules.offers.forEach((offer, index) => {
    const decision = files.decide([rule], offer);
    if (!isDeepStrictEqual(decision, item.decisions[index])) vectorFailures.push(`rule ${item.text} on ${offer.name}: ${JSON.stringify(decision)}`);
  });
}
check(`all ${vectorCount} vectors give the Python edition's answers`, () => assert.deepEqual(vectorFailures, []));

// Names, from parity-python.test.mjs: taken by the editions, and refused by them.
for (const name of ["rapport.txt", "Øvelse 1.txt", "日本語.txt", "a".repeat(96), "x-y_z.tar.gz", "0"]) {
  check(`name taken: ${name.slice(0, 16)}`, () => assert.equal(files.nameOnDisk(name), name));
}
const smiley = String.fromCodePoint(0x1f600);
for (const name of ["CON.txt", "con .txt", "Nul .tar.gz", "lpt9", "COM¹.txt", "CONIN$.log", ".skjult", "x.", "x ",
  "a+b.txt", `a${smiley}.txt`, "a".repeat(97), "ø".repeat(91), "", "a/b", "a" + String.fromCharCode(92) + "b", "-a"]) {
  check(`name refused: ${JSON.stringify(name.slice(0, 16))}`, () => assert.throws(() => files.nameOnDisk(name), refusedFor("invalid_name")));
}
check("a name that is no string is refused", () => assert.throws(() => files.nameOnDisk(5), refusedFor("invalid_name")));

// Offers.
const content = bytesOf("hei\n".repeat(100));
const good = await files.offer("rapport.txt", content, { id: ID });
check("an offer says the name, the size and the SHA-256", () => assert.deepEqual(good,
  { v: 1, kind: "offer", id: ID, name: "rapport.txt", size: 400, sha256: digest(content) }));
await checkAsync("an empty file and one of 16384 bytes may be offered", async () => {
  assert.equal((await files.offer("tom.txt", new Uint8Array(0), { id: ID })).size, 0);
  assert.equal((await files.offer("full.bin", new Uint8Array(16384), { id: ID })).size, 16384);
});
await checkAsync("an offer without an id gets a fresh one", async () => {
  const made = await files.offer("rapport.txt", content);
  assert.match(made.id, /^[0-9a-f]{32}$/);
  assert.notEqual(made.id, (await files.offer("rapport.txt", content)).id);
});
await checkAsync("16385 bytes are not offered", () => assert.rejects(files.offer("over.bin", new Uint8Array(16385), { id: ID }), refusedFor("file_limit")));
await checkAsync("a bad name is refused before the size is looked at", () => assert.rejects(files.offer("CON", new Uint8Array(16385), { id: ID }), refusedFor("invalid_name")));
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
const packet = await files.pack(content, good);
check("the packet is the four control keys and base64", () => assert.deepEqual(packet,
  { v: 1, kind: "data", id: ID, sha256: good.sha256, base64: Buffer.from(content).toString("base64") }));
await checkAsync("its bytes come back unchanged, with the saved receipt", async () => {
  const opened = await files.unpack(good, packet);
  assert.deepEqual(opened.bytes, content);
  assert.deepEqual(opened.receipt, files.control("saved", good));
});
await checkAsync("changed bytes are not packed", () => assert.rejects(files.pack(bytesOf("annet"), good), refusedFor("content_changed")));
await checkAsync("a packet of another transfer", () => assert.rejects(files.unpack(good, { ...packet, id: "cd".repeat(16) }), refusedFor("wrong_transfer")));
await checkAsync("a packet with more in it", () => assert.rejects(files.unpack(good, { ...packet, more: 1 }), refusedFor("wrong_transfer")));
await checkAsync("a packet cut short", () => assert.rejects(files.unpack(good, { ...packet, base64: packet.base64.slice(4) }), refusedFor("bad_length")));
await checkAsync("a packet with characters base64 does not have", () => assert.rejects(files.unpack(good, { ...packet, base64: "!" + packet.base64.slice(1) }), refusedFor("bad_encoding")));
await checkAsync("a packet whose bytes are not the offer's", async () => {
  const other = Buffer.from(content);
  other[0] ^= 1;
  await assert.rejects(files.unpack(good, { ...packet, base64: other.toString("base64") }), refusedFor("content_changed"));
});
await checkAsync("an empty file packs to empty base64", async () => {
  const empty = await files.offer("tom.txt", new Uint8Array(0), { id: ID });
  assert.deepEqual((await files.unpack(empty, await files.pack(new Uint8Array(0), empty))).bytes, new Uint8Array(0));
});
check("base64 matches Node's for every size up to the limit", () => {
  for (const size of [1, 2, 3, 4, 8191, 8192, 8193, 16384]) {
    const data = randomBytes(size);
    assert.equal(files.encodeBase64(new Uint8Array(data)), data.toString("base64"));
  }
});

// Frames as this page's aamio client reads them, through the entry the core checks.
const accept = files.control("accept", good);
const received = (frame, more = {}) => ({
  verified: true, checked: true, encrypted: true, from: KEY, sha256: "ab".repeat(32),
  plain: JSON.stringify(files.bodyOf(frame, ADDR)), ...more,
});
const take = (message, kinds, agreement = null, replayed = false) => files.frameOfEntry(files.entryOf(message, new Set(replayed ? [message.sha256] : [])), KEY, kinds, agreement);
check("a control frame has exactly four keys", () => assert.deepEqual(Object.keys(accept), ["v", "kind", "id", "sha256"]));
check("the body is the editions' body over an inbox", () => assert.deepEqual(files.bodyOf(accept, ADDR),
  { text: "aamio-files accept", data: { files: accept }, reply_to: ADDR }));
check("a sealed, verified frame from the partner is taken", () => assert.deepEqual(take(received(accept), ["accept"], good), accept));
check("not a readable one", () => assert.equal(take(received(accept, { encrypted: false }), ["accept"], good), null));
check("not an unverified one", () => assert.equal(take(received(accept, { verified: false }), ["accept"], good), null));
check("not one the client did not check against its address", () => assert.equal(take(received(accept, { checked: false }), ["accept"], good), null));
check("not one that did not open", () => assert.equal(take(received(accept, { error: "envelope does not open" }), ["accept"], good), null));
check("not one from another key", () => assert.equal(take(received(accept, { from: "L".repeat(43) }), ["accept"], good), null));
check("not one seen before", () => assert.equal(take(received(accept), ["accept"], good, true), null));
check("not one without a hash, which cannot be told from a replay", () => assert.equal(take(received(accept, { sha256: undefined }), ["accept"], good), null));
check("not a small frame with more in it", () => assert.equal(take(received({ ...accept, more: 1 }), ["accept"], good), null));
check("not one of another transfer", () => assert.equal(take(received(accept), ["accept"], { id: "c".repeat(32), sha256: good.sha256 }), null));
check("not one of a kind not waited for", () => assert.equal(take(received(accept), ["saved", "failed"], good), null));
check("an offer is taken without an agreement", () => assert.deepEqual(take(received(good), ["offer"]), good));
check("an unverified message names no sender", () => assert.equal(files.entryOf(received(accept, { verified: false })).from_key, null));
check("v written as 1.0 is refused, as Python refuses it", () => {
  const text = JSON.stringify(files.bodyOf(accept, ADDR)).replace('"v":1,', '"v":1.0,');
  assert.ok(text.includes('"v":1.0,'));
  assert.equal(take(received(accept, { plain: text }), ["accept"], good), null);
});
check("a size written as 4e2 is no integer, as in Python", () => {
  const text = JSON.stringify(files.bodyOf(good, ADDR)).replace('"size":400', '"size":4e2');
  assert.ok(text.includes('"size":4e2'));
  assert.throws(() => files.inspect(take(received(good, { plain: text }), ["offer"])), refusedFor("invalid_offer"));
});
check("text that is not JSON carries no frame", () => assert.equal(take(received(accept, { plain: "hei" }), ["accept"], good), null));
check("the reply address is read and checked", () => {
  assert.equal(files.replyAddress(files.entryOf(received(accept))), ADDR);
  assert.equal(files.replyAddress({ body: { reply_to: "ABC" } }), null);
  assert.equal(files.replyAddress({ body: {} }), null);
  assert.equal(files.replyAddress({}), null);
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

// Browser format choice and frames. Keep both CLI formats separate even for an identical transfer ID and hash.
const large = files.protocol(16385);
check("no lookup or upload is needed to select the two wire formats", () => {
  for (const n of [0, 1, 16384]) assert.equal(files.protocol(n).FORMAT, 1);
  for (const n of [16385, 16777216]) assert.equal(files.protocol(n).FORMAT, 3);
  for (const n of [-1, 1.2, NaN, 16777217]) assert.throws(() => files.protocol(n), refusedFor("file_limit"));
});
const data = new Uint8Array(randomBytes(16385));
const agreement = await large.offer("large.bin", data);
const read = (msg, kinds, current = agreement) => files.matchingFrame(files.entryOf(msg), KEY, kinds, current);
const largeAccept = large.control("accept", agreement);
check("a sealed format 3 offer can be inspected before any storage decision", () => {
  assert.deepEqual(files.inspectOffer(read(received(agreement), ["offer"], null)), agreement);
  assert.equal(agreement.provider, "aisense");
  assert.equal(agreement.sha256, digest(data));
  for (const size of [16384, 16777217]) {
    assert.throws(() => files.inspectOffer({ ...agreement, size }), refusedFor("invalid_offer"));
  }
});
check("an unrelated partner, unsealed message, reused hash or mismatched control is never consent", () => {
  assert.deepEqual(read(received(largeAccept), ["accept"]), largeAccept);
  for (const invalid of [{ from: "L".repeat(43) }, { encrypted: false }, { checked: false }, { verified: false }]) {
    assert.equal(read(received(largeAccept, invalid), ["accept"]), null);
  }
  const msg = received(largeAccept);
  assert.equal(files.matchingFrame(files.entryOf(msg, new Set([msg.sha256])), KEY, ["accept"], agreement), null);
  for (const other of [{ v: 1 }, { id: "f".repeat(32) }, { sha256: "e".repeat(64) }, { extra: true }]) {
    assert.equal(read(received({ ...largeAccept, ...other }), ["accept"]), null);
  }
});
check("format 3 supports an immediate receipt for a matching copy, never for a different agreement", () => {
  const receipt = large.control("saved", agreement);
  assert.deepEqual(read(received(receipt), ["accept", "decline", "saved"]), receipt);
  assert.equal(read(received(receipt), ["saved"], good), null);
});
const stop = new AbortController();
const sender = files.approveStorage(agreement, KEY, stop.signal);
const receiver = files.approveStorage(agreement, "L".repeat(43), stop.signal);
check("browser declines all other storage providers, including folder", () => {
  for (const provider of ["webdav", "custom", "folder"]) {
    assert.throws(() => files.approveStorage({ ...agreement, provider }, KEY, stop.signal), refusedFor("storage_disabled"));
  }
});

// Run the real browser encryption, upload, bounded download, authentication and storage with an in-memory object.
const originalFetch = globalThis.fetch;
const requests = [];
try {
  const root = "https://aisenseapi.com/services/v1/storage";
  const object = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  let blob, token = "c".repeat(64);
  const confirmed = () => Response.json({ ok: true, id: object, deleted: true });
  let deletion = confirmed;
  globalThis.fetch = async (url, init) => {
    requests.push([url, init]);
    init.signal.throwIfAborted();
    if (url === `${root}/${object}/delete`) return deletion();
    if (init.method === "POST") {
      const form = await new Response(init.body, { headers: init.headers }).formData();
      const file = form.get("file");
      blob = new Uint8Array(await file.arrayBuffer());
      return Response.json({ storage_id: object, sha256_hash: digest(blob), bytes: blob.length, ...(token ? { delete_token: token } : {}) });
    }
    return new Response(blob);
  };
  await checkAsync("no upload without sender approval, for another key or after content changes", async () => {
    await assert.rejects(large.pack(data, agreement), refusedFor("storage_disabled"));
    await assert.rejects(large.pack(data, agreement, { ...sender, partnerKey: receiver.partnerKey }), refusedFor("storage_disabled"));
    await assert.rejects(large.pack(new Uint8Array(data.length), agreement, sender), refusedFor("content_changed"));
    assert.equal(requests.length, 0);
  });
  const ref = await large.pack(data, agreement, sender);
  check("the upload has only an anonymous encrypted blob and a three-download limit", () => {
    assert.equal(requests.length, 1);
    const [url, init] = requests[0];
    assert.equal(url, root + "/max_downloads/3");
    assert.equal(init.method, "POST");
    assert.match(Buffer.from(init.body).toString("latin1"), /filename="blob.bin"/);
    assert.equal(blob.byteLength, data.byteLength + 40);
    for (const value of [agreement.name, ref.key, data]) assert.ok(!Buffer.from(init.body).includes(value));
    assert.deepEqual(read(received(ref), ["data"]), ref);
    assert.equal(read(received({ ...ref, object: "https://example.org/" }), ["data"]), null);
  });
  await checkAsync("no download without receiver approval or with a URL as object", async () => {
    await assert.rejects(large.unpack(agreement, ref), refusedFor("storage_disabled"));
    await assert.rejects(large.unpack(agreement, { ...ref, object: "https://example.org/" }, receiver), refusedFor("wrong_transfer"));
    assert.equal(requests.length, 1);
  });
  await checkAsync("verified ciphertext makes a checked file, with a fresh hash for repeat offers", async () => {
    const dir = folder();
    assert.equal(await files.alreadySaved(dir, agreement), false);
    const clear = await large.unpack(agreement, ref, receiver);
    assert.deepEqual(clear, data);
    assert.equal(requests[1][0], root + "/" + object + "/sha256/" + digest(blob));
    for (const [, init] of requests) {
      assert.equal(init.redirect, "error");
      assert.equal(init.credentials, "omit");
      assert.equal(init.referrerPolicy, "no-referrer");
      assert.equal(init.cache, "no-store");
    }
    await files.store(dir, agreement, clear, stop.signal);
    assert.equal(await files.alreadySaved(dir, agreement), true);
    dir.entries.get(agreement.name)[0] ^= 1;
    await assert.rejects(files.alreadySaved(dir, agreement), refusedFor("name_in_use"));
  });
  await checkAsync("tampered object, wrong secret and corrupt local write fail before a receipt", async () => {
    blob[0] ^= 1;
    await assert.rejects(large.unpack(agreement, ref, receiver), refusedFor("bad_length"));
    blob[0] ^= 1;
    await assert.rejects(large.unpack(agreement, { ...ref, key: "0".repeat(64) }, receiver), refusedFor("content_changed"));
    const dir = folder();
    dir.entries.set = (name, bytes) => Map.prototype.set.call(dir.entries, name, new Uint8Array(bytes.length));
    await assert.rejects(files.store(dir, agreement, data, stop.signal), refusedFor("name_in_use"));
  });
  await checkAsync("Stop aborts the provider request as well as the inbox wait", async () => {
    stop.abort();
    await assert.rejects(large.unpack(agreement, ref, receiver));
    assert.equal(requests.at(-1)[1].signal.aborted, true);
  });
  check("the token that deletes the copy is not in what the partner gets", () => {
    assert.deepEqual(Object.keys(ref).sort(), ["blob_sha256", "id", "key", "kind", "object", "sha256", "v"]);
    assert.ok(!JSON.stringify(files.bodyOf(ref, ADDR)).includes(token));
  });
  await checkAsync("a deletion the store does not confirm is no deletion, and may be asked for again", async () => {
    for (const answer of [() => new Response(null, { status: 503 }), () => new Response(null, { status: 403 }), () => new Response("gone"),
      () => Response.json({ ok: true, id: object, deleted: false }), () => Response.json({ ok: true, id: ID, deleted: true }), () => { throw new TypeError("offline"); }]) {
      const before = requests.length;
      deletion = answer;
      assert.equal(await files.removeCopy(ref), false);
      assert.equal(requests.length, before + 1);
    }
  });
  await checkAsync("the copy is deleted once, with its token, also when the transfer itself has stopped", async () => {
    const before = requests.length;
    deletion = confirmed;
    assert.equal(stop.signal.aborted, true);
    assert.deepEqual(await Promise.all([files.removeCopy(ref), files.removeCopy(ref)]), [true, true]);
    assert.equal(await files.removeCopy(ref), true);
    assert.equal(requests.length, before + 1);
    const [url, init] = requests.at(-1);
    assert.equal(url, `${root}/${object}/delete`);
    assert.equal(init.method, "POST");
    assert.deepEqual(init.headers, { Authorization: "Bearer " + token });
    assert.deepEqual([init.body.length, init.redirect, init.credentials, init.referrerPolicy, init.cache], [0, "error", "omit", "no-referrer", "no-store"]);
  });
  await checkAsync("only what this tab uploaded can be deleted, and only with a token from the store", async () => {
    const before = requests.length;
    assert.equal(await files.removeCopy({ ...ref }), false);
    assert.equal(await files.removeCopy(undefined), false);
    assert.equal(requests.length, before);
    token = null;
    const without = await large.pack(data, agreement, files.approveStorage(agreement, KEY, new AbortController().signal));
    assert.equal(await files.removeCopy(without), false);
    assert.equal(requests.length, before + 1, "the upload alone");
  });
} finally {
  globalThis.fetch = originalFetch;
}

console.log(failed.length ? failed.map((line) => "FAIL " + line).join("\n") : "");
console.log(`check-try-aamio-files: ${passed} passed / ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
