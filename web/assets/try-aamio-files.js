// Browser adapter for the two aamio-files 0.5.2 protocols. See aamio/SOURCES.txt for the upstream files.
import * as direct from "./aamio/aamio-files-0.5.2/core.js";
import * as storage from "./aamio/aamio-files-0.5.2/storage.js";

export * from "./aamio/aamio-files-0.5.2/core.js";
export const MAX_BYTES = storage.LIMIT;

export function protocol(size) {
  if (!Number.isInteger(size) || size < 0 || size > MAX_BYTES) {
    throw new direct.Invalid("file_limit", "Choose a file of at most 16 MiB.");
  }
  return size > direct.LIMIT ? storage : direct;
}

/** An incoming agreement pins the wire format. A control frame of the other version is never an answer. */
export function matchingFrame(entry, key, kinds, agreement = null) {
  if (agreement) return protocol(agreement.size).frameOfEntry(entry, key, kinds, agreement);
  return direct.frameOfEntry(entry, key, kinds) ?? storage.frameOfEntry(entry, key, kinds);
}

export function inspectOffer(frame) {
  return (frame.v === storage.FORMAT ? storage : direct).inspect(frame);
}

/** Only after this visitor approves this transfer. The page never accepts a remote storage address. */
export function approveStorage(agreement, partnerKey, signal) {
  storage.inspect(agreement);
  if (agreement.provider !== "aisense") throw new direct.Invalid("storage_disabled", "This page supports only AI SENSE Storage.");
  if (typeof AbortSignal.timeout !== "function" || typeof AbortSignal.any !== "function") {
    throw new direct.Invalid("storage_disabled", "Use an up-to-date browser for files over 16 KiB.");
  }
  const provider = "aisense";
  return {
    partnerKey, provider, approval: storage.approval(partnerKey, { provider }),
    fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.any([init.signal, signal]) }),
  };
}

/**
 * Deletes the encrypted copy this tab uploaded, once nobody needs it. The token stays beside the packet and goes only to
 * the service that gave it. True when the service has confirmed the deletion. The transfer's own fetch is not used: it
 * stops with the transfer, and this comes after.
 */
export async function removeCopy(packet) {
  try {
    return await storage.remove(packet, { provider: "aisense" });
  } catch {
    return false;
  }
}

/** What the sender is told about it. */
export const copyWords = (gone) => gone ? "The encrypted copy in Storage is deleted." : "The encrypted copy may stay in Storage for up to 24 hours.";

/** An aamio write address: 20 characters of base32. */
export const ADDRESS = /^[a-z2-7]{20}$/;

/** Where a frame asks to be answered: the editions answer no frame without a reply address. */
export function replyAddress(entry) {
  const body = entry?.body;
  const reply = body !== null && typeof body === "object" ? body.reply_to : undefined;
  return typeof reply === "string" && ADDRESS.test(reply) ? reply : null;
}

/** The body a frame goes in, as the editions send it over an inbox: what message() gives and where to answer. */
export function bodyOf(frame, replyTo) {
  return { ...direct.message(frame), reply_to: replyTo };
}

/** A fresh read of the actual file. Check size first to bound local memory even if an existing file is huge. */
export async function alreadySaved(folder, agreement) {
  let handle;
  try {
    handle = await folder.getFileHandle(agreement.name);
  } catch (error) {
    if (error?.name === "NotFoundError") return false;
    throw error;
  }
  const file = await handle.getFile();
  if (file.size === agreement.size && await direct.digest(await file.arrayBuffer()) === agreement.sha256) return true;
  throw new direct.Invalid("name_in_use", "Another file has this name. Choose a different folder.");
}

/**
 * The taken file written to a folder the visitor chose, under its offered name and never over another file, as
 * store() does: an identical file already there is taken as saved, another file keeps its name and the transfer
 * fails. The bytes are written through a writable that the browser puts in place when it closes, and read back
 * before the receipt is given. folder is a FileSystemDirectoryHandle with read and write permission.
 */
export async function store(folder, agreement, bytes, signal) {
  await direct.verify(bytes, agreement);
  if (await alreadySaved(folder, agreement)) return { again: true };
  signal?.throwIfAborted();
  const handle = await folder.getFileHandle(agreement.name, { create: true });
  const writable = await handle.createWritable({ mode: "exclusive" });
  try {
    // File System Access has no exclusive create. Recheck after taking the writer.
    if ((await handle.getFile()).size !== 0) throw new direct.Invalid("name_in_use", "This filename is now in use.");
    signal?.throwIfAborted();
    await writable.write(bytes);
    signal?.throwIfAborted();
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => {});
    throw error;
  }
  if (!(await alreadySaved(folder, agreement))) {
    throw new direct.Invalid("content_changed", "The saved file could not be checked.");
  }
  return { again: false };
}
