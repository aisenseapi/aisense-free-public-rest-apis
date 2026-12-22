// Offline checks for the file controls in the conversation. Same PLAYWRIGHT_MODULE and BROWSER_BIN
// as check-try-aamio-talk.cjs. The conversation tests exercise the full page with the real client.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || "playwright");
const web = fileURLToPath(new URL("../web/", import.meta.url));
const imports = readFileSync(path.join(web, "try-aamio.html"), "utf8").match(/<script type="importmap">[\s\S]*?<\/script>/)[0];
const origin = "https://attachments.invalid";
const browser = await chromium.launch({ executablePath: process.env.BROWSER_BIN || undefined, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true, serviceWorkers: "block" });
  const issues = [];
  page.on("pageerror", (error) => issues.push(error.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin) {
      if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: imports + "<main></main>" });
      const file = path.resolve(web, "." + url.pathname);
      if (file.startsWith(path.join(web, "assets") + path.sep)) return route.fulfill({ path: file });
    }
    issues.push("Unexpected request to " + url.origin);
    return route.abort();
  });
  await page.goto(origin);
  const passed = await page.evaluate(async () => {
    const { makeTalk, partyOf } = await import("/assets/try-aamio-talk.js");
    const { makeAttachments } = await import("/assets/try-aamio-attachments.js");
    const files = await import("/assets/try-aamio-files.js");
    const ok = [];
    function check(condition, label) {
      if (!condition) throw new Error(label);
      ok.push(label);
    }
    const a = { key: "A".repeat(43), w: "a".repeat(20), sealed: true };
    const b = { key: "B".repeat(42) + "A", w: "b".repeat(20), sealed: true };
    let peer = a;
    const out = [];
    let submitted;
    const talk = makeTalk({ id: "talk", name: "Test", exclusive: (fn) => () => { submitted = fn(); },
      canSendEmpty: () => chat.hasDraft(), onSend: () => chat.offer(peer),
      setText: (node, text) => { node.textContent = text; } });
    document.querySelector("main").append(talk.element);
    talk.element.hidden = false;
    talk.write(true);
    const chat = makeAttachments({
      talk, current: () => peer, label: () => "Saga B66", add: talk.add,
      send: async (party, body) => { out.push({ party, data: body.data }); },
    });
    const last = () => out.at(-1);
    function receive(body, from = a, extra = {}) {
      const json = { ...body, reply_to: from.w };
      const msg = { json, plain: JSON.stringify(json), verified: true, checked: true, encrypted: true,
        from: from.key, at: Date.now() / 1000, sha256: files.newId(), ...extra };
      return chat.receive(msg, partyOf(msg));
    }
    const frame = (data, ...args) => receive(files.message(data), ...args);
    const click = (name) => talk.tail().querySelector(".try-file-" + name).click();
    const status = () => talk.tail().querySelector(".try-file-status").textContent;
    const draft = () => document.querySelector("#talk-file-draft").textContent;
    async function waitFor(fn) {
      for (let i = 0; i < 60; i++) {
        if (fn()) return;
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      throw new Error("No progress. " + status());
    }
    const bytes = new TextEncoder().encode("Hello 🌊");
    const offer = await files.offer("demo.txt", bytes);
    const packet = await files.pack(bytes, offer);
    check(!receive({ text: "Ordinary line" }), "ordinary lines stay with the conversation");
    for (const invalid of [{ verified: false }, { checked: false }, { conflicting: true }, { sha256: "" }, { encrypted: false },
      { error: "failed" }, { at: Date.now() / 1000 - 600 }, { plain: "" }]) frame(offer, a, invalid);
    frame({ ...offer, name: "../oops" });
    frame({ ...offer, v: 3, provider: "webdav", size: 20_000 });
    check(!talk.lines().length && !out.length, "only valid, fresh, authenticated offers appear");
    frame(offer);
    frame(offer);
    frame(packet);
    frame(files.control("cancel", offer), b);
    check(talk.lines().length === 1 && !out.length && status().includes("Accept"), "replay and premature data ignored");
    check(status().includes("Direct by encrypted message"), "incoming small file identifies encrypted chat");
    peer = b;
    chat.refresh();
    click("accept");
    check(last().party.key === a.key && last().data.files.kind === "accept", "acceptance follows the offering key");
    frame(packet, b);
    frame({ ...packet, id: files.newId() });
    frame({ ...packet, sha256: "a".repeat(64) });
    check(status().includes("Waiting"), "wrong partner, ID and digest ignored");
    frame({ ...packet, base64: files.encodeBase64(new Uint8Array(bytes.length)) });
    await waitFor(() => last().data.files?.kind === "failed");
    check(!talk.tail().querySelector(".try-file-download"), "changed file has no download");
    const expiry = await files.offer("expired.txt", bytes);
    frame(expiry);
    const now = Date.now;
    Date.now = () => now() + 600_000;
    click("accept");
    Date.now = now;
    check(status().includes("expired") && out.length === 2, "a suspended tab cannot accept an expired offer");
    frame(await files.offer("no.txt", bytes));
    click("decline");
    check(last().data.files.kind === "decline" && !talk.tail().querySelector("button"), "decline closes the offer");

    const drop = new DataTransfer();
    drop.items.add(new File([bytes], "demo.txt"));
    talk.element.dispatchEvent(new DragEvent("drop", { dataTransfer: drop }));
    check(draft().includes("demo.txt · 10 bytes") && draft().includes("Saga B66 sees the name, size and checksum")
      && draft().includes("Direct by encrypted message") && !document.querySelector("#talk-file-approve"),
    "direct preview discloses the metadata and recipient before Send");
    await chat.offer(b);
    const outgoing = last().data.files;
    check(outgoing.kind === "offer" && !outgoing.base64 && last().party.key === b.key, "drop sends only an offer");
    const accept = files.control("accept", outgoing);
    frame(accept, a);
    frame({ ...accept, v: 3 }, b);
    frame(accept, b, { checked: false });
    check(status().includes("Waiting"), "no upload for a wrong or unverified acceptance");
    frame(accept, { ...b, w: "c".repeat(20) });
    frame(accept, b);
    await waitFor(() => last().data.files?.kind === "data");
    check(out.filter((sent) => sent.data.files.kind === "data").length === 1, "duplicate acceptance sends one packet");
    check(last().party.w === "c".repeat(20), "signed acceptance updates the reply address");
    const receipt = { data: { file_received: { v: outgoing.v, id: outgoing.id, sha256: outgoing.sha256 } } };
    receive(receipt, a);
    check(status().startsWith("Sent"), "receipt pinned to the recipient");
    receive(receipt, b);
    check(status() === "Received and checked. Your partner can now download it.", "receipt describes browser verification");
    const big = new DataTransfer();
    big.items.add(new File([new Uint8Array(files.LIMIT + 1)], "large.jpg"));
    talk.element.dispatchEvent(new DragEvent("drop", { dataTransfer: big }));
    check(draft().includes("large.jpg · 16.001 KiB") && draft().includes("AI SENSE Storage sees IP addresses, sizes and times")
      && draft().includes("encrypted file") && draft().includes("24 hours or 3 downloads")
      && !document.querySelector("#talk-file-approve").checked, "storage terms visible before sender opts in");
    const count = out.length;
    await chat.offer(b).then(() => { throw new Error("Offered without consent"); }, () => {});
    check(out.length === count && chat.hasDraft(), "no storage offer before approval");
    document.querySelector("#talk-file-approve").click();
    await chat.offer(b);
    const storageOffer = last().data.files;
    click("cancel");
    frame(files.protocol(storageOffer.size).control("accept", storageOffer), b);
    check(last().data.files.kind === "cancel" && status().includes("Cancelled"), "late approval cannot revive a cancelled upload");
    const previous = out.length;
    const incoming = await files.protocol(2 ** 20).offer("photo.jpg", new Uint8Array(2 ** 20));
    frame(incoming);
    check(talk.tail().textContent.includes("photo.jpg · 1 MiB") && status().includes("AI SENSE Storage")
      && status().includes("24 hours or 3 downloads") && out.length === previous, "recipient sees storage terms before approval");
    click("decline");
    talk.element.dispatchEvent(new DragEvent("drop", { dataTransfer: big }));
    check(!document.querySelector("#talk-file-approve").checked, "even the same file needs fresh approval");
    // A failed replacement must never leave the last file ready to go with the next Send.
    const choose = (recipient) => { peer = recipient; chat.refresh(); };
    const dropped = (...files) => {
      const transfer = new DataTransfer();
      for (const file of files) transfer.items.add(file);
      talk.element.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer }));
    };
    const approve = () => document.querySelector("#talk-file-approve").click();
    const old = new File([new Uint8Array(files.LIMIT + 1)], "old.jpg", { type: "image/jpeg" });
    const small = new File([bytes], "other.txt");
    const pick = (file) => {
      const transfer = new DataTransfer();
      if (file) transfer.items.add(file);
      const picker = document.querySelector("#talk-file");
      picker.files = transfer.files;
      picker.dispatchEvent(new Event("change"));
    };
    approve();
    pick();
    check(chat.hasDraft() && document.querySelector("#talk-file-approve").checked, "cancel keeps the file and its approval");
    const plain = new DataTransfer();
    plain.setData("text/plain", "Hi");
    const textPaste = new ClipboardEvent("paste", { clipboardData: plain, cancelable: true });
    talk.field.dispatchEvent(textPaste);
    check(!textPaste.defaultPrevented && document.querySelector("#talk-file-approve").checked, "plain text paste keeps the draft");
    choose(a);
    dropped(small);
    const picker = document.querySelector("#talk-file");
    picker.addEventListener("click", (event) => event.preventDefault());
    picker.nextElementSibling.click();
    choose(b);
    pick(new File([bytes], "../bad.txt"));
    check(draft().includes("large.jpg") && document.querySelector("#talk-file-approve").checked,
      "a picker opened for a different recipient cannot remove this draft");
    const pasted = new DataTransfer();
    pasted.items.add(new File([new Uint8Array(files.MAX_BYTES + 1)], "too-large.png", { type: "image/png" }));
    talk.field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: pasted, cancelable: true }));
    const pending = out.length;
    talk.form.querySelector('[type="submit"]').click();
    check(submitted instanceof Promise, "the Send handler actually ran");
    await submitted;
    check(out.length === pending && !chat.hasDraft() && !draft() && !document.querySelector("#talk-file-approve"),
      "Send cannot offer the previously approved file after an oversized paste");
    choose(a);
    check(draft().includes("other.txt"), "replacement failure leaves another recipient's draft alone");
    choose(b);
    dropped(old);
    check(!document.querySelector("#talk-file-approve").checked, "new choice does not inherit stale approval");
    approve();
    pick(new File([bytes], "../bad.txt"));
    check(!chat.hasDraft(), "invalid picker filename removes the old file");
    dropped(small);
    dropped(old, small);
    check(!chat.hasDraft(), "invalid multiple drop removes the old file");
    const max = new File([new Uint8Array(files.MAX_BYTES)], "max.bin");
    for (const letter of ["C", "D", "E"]) {
      choose({ ...b, key: letter.repeat(42) + "A" });
      dropped(max);
    }
    choose(b);
    dropped(old);
    approve();
    dropped(max);
    check(!chat.hasDraft() && talk.out.textContent.includes("another attachment"), "over-budget replacement removes the old approval");
    choose(a);
    check(draft().includes("other.txt"), "cache rejection leaves the other draft intact");
    choose(b);
    dropped(old);
    for (let i = 0; i < 6; i++) frame(await files.offer("file" + i, bytes));
    check(document.querySelectorAll(".try-file-accept").length === 4, "pending offers bounded");
    chat.clear();
    check(!document.querySelector(".try-file-accept") && !chat.hasDraft(), "clear closes old offers and drafts");
    const good = await files.offer("mobile.txt", bytes);
    frame(good);
    click("accept");
    frame(await files.pack(bytes, good));
    await waitFor(() => last().data.file_received);
    check(last().data.file_received.id === good.id, "verified bytes produce chat receipt");
    check(status().includes("Download before you reload or close this tab"), "download lifetime is clear");
    return ok;
  });
  for (let i = 0; i < 2; i++) {
    const [download] = await Promise.all([page.waitForEvent("download", { timeout: 5000 }), page.tap(".try-file-download")]);
    assert.equal(download.suggestedFilename(), "mobile.txt");
    assert.equal(readFileSync(await download.path(), "utf8"), "Hello 🌊");
  }
  assert.deepEqual(issues, []);
  console.log(passed.length, "attachment checks and two mobile downloads passed.");
} finally {
  await browser.close();
}
