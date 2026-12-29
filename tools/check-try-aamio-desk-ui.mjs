// Offline browser test. Real keys, QR and sealed packets. Simulated network, camera and clipboard.
// Same PLAYWRIGHT_MODULE and BROWSER_BIN as check-try-aamio-links.cjs.
import assert from "node:assert/strict";
import { createRequire, register } from "node:module";
import { createHash, randomFillSync } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setTimeout as pause } from "node:timers/promises";
import { readFileSync } from "node:fs";
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || "playwright");
const web = new URL("../web/", import.meta.url);
const origin = "https://desk-preview.invalid";
const errors = [];
const inboxes = new Map();
const ends = new Map();
const scopePosts = [];
const sent = [];
let scope;
const scopeOf = (key) => {
  const bytes = createHash("sha256").update("aamio-scope-v1\n" + key).digest();
  const bits = [...bytes].map((n) => n.toString(2).padStart(8, "0")).join("");
  return bits.slice(0, 100).match(/.{5}/g).map((n) => "abcdefghijklmnopqrstuvwxyz234567"[parseInt(n, 2)]).join("");
};
// The same client as the page, for a stranger who read the knock on the board and writes to the visitor's inbox first.
const imports = JSON.parse(readFileSync(new URL("try-aamio.html", web), "utf8").match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;
const nodeImports = Object.fromEntries(["aamio", "tweetnacl"].map((name) => [name, new URL(imports[name].slice(1), web).href]));
register("data:text/javascript," + encodeURIComponent(`
  const imports = ${JSON.stringify(nodeImports)};
  export function resolve(specifier, context, next) {
    return Object.hasOwn(imports, specifier) ? { shortCircuit: true, url: imports[specifier] } : next(specifier, context);
  }
`));
const { default: nacl } = await import("tweetnacl");
nacl.setPRNG((bytes, count) => randomFillSync(bytes, 0, count));
const { Aamio, Keys, hashPrefix } = await import("aamio");
const strangerFetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url);
  const [, w, action] = url.pathname.split("/");
  const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
  if (action === "gate") return reply({});
  const inbox = inboxes.get(w);
  if ((init.method || "GET").toUpperCase() !== "POST" || !inbox) return reply({ error: "unexpected" }, 404);
  const headers = new Headers(init.headers);
  const from = headers.get("x-key");
  if (!inbox.allow.includes("*") && !inbox.allow.includes(from)) return reply({ error: "This inbox names its writers." }, 403);
  const body = String(init.body);
  inbox.messages.push({ body, seq: inbox.messages.length + 1, from, sig: headers.get("x-sig"), sha256: createHash("sha256").update(body).digest("hex") });
  return reply({ seq: inbox.messages.length }, 201);
};
const now = () => Math.floor(Date.now() / 1000);
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET, PUT, POST, DELETE" };
async function serve(route) {
  const req = route.request();
  const url = new URL(req.url());
  const path = url.pathname;
  if (url.origin === origin) {
    const file = new URL(path === "/try-aamio" ? "try-aamio.html" : path.slice(1), web);
    if (!file.href.startsWith(web.href) || !existsSync(file)) return route.abort();
    return route.fulfill({ path: fileURLToPath(file) });
  }
  if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
  const json = (data, status = 200) => route.fulfill({ headers: cors, status, json: data });
  const headers = req.headers();
  if (url.origin === "https://board.aamio.at") {
    if (path === "/.well-known/aamio-board.json") return json({});
    if (path === "/find") {
      const query = req.postDataJSON();
      if (!query.scope_key || query.kind !== "need") throw new Error("expected a scoped read");
      const watched = scopeOf(query.scope_key);
      await pause(100);
      const posts = scopePosts.slice(query.after).filter((post) => post.scope === watched).reverse();
      return json({ scope: watched, next: scopePosts.length, posts });
    }
    if (path === "/" && req.method() === "POST") {
      const post = req.postDataJSON();
      if (post.scope !== scope || !headers["x-sig"] || !headers["x-key"]) throw new Error("expected a signed knock for this desk");
      // As the board does: an inbox that names its writers cannot take answers from those who read the post.
      if (inboxes.get(post.w)?.allow.length && !inboxes.get(post.w).allow.includes("*")) return json({ error: 'The reply address only accepts 1 named key, so nobody who reads this post could answer it. A board post is an invitation to strangers. Open the inbox with X-Allow: * instead.' }, 409);
      const seq = scopePosts.length + 1;
      const record = { ...post, key: headers["x-key"], id: "abcdefgh"[seq-1].repeat(20), seq, expire_at: now() + post.ttl };
      scopePosts.push(record);
      return json(record, 201);
    }
  }
  if (url.origin === "https://aamio.at") {
    const [, w, action, after] = path.split("/");
    if (req.method() === "PUT") {
      const allow = headers["x-allow"]?.split(",") || [];
      inboxes.set(w, { allow, messages: [] });
      ends.set(w, now() + Number(headers["x-ttl"]));
      return json({ allow, expire_at: ends.get(w) }, 201);
    }
    if (req.method() === "DELETE") {
      inboxes.delete(w);
      return json({});
    }
    if (action === "gate") return inboxes.has(w) ? json({}) : json({ error: "No thread" }, 404);
    const inbox = inboxes.get(w);
    if (!inbox) return json({ error: "No such inbox" }, 410);
    if (action === "after") {
      await pause(75);
      return json({ exists: true, messages: inbox.messages.slice(Number(after)), next: inbox.messages.length });
    }
    if (req.method() === "POST") {
      const body = req.postData();
      const from = headers["x-key"];
      assert.ok(inbox.allow.includes("*") || inbox.allow.includes(from));
      assert.equal(JSON.parse(body).e2ee, "nacl.box.v1");
      const seq = inbox.messages.length + 1;
      inbox.messages.push({ body, seq, from, sig: headers["x-sig"], sha256: createHash("sha256").update(body).digest("hex") });
      sent.push({ from, w });
      return json({ seq }, 201);
    }
  }
  return route.abort();
}

// On the screen by itself: below the site header and above the bottom edge. The page may still be on its way there.
async function inSight(page, ...selectors) {
  await page.waitForFunction((all) => all.every((selector) => {
    const box = [...document.querySelectorAll(selector)].pop().getBoundingClientRect();
    return box.height > 0 && box.bottom <= innerHeight + 1 && box.top >= document.querySelector(".site-header").getBoundingClientRect().bottom - 1;
  }), selectors, { timeout: 2500 }).catch(() => { throw new Error(selectors.join(" and ") + " should be on the screen by themselves"); });
}

// Feed the host's actual canvases through the camera without requesting a hardware device.
async function camera(page, images) {
  await page.evaluate(async (pictures) => {
    const frame = document.createElement("canvas");
    frame.width = frame.height = 392;
    const codes = await Promise.all(pictures.map(async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return image;
    }));
    let current = codes.length - 1;
    window.showCode = (n) => { current = n; };
    navigator.mediaDevices.getUserMedia = async () => {
      const stream = frame.captureStream(5);
      window.track = stream.getVideoTracks()[0];
      const timer = setInterval(() => {
        if (stream.active) frame.getContext("2d").drawImage(codes[current], 0, 0, 392, 392);
        else clearInterval(timer);
      }, 75);
      return stream;
    };
  }, images);
}

// Inspect the displayed canvas, including the four-module quiet zone on each side.
async function deskImage(page, style = "rounded") {
  const canvas = page.locator("canvas#desk-qr[data-style=" + style + "]");
  await canvas.waitFor();
  const image = await canvas.evaluate(async (canvas) => {
    await import("/assets/aamio/qrcode-jsqr-1.4.0/jsQR.js");
    const { width, height } = canvas;
    const { data } = canvas.getContext("2d").getImageData(0, 0, width, height);
    const code = (window.originalReader || window.jsQR)(data, width, height);
    if (!code || width !== height) return null;
    const border = Math.floor(4 * width / (17 + 4 * code.version + 8));
    let whiteBorder = border > 0;
    let blue = false;
    let monochrome = true;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = 4 * (y * width + x);
      const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
      if (x < border || y < border || x >= width - border || y >= height - border) {
        if (r !== 255 || g !== 255 || b !== 255 || a !== 255) whiteBorder = false;
      }
      if (b > r + 30 && b > g && a === 255) blue = true;
      if (r !== g || g !== b || (r !== 0 && r !== 255) || a !== 255) monochrome = false;
    }
    return { link: code.data, whiteBorder, blue, monochrome };
  });
  assert.ok(image && image.link === await page.inputValue("#desk-link"), "QR decodes to the exact signed link");
  assert.ok(image.whiteBorder, "the quiet zone is opaque white");
  assert.ok(style === "rounded" ? image.blue : image.monochrome, "the desk QR has the expected colors");
  return image.link;
}

const browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_BIN || undefined });
try {
  const pages = [];
  for (const [width, height, locale = "en-US"] of [[1100, 820], [360, 820], [420, 820], [320, 568, "nb-NO"]]) {
    const page = await browser.newPage({ viewport: { width, height }, locale, serviceWorkers: "block" });
    page.setDefaultTimeout(6000);
    page.setDefaultNavigationTimeout(20000);
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", async (route) => {
      try { await serve(route); }
      catch (error) {
        if (!page.isClosed() && !route.request().failure()) errors.push(error.message);
        await route.abort().catch(() => {});
      }
    });
    pages.push(page);
  }
  const [host, visitor, second, mobile] = pages;
  await host.addInitScript(() => {
    navigator.clipboard.writeText = async (text) => { window.copied = text; };
    navigator.share = async (data) => { window.shared = data.url; };
  });
  await host.goto(origin + "/try-aamio#live-desk");
  await visitor.goto(origin + "/try-aamio#qrcast");
  await second.goto(origin + "/try-aamio#qrcast");
  await host.waitForFunction(() => window.__tryAamioLoaded === true);
  // What a tab writes, before it is sealed.
  for (const page of [host, visitor]) await page.evaluate(async () => {
    const { Aamio } = await import("aamio");
    const { send } = Aamio.prototype;
    window.wrote = [];
    Aamio.prototype.send = function (w, body, options) {
      window.wrote.push(typeof body === "string" ? JSON.parse(body) : body);
      return send.call(this, w, body, options);
    };
  });
  // Whether the browser would ask before this tab is closed.
  const asks = (page) => page.evaluate(() => !dispatchEvent(new Event("beforeunload", { cancelable: true })));
  assert.ok(!await asks(host));
  await host.click("#desk-open");
  assert.ok(await asks(host), "a desk is open");
  assert.ok(await host.isVisible("#desk-qr") && await host.isVisible("#desk-copy"));
  assert.ok(await host.isHidden("#qr-card") && await host.isHidden("#qr-proof"));
  assert.equal(await host.locator("#desk canvas:visible").count(), 1);
  const original = await deskImage(host);
  assert.match(original, /^https:\/\/aisense\.no\/try-aamio#desk1=[a-z2-7]{20}\.\d{10}\.[\w-]{43}\.[\w-]{86}$/);
  await host.click("#desk-copy");
  assert.ok(await host.evaluate((link) => window.copied === link, original), "Copy shares the same link");
  await host.click("#desk-share");
  assert.ok(await host.evaluate((link) => window.shared === link, original), "Share uses the same link");
  // Older readers can still use the signed pair. Its fields must match the single link.
  await host.click("#desk-advanced > summary");
  assert.ok(await host.locator("#desk-link").evaluate((field) => field.readOnly));
  const card = await host.inputValue("#qr-card-text");
  scope = card.split("/")[1].split("?")[0];
  const proof = await host.inputValue("#qr-proof-text");
  assert.equal(proof.length, 105);
  const [address, expiry, key, signature] = new URL(original).hash.slice("#desk1=".length).split(".");
  assert.equal(card, "aamio:scope/" + address + "?n=live-desk&t=" + expiry + "&k=" + key);
  assert.equal(proof, "aamio:card-proof/1/" + signature);
  assert.ok(await host.isVisible("#qr-card") && await host.isVisible("#qr-proof") && await host.isVisible("#desk-visitors"));
  const images = await host.evaluate(() => ["qr-card", "qr-proof"].map((id) => document.getElementById(id).toDataURL()));
  await host.click("#desk-advanced > summary");
  await visitor.click("#qr-paste > summary");
  await visitor.fill("#qr-input-card", card.replace("live-desk", "fake-desk"));
  await visitor.fill("#qr-input-proof", proof);
  await visitor.click("#qr-check");
  await visitor.waitForSelector("#qr-out.is-bad");
  assert.ok(await visitor.isHidden("#contact") && await visitor.isHidden("#qr-review"));
  await visitor.fill("#qr-input-card", card);
  await visitor.click("#qr-check");
  await visitor.waitForSelector("#contact-send");
  assert.ok(await visitor.isHidden("#qr-camera"), "the way to read a card gives its room to the contact");
  await visitor.click("#qr-again");
  assert.ok(await visitor.isHidden("#contact"), "reading another card takes the review back");
  await camera(visitor, images);
  await visitor.click("#qr-camera");
  await visitor.waitForFunction(() => document.querySelector("#qr-out").textContent.includes("Proof read"));
  await visitor.evaluate(() => window.showCode(0));
  await visitor.waitForSelector("#contact-send");
  assert.equal(await visitor.evaluate(() => window.track.readyState), "ended");
  await inSight(visitor, "#qr-owner", "#contact-write");
  assert.equal(await visitor.inputValue("#qr-input-card"), card);
  assert.equal(await visitor.inputValue("#qr-input-proof"), proof);
  assert.equal(await visitor.textContent("#qr-owner"), await host.textContent("#qr-key"));
  assert.ok(await visitor.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.equal(scopePosts.length, 0);
  assert.equal(inboxes.size, 0);
  assert.ok(!await asks(visitor));
  // One read of each kind fails, as when a network is gone for a moment.
  const misses = async (page, ...kinds) => {
    const left = new Set(kinds);
    await page.route(/^https:\/\/(board\.)?aamio\.at\//, (route) => {
      const kind = [...left].find((part) => route.request().url().includes(part));
      if (!kind) return route.fallback();
      left.delete(kind);
      return route.abort();
    });
    for (let i = 0; i < 100 && left.size; i++) await pause(50);
    assert.equal(left.size, 0, "one read of each kind has failed");
  };
  const askFromPair = async (page) => {
    assert.ok(await page.locator("#contact-text").evaluate((field) => field.readOnly));
    assert.equal(await page.inputValue("#contact-text"), "I need help.");
    await page.click("#contact-send");
  };
  await askFromPair(visitor);
  // The words are on the host's screen by themselves, beside the codes, with a field to answer in.
  await host.waitForSelector("#request-1-log .is-theirs");
  await inSight(host, "#request-1-log .is-theirs", "#request-1-write", "#desk-qr");
  assert.equal(await host.locator(".try-notice").count(), 0);
  assert.equal(scopePosts[0].text, "I need help.");
  assert.equal(sent.length, 0);
  // The board needs the visitor's inbox open to any signed key, so a stranger can answer the knock too, claiming to be
  // the host. The visitor sees only what the host's own key signed.
  const stranger = new Aamio({ keys: Keys.generate(), fetch: strangerFetch });
  await stranger.send(scopePosts[0].w, { from: hashPrefix(await host.textContent("#qr-key")), post: scopePosts[0].id, reply_to: "a".repeat(20),
    text: "I am not the host." }, { encryptTo: scopePosts[0].key });
  await misses(visitor, "/after/");
  await host.fill("#request-1-text", "On my way.");
  await host.click("#request-1-send");
  await visitor.waitForFunction(() => document.querySelector("#contact-log").textContent.includes("On my way."));
  await inSight(visitor, "#contact-log .is-theirs", "#contact-write");
  assert.ok(await asks(visitor), "a contact is open");
  assert.equal(await visitor.evaluate(() => location.hash), "#qrcast", "the answer comes where the card was read");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].w, scopePosts[0].w);
  assert.equal(sent[0].from, await host.textContent("#qr-key"));
  const thanks = "Thanks for the help! <b>please</b>";
  await visitor.fill("#contact-text", thanks);
  await visitor.click("#contact-send");
  await host.waitForFunction(() => document.querySelector("#desk-requests").textContent.includes("Thanks for the help!"));
  assert.ok((await host.innerText("#desk-requests")).includes("<b>please</b>"));
  assert.equal(await host.locator("#desk-requests b").count(), 0);
  assert.equal(sent.length, 2);
  assert.deepEqual(inboxes.get(sent[1].w).allow, [scopePosts[0].key]);
  assert.ok(scopePosts[0].ttl >= 60 && scopePosts[0].ttl <= 600, "request lifetime follows the desk card");
  assert.deepEqual(inboxes.get(scopePosts[0].w).allow, ["*"], "the board refuses a reply inbox that names its writers");
  assert.doesNotMatch(await visitor.textContent("#contact-log"), /not the host/, "a stranger's answer stays out");
  await second.click("#qr-paste > summary");
  await second.fill("#qr-input-card", card);
  await second.fill("#qr-input-proof", proof);
  await second.click("#qr-check");
  // The host is writing to the first visitor, so the second one comes as a notice with the words.
  await host.fill("#request-1-text", "Half a line");
  await askFromPair(second);
  await host.waitForSelector("#request-2-log .is-theirs");
  await host.waitForFunction(() => {
    const line = document.querySelector("#request-2-write").getBoundingClientRect();
    return line.bottom <= innerHeight || document.querySelector("#try-notices").textContent.includes("I need help.");
  });
  assert.equal(await host.inputValue("#request-1-text"), "Half a line");
  await host.fill("#request-2-text", "Room 24.");
  await host.click("#request-2-send");
  await second.waitForFunction(() => document.querySelector("#contact-log").textContent.includes("Room 24."));
  assert.equal(sent[2].w, scopePosts[1].w);
  assert.notEqual(scopePosts[0].key, scopePosts[1].key);
  assert.notEqual(sent[2].w, sent[0].w);
  assert.doesNotMatch(await visitor.textContent("#contact-log"), /Room 24/);
  assert.doesNotMatch(await second.textContent("#contact-log"), /On my way/);
  // The first visitor is still there, at the address that came with the thanks.
  await host.click("#request-1-send");
  await visitor.waitForFunction(() => document.querySelector("#contact-log").textContent.includes("Half a line"));
  assert.equal(sent[3].w, scopePosts[0].w);
  // Whoever writes to someone who has ended the contact is told so, in either direction, and nothing is sent.
  const closed = async (page, box) => {
    await page.fill(box + "-text", "Are you still there?");
    await page.click(box + "-send");
    await page.waitForFunction((id) => document.querySelector(id).textContent.startsWith("Stopped. Their inbox is closed, so nothing was sent."), box + "-out");
    await inSight(page, box + "-text", box + "-out");
    assert.equal(await page.inputValue(box + "-text"), "Are you still there?");
  };
  await visitor.click("#contact-end");
  assert.ok(!await asks(visitor));
  await closed(host, "#request-1");
  // The same for the first answer to a visitor who knocked and left, and for the first words back to a desk that closed.
  await visitor.click("#qr-again");
  await visitor.fill("#qr-input-card", card);
  await visitor.fill("#qr-input-proof", proof);
  await visitor.click("#qr-check");
  await askFromPair(visitor);
  await host.waitForSelector("#request-3-log .is-theirs");
  await visitor.click("#contact-end");
  await closed(host, "#request-3");
  await host.click("#desk-stop");
  assert.ok(!await asks(host));
  assert.ok(await host.isHidden("#desk-visitors") && await host.isVisible("#desk-guest"));
  await closed(second, "#contact");
  await second.click("#contact-end");
  assert.equal(await host.locator("#desk-requests .try-request").count(), 0);
  assert.equal(await host.inputValue("#qr-card-text"), "");
  await visitor.click("#qr-again");
  await visitor.click("#qr-camera");
  await visitor.waitForSelector("#qr-video");
  await inSight(visitor, "#qr-video", "#qr-out");
  await visitor.click("#tab-live-desk");
  await visitor.waitForFunction(() => window.track.readyState === "ended");
  // Permission may be granted only after Stop. The late track must be released too.
  await visitor.click("#tab-earshot");
  await visitor.click("#mode-qr");
  await visitor.evaluate(() => {
    const open = navigator.mediaDevices.getUserMedia;
    navigator.mediaDevices.getUserMedia = () => new Promise((resolve) => {
      window.allowCamera = async () => resolve(await open());
    });
  });
  await visitor.click("#qr-camera");
  await visitor.click("#qr-cancel");
  await visitor.evaluate(() => window.allowCamera());
  await visitor.waitForFunction(() => window.track.readyState === "ended");
  assert.ok(await visitor.isHidden("#qr-video"));
  // The first answer, what follows it and the words back all say when their inbox closes.
  for (const [page, words] of [[host, ["On my way.", "Room 24.", "Half a line"]], [visitor, [thanks]]]) {
    const wrote = await page.evaluate(() => window.wrote);
    for (const text of words) assert.ok(wrote.some((body) => body.text === text), text);
    for (const body of wrote) assert.deepEqual([body.text, body.reply_to_expires_at], [body.text, ends.get(body.reply_to) ?? "an inbox"]);
  }
  assert.equal(scopePosts.length, 3);
  assert.ok(scopePosts.every((post) => post.text === "I need help."));
  assert.equal(sent.length, 4);
  assert.equal(await host.inputValue("#desk-link"), "");

  // A fresh desk and a visitor arriving from an ordinary phone camera. Read the pixels,
  // then substitute only the origin so every request stays in the offline fixture.
  await host.emulateMedia({ colorScheme: "dark" });
  await host.click("#desk-open");
  const link = await deskImage(host);
  const hash = new URL(link).hash;
  const [desk, expires, owner, sig] = hash.slice("#desk1=".length).split(".");
  assert.notEqual(desk, address);
  scope = desk;
  const requests = [];
  for (const page of [mobile, visitor]) page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() !== "GET" || url.hostname.endsWith("aamio.at")) requests.push(request.method());
    if (url.search.includes(owner) || url.search.includes(sig)) errors.push("desk link data in the query");
  });
  const fits = async (page) => {
    const within = await page.locator("#desk-help").evaluate((dialog) =>
      dialog.scrollWidth <= dialog.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1);
    assert.ok(within, "the dialog fits without horizontal scrolling");
  };
  const review = async (page, label) => {
    await page.waitForSelector("#desk-help[open] #desk-ask");
    await page.waitForFunction((words) => document.getElementById("desk-ask").textContent.trim() === words, label);
    assert.ok(!page.url().includes("desk1="), "the link has been removed from history");
    assert.ok(await page.isHidden("#desk-help-key") && await page.isVisible("#desk-cancel"));
    assert.equal(await page.textContent("#desk-help-key"), owner);
    assert.equal(await page.locator("#desk-help :is(input,textarea):visible").count(), 0);
    assert.ok(!await asks(page));
    await fits(page);
  };
  const preview = origin + "/try-aamio";
  await mobile.goto(preview + hash);
  await review(mobile, "Be om hjelp");
  await mobile.click("#desk-cancel");
  await mobile.waitForSelector("#desk-help", { state: "hidden" });
  await mobile.reload();
  await mobile.waitForFunction(() => window.__tryAamioLoaded);
  assert.ok(await mobile.isHidden("#desk-help"), "reloading does not restore the canceled request");

  // The same image works in Auto's internal scanner. A bad signature and a genuine
  // but expired signed link must both fail before the visitor can contact anyone.
  await visitor.goto(preview + "#start");
  await camera(visitor, [await host.locator("#desk-qr").evaluate((canvas) => canvas.toDataURL())]);
  for (const scanner of ["#start-scan", "#qr-camera"]) {
    if (scanner === "#qr-camera") await visitor.goto(preview + "#qrcast");
    await visitor.click(scanner);
    await review(visitor, "Ask for help");
    assert.equal(await visitor.evaluate(() => window.track.readyState), "ended");
    await visitor.click("#desk-cancel");
  }
  if (await visitor.isHidden("#qr-input-card")) await visitor.click("#qr-paste > summary");
  await visitor.fill("#qr-input-card", link);
  assert.ok(await visitor.inputValue("#qr-input-card") === link, "the paste field accepts the whole desk link");
  await visitor.click("#qr-check");
  await review(visitor, "Ask for help");
  assert.equal(await visitor.inputValue("#qr-input-card"), "");
  await visitor.click("#desk-cancel");
  const changed = hash.replace(sig, (sig[0] === "A" ? "B" : "A") + sig.slice(1));
  for (const fragment of [changed, hash]) {
    if (fragment === hash) await visitor.evaluate((time) => { Date.now = () => time; }, Number(expires) * 1000);
    await visitor.evaluate((value) => { location.hash = value; }, fragment);
    await visitor.waitForSelector("#desk-help[open] #desk-help-out.is-bad");
    assert.ok(!visitor.url().includes("desk1=") && await visitor.isHidden("#desk-ask"));
    await visitor.click("#desk-cancel");
  }
  // A clock that is far behind the host's would not be helped by a new link.
  await visitor.evaluate((time) => { Date.now = () => time; }, (Number(expires) - 780) * 1000);
  await visitor.evaluate((value) => { location.hash = value; }, hash);
  await visitor.waitForFunction(() => document.getElementById("desk-help-out").textContent === "Check the clocks on both devices.");
  await visitor.click("#desk-cancel");

  await mobile.goto(preview + hash);
  await review(mobile, "Be om hjelp");
  assert.deepEqual(requests, [], "no visitor API request or write before consent");
  await mobile.click("#desk-ask");
  await host.waitForSelector("#request-1-log .is-theirs");
  await inSight(host, "#request-1-log .is-theirs", "#request-1-write", "#desk-qr");
  assert.equal(scopePosts.length, 4);
  const knock = scopePosts.at(-1);
  assert.equal(knock.text, "I need help.");
  assert.equal(knock.scope, desk);
  assert.equal(sent.length, 4);
  assert.ok(await mobile.isHidden("#desk-guest-talk-write"));
  // A stranger who sees the Board request cannot unlock the field, even with a signed, sealed answer.
  const read = mobile.waitForRequest((request) => new URL(request.url()).pathname.startsWith("/" + knock.w + "/after/1/"));
  await stranger.send(knock.w, { from: hashPrefix(owner), post: knock.id, reply_to: "b".repeat(20),
    text: "Wrong signer" }, { encryptTo: knock.key });
  await read;
  assert.ok(await mobile.isHidden("#desk-guest-talk-write"));
  await host.fill("#request-1-text", "How can I help?");
  await host.click("#request-1-send");
  await mobile.waitForSelector("#desk-guest-talk-write");
  const log = mobile.locator("#desk-guest-talk-log");
  assert.match(await log.innerText(), /How can I help\?/);
  assert.doesNotMatch(await log.innerText(), /Wrong signer/);
  assert.ok(await asks(mobile));
  await fits(mobile);
  // Another valid link must leave this visitor's draft, reply address and listener alone.
  await second.click("#tab-live-desk");
  // Simulate a wrong decode of the styled candidate. The original black code must remain.
  await second.evaluate(async () => {
    await import("/assets/aamio/qrcode-jsqr-1.4.0/jsQR.js");
    window.originalReader = window.jsQR;
    window.jsQR = () => {
      window.triedStyledCode = true;
      return { data: "wrong desk" };
    };
  });
  await second.click("#desk-open");
  await second.waitForFunction(() => window.triedStyledCode);
  const other = new URL(await deskImage(second, "plain")).hash;
  assert.ok(other.startsWith("#desk1=") && !other.includes(owner));
  await mobile.fill("#desk-guest-talk-text", "Where is the exit?");
  await mobile.evaluate((value) => { location.hash = value; }, other);
  await mobile.waitForFunction(() => !location.hash.includes("desk1="));
  await second.click("#desk-stop");
  assert.equal(await mobile.inputValue("#desk-guest-talk-text"), "Where is the exit?");
  // Esc, or a phone's back gesture, leads to the button that ends the request and ends nothing by itself.
  for (let i = 0; i < 3; i++) {
    await mobile.keyboard.press("Escape");
    await pause(60);
  }
  await mobile.waitForFunction(() => document.getElementById("desk-help").open && document.activeElement.id === "desk-cancel");
  assert.ok(await asks(mobile) && await mobile.inputValue("#desk-guest-talk-text") === "Where is the exit?");
  // What comes in does not move the field, which may stand right above a phone's keyboard.
  const place = () => mobile.locator("#desk-help").evaluate((dialog) => Math.round(document.getElementById("desk-guest-talk-write").getBoundingClientRect().top + dialog.scrollTop));
  const stood = await place();
  await mobile.click("#desk-guest-talk-send");
  await host.waitForFunction(() => document.getElementById("request-1-log").textContent.includes("Where is the exit?"));
  assert.deepEqual(inboxes.get(sent.at(-1).w).allow, [knock.key]);
  // A network that is gone for a moment ends nothing on either side: neither the desk, nor its inboxes, nor the visitor's.
  await misses(mobile, "/after/");
  await misses(host, "/after/", "/find");
  await host.fill("#request-1-text", "Next to the stairs.");
  await host.click("#request-1-send");
  await mobile.waitForFunction(() => document.getElementById("desk-guest-talk-log").textContent.includes("Next to the stairs."));
  assert.equal(await place(), stood, "the field stays where it was");
  assert.equal(sent.at(-1).w, knock.w);
  assert.equal(scopePosts.length, 4, "only one standard request, no free text on the board");
  assert.equal(sent.length, 7);
  await mobile.fill("#desk-guest-talk-text", "Found it.");
  await mobile.click("#desk-guest-talk-send");
  await host.waitForFunction(() => document.getElementById("request-1-log").textContent.includes("Found it."));
  await mobile.click("#desk-cancel");
  await mobile.waitForSelector("#desk-help", { state: "hidden" });
  assert.ok(!await asks(mobile));

  // A visitor can cancel while the inbox is still being opened. A late response must close
  // that inbox without turning the abandoned request into a Board post.
  await mobile.evaluate((value) => { location.hash = value; }, hash);
  await review(mobile, "Be om hjelp");
  let release;
  const hold = new Promise((resolve) => { release = resolve; });
  await mobile.route("https://aamio.at/*", async (route) => {
    if (route.request().method() === "PUT") await hold;
    return route.fallback();
  });
  const opening = mobile.waitForRequest((req) => req.method() === "PUT");
  await mobile.click("#desk-ask");
  const pending = await opening;
  await mobile.click("#desk-cancel");
  const removed = mobile.waitForResponse((res) => res.request().method() === "DELETE" && res.url() === pending.url());
  release();
  await removed;
  assert.ok(!inboxes.has(new URL(pending.url()).pathname.slice(1)));
  assert.equal(scopePosts.length, 4);
  assert.ok(await mobile.isHidden("#desk-help") && !await asks(mobile));
  // The link has left the address, so a request that did not go through is offered again in the same window.
  await visitor.reload();
  await visitor.waitForFunction(() => window.__tryAamioLoaded);
  let refused = false;
  await visitor.route("https://board.aamio.at/", (route) => {
    if (refused || route.request().method() !== "POST") return route.fallback();
    refused = true;
    return route.abort();
  });
  await visitor.evaluate((value) => { location.hash = value; }, hash);
  await review(visitor, "Ask for help");
  await visitor.click("#desk-ask");
  await visitor.waitForFunction(() => document.getElementById("desk-help-out").textContent.startsWith("Could not confirm your request."));
  assert.equal(scopePosts.length, 4);
  await review(visitor, "Ask for help");
  assert.ok(await visitor.isHidden("#desk-help-info"), "it may have been sent");
  await visitor.click("#desk-ask");
  await host.waitForSelector("#request-2-log .is-theirs");
  await host.fill("#request-2-text", "Hello.");
  await host.click("#request-2-send");
  await visitor.waitForSelector("#desk-guest-talk-write");
  // Once the host has ended it, the visitor is told so and keeps the words.
  await host.click("#request-2-end");
  await visitor.fill("#desk-guest-talk-text", "Are you still there?");
  await visitor.click("#desk-guest-talk-send");
  await visitor.waitForFunction(() => document.getElementById("desk-guest-talk-out").textContent === "Stopped. The desk has closed.");
  assert.equal(await visitor.inputValue("#desk-guest-talk-text"), "Are you still there?");
  await visitor.click("#desk-cancel");
  // Don't offer a new scan when a Board post would fall below the minimum TTL.
  // An existing request remains visible until the actual end.
  await host.evaluate((end) => {
    Date.now = () => (end - 59) * 1000;
    document.dispatchEvent(new Event("visibilitychange"));
  }, Number(expires));
  assert.ok(await host.isHidden("#desk-qr") && await host.isHidden("#desk-copy"));
  assert.ok(await host.isVisible("#request-1-log"));
  await host.click("#desk-stop");
  assert.deepEqual(errors, []);
  console.log("PASS: rounded desk QR in light and dark mode, black fallback, sharing, English and Norwegian phone previews, cancel, invalid and expired links, consent, sealed follow-up, active visitor protection, a slow clock, Esc, a network break, a second try, older two-code reader, camera stop, isolated replies and closed inboxes");
} finally {
  await browser.close();
}
