// The camera on /try-aamio in Safari on a simulated iPhone. It needs a Mac with Xcode. It opens no inbox and sends
// nothing: the contact card is signed here for ten minutes and read by the page alone.
//
// Two cameras take turns. WebKit's own test camera comes through getUserMedia the way a real one does, so it shows what
// Safari gives the page. It has no code in its picture, so a drawn camera, a canvas made into a stream, holds up the card.
// A simulator has no lens, so sharpness and a glaring screen are left for a real phone.
//
//   node tools/check-try-aamio-iphone.mjs "iPhone 17" 26.5 [folder for pictures]
//
// PAGE is the page to try, the live one unless it is set. DRIVER is a WebDriver that already runs, without a simulator.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { setTimeout as pause } from "node:timers/promises";
import { contactFragment, makeDevicePacket } from "../web/assets/try-aamio-earshot.js";

const PAGE = process.env.PAGE || "https://aisense.no/try-aamio";
const [phone, version, pictures = "pictures"] = process.argv.slice(2);
const folder = `${pictures}/${(phone || "browser").toLowerCase().replaceAll(/[^a-z0-9]+/g, "-").replace(/-$/, "")}`;
const command = (name, ...args) => execFileSync(name, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 600_000 });
mkdirSync(folder, { recursive: true });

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
// A finger on something. Safari's driver does not always turn its touches into a click, so the page notes what it felt,
// and the script presses the button itself when no click came. A step says so.
let byScript = 0;
async function finger(selector) {
  await run((name) => {
    window.heard = false;
    if (window.felt) return void (window.felt.length = 0);
    window.felt = [];
    for (const type of ["touchstart", "touchend", "touchcancel", "pointerdown", "pointerup", "pointercancel", "mousedown", "mouseup", "click", "contextmenu", "selectionchange"]) {
      addEventListener(type, (event) => {
        const at = event.changedTouches?.[0] || event;
        const on = event.target?.closest?.("[id]")?.id || event.target?.nodeName || "";
        window.felt.push(`${type}@${Math.round(performance.now())}${at.clientX === undefined ? "" : ` ${Math.round(at.clientX)},${Math.round(at.clientY)}`} ${on}`);
        if (type === "click" && event.target.closest(window.meant)) window.heard = true;
      }, { capture: true, passive: true });
    }
  }, selector);
  const box = await run((name) => {
    window.meant = name;
    const { left, top, width, height } = document.querySelector(name).getBoundingClientRect();
    return `${Math.round(left)},${Math.round(top)} ${Math.round(width)}x${Math.round(height)}`;
  }, selector);
  const found = await go("POST", "/element", { using: "css selector", value: selector });
  const began = Date.now();
  await go("POST", `/element/${Object.values(found)[0]}/click`, {});
  const took = Date.now() - began;
  for (let i = 0; i < 20 && !(await run(() => window.heard)); i++) await pause(100);
  return { heard: await run(() => window.heard), felt: `${selector} at ${box}, the driver took ${took} ms: ${(await run(() => window.felt.join("; "))).slice(0, 900) || "nothing"}` };
}
async function tap(selector) {
  const { heard, felt } = await finger(selector);
  if (heard) return;
  note("no click, " + felt);
  byScript++;
  await run((name) => {
    getSelection().removeAllRanges();
    document.querySelector(name).click();
  }, selector);
}
// The same finger on a button of an empty page: without a click here, the driver is to blame and not the page.
async function plainButton() {
  await go("POST", "/url", { url: "about:blank" });
  await run(() => {
    document.head.innerHTML = '<meta name="viewport" content="width=device-width, initial-scale=1">';
    document.body.innerHTML = '<p style="margin:60px 20px">A plain page</p><button id="plain" style="margin:0 20px;padding:20px;font-size:20px">Press</button>';
  });
  await pause(1000);
  for (let i = 1; i <= 3; i++) {
    const { heard, felt } = await finger("#plain");
    note(`a plain page, finger ${i}: ${heard ? "a click" : "no click"}, ${felt}`);
    await pause(1500);
  }
}
// The whole screen with Safari's own bars. The driver is not asked, so there is a picture when it is stuck too.
async function picture(name) {
  const file = `${folder}/${name}.png`;
  if (!device) return writeFileSync(file, Buffer.from(await go("GET", "/screenshot"), "base64"));
  command("xcrun", "simctl", "io", device, "screenshot", file);
  command("sips", "-s", "format", "jpeg", "-s", "formatOptions", "60", "-Z", "1200", file, "--out", file.replace(/png$/, "jpg"));
  command("rm", file);
}
async function turn(side) {
  const turned = () => until(side ? "the phone lies on its side" : "the phone stands", 15, (wide) => (innerWidth > innerHeight) === wide, side);
  if (process.env.DRIVER) await go("POST", "/orientation", { orientation: side ? "LANDSCAPE" : "PORTRAIT" });
  else {
    // The phone runs without a window until it is to be turned.
    const press = (what) => {
      command("/bin/bash", "-c", `pgrep -x Simulator >/dev/null || { open -a Simulator --args -CurrentDeviceUDID ${device}; sleep 15; }; open -a Simulator`);
      command("osascript", "-e", `tell application "System Events" to tell process "Simulator" to ${what}`);
    };
    press(`click menu item "Rotate ${side ? "Left" : "Right"}" of menu 1 of menu bar item "Device" of menu bar 1`);
    await turned().catch((error) => {
      note(error.message + ", now with the keys");
      press(`key code ${side ? 123 : 124} using command down`);
    });
  }
  await turned();
  await pause(1200);
}

// ---- In the page ----
// Counts what the reader takes, and keeps what the camera was asked for and gave.
function watch() {
  // A finger that lands elsewhere does nothing: this check opens no inbox.
  addEventListener("click", (event) => {
    if (event.target.closest("#start-scan, #start-camera-stop, #qr-camera, #qr-cancel")) return;
    event.stopImmediatePropagation();
    event.preventDefault();
  }, { capture: true });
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
  await tap(where === "Auto" ? "#start-scan" : "#qr-camera");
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

const began = Date.now();
const note = (words) => console.log(`${String(Math.round((Date.now() - began) / 1000)).padStart(4)} s  ${words}`);
// Safari's driver first, while the machine is idle. Then the phone, with Safari opened once: its very first start is slow.
async function start() {
  own = spawn("safaridriver", ["--diagnose", "-p", "4455"], { stdio: "inherit" });
  own.on("error", (error) => note("the driver: " + error.message));
  own.on("exit", (code, signal) => note(`the driver ended: ${code ?? signal}`));
  driver = "http://127.0.0.1:4455";
  for (const end = Date.now() + 120_000; ;) {
    const why = await fetch(driver + "/status").then((answer) => (answer.ok ? "" : "status " + answer.status), (error) => error.cause?.code || error.message);
    if (!why) break;
    if (Date.now() > end) throw new Error("Safari's driver is not up: " + why);
    await pause(250);
  }
  note("the driver is up");
  const all = JSON.parse(command("xcrun", "simctl", "list", "devices", "available", "-j")).devices;
  const found = all["com.apple.CoreSimulator.SimRuntime.iOS-" + version.replaceAll(".", "-")]?.find((one) => one.name === phone);
  if (!found) throw new Error(`no ${phone} with iOS ${version} here: ${JSON.stringify(Object.fromEntries(Object.entries(all).map(([os, list]) => [os.split(".").pop(), list.map((one) => one.name)])))}`);
  device = found.udid;
  command("xcrun", "simctl", "bootstatus", device, "-b");
  note("the phone is up, the load is " + loadavg().map((one) => one.toFixed(1)).join(" "));
  command("xcrun", "simctl", "launch", device, "com.apple.mobilesafari");
  await pause(15_000);
  command("xcrun", "simctl", "terminate", device, "com.apple.mobilesafari");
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
// What Safari's driver wrote about itself, for a start that failed.
function driverLog() {
  try {
    console.log(command("/bin/bash", "-c", 'cd ~/Library/Logs/com.apple.WebDriver && for f in $(ls -t | head -2); do echo "== $f"; tail -n 40 "$f" | cut -c1-400; done; xcrun simctl list devices booted; lsof -nP -iTCP -sTCP:LISTEN | grep -i -E "driver|4455"'));
  } catch (error) {
    console.log("no log of the driver: " + error.message.slice(0, 300));
  }
}

const results = [];
async function step(name, work) {
  if (silent) return;
  const began = Date.now();
  const before = byScript;
  try {
    const said = await work();
    results.push(true);
    console.log(`ok    ${name} (${((Date.now() - began) / 1000).toFixed(1)} s${byScript > before ? ", pressed by the script" : ""})${said ? ": " + said : ""}`);
  } catch (error) {
    results.push(false);
    console.log(`FAIL  ${name}: ${error.message.slice(0, 900)}`);
    await picture("fail-" + results.length).catch(() => {});
  }
}

try {
  if (!driver) await start();
  await openSafari();
  await go("POST", "/timeouts", { script: 30_000, pageLoad: 60_000 });

  await plainButton().catch((error) => note("the plain page: " + error.message));
  await step("Custom with Safari's own test camera", async () => {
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
    return JSON.stringify(got);
  });
  await step("Custom, everything on the screen", async () => {
    const said = await onScreen("Custom");
    await picture("custom");
    await tap("#qr-cancel");
    await until("the camera is off", 3, stopped);
    return said;
  });
  await step("Auto with Safari's own test camera", async () => {
    await look("Auto");
    await ready("Auto");
    await reading();
    const said = await onScreen("Auto");
    await picture("auto");
    await tap("#start-camera-stop");
    await until("the camera is off", 3, stopped);
    await clean();
    return said;
  });
  for (const [where, square] of [["Auto", 2.5], ["Auto", 2], ["Custom", 2.5]]) {
    await step(`${where} reads a card with squares of ${square} pixels`, async () => {
      await look(where, { text: card(), square });
      const said = await reads("the card is read");
      await clean();
      return said;
    });
  }
  await step("a camera that is refused", async () => {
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
  await step("the phone on its side", async () => {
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
  await step("on its side, Auto reads a small card", async () => {
    await look("Auto", { text: card(), square: 2.5 });
    return reads("the card is read");
  });
  await step("turned upright while Safari's camera is read", async () => {
    await look("Custom");
    await ready("Custom");
    await reading();
    const before = await run(() => window.last.video.join("x"));
    await turn(false);
    await reading();
    const after = await run(() => window.last.video.join("x"));
    const said = await run(places, CUSTOM);
    await picture("turned");
    await tap("#qr-cancel");
    await until("the camera is off", 3, stopped);
    return `the camera gave ${before}, then ${after}; outside the screen after the turn: ${said.outside.join(", ") || "nothing"}`;
  });
  await step("turned upright under way, then a small card", async () => {
    await turn(true);
    await look("Auto", { text: "", square: 2.5 });
    await ready("Auto");
    await turn(false);
    await reading();
    await run((text) => window.hold(text), card());
    return reads("the card is read");
  });
  if (device) await step("away from Safari and back", async () => {
    await look("Custom");
    await ready("Custom");
    await reading();
    command("xcrun", "simctl", "launch", device, "com.apple.Preferences");
    await pause(3000);
    command("xcrun", "simctl", "launch", device, "com.apple.mobilesafari");
    await pause(2000);
    const said = await run(() => [document.visibilityState, window.track.readyState, document.getElementById("qr-out").textContent].join(", "));
    if (await run(stopped)) await tap("#qr-camera");
    await ready("Custom");
    await reading();
    await tap("#qr-cancel");
    return "back: " + said + "; then the camera is read again";
  });
  // Last, since the driver may never answer again after a finger that moves: https://bugs.webkit.org/show_bug.cgi?id=322937
  await step("a finger on Zoom", async () => {
    await look("Custom");
    await ready("Custom");
    await reading();
    const before = await run(() => {
      window.steps = [];
      document.getElementById("qr-zoom").addEventListener("input", (event) => window.steps.push(event.target.valueAsNumber));
      // What happens, written over the page's header for the picture: the driver may not be there to tell.
      const board = document.body.appendChild(document.createElement("pre"));
      board.style.cssText = "position:fixed;top:0;left:0;z-index:9999;margin:0;padding:4px;background:#fff;font:13px monospace;pointer-events:none";
      const from = window.looks;
      setInterval(() => { board.textContent = `zoom ${document.getElementById("qr-zoom").value}, steps ${window.steps.length}, looks ${window.looks - from}\nscroll ${scrollY}, ${document.getElementById("qr-video").style.transform}`; }, 200);
      const { left, top, width, height } = document.getElementById("qr-zoom").getBoundingClientRect();
      return { x: Math.round(left), y: Math.round(top + height / 2), width, scroll: scrollY, looks: window.looks };
    });
    assert.ok(before.width > 100, "the slider is there: " + before.width);
    const move = (part, duration) => ({ type: "pointerMove", duration, origin: "viewport", x: Math.round(before.x + 14 + (before.width - 28) * part), y: before.y });
    await go("POST", "/actions", { actions: [{ type: "pointer", id: "finger", parameters: { pointerType: "touch" }, actions: [
      move(0, 0), { type: "pointerDown", button: 0 }, ...[0.15, 0.3, 0.45, 0.6].map((part) => move(part, 250)), { type: "pause", duration: 600 }, { type: "pointerUp", button: 0 }] }] });
    await pause(500);
    await picture("zoom");
    const after = await run(() => ({ value: document.getElementById("qr-zoom").valueAsNumber, said: document.querySelector("#qr-view output").textContent,
      shown: document.getElementById("qr-video").style.transform, steps: window.steps, scroll: scrollY, looks: window.looks }));
    assert.ok(after.value > 2 && after.value < 3.6, "the slider follows the finger: " + JSON.stringify(after));
    assert.ok(after.steps.length > 2 && after.shown === `scale(${after.value})` && after.said === after.value.toFixed(1) + "x", JSON.stringify(after));
    assert.equal(after.scroll, before.scroll, "the page stays where it is");
    assert.ok(after.looks > before.looks, "the camera is read under the finger");
    await tap("#qr-cancel");
    await until("the camera is off", 3, stopped);
    return `${after.said} after ${after.steps.length} steps, ${after.looks - before.looks} looks meanwhile`;
  });
} catch (error) {
  results.push(false);
  console.log("FAIL  " + error.message.slice(0, 1800));
  if (own && !session) driverLog();
} finally {
  if (session && !silent) await go("DELETE", "").catch(() => {});
  own?.kill();
  if (device) command("/bin/bash", "-c", `f=$(ls -t ~/Library/Logs/com.apple.WebDriver/* | head -1); [ -f "$f" ] && gzip -c "$f" > "${folder}/driver.txt.gz"; xcrun simctl shutdown ${device}; pkill -x Simulator; true`);
}
console.log(`${results.filter(Boolean).length} of ${results.length} steps passed`);
process.exit(results.length && results.every(Boolean) ? 0 : 1);
