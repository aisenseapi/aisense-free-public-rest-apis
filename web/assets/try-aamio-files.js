// aamio-files version 1 in the browser, for https://aisense.no/try-aamio.
//
// The frames, names and checks of aamio-files 0.4.4 (aamio-js/addons/files/src/files.js and transfer.js, MIT-0),
// check for check and in the same order, so this page refuses the offers and packets the Python and Node editions
// refuse, with the same reasons. Nothing here touches the network or the disk: the page sends and reads the
// frames with the aamio client and writes a taken file to a folder the visitor chose.
//
// One difference is known. The editions read numbers as Python does, so an offer that writes its size as 1e2
// or v as 1.0 is refused there; JSON.parse in a browser reads both as integers. No edition writes them so.

export const LIMIT = 16 * 1024;
export const ADDRESS = /^[a-z2-7]{20}$/;
export const RESERVED = new Set(["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$",
  ...["COM", "LPT"].flatMap((prefix) => [..."123456789¹²³"].map((digit) => prefix + digit))]);

// A letter or a number in any script: Python's str.isalnum, as the editions take it.
const ALNUM = /^[\p{L}\p{N}]$/u;
const utf8 = new TextEncoder();

export class Invalid extends Error {
  constructor(reason, fix) {
    super(fix);
    this.name = "Invalid";
    this.reason = reason;
  }
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isInteger = (value) => typeof value === "number" && Number.isInteger(value);
const sameKeys = (object, keys) => {
  const have = Object.keys(object);
  return have.length === keys.length && keys.every((key) => Object.hasOwn(object, key));
};

/** The name a file may have on disk, or Invalid: the editions' nameOnDisk. */
export function nameOnDisk(name) {
  const chars = typeof name === "string" ? [...name] : null;
  if (chars === null || chars.length < 1 || chars.length > 96
      || !ALNUM.test(chars[0]) || name.endsWith(".") || name.endsWith(" ")
      || !chars.every((c) => ALNUM.test(c) || " ._-".includes(c))
      || RESERVED.has(name.split(".", 1)[0].trimEnd().toUpperCase())
      || utf8.encode(name).length > 180) {
    throw new Invalid("invalid_name", "Use a short filename with letters, digits, spaces, dots, dashes or underscores.");
  }
  return name;
}

/** An offer for bytes read from a file the visitor chose. digest is a SHA-256 to lower-case hex. */
export function offer(name, bytes, digest, id) {
  const checked = nameOnDisk(name);
  if (!(bytes instanceof Uint8Array) || bytes.length > LIMIT) {
    throw new Invalid("file_limit", "Select a file of at most 16384 bytes.");
  }
  return { v: 1, kind: "offer", id, name: checked, size: bytes.length, sha256: digest(bytes) };
}

/** The offer, when it is one of version 1 that the editions take. */
export function inspect(frame) {
  if (!isObject(frame) || !sameKeys(frame, ["v", "kind", "id", "name", "size", "sha256"])
      || !isInteger(frame.v) || frame.v !== 1 || frame.kind !== "offer"
      || typeof frame.id !== "string" || !/^[0-9a-f]{32}$/.test(frame.id)
      || typeof frame.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(frame.sha256)
      || !isInteger(frame.size) || !(frame.size >= 0 && frame.size <= LIMIT)) {
    throw new Invalid("invalid_offer", "Request a new version-1 offer of at most 16384 bytes.");
  }
  nameOnDisk(frame.name);
  return frame;
}

/** accept, decline, cancel, failed and saved: exactly these four keys. */
export function control(kind, agreement) {
  return { v: 1, kind, id: agreement.id, sha256: agreement.sha256 };
}

/** Standard base64 with its padding. */
export function base64Of(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

/** Standard base64 with its padding, as Python's b64decode(validate=True) takes it; null when it is not. */
export function strictBase64(encoded) {
  if (encoded.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) return null;
  try {
    return Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** The data packet for an accepted offer, after the bytes are checked against it once more. */
export function pack(agreement, bytes, digest) {
  inspect(agreement);
  verify(bytes, agreement, digest);
  return { ...control("data", agreement), base64: base64Of(bytes) };
}

export function verify(bytes, agreement, digest) {
  if (bytes.length !== agreement.size || digest(bytes) !== agreement.sha256) {
    throw new Invalid("content_changed", "The contents do not match the accepted offer. Make a new offer.");
  }
}

/** The bytes of a data packet for the accepted offer, checked as store() checks them before it writes. */
export function unpack(agreement, packet, digest) {
  inspect(agreement);
  const expected = control("data", agreement);
  if (!isObject(packet) || !sameKeys(packet, [...Object.keys(expected), "base64"]) || !isInteger(packet.v)
      || Object.entries(expected).some(([key, value]) => packet[key] !== value)) {
    throw new Invalid("wrong_transfer", "Use the data packet for the accepted offer.");
  }
  const encoded = packet.base64;
  if (typeof encoded !== "string" || [...encoded].length !== 4 * Math.floor((agreement.size + 2) / 3)) {
    throw new Invalid("bad_length", "Request the complete data packet again.");
  }
  const bytes = strictBase64(encoded);
  if (bytes === null) throw new Invalid("bad_encoding", "Request a valid base64 data packet.");
  verify(bytes, agreement, digest);
  return bytes;
}

/**
 * The files frame a message carries when it is one this transfer waits for: sealed, signed, verified, opened,
 * from the partner's key, of one of kinds and, with an agreement, of the same transfer. null otherwise. A message
 * as the aamio client reads it: verified, from, encrypted, error and json. Replays are the caller's to count.
 */
export function frameOf(message, key, kinds, agreement = null) {
  if (!isObject(message) || message.verified !== true || message.encrypted !== true || message.error || message.from !== key) return null;
  const body = message.json;
  const data = isObject(body) ? body.data : undefined;
  const frame = isObject(data) ? data.files : undefined;
  if (!isObject(frame) || !isInteger(frame.v) || frame.v !== 1 || !kinds.includes(frame.kind)) return null;
  if (agreement && (frame.id !== agreement.id || frame.sha256 !== agreement.sha256)) return null;
  const keys = Object.keys(frame);
  if (frame.kind !== "offer" && frame.kind !== "data" && !(keys.length === 4 && ["v", "kind", "id", "sha256"].every((k) => keys.includes(k)))) return null;
  return frame;
}

/** Where a frame asks to be answered: the editions answer no frame without a reply address. */
export function replyAddress(message) {
  const reply = isObject(message?.json) ? message.json.reply_to : undefined;
  return typeof reply === "string" && ADDRESS.test(reply) ? reply : null;
}

/** The body a frame goes in, as the editions send it over an inbox. */
export function bodyOf(frame, replyTo) {
  return { text: "aamio-files " + frame.kind, data: { files: frame }, reply_to: replyTo };
}

function equalBytes(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * The taken file written to a folder the visitor chose, under its offered name and never over another file, as
 * store() does: an identical file already there is taken as saved, another file keeps its name and the transfer
 * fails. The bytes are written through a writable that the browser puts in place when it closes, and read back
 * before the receipt is given. folder is a FileSystemDirectoryHandle with read and write permission.
 */
export async function store(folder, agreement, bytes) {
  let existing = null;
  try {
    existing = await folder.getFileHandle(agreement.name);
  } catch (error) {
    if (error?.name !== "NotFoundError") throw error;
  }
  if (existing) {
    const there = new Uint8Array(await (await existing.getFile()).arrayBuffer());
    if (equalBytes(there, bytes)) return { again: true };
    throw new Invalid("name_in_use", "Check the destination file or choose another folder. No file was overwritten.");
  }
  const handle = await folder.getFileHandle(agreement.name, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(bytes);
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => {});
    throw error;
  }
  const written = new Uint8Array(await (await handle.getFile()).arrayBuffer());
  if (!equalBytes(written, bytes)) {
    throw new Invalid("name_in_use", "Check the destination file or choose another folder. No file was overwritten.");
  }
  return { again: false };
}
