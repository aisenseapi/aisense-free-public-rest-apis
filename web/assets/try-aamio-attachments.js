// Files in an open conversation. The existing sealed inbox carries aamio-files offers and answers.
// No new presence, folder permission or storage request is needed to see an offer.
import * as files from "./try-aamio-files.js?v=20261225a";
import { failure, mark, region, t, together } from "./try-aamio-words.js?v=20261228d";

const WAIT = 180_000;
const MAX_ACTIVE = 4; // per direction, in particular on a phone with several senders
const CACHE_BYTES = 4 * files.MAX_BYTES;
const STORAGE = mark("AI SENSE Storage sees IP addresses, sizes and times. It keeps the encrypted file for up to 24 hours or 3 downloads.");
const REMOVES = mark("When your partner's device confirms receipt, this tab tries to delete the encrypted copy from Storage.");
const DIRECT = mark("Direct by encrypted message.");
const privateLine = (to) => Boolean(to?.key && to.sealed && files.ADDRESS.test(to.w));
const item = (tag, className, props = {}) => Object.assign(document.createElement(tag), { className, ...props });
const button = (textContent, onclick, extra = "") => item("button", "try-small-button " + extra, { type: "button", textContent, onclick });

function summary({ name, size }) {
  if (size < 1024) return `${name} · ${size === 1 ? t("1 byte") : t("{n} bytes", { n: size })}`;
  const mib = size >= 1024 * 1024;
  const amount = size / (mib ? 1024 * 1024 : 1024);
  // Keep a file just over the direct limit distinct from one of exactly 16 KiB.
  const digits = !mib && size > files.LIMIT && amount < 16.1 ? 3 : 1;
  return `${name} · ${amount.toLocaleString(region(), { maximumFractionDigits: digits })} ${mib ? "MiB" : "KiB"}`;
}

// A download always needs a tap. No HTML or other incoming file is opened or rendered by the conversation.
function download(name, bytes) {
  const file = new Blob([bytes], { type: "application/octet-stream" });
  const press = button(t("Download"), () => {
    press.dataset.taken = "true";
    const href = URL.createObjectURL(file);
    const link = item("a", "", { href, download: name, hidden: true });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 60_000);
  }, "try-file-download");
  return press;
}

export function makeAttachments({ talk, current, label, send, add, describe }) {
  const drafts = new Map();
  const active = new Map();
  const downloads = new Map();
  const seen = new Set();
  const attach = item("button", "try-talk-tool", { id: "talk-attach", type: "button", title: t("Attach a file") });
  const menu = item("div", "try-file-actions", { id: "talk-files-menu", hidden: true });
  const preview = item("div", "try-file-draft", { id: "talk-file-draft", hidden: true });
  attach.setAttribute("aria-label", attach.title);
  attach.setAttribute("aria-controls", menu.id);
  attach.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M21 11.5 12.6 20a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.6L9.8 17A2 2 0 0 1 7 14.2l8.4-8.4"/></svg>';
  talk.form.prepend(attach);
  talk.form.before(menu, preview);

  function openMenu(open) {
    menu.hidden = !open;
    attach.setAttribute("aria-expanded", String(open));
    if (open) {
      menu.querySelector("button").focus({ preventScroll: true });
      talk.form.scrollIntoView({ block: "nearest" });
    }
  }
  attach.onclick = () => openMenu(menu.hidden);
  document.addEventListener("click", (event) => {
    if (!attach.contains(event.target) && !menu.contains(event.target)) openMenu(false);
  });
  talk.element.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !menu.hidden) {
      openMenu(false);
      attach.focus();
    }
  });

  // Once the conversation drops an old line, let go of the bytes too. Keep recent downloads
  // available without holding up to 200 large files in a mobile tab.
  function trimDownloads() {
    let left = CACHE_BYTES;
    for (const [status, { actions, size }] of [...downloads].reverse()) {
      if (!talk.element.contains(status)) downloads.delete(status);
      else if (size > left) {
        actions.replaceChildren();
        status.textContent = t("Download expired. Ask for the file again.");
        downloads.delete(status);
      } else left -= size;
    }
  }

  let selected = null;
  function refresh() {
    trimDownloads();
    const to = current();
    if (selected !== to?.key) openMenu(false);
    selected = to?.key;
    attach.hidden = !privateLine(to);
    const draft = !attach.hidden && drafts.get(selected);
    preview.hidden = !draft;
    preview.replaceChildren();
    if (!draft) return;
    const row = item("div", "try-file-actions");
    row.append(item("span", "", { textContent: summary(draft.file) }), button(t("Remove"), () => {
      drafts.delete(to.key);
      refresh();
    }));
    const large = draft.file.size > files.LIMIT;
    const first = t("{name} sees the name, size and checksum first. The file waits for acceptance.", { name: label(to) });
    preview.append(row, item("div", "try-file-status", { textContent: together(first, ...(large ? [t(STORAGE), t(REMOVES)] : [t(DIRECT)])) }));
    if (large) {
      const consent = item("label", "try-file-consent");
      const check = item("input", "", { type: "checkbox", checked: draft.approved, id: "talk-file-approve" });
      check.onchange = () => { draft.approved = check.checked; };
      consent.append(check, " ", t("I approve AI SENSE Storage for this file."));
      preview.append(consent);
    }
  }

  // A failed replacement should never leave Send pointing at an earlier file.
  // An empty picker is a cancellation, not an attempt to replace anything.
  function rejectReplacement(to, reason) {
    if (privateLine(to) && to.key === current()?.key && drafts.delete(to.key)) {
      refresh();
      reason = together(reason, t("The previous attachment was removed."));
    }
    talk.say(reason, "is-bad");
  }

  // Pin the choice to the key shown when opening the picker or clipboard prompt. Neither selecting a
  // file nor switching recipients sends it. A fresh choice always requires fresh storage consent.
  function stage(to, file) {
    if (!file) return;
    openMenu(false);
    if (!privateLine(to) || to.key !== current()?.key) {
      talk.say(t("Choose a private contact first, then attach the file."), "is-bad");
      return;
    }
    try {
      files.nameOnDisk(file.name);
      files.protocol(file.size);
    } catch (error) {
      rejectReplacement(to, describe(error));
      return;
    }
    const otherDrafts = [...drafts].reduce((n, [key, draft]) => key === to.key ? n : n + draft.file.size, 0);
    if (file.size + otherDrafts > CACHE_BYTES) {
      rejectReplacement(to, t("Send or remove another attachment before adding this one."));
      return;
    }
    drafts.set(to.key, { file, approved: false });
    talk.say("");
    refresh();
    talk.form.scrollIntoView({ block: "nearest" });
  }
  function picker(id, text, photo = false) {
    const input = item("input", "", { id, type: "file", hidden: true });
    if (photo) {
      input.accept = "image/*";
      input.setAttribute("capture", "environment");
    }
    let to;
    menu.append(input, button(text, () => {
      to = current();
      openMenu(false);
      input.click();
    }));
    input.oncancel = () => { to = null; };
    input.onchange = () => {
      stage(to || current(), input.files[0]);
      input.value = "";
      to = null;
    };
  }
  picker("talk-file", t("Choose file"));
  picker("talk-photo", t("Take photo"), true);
  if (navigator.clipboard?.read) menu.append(button(t("Paste image"), async () => {
    const to = current();
    openMenu(false);
    try {
      for (const entry of await navigator.clipboard.read()) {
        const type = entry.types.find((kind) => /^image\/(png|jpeg|webp|gif)$/.test(kind));
        if (!type) continue;
        const image = await entry.getType(type);
        stage(to, new File([image], "image." + type.slice(6), { type }));
        return;
      }
      talk.say(t("There is no image to paste."), "is-bad");
    } catch {
      talk.say(t("Paste an image in the message field or choose a file."), "is-bad");
    }
  }));
  talk.field.addEventListener("paste", (event) => {
    const list = event.clipboardData?.files;
    if (!list?.length) return;
    event.preventDefault();
    if (list.length > 1) rejectReplacement(current(), t("Choose one file at a time."));
    else if (!list[0].type.startsWith("image/")) rejectReplacement(current(), t("Paste an image or choose a file."));
    else stage(current(), list[0]);
  });
  for (const type of ["dragover", "drop"]) talk.element.addEventListener(type, (event) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    if (type === "drop") {
      const list = event.dataTransfer.files;
      if (list.length === 1) stage(current(), list[0]);
      else if (list.length) rejectReplacement(current(), t("Choose one file at a time."));
    }
  });
  refresh();

  function full(mine) {
    return [...active.values()].filter((job) => job.mine === mine).length >= MAX_ACTIVE;
  }
  function show(job, words, ...actions) {
    job.status.textContent = words;
    job.actions.replaceChildren(...actions);
    job.actions.hidden = actions.length === 0;
    talk.settle();
  }
  function finish(job, words, ...actions) {
    if (job.stop.signal.aborted) return;
    clearTimeout(job.timer);
    active.delete(job.id);
    job.stop.abort();
    show(job, words, ...actions);
  }
  // For the sender of a large file, when the partner fetches the encrypted copy no more or was never told where it is.
  // Without an answer it is left until it expires, since the partner may still be fetching it.
  async function clearCopy(job) {
    if (!job.packet || !job.options) return;
    const gone = await files.removeCopy(job.packet);
    show(job, together(job.status.textContent, t(gone ? mark("The encrypted copy in Storage is deleted.") : mark("The encrypted copy may stay in Storage for up to 24 hours."))));
  }
  function answered(job, words) {
    finish(job, words);
    clearCopy(job);
  }
  function step(job, phase, words, ...buttons) {
    job.phase = phase;
    job.until = Date.now() + WAIT;
    clearTimeout(job.timer);
    job.timer = setTimeout(() => finish(job, t(job.sent ? mark("Sent. Receipt unconfirmed.") : mark("Transfer expired."))), WAIT);
    show(job, words, ...buttons);
  }
  function live(job) {
    if (!talk.element.contains(job.status) || Date.now() >= job.until) finish(job, t("Transfer expired."));
    return !job.stop.signal.aborted;
  }
  function begin(party, offer, mine, at) {
    const line = add({ mine, party, at, text: summary(offer), id: "file:" + offer.id });
    line.words = () => summary(offer);
    const status = item("div", "try-file-status");
    const actions = item("div", "try-file-actions");
    status.setAttribute("role", "status");
    line.querySelector(".try-talk-words").after(status, actions);
    const job = { id: party.key + ":" + offer.id, mine, party, offer, status, actions,
      stop: new AbortController(), wire: files.protocol(offer.size) };
    active.set(job.id, job);
    seen.add(job.id);
    // Neither the bytes nor a transfer outlive the page.
    line.extra = () => ({ file: active.has(job.id) ? t("The transfer stopped when the page closed.")
      : downloads.has(status) ? t("File checked. Files are not kept here, so ask for it again.") : status.textContent });
    return job;
  }
  const control = (job, kind) => send(job.party, files.message(job.wire.control(kind, job.offer)));
  const stopButton = (job, kind = "cancel") => button(t(kind === "decline" ? mark("Decline") : mark("Cancel")), () => {
    if (!live(job)) return;
    finish(job, t(kind === "decline" ? mark("Declined.") : mark("Cancelled.")));
    control(job, kind).catch(() => show(job, t("Stopped here. Could not notify your partner.")));
  }, "try-file-" + kind);

  // The sender's review is the draft next to Send. Hold the File, not its contents, while waiting.
  async function offer(to) {
    const draft = drafts.get(to.key);
    if (!privateLine(to) || !draft) throw failure("Choose a private contact and attach a file.");
    if (full(true)) throw failure("Finish a transfer before offering another file.");
    const { file, approved } = draft;
    if (file.size > files.LIMIT && !approved) throw failure("Approve AI SENSE Storage for this file first.");
    const wire = files.protocol(file.size);
    const frame = await wire.offer(file.name, new Uint8Array(await file.arrayBuffer()));
    if (drafts.get(to.key) !== draft || draft.approved !== approved) throw failure("The attachment changed. Check it and try again.");
    const job = begin(to, frame, true);
    job.file = file;
    step(job, "offered", t("Offering file…"));
    try {
      if (frame.v === 3) job.options = files.approveStorage(frame, to.key, job.stop.signal);
      await send(to, files.message(frame));
    } catch (error) {
      finish(job, t("Could not offer the file."));
      throw error;
    }
    if (drafts.get(to.key) === draft) drafts.delete(to.key);
    refresh();
    if (live(job) && job.phase === "offered") show(job, t("Waiting for acceptance…"), stopButton(job));
  }

  async function accept(job) {
    if (!live(job) || job.phase !== "review") return;
    try {
      if (job.offer.v === 3) job.options = files.approveStorage(job.offer, job.party.key, job.stop.signal);
      step(job, "accepted", t("Waiting for the file…"), stopButton(job));
      await control(job, "accept");
    } catch {
      finish(job, t("Could not accept the file. Ask for a new offer."));
    }
  }
  async function transmit(job) {
    step(job, "packing", t(job.options ? mark("Encrypting and uploading…") : mark("Preparing file…")), stopButton(job));
    try {
      const bytes = new Uint8Array(await job.file.arrayBuffer());
      if (!live(job)) return;
      const packet = job.packet = await job.wire.pack(bytes, job.offer, job.options);
      if (!live(job)) {
        clearCopy(job);
        return;
      }
      // Arm the receipt before sending. A reply can arrive before the original POST returns.
      step(job, "receipt", t("Sending file…"));
      await send(job.party, files.message(packet));
      job.sent = true;
      if (live(job)) show(job, t("Sent. Waiting for receipt…"));
    } catch {
      if (!live(job)) return;
      finish(job, t("Could not send the file."));
      await control(job, "cancel").catch(() => {});
    }
  }
  async function take(job, packet) {
    step(job, "checking", t(job.options ? mark("Downloading and checking…") : mark("Checking file…")), stopButton(job));
    try {
      const opened = await job.wire.unpack(job.offer, packet, job.options);
      if (!live(job)) return;
      downloads.set(job.status, { actions: job.actions, size: job.offer.size });
      trimDownloads();
      finish(job, t("File checked. Download before you reload or close this tab."), download(job.offer.name, job.options ? opened : opened.bytes));
    } catch {
      if (!live(job)) return;
      finish(job, t("Could not receive and check the file."));
      await control(job, "failed").catch(() => {});
      return;
    }
    // A browser download cannot confirm a write to disk. Leave the protocol's "saved" receipt to
    // the folder-based Files view. The chat receipt only confirms the bytes after verification.
    const { v, id, sha256 } = job.offer;
    await send(job.party, { text: "File received and checked.", data: { file_received: { v, id, sha256 } } })
      .catch(() => { job.status.textContent = t("File checked. Receipt failed. Download before closing this tab."); });
  }

  // Keep malformed, unsealed, replayed and out-of-order file messages out of the text conversation.
  // The files adapter requires local signature verification by the SDK and checks the peer and transfer.
  function receive(message, party) {
    const data = message.json?.data;
    if (!data || (!Object.hasOwn(data, "files") && !Object.hasOwn(data, "file_received"))) return false;
    if (!privateLine(party) || message.conflicting) return true;
    const entry = files.entryOf(message, seen);
    const body = files.verifiedBody(entry, party.key);
    if (!body || files.replyAddress(entry) !== party.w) return true;
    const offered = files.matchingFrame(entry, party.key, ["offer"]);
    if (offered) {
      try { files.inspectOffer(offered); } catch { return true; }
      if (seen.has(party.key + ":" + offered.id) || (offered.v === 3 && offered.provider !== "aisense")) return true;
      if (!Number.isFinite(message.at) || Date.now() - message.at * 1000 > WAIT || full(false)) return true;
      seen.add(message.sha256);
      const job = begin(party, offered, false, message.at);
      step(job, "review", offered.v === 3 ? t(STORAGE) : together(t(DIRECT), t("Accept this file?")),
        button(t(offered.v === 3 ? mark("Approve and accept") : mark("Accept")), () => accept(job), "try-file-accept"),
        stopButton(job, "decline"));
      return true;
    }
    const receipt = body.data?.file_received;
    const id = receipt?.id ?? body.data?.files?.id;
    if (typeof id !== "string") return true;
    const job = active.get(party.key + ":" + id);
    if (!job || !live(job)) return true;
    if (receipt) {
      if (job.phase === "receipt" && Object.keys(receipt).length === 3 && receipt.v === job.offer.v && receipt.sha256 === job.offer.sha256) {
        seen.add(message.sha256);
        answered(job, t("Your partner's device received and checked the file. They can now save it."));
      }
      return true;
    }
    const frame = files.matchingFrame(entry, party.key, ["accept", "decline", "cancel", "data", "failed", "saved"], job.offer);
    if (!frame) return true;
    if (frame.kind === "cancel") answered(job, t("Your partner cancelled."));
    else if (frame.kind === "decline" && job.phase === "offered") finish(job, t("Declined. No file content sent."));
    else if (frame.kind === "accept" && job.phase === "offered") {
      // A partner can answer from a newer inbox. The frame has already matched the original key.
      job.party = party;
      transmit(job);
    } else if (frame.kind === "data" && job.phase === "accepted") {
      job.party = party;
      take(job, frame);
    } else if (frame.kind === "failed" && job.phase === "receipt") answered(job, t("Your partner could not receive the file."));
    else if (frame.kind === "saved" && job.phase === "receipt") answered(job, t("Saved by your partner."));
    else return true;
    seen.add(message.sha256);
    return true;
  }

  return {
    refresh, offer, receive,
    // A file's line that was kept says how the transfer ended.
    again(line, words) {
      line.querySelector(".try-talk-words").after(item("div", "try-file-status", { textContent: words }));
      line.extra = () => ({ file: words });
    },
    // A file that waits to be sent or downloaded, or is on its way, goes with the page.
    holds: () => drafts.size + active.size > 0 || [...downloads.values()].some(({ actions }) => actions.querySelector(".try-file-download:not([data-taken])")),
    hasDraft: () => privateLine(current()) && drafts.has(current().key),
    clear() {
      for (const job of active.values()) finish(job, t("Stopped."));
      drafts.clear();
      downloads.clear();
      seen.clear();
      openMenu(false);
      refresh();
    },
  };
}
