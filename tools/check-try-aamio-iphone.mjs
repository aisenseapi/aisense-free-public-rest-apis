// The camera on /try-aamio in Safari on a simulated iPhone, through Safari's own driver. It needs a Mac with Xcode. It
// opens no inbox and sends nothing: the contact card is signed here for ten minutes and read by the page alone.
//
// Two cameras take turns. WebKit's own test camera comes through getUserMedia the way a real one does, so it shows what
// Safari gives the page. It has no code in its picture, so a drawn camera, a canvas made into a stream, holds up the card.
// A simulator has no lens, so sharpness and a glaring screen are left for a real phone.
//
// The script presses the buttons in the page. The driver's own finger never became a click here, not even on a plain
// button of an empty page: check-try-aamio-finger.mjs has a finger that does.
//
//   node tools/check-try-aamio-iphone.mjs "iPhone 17" 26.5 [folder for pictures]
//
// PAGE is the page to try, the live one unless it is set. DRIVER is a WebDriver that already runs, without a simulator.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { contactFragment, makeDevicePacket } from "../web/assets/try-aamio-earshot.js";
import { finish, folderOf, note, picture as photograph, rotate, rotateByKey, show, step, turnOn } from "./iphone.mjs";

const PAGE = process.env.PAGE || "https://aisense.no/try-aamio";
const [phone, version, pictures = "pictures"] = process.argv.slice(2);
const folder = folderOf(pictures, phone);

// A card like the one the page shows, from keys that are made here and forgotten.
const web = new URL("../web/", import.meta.url);
const file = (name) => readFileSync(new URL(name, web), "utf8");
const imports = JSON.parse(file("try-aamio.html").match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;
const sdk = file(imports.aamio.slice(1)).replace('"tweetnacl"', JSON.stringify(new URL(imports.tweetnacl.slice(1), web).href));
const { Keys } = await import("data:text/javascript;base64," + Buffer.from(sdk).toString("base64"));
const keys = new Keys(new Uint8Array(randomBytes(32)));
const card = () => {
  const now = Math.floor(Date.now() / 1000);
  return "https://aisense.no/try-aamio" + contactFragment(makeDevicePacket(keys, "abcdefghijklmnopqrst", now + 600, now));
};

let driver = process.env.DRIVER;
let own = null;
let device = null;
let session = "";
let silent = false;

async function ask(method, path, body) {
  const answer = await fetch(driver + path, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(path === "/session" ? 180_000 : 90_000) })
    .catch((error) => { silent = true; throw new Error(`the driver gave no answer to ${method} ${path}: ${error.cause?.code || error.cause?.message || error.message}`); });
  const { value } = await answer.json();
  if (!answer.ok) throw new Error(`${value?.error}: ${value?.message}`.slice(0, 300));
  return value;
}
const go = (method, path, body) => ask(method, `/session/${session}${path}`, body);

// Runs a function in the page and waits for its answer.
async function run(fn, ...args) {
  const got = await go("POST", "/execute/async", { args, script: `const done = arguments[arguments.length - 1];
    (async () => (${fn})(...[...arguments].slice(0, -1)))().then((value) => done({ value }), (error) => done({ error: String(error) }));` });
  if (got.error) throw new Error(got.error);
  return got.value;
}
async function until(what, seconds, fn, ...args) {
  for (const end = Date.now() + seconds * 1000; ;) {
    const got = await run(fn, ...args);
    if (got) return got;
    if (Date.now() > end) throw new Error(`${what}: not within ${seconds} seconds`);
    await pause(100);
  }
}
const press = (selector) => run((name) => document.querySelector(name).click(), selector);
async function picture(name) {
  const png = `${folder}/${name}.png`;
  await pause(device ? 2500 : 0); // A slow machine draws the screen in pieces.
  if (device) photograph(device, png);
  else writeFileSync(png, Buffer.from(await go("GET", "/screenshot"), "base64"));
}
async function turn(side) {
  const turned = () => until(side ? "the phone lies on its side" : "the phone stands", 15, (wide) => (innerWidth > innerHeight) === wide, side);
  if (process.env.DRIVER) await go("POST", "/orientation", { orientation: side ? "LANDSCAPE" : "PORTRAIT" });
  else {
    await show(device);
    rotate(side);
    await turned().catch((error) => {
      note(error.message + ", now with the keys");
      rotateByKey(side);
    });
  }
  await turned();
  await pause(1200);
}

// ---- In the page ----
// Counts what the reader takes, and keeps what the camera was asked for and gave.
function watch() {
  window.problems = [];
  addEventListener("error", (event) => window.problems.push(event.message));
  addEventListener("unhandledrejection", (event) => window.problems.push(String(event.reason)));
  Object.assign(window, { looks: 0, last: null, changes: 0 });
  const paint = window.paint = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function (source, ...rest) {
    paint.call(this, source, ...rest);
    if (source instanceof HTMLVideoElement) {
      window.looks++;
      window.last = { ctx: this, video: [source.videoWidth, source.videoHeight], part: rest.slice(0, 4).map(Math.round) };
    }
  };
  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (wanted) => {
    const stream = await real(wanted);
    const track = window.track = stream.getVideoTracks()[0];
    const change = track.applyConstraints.bind(track);
    track.applyConstraints = (...what) => { window.changes++; return change(...what); };
    return stream;
  };
}
// The drawn camera. The picture stands when the phone stands, and a hand is never quite still.
async function draw(text, square) {
  const { encode } = await import("/assets/aamio/qrcode-qrcast-0.5.0/symbol.js");
  window.hold = (value) => {
    const rows = encode(value).rows();
    const code = Object.assign(document.createElement("canvas"), { width: rows.length * 8, height: rows.length * 8 });
    const pen = code.getContext("2d");
    pen.fillStyle = "#e1e4eb";
    pen.fillRect(0, 0, code.width, code.height);
    pen.fillStyle = "#181a1e";
    rows.forEach((row, y) => row.forEach((dark, x) => { if (dark) pen.fillRect(x * 8, y * 8, 8, 8); }));
    window.code = { picture: code, side: rows.length * square };
  };
  window.code = null;
  if (text) window.hold(text);
  navigator.mediaDevices.getUserMedia = async () => {
    const canvas = document.body.appendChild(document.createElement("canvas"));
    canvas.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:.01;pointer-events:none";
    const ctx = canvas.getContext("2d");
    const frame = () => {
      const [width, height] = innerWidth > innerHeight ? [1920, 1080] : [1080, 1920];
      if (canvas.width !== width) Object.assign(canvas, { width, height });
      ctx.fillStyle = "#282c34";
      ctx.fillRect(0, 0, width, height);
      if (!window.code) return;
      const { picture, side } = window.code;
      const [x, y] = [width, height].map((all) => all / 2 - side / 2 + (Math.random() - 0.5) * 6);
      ctx.fillStyle = "#e1e4eb";
      ctx.fillRect(x - 14, y - 14, side + 28, side + 28);
      ctx.imageSmoothingQuality = "high";
      window.paint.call(ctx, picture, x, y, side, side);
    };
    frame();
    const stream = canvas.captureStream(15);
    const track = window.track = stream.getVideoTracks()[0];
    const timer = setInterval(() => {
      if (track.readyState === "live") return frame();
      clearInterval(timer);
      canvas.remove();
    }, 66);
    return stream;
  };
}
// What of the page is on the screen: below the site's own header, and above Safari's bar.
function places(selectors) {
  const top = document.querySelector(".site-header").getBoundingClientRect().bottom;
  const { width, height, offsetTop } = visualViewport;
  const boxes = selectors.map((name) => [name, document.querySelector(name).getBoundingClientRect()]);
  const outside = boxes.filter(([, box]) => !box.height || box.top < top - 1 || box.bottom > offsetTop + height + 1 || box.left < -1 || box.right > width + 1);
  const said = ([name, box]) => `${name} ${[box.left, box.top, box.right, box.bottom].map(Math.round)}`;
  return { window: [innerWidth, innerHeight].join("x"), seen: `${Math.round(width)}x${Math.round(height)}`, header: Math.round(top),
    picture: said(boxes[0]), outside: outside.map(said), sideways: document.documentElement.scrollWidth - innerWidth };
}

// ---- The steps ----
const AUTO = ["#start-camera .try-camera-picture", "#start-camera-stop", "#start-out"];
const CUSTOM = ["#qr-view .try-camera-picture", "#qr-zoom", "#qr-view output", "#qr-cancel", "#qr-out"];
const starts = (id, words) => document.getElementById(id).textContent.startsWith(words);
const stopped = () => window.track?.readyState === "ended";
const reading = async (more = 4) => {
  const from = await run(() => window.looks);
  await until("the camera is read", 15, (n) => window.looks > n, from + more);
};
async function visit(hash) {
  await go("POST", "/url", { url: "about:blank" });
  await go("POST", "/url", { url: PAGE + hash });
  await until("the page starts", 60, () => window.__tryAamioLoaded && document.getElementById("try-status").hidden);
  await run(watch);
}
async function look(where, drawn) {
  await visit(where === "Auto" ? "" : "#qrcast");
  if (drawn) await run(draw, drawn.text, drawn.square);
  await press(where === "Auto" ? "#start-scan" : "#qr-camera");
}
async function ready(where) {
  const [id, words] = where === "Auto" ? ["start-out", "Keep the card"] : ["qr-out", "Aim at one"];
  try {
    await until("the camera is ready", 25, starts, id, words);
  } catch (error) {
    throw new Error(`${error.message}. The page says: ${await run((one) => document.getElementById(one).textContent, id)}`);
  }
}
async function onScreen(where) {
  await pause(600);
  const got = await run(places, where === "Auto" ? AUTO : CUSTOM);
  assert.deepEqual(got.outside, [], `${where}, all on the screen: ${JSON.stringify(got)}`);
  assert.ok(got.sideways <= 0, `${where}, nothing sticks out: ${got.sideways} px`);
  return `${got.seen}, header to ${got.header}, ${got.picture}`;
}
async function reads(what) {
  const began = Date.now();
  await until(what, 15, () => document.getElementById("start-review").getBoundingClientRect().height > 0);
  const took = Date.now() - began;
  assert.equal(await run(() => document.getElementById("start-owner").textContent), keys.public, "the key on the card");
  await until("the camera is off", 3, stopped);
  return `read in ${took} ms`;
}
async function clean() {
  const problems = await run(() => window.problems);
  assert.deepEqual(problems, [], "errors on the page");
}

// Safari's driver first, while the machine is idle.
async function start() {
  own = spawn("safaridriver", ["-p", "4455"], { stdio: "inherit" });
  own.on("error", (error) => note("the driver: " + error.message));
  driver = "http://127.0.0.1:4455";
  for (const end = Date.now() + 120_000; ;) {
    const why = await fetch(driver + "/status").then((answer) => (answer.ok ? "" : "status " + answer.status), (error) => error.cause?.code || error.message);
    if (!why) break;
    if (Date.now() > end) throw new Error("Safari's driver is not up: " + why);
    await pause(250);
  }
  device = await turnOn(phone, version);
}
async function openSafari() {
  const wanted = device ? { browserName: "safari", platformName: "iOS", "safari:useSimulator": true, "safari:deviceUDID": device } : {};
  for (let left = device ? 3 : 1; ;) {
    try {
      const opened = await ask("POST", "/session", { capabilities: { alwaysMatch: wanted } });
      session = opened.sessionId;
      const said = opened.capabilities;
      return note(`${phone || "a browser"}: ${said.browserName} ${said.browserVersion}, ${said.platformName} ${said["safari:platformVersion"] || ""}`);
    } catch (error) {
      note("no session: " + error.message);
      if (!--left) throw error;
      await pause(5000);
    }
  }
}
const trial = (name, work) => (silent ? note("left out, since the driver is silent: " + name) : step(name, work, (number) => picture("fail-" + number)));
try {
  if (!driver) await start();
  await openSafari();
  await go("POST", "/timeouts", { script: 30_000, pageLoad: 60_000 });

  await trial("Custom with Safari's own test camera", async () => {
    await look("Custom");
    await ready("Custom");
    await reading();
    const got = await run(() => {
      const { ctx, video, part } = window.last;
      const { data } = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
      let least = 255, most = 0;
      for (let i = 0; i < data.length; i += 4) { least = Math.min(least, data[i]); most = Math.max(most, data[i]); }
      const { width, height, facingMode } = window.track.getSettings();
      const offers = window.track.getCapabilities?.() || {};
      return { gives: [width, height, facingMode], video, part, tones: [least, most], offers: Object.keys(offers).sort().join(" "), light: "exposureCompensation" in offers,
        shown: document.getElementById("qr-light").getBoundingClientRect().height > 0, changes: window.changes, paused: document.getElementById("qr-video").paused };
    });
    assert.equal(got.shown, got.light, "Light is there only for a camera that can turn its light");
    assert.ok(got.tones[1] - got.tones[0] > 40, "a picture, not one colour: " + got.tones);
    assert.deepEqual([got.changes, got.paused], [0, false]);
    await clean();
    const said = await onScreen("Custom");
    await picture("custom");
    return `${said}; ${JSON.stringify(got)}`;
  });
  await trial("Zoom: the number, the picture and what is read", async () => {
    await look("Custom");
    await ready("Custom");
    await run(() => {
      const zoom = document.getElementById("qr-zoom");
      zoom.value = 2.5;
      zoom.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await reading();
    const got = await run(() => ({ said: document.querySelector("#qr-view output").textContent, shown: document.getElementById("qr-video").style.transform, part: window.last.part, video: window.last.video }));
    assert.deepEqual([got.said, got.shown], ["2.5x", "scale(2.5)"]);
    assert.ok(got.part[2] <= Math.min(...got.video) / 2.5 + 1, "less of the picture is read: " + JSON.stringify(got));
    await onScreen("Custom");
    await picture("zoom");
    await press("#qr-cancel");
    await until("the camera is off", 3, stopped);
    return JSON.stringify(got);
  });
  await trial("Auto with Safari's own test camera", async () => {
    await look("Auto");
    await ready("Auto");
    await reading();
    const said = await onScreen("Auto");
    await picture("auto");
    await press("#start-camera-stop");
    await until("the camera is off", 3, stopped);
    await clean();
    return said;
  });
  for (const [where, square] of [["Auto", 2.5], ["Auto", 2], ["Custom", 2.5]]) {
    await trial(`${where} reads a card with squares of ${square} pixels`, async () => {
      await look(where, { text: card(), square });
      const said = await reads("the card is read");
      await clean();
      return said;
    });
  }
  await trial("a camera that is refused", async () => {
    await go("POST", "/apple/permissions", { permissions: { getUserMedia: false } });
    try {
      await look("Auto");
      await until("Auto says so", 10, starts, "start-out", "The camera could not start.");
      await look("Custom");
      await until("Custom says so", 10, starts, "qr-out", "Could not start the camera.");
    } finally {
      await go("POST", "/apple/permissions", { permissions: { getUserMedia: true } });
    }
  });
  await trial("the phone on its side", async () => {
    await turn(true);
    const said = [];
    for (const where of ["Auto", "Custom"]) {
      await look(where);
      await ready(where);
      await reading();
      said.push(`${where} ${await onScreen(where)}, camera ${await run(() => window.last.video.join("x"))}`);
      await picture("side-" + where.toLowerCase());
    }
    return said.join("; ");
  });
  await trial("on its side, Auto reads a small card", async () => {
    await look("Auto", { text: card(), square: 2.5 });
    return reads("the card is read");
  });
  for (const [where, parts] of [["Custom", CUSTOM], ["Auto", AUTO]]) {
    await trial(`${where}, the phone turned while the camera is read`, async () => {
      await turn(true);
      await look(where);
      await ready(where);
      await reading();
      const before = await run(() => window.last.video.join("x"));
      await turn(false);
      await reading();
      const after = await run(() => window.last.video.join("x"));
      await pause(1000);
      const got = await run(places, parts);
      await picture("turned-" + where.toLowerCase());
      assert.deepEqual(got.outside, [], `all on the screen after the turn: ${JSON.stringify(got)}`);
      return `the camera gave ${before}, then ${after}`;
    });
  }
  await trial("turned upright under way, then a small card", async () => {
    await turn(true);
    await look("Auto", { text: "", square: 2.5 });
    await ready("Auto");
    await turn(false);
    await reading();
    await run((text) => window.hold(text), card());
    return reads("the card is read");
  });
  // The site's own menu with every level open: Safari's bars must not lie over the end of it.
  await trial("the last link in the menu", async () => {
    await visit("");
    const got = await run(async () => {
      document.getElementById("site-menu-toggle").checked = true;
      for (const level of document.querySelectorAll(".site-menu-links input[type=checkbox]")) level.checked = true;
      const panel = document.querySelector(".site-menu-links");
      for (let i = 0; i < 2; i++) {
        await new Promise((done) => setTimeout(done, 400));
        panel.scrollTop = panel.scrollHeight;
      }
      const last = [...panel.querySelectorAll("a")].filter((one) => one.getClientRects().length).at(-1);
      return { link: last.textContent.trim(), bottom: Math.round(last.getBoundingClientRect().bottom), panel: Math.round(panel.getBoundingClientRect().bottom), screen: Math.round(visualViewport.height) };
    });
    await picture("menu");
    assert.ok(got.bottom <= got.screen + 1, "it can be read: " + JSON.stringify(got));
    return JSON.stringify(got);
  });
} catch (error) {
  await step("the start", () => { throw error; });
} finally {
  if (session && !silent) await go("DELETE", "").catch(() => {});
  own?.kill();
}
finish();
