// aamio-files version 1 in the browser, for https://aisense.no/try-aamio.
//
// The format is aamio-files/core 0.4.6, copied unchanged from npm into assets/aamio/aamio-files-0.4.6 (versions and
// checksums in assets/aamio/SOURCES.txt). The Node add-on does its own work with the same functions, and the vectors
// the Python edition writes hold the editions and the core to the same answers, so this page refuses the offers and
// packets the editions refuse, with the same reasons. The core's entryOf turns a message from this page's aamio client
// into the entry frameOfEntry reads.
//
// What is here is only the page's: where an answer goes, and writing a taken file to a folder the visitor chose.
// Nothing here touches the network.

import { Invalid, message } from "./aamio/aamio-files-0.4.6/core.js";

export * from "./aamio/aamio-files-0.4.6/core.js";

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
  return { ...message(frame), reply_to: replyTo };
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
