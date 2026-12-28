// Offline browser test. Three tabs, real keys, QR and sealed packets. Only the network and camera are simulated.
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

const browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_BIN || undefined });
try {
  const pages = [];
  for (const width of [1100, 360, 420]) {
    const page = await browser.newPage({ viewport: { width, height: 820 }, serviceWorkers: "block" });
    page.setDefaultTimeout(6000);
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
  const [host, visitor, second] = pages;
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
  // Scope is read from the visible card. Give the stand-in board the same address.
  const card = await host.inputValue("#qr-card-text");
  scope = card.split("/")[1].split("?")[0];
  const proof = await host.inputValue("#qr-proof-text");
  assert.equal(proof.length, 105);
  assert.ok(await host.isVisible("#qr-card") && await host.isVisible("#desk-visitors"), "the codes and the requests are in one view");
  const images = await host.evaluate(() => ["qr-card", "qr-proof"].map((id) => document.getElementById(id).toDataURL()));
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
  // Feed two real QR images through the camera element without requesting a hardware device.
  await visitor.evaluate(async (pictures) => {
    const frame = document.createElement("canvas");
    frame.width = frame.height = 392;
    const codes = await Promise.all(pictures.map(async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return image;
    }));
    let current = 1;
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
  await visitor.fill("#contact-text", "Help at bench 3 <b>please</b>");
  await visitor.click("#contact-send");
  // The words are on the host's screen by themselves, beside the codes, with a field to answer in.
  await host.waitForSelector("#request-1-log .is-theirs");
  await inSight(host, "#request-1-log .is-theirs", "#request-1-write", "#qr-card");
  assert.equal(await host.locator(".try-notice").count(), 0);
  assert.ok((await host.innerText("#desk-requests")).includes("<b>please</b>"));
  assert.equal(await host.locator("#desk-requests b").count(), 0);
  assert.equal(sent.length, 0);
  // The board needs the visitor's inbox open to any signed key, so a stranger can answer the knock too, claiming to be
  // the host. The visitor sees only what the host's own key signed.
  const stranger = new Aamio({ keys: Keys.generate(), fetch: strangerFetch });
  await stranger.send(scopePosts[0].w, { from: hashPrefix(await host.textContent("#qr-key")), post: scopePosts[0].id, reply_to: "a".repeat(20),
    text: "I am not the host." }, { encryptTo: scopePosts[0].key });
  await host.fill("#request-1-text", "On my way.");
  await host.click("#request-1-send");
  await visitor.waitForFunction(() => document.querySelector("#contact-log").textContent.includes("On my way."));
  await inSight(visitor, "#contact-log .is-theirs", "#contact-write");
  assert.ok(await asks(visitor), "a contact is open");
  assert.equal(await visitor.evaluate(() => location.hash), "#qrcast", "the answer comes where the card was read");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].w, scopePosts[0].w);
  assert.equal(sent[0].from, await host.textContent("#qr-key"));
  await visitor.fill("#contact-text", "Thanks for the help!");
  await visitor.click("#contact-send");
  await host.waitForFunction(() => document.querySelector("#desk-requests").textContent.includes("Thanks for the help!"));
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
  await second.fill("#contact-text", "Which room?");
  await second.click("#contact-send");
  await host.waitForSelector("#request-2-log .is-theirs");
  await host.waitForFunction(() => {
    const line = document.querySelector("#request-2-write").getBoundingClientRect();
    return line.bottom <= innerHeight || document.querySelector("#try-notices").textContent.includes("Which room?");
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
  await visitor.fill("#contact-text", "Me again");
  await visitor.click("#contact-send");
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
  for (const [page, words] of [[host, ["On my way.", "Room 24.", "Half a line"]], [visitor, ["Thanks for the help!"]]]) {
    const wrote = await page.evaluate(() => window.wrote);
    for (const text of words) assert.ok(wrote.some((body) => body.text === text), text);
    for (const body of wrote) assert.deepEqual([body.text, body.reply_to_expires_at], [body.text, ends.get(body.reply_to) ?? "an inbox"]);
  }
  assert.equal(scopePosts.length, 3);
  assert.equal(sent.length, 4);
  assert.deepEqual(errors, []);
  console.log("PASS: QR pair, camera stop, consent, two scoped knocks, isolated replies and sealed follow-up in three local tabs, each on the screen by itself, and nothing sent to anyone who has left");
} finally {
  await browser.close();
}
