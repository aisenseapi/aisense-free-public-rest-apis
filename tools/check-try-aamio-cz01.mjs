// Offline interoperability with the 124-byte signed device contact and the exact browser SDK.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { contactFragment, decodedBytes, makeDevicePacket, readContactFragment, readDevicePacket } from "../web/assets/try-aamio-earshot.js";

const web = new URL("../web/", import.meta.url);
const read = (name) => readFileSync(new URL(name, web), "utf8");
const imports = JSON.parse(read("try-aamio.html").match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;
const local = (id) => new URL(imports[id].slice(1), web).href;
const inline = (source) => "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const module = inline(read(imports.aamio.slice(1)).replace('"tweetnacl"', JSON.stringify(local("tweetnacl"))));
const { Keys, verify } = await import(module);
const keys = new Keys(new Uint8Array(32).fill(23));
const other = new Keys(new Uint8Array(32).fill(54));
const now = 1797800000;
const addr = "abcdefghijklmnopqrstuvwxyz".slice(0, 20);

// Made by the device's own phone page from the public test seed above.
const base64 = "Q1owMWsoQphhYmNkZWZnaGlqa2xtbm9wcXJzdDHevlXTfHInaLE3ExyqYIcICy4LYLlL14XRRXXPpJi8YybgNFsevMSCYCkm07MwDiO9ymSUX/6p8EyT1wTZKGUErj5RzHDBU/RL5TAi4KkCuSF9CDzllhPaRNgOEfGkBg==";
const contact = { key: keys.public, address: addr, expires_at: now + 600, device: true };
const bytes = Uint8Array.from(Buffer.from(base64, "base64"));
const readContact = (data, t = now) => readDevicePacket(data, verify, other.public, t);

test("reads the phone's CZ01, including nonzero byte offsets, and creates exactly the same packet", () => {
  const message = { protocol: "aisense-audio-v2", byte_length: 124, data_base64: base64 };
  assert.deepEqual(readContact(decodedBytes(message)), contact);
  assert.deepEqual(makeDevicePacket(keys, addr, now + 600, now), bytes);
  const buffer = new Uint8Array(140);
  buffer.set(bytes, 7);
  assert.deepEqual(readContact(buffer.subarray(7, 131)), contact);
  assert.throws(() => decodedBytes({ ...message, byte_length: 123 }));
  assert.equal(readContact(new TextEncoder().encode("aamio:scope/example")), null);
});

test("time is checked both ways and never extended beyond the underlying inbox", () => {
  assert.deepEqual(readContact(bytes, now + 599), contact);
  assert.deepEqual(readContact(bytes, now - 120), contact);
  assert.throws(() => readContact(bytes, now + 600), /expired/);
  assert.throws(() => readContact(bytes, now - 121), /clocks/);
  for (const e of [now, now - 1, now + 601, NaN, 2 ** 32]) assert.throws(() => makeDevicePacket(keys, addr, e, now));
  assert.equal(readContact(makeDevicePacket(keys, addr, now + 80, now)).expires_at, now + 80);
});

test("rejects self, truncated, extended, altered and unsigned contacts", () => {
  assert.throws(() => readDevicePacket(bytes, verify, keys.public, now), /own/);
  assert.throws(() => readContact(bytes.slice(0, 123)), /Incomplete/);
  assert.throws(() => readContact(Uint8Array.from([...bytes, 0])), /Incomplete/);
  for (const i of [4, 7, 8, 27, 28, 59, 60, 123]) {
    const changed = bytes.slice();
    changed[i] ^= 2;
    assert.throws(() => readContact(changed), /invalid/);
  }
  assert.throws(() => readContact(bytes.slice().fill(0, 60)), /invalid/);
  assert.throws(() => readContact(bytes.slice().fill(0, 28, 60)), /invalid/);
  assert.throws(() => makeDevicePacket(keys, "not a write address", now + 600, now));
});

test("the same contact as a link: one canonical fragment, read back exactly, nothing else taken", () => {
  const fragment = contactFragment(bytes);
  assert.equal(fragment.length, 6 + 166);
  assert.equal(("https://aisense.no/try-aamio" + fragment).length, 200);
  assert.deepEqual(readContactFragment(fragment, verify, other.public, now), contact);
  // Another last character can decode to the same bytes. Only the canonical one is taken.
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const twin = fragment.slice(0, -1) + alphabet[alphabet.indexOf(fragment.at(-1)) + 1];
  assert.deepEqual(Buffer.from(twin.slice(6), "base64url"), Buffer.from(fragment.slice(6), "base64url"));
  for (const bad of [twin, fragment.slice(0, -1), fragment + "A", "#CZ01=" + fragment.slice(6), fragment + "&x=1", " " + fragment, "#cz01=" + "A".repeat(166), ""]) {
    assert.throws(() => readContactFragment(bad, verify, other.public, now), /contact card/, JSON.stringify(bad.slice(0, 12)));
  }
  const changed = bytes.slice();
  changed[40] ^= 1;
  assert.throws(() => readContactFragment(contactFragment(changed), verify, other.public, now), /invalid/);
  assert.throws(() => readContactFragment(fragment, verify, other.public, now + 600), /expired/);
  assert.throws(() => readContactFragment(fragment, verify, keys.public, now), /own/);
  assert.throws(() => contactFragment(bytes.slice(0, 123)), /124 bytes/);
});
