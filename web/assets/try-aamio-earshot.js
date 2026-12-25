// Earshot cards in a browser tab: the card of earshot 0.5.0 and qrcast 0.2.0, as
// https://aamio.at/docs/addons#card describes it and aamio-python's tests/card_vectors.json
// fixes it, the random scope key a card points to, and the PCM16 WAV the AI SENSE audio
// endpoints read. No network and no page here, so tools/check-try-aamio-earshot.mjs runs it in Node.

export const CARD_MAX_BYTES = 128;

const PREFIX = "aamio:scope/";
const ADDRESS = /^[a-z2-7]{20}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const TIME = /^[0-9]{9,11}$/;
const MEDIUM = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const WHERE = /^[A-Za-z0-9.:_-]{1,64}$/;
const SCOPE_KEY = /^[a-z0-9]{26,64}$/;
const KEY = /^[A-Za-z0-9_-]{43}$/;

// A public key is 32 bytes as 43 characters of base64url, and only the one spelling of them.
function canonicalKey(key) {
  if (typeof key !== "string" || !KEY.test(key)) return false;
  try {
    const bytes = atob(key.replace(/-/g, "+").replace(/_/g, "/") + "=");
    return bytes.length === 32 && btoa(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") === key;
  } catch {
    return false;
  }
}

// At most three media, each once: internet, or a transport's medium with or without where it is reached.
function readVia(items) {
  if (!Array.isArray(items) || items.length < 1 || items.length > 3) return null;
  const seen = new Set();
  for (const item of items) {
    if (typeof item !== "string") return null;
    const colon = item.indexOf(":");
    const medium = colon < 0 ? item : item.slice(0, colon);
    if (!MEDIUM.test(medium) || seen.has(medium)) return null;
    if (colon >= 0 && (medium === "internet" || !WHERE.test(item.slice(colon + 1)))) return null;
    seen.add(medium);
  }
  return items.slice();
}

const besideInternet = (media) => media.some((item) => item.split(":")[0] !== "internet");

// The card for a scope's write address, or the reason it is refused, as card_vectors.json names it.
export function makeCard({ address, name = null, expires = null, via = null, key = null } = {}) {
  if (typeof address !== "string" || !ADDRESS.test(address)) return { refused: "not_a_write_address" };
  if (name !== null && (typeof name !== "string" || !NAME.test(name))) return { refused: "invalid_name" };
  let time = null;
  if (expires !== null) {
    time = Number.isSafeInteger(expires) && expires >= 0 ? String(expires).padStart(9, "0") : "";
    if (!TIME.test(time)) return { refused: "invalid_expiry" };
  }
  let media = null;
  if (via !== null) {
    media = readVia(typeof via === "string" ? via.split(",") : via);
    if (!media) return { refused: "invalid_via" };
  }
  if (key !== null) {
    if (typeof key === "string" && SCOPE_KEY.test(key)) return { refused: "a_key_not_a_public_key" };
    if (!canonicalKey(key)) return { refused: "invalid_key" };
  }
  if (media && besideInternet(media) && key === null) return { refused: "key_needed" };
  const fields = [];
  if (name !== null) fields.push("n=" + name);
  if (time !== null) fields.push("t=" + time);
  if (media && besideInternet(media)) fields.push("v=" + media.join(","));
  if (key !== null) fields.push("k=" + key);
  const card = PREFIX + address + (fields.length ? "?" + fields.join("&") : "");
  const bytes = new TextEncoder().encode(card).length;
  return bytes > CARD_MAX_BYTES ? { refused: "card_too_long" } : { card, bytes };
}

// What a heard or scanned text says, or why it is not understood. A card on its own is unverified.
export function readCard(text) {
  if (typeof text !== "string" || !text.startsWith(PREFIX)) return { notUnderstood: "not_an_aamio_card" };
  const rest = text.slice(PREFIX.length);
  const query = rest.indexOf("?");
  const address = query < 0 ? rest : rest.slice(0, query);
  if (!ADDRESS.test(address)) return { notUnderstood: "not_a_write_address" };
  const card = { kind: "scope", address, name: null, expires_at: null };
  if (query < 0) return { card };
  const seen = new Set();
  for (const field of rest.slice(query + 1).split("&")) {
    const equals = field.indexOf("=");
    const name = equals < 0 ? field : field.slice(0, equals);
    if (!["n", "t", "v", "k"].includes(name) || seen.has(name) || equals < 0) return { notUnderstood: "not_this_version" };
    seen.add(name);
    const value = field.slice(equals + 1);
    if (name === "n") {
      if (!NAME.test(value)) return { notUnderstood: "invalid_name" };
      card.name = value;
    } else if (name === "t") {
      if (!TIME.test(value)) return { notUnderstood: "invalid_expiry" };
      card.expires_at = Number(value);
    } else if (name === "v") {
      const media = readVia(value.split(","));
      if (!media) return { notUnderstood: "invalid_via" };
      card.via = media;
    } else {
      if (SCOPE_KEY.test(value) || !canonicalKey(value)) return { notUnderstood: "invalid_key" };
      card.key = value;
    }
  }
  return { card };
}

// A signed card's proof (https://aamio.at/docs/addons#card and aamio-js src/node-cards.js): aamio:card-proof/1/ and the
// 86 characters of canonical base64url of an Ed25519 signature by the card's k over "aamio:card-proof/1", a zero byte
// and the card. It plays in the band above the card's, so a card in ultrasound is never signed.
export const PROOF_PREFIX = "aamio:card-proof/1/";
const PROOF_INPUT = "aamio:card-proof/1\u0000";
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;
const PRINTABLE = /^[ -~]+$/;
const hex = (text) => Uint8Array.from(text.match(/../g), (pair) => parseInt(pair, 16));
const hexOf = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
// The group order L and the field prime p, little endian, and the encodings of points of small order with bit 255
// cleared: the checks libsodium makes before it verifies, which the reference makes too.
const L_LE = hex("edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010");
const P_LE = hex("edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f");
const SMALL_ORDER = [
  "0000000000000000000000000000000000000000000000000000000000000000",
  "0100000000000000000000000000000000000000000000000000000000000000",
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
  "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
];

function bytesOf(text) {
  try {
    const padded = text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "=");
    return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}
const textOf = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function below(a, b) {
  for (let i = 31; i >= 0; i--) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}
function smallOrder(encoded) {
  const masked = Uint8Array.from(encoded);
  masked[31] &= 0x7f;
  return SMALL_ORDER.includes(hexOf(masked));
}

// A key somebody can hold: the one spelling of it, a number below the prime and not of small order. Anybody can sign for
// a key of small order and read what is sealed to it, so no link, post, card or pasted key is taken with one.
export function usableKey(key) {
  if (!canonicalKey(key)) return false;
  const raw = bytesOf(key);
  const masked = Uint8Array.from(raw);
  masked[31] &= 0x7f;
  return below(masked, P_LE) && !smallOrder(raw);
}

// The band a signed card's proof plays in, or null for a card in ultrasound.
export function proofBand(cardBand) {
  return { audible: "high", high: "ultrasound" }[cardBand] || null;
}

// What a card and the proof beside it are, the first that applies: invalid_card, unverified (no proof),
// invalid_proof, expired (now at or past t), verified. verify(key, text, signature) is the Ed25519 check,
// with base64url key and signature, as the aamio client's verify takes them.
export function checkCard(text, proof, now, verify) {
  if (typeof text !== "string" || text.length > CARD_MAX_BYTES || !PRINTABLE.test(text)) return "invalid_card";
  const { card } = readCard(text);
  if (!card) return "invalid_card";
  if (proof === null || proof === undefined) return "unverified";
  if (card.key === undefined || typeof proof !== "string" || proof.length !== 105 || !proof.startsWith(PROOF_PREFIX)) return "invalid_proof";
  const encoded = proof.slice(PROOF_PREFIX.length);
  const signature = SIGNATURE.test(encoded) ? bytesOf(encoded) : null;
  if (!signature || signature.length !== 64 || textOf(signature) !== encoded) return "invalid_proof";
  if (!usableKey(card.key) || !below(signature.subarray(32), L_LE) || smallOrder(signature.subarray(0, 32))) return "invalid_proof";
  let fits = false;
  try {
    fits = verify(card.key, PROOF_INPUT + text, encoded) === true;
  } catch {
    fits = false;
  }
  if (!fits) return "invalid_proof";
  if (now !== null && card.expires_at !== null && now >= card.expires_at) return "expired";
  return "verified";
}

// The poke a verified card is knocked on with, as the aamio core sends it: a need in the card's scope, tagged
// poke. and the first 8 hex of SHA-256 over the card key's bytes, with the core's words unless others are given.
export const CONTACT_TITLE = "Contact request";
export const CONTACT_TEXT = "I would like to get in touch.";
export const CONTACT_SECONDS = 3600;
export function pokeFields(card, prefix, text = "") {
  return { kind: "need", title: CONTACT_TITLE, text: text.trim() || CONTACT_TEXT, tags: ["poke." + prefix], scope: card.address };
}

// The door owner's first answer to the poke: sealed to this tab, signed by the card's key, naming the poke, the
// address to write back to and the owner's prefix. Later messages may move the address on.
export function firstAnswer(body, postId, prefix) {
  return Boolean(body && typeof body === "object" && body.post === postId && typeof body.reply_to === "string"
    && ADDRESS.test(body.reply_to) && body.from === prefix);
}

// Whether a heard card may be used: Earshot's listener needs an end and refuses a card past it, with
// two minutes for clocks that differ (the aamio session, 18 December 2026).
export const CARD_SLACK_SECONDS = 120;
export function usableCard(card, now = Date.now() / 1000) {
  if (!card || card.expires_at === null || card.expires_at === undefined) return { refused: "no_end" };
  return card.expires_at + CARD_SLACK_SECONDS <= now ? { refused: "past_its_end" } : { ok: true };
}

// Cardputer ADV and Zero use an inbox, not a board scope. The CZ01 packet is the one the device itself reads and plays:
// 124 bytes with the public write address, the public key, the expiry and a signature, and nothing else goes on air.
const CZ_DOMAIN = "aamio:cz-contact/1\0";
const CZ_MAGIC = [67, 90, 48, 49];
export function makeDevicePacket(keys, address, until, now = Math.floor(Date.now() / 1000)) {
  if (typeof address !== "string" || !ADDRESS.test(address) || !Number.isSafeInteger(now) || now < 0
    || !Number.isSafeInteger(until) || until <= now || until > 0xffffffff || until > now + 600
    || !canonicalKey(keys?.public)) throw new Error("Check the inbox and clock before playing a device contact.");
  const data = new Uint8Array(124);
  data.set(CZ_MAGIC);
  new DataView(data.buffer).setUint32(4, until);
  data.set(new TextEncoder().encode(address), 8);
  data.set(bytesOf(keys.public), 28);
  const signature = bytesOf(keys.sign(CZ_DOMAIN + textOf(data.subarray(0, 60))));
  if (!signature || signature.length !== 64) throw new Error("Cannot sign this contact.");
  data.set(signature, 60);
  return data;
}

// Return null only for other formats. A failed CZ01 can never fall back to an unsigned card.
export function readDevicePacket(data, verify, own, now = Math.floor(Date.now() / 1000)) {
  if (!(data instanceof Uint8Array) || !CZ_MAGIC.every((v, i) => data[i] === v)) return null;
  if (data.length !== 124) throw new Error("Incomplete CZ01 contact. Play it again.");
  const until = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(4);
  const address = String.fromCharCode(...data.subarray(8, 28));
  const key = textOf(data.subarray(28, 60));
  const signature = data.subarray(60);
  if (!ADDRESS.test(address) || !usableKey(key)
    || !below(signature.subarray(32), L_LE) || smallOrder(signature.subarray(0, 32))
    || verify(key, CZ_DOMAIN + textOf(data.subarray(0, 60)), textOf(signature)) !== true) {
    throw new Error("The device contact signature or address is invalid.");
  }
  if (key === own) throw new Error("This is your own contact. Use a different device.");
  if (!Number.isSafeInteger(now) || now < 0 || until > now + 720) throw new Error("Check the clocks on both devices.");
  if (until <= now) throw new Error("This device contact has expired. Play a new one.");
  return { key, address, expires_at: until, device: true };
}

// The same 124 bytes in a QR code or a message. Incoming fragments are read locally. When showing its own
// card the tab can send the whole link to the QR service. Only canonical base64url is accepted here.
export const CONTACT_FRAGMENT = "#cz01=";
export function contactFragment(packet) {
  if (!(packet instanceof Uint8Array) || packet.length !== 124) throw new Error("A contact card is 124 bytes. Make it again.");
  return CONTACT_FRAGMENT + textOf(packet);
}
export function readContactFragment(fragment, verify, own, now = Math.floor(Date.now() / 1000)) {
  const match = /^#cz01=([A-Za-z0-9_-]{166})$/.exec(String(fragment));
  const bytes = match && bytesOf(match[1]);
  if (!bytes || bytes.length !== 124 || textOf(bytes) !== match[1]) throw new Error("The link does not hold a whole contact card. Ask for the link again.");
  const until = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4);
  if (CZ_MAGIC.every((v, i) => bytes[i] === v) && until <= now) throw new Error("This contact card has expired. Ask for a new one.");
  const contact = readDevicePacket(bytes, verify, own, now);
  if (!contact) throw new Error("The link does not hold a contact card. Ask for the link again.");
  return contact;
}

// The bytes in the decoder's answer for the Earshot sound: FSK, which the AI SENSE audio endpoints name
// aisense-audio-v2 and which carries error correction and a checksum. The answer has no integrity field
// for it, unlike the simpler methods, so the protocol is what is checked.
export function decodedBytes(result) {
  if (!result || result.protocol !== "aisense-audio-v2" || typeof result.data_base64 !== "string" || !Number.isInteger(result.byte_length)) {
    throw new Error("The decoder did not return bytes from the Earshot sound.");
  }
  if (result.byte_length < 1 || result.byte_length > CARD_MAX_BYTES || result.data_base64.length > 4 * Math.ceil(CARD_MAX_BYTES / 3)) {
    throw new Error("The Earshot packet size is outside the allowed range.");
  }
  const bytes = Uint8Array.from(atob(result.data_base64), (character) => character.charCodeAt(0));
  if (bytes.length !== result.byte_length) throw new Error("The decoded byte count does not match.");
  return bytes;
}

export function decodedText(result) {
  const bytes = result instanceof Uint8Array ? result : decodedBytes(result);
  // The decoder returns bytes only when the whole packet passed its CRC, so bytes that are not UTF-8 are a real
  // packet of data from some other sound, never a card: a card is plain ASCII. The answer then has text null.
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("Sound came through, but as data and not as text, so it is not an Earshot card.");
  }
}

// The level meter shows the peak from -60 to 0 dBFS, as on the audio pages: on a linear scale a quiet
// high tone barely moves it, although the decoder reads it well.
export function meterValue(peak) {
  if (!(peak > 0)) return 0;
  return Math.min(1, Math.max(0, 1 + Math.log10(Math.min(1, peak)) / 3));
}

// What the capture worklet has heard: no tones yet, tones now (the last under half a second ago), a pause shorter
// than quietSeconds, such as the second between a signed card and its proof, or tones that have ended. A run under
// a tenth of a second is a click, not a card.
export function toneState(toneSamples, lastToneSample, samples, rate, quietSeconds = 0.5) {
  if (!(toneSamples >= rate * 0.1)) return "none";
  const quiet = samples - lastToneSample;
  if (quiet < rate * 0.5) return "hearing";
  return quiet < rate * quietSeconds ? "pause" : "ended";
}

// A scope key of 32 characters of a to z and 0 to 9, drawn without bias. Whoever holds it reads the scope.
export function randomScopeKey(random = (bytes) => crypto.getRandomValues(bytes)) {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let key = "";
  while (key.length < 32) {
    for (const byte of random(new Uint8Array(48))) {
      if (byte < 252 && key.length < 32) key += alphabet[byte % 36];
    }
  }
  return key;
}

// Mono PCM16 WAV from 16-bit sample chunks, at the 44.1 or 48 kHz the audio endpoints accept.
export function wavFromChunks(chunks, sampleRate) {
  if (sampleRate !== 44100 && sampleRate !== 48000) throw new Error("The microphone must provide 44.1 or 48 kHz audio.");
  const length = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const result = new ArrayBuffer(44 + length * 2);
  const view = new DataView(result);
  const text = (offset, value) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
  text(0, "RIFF"); view.setUint32(4, 36 + length * 2, true); text(8, "WAVE"); text(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, "data"); view.setUint32(40, length * 2, true);
  let offset = 44;
  for (const chunk of chunks) for (const sample of chunk) { view.setInt16(offset, sample, true); offset += 2; }
  return result;
}
