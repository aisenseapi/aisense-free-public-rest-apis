// Earshot cards in a browser tab: the card of earshot 0.5.0 and qrcast 0.2.0, as
// https://aamio.at/docs/addons#card describes it and aamio-python's tests/card_vectors.json
// fixes it, the random scope key a card points to, and the PCM16 WAV the AI SENSE audio
// endpoints read. No network and no page here, so tools/check-try-aamio-earshot.mjs runs it in Node.

export const CARD_MAX_BYTES = 128;

const PREFIX = "aamio:scope/";
const ADDRESS = /^[a-z2-7]{20}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const TIME = /^[0-9]{9,11}$/;
const MEDIUM = /^[a-z][a-z0-9-]{0,31}$/;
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
      if (!canonicalKey(value)) return { notUnderstood: "invalid_key" };
      card.key = value;
    }
  }
  return { card };
}

// Whether a heard card may be used: Earshot's listener needs an end and refuses a card past it, with
// two minutes for clocks that differ (the aamio session, 18 December 2026).
export const CARD_SLACK_SECONDS = 120;
export function usableCard(card, now = Date.now() / 1000) {
  if (!card || card.expires_at === null || card.expires_at === undefined) return { refused: "no_end" };
  return card.expires_at + CARD_SLACK_SECONDS <= now ? { refused: "past_its_end" } : { ok: true };
}

// The text in the decoder's answer for the Earshot sound: FSK, which the AI SENSE audio endpoints name
// aisense-audio-v2 and which carries error correction and a checksum. The answer has no integrity field
// for it, unlike the simpler methods, so the protocol is what is checked.
export function decodedText(result) {
  if (!result || result.protocol !== "aisense-audio-v2" || typeof result.data_base64 !== "string" || !Number.isInteger(result.byte_length)) {
    throw new Error("The decoder did not return bytes from the Earshot sound.");
  }
  const bytes = Uint8Array.from(atob(result.data_base64), (character) => character.charCodeAt(0));
  if (bytes.length !== result.byte_length) throw new Error("The decoded byte count does not match.");
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

// The level meter shows the peak from -60 to 0 dBFS, as on the audio pages: on a linear scale a quiet
// high tone barely moves it, although the decoder reads it well.
export function meterValue(peak) {
  if (!(peak > 0)) return 0;
  return Math.min(1, Math.max(0, 1 + Math.log10(Math.min(1, peak)) / 3));
}

// What the capture worklet has heard: no tones yet, tones now (the last under half a second ago), or
// tones that have ended. A run under a tenth of a second is a click, not a card.
export function toneState(toneSamples, lastToneSample, samples, rate) {
  if (!(toneSamples >= rate * 0.1)) return "none";
  return samples - lastToneSample < rate * 0.5 ? "hearing" : "ended";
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
