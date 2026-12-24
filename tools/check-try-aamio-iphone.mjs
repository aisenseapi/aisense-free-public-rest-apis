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
//
// Xcode 27 has no Simulator, and Safari's driver finds no phone with it. There the page does the work itself, one script
// at a time from tools/serve-web.mjs, so PAGE has to come from that server. Safari has no camera then, and every camera is
// a drawn one.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { setTimeout as pause } from "node:timers/promises";
import { contactFragment, makeDevicePacket } from "../web/assets/try-aamio-earshot.js";
import { command, finish, folderOf, hasSimulator, light, note, picture as photograph, rotate, rotateByCommand, rotateByKey, show, step, turnOn } from "./iphone.mjs";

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
let byPage = false; // The page does the work, without a driver.
let turns = true; // The phone can be turned here.

// Each command has a connection of its own: one that has been idle may be closed at the other end.
const send = (method, path, body) => new Promise((resolve, reject) => {
  const asked = request(driver + path, { method, agent: false, headers: { "content-type": "application/json" }, timeout: 240_000 }, (answer) => {
    let text = "";
    answer.setEncoding("utf8");
    answer.on("data", (more) => { text += more; });
    answer.on("end", () => resolve({ ok: answer.statusCode < 300, text }));
    answer.on("error", reject);
  });
  asked.on("timeout", () => asked.destroy(new Error("nothing in four minutes")));
  asked.on("error", reject);
  asked.end(body && JSON.stringify(body));
});
async function ask(method, path, body) {
  const answer = await send(method, path, body)
    .catch((error) => { silent = true; throw new Error(`the driver gave no answer to ${method} ${path}: ${error.code || error.message}`); });
  const { value } = JSON.parse(answer.text);
  if (!answer.ok) throw new Error(`${value?.error}: ${value?.message}`.slice(0, 300));
  return value;
}
const go = async (method, path, body) => (byPage ? inPage[`${method} ${path}`]?.(body) : ask(method, `/session/${session}${path}`, body));

// What a driver does, for the page that does the work itself. Each page has a number of its own.
let number = 0;
let address = "";
async function openInSafari(where) {
  for (let left = 3; ;) {
    try {
      return command("xcrun", "simctl", "openurl", device, where);
    } catch (error) {
      note("the phone did not open the address: " + error.message.slice(0, 200));
      if (!--left) throw error;
      await pause(10_000);
    }
  }
}
const give = (script, args = [], seconds = 120) => ask("POST", `/drive/do?page=${number}&seconds=${seconds}`, { script, args });
const inPage = {
  "POST /execute/async": ({ script, args }) => give(script, args),
  "POST /url": async ({ url }) => {
    const [page, hash = ""] = url.split("#");
    const same = page === address;
    address = page;
    if (page === "about:blank") return; // The next address is loaded anew.
    if (same) return void await give("location.hash = arguments[0]; arguments[1]();", [hash]);
    const next = `${page}?drive=${Date.now()}${hash && "#" + hash}`;
    // A page that is gone says so at once. One that goes to the next address never answers.
    const gone = !number || await Promise.race([give("location.replace(arguments[0]);", [next]).catch(() => true), pause(2000)]);
    if (gone) await openInSafari(next);
    number = new URL(next).searchParams.get("drive");
    await give("arguments[0]();", [], 180);
  },
};

// Runs a function in the page and waits for its answer.
async function run(fn, ...args) {
  const got = await go("POST", "/execute/async", { args, script: `const done = arguments[arguments.length - 1];
    (async () => (${fn})(...[...arguments].slice(0, -1)))().then((value) => done({ value }), (error) => done({ error: String(error) }));` });
  if (got.error) throw new Error(got.error);
  return got.value;
}
// A simulated phone gets three times as long: the machine under it has no time to spare.
async function until(what, seconds, fn, ...args) {
  const most = seconds * (device ? 3 : 1);
  for (const end = Date.now() + most * 1000; ;) {
    const got = await run(fn, ...args);
    if (got) return got;
    if (Date.now() > end) throw new Error(`${what}: not within ${most} seconds`);
    await pause(100);
  }
}
const press = (selector) => run((name) => document.querySelector(name).click(), selector);
async function picture(name) {
  const png = `${folder}/${name}.png`;
  await pause(device ? 2500 : 0); // A slow machine draws the screen in pieces.
  if (device) return photograph(device, png);
  writeFileSync(png, Buffer.from(await go("GET", "/screenshot"), "base64"));
  return light(png);
}
async function turn(side) {
  // A slow machine takes long. Asked twice, the phone would turn twice.
  const turned = () => until(side ? "the phone lies on its side" : "the phone stands", 60, (wide) => (innerWidth > innerHeight) === wide, side);
  if (process.env.DRIVER) await go("POST", "/orientation", { orientation: side ? "LANDSCAPE" : "PORTRAIT" });
  else if (byPage) {
    turns = false;
    rotateByCommand(side, device);
  } else {
    await show(device);
    rotate(side);
    await turned().catch((error) => {
      note(error.message + ", now with the keys");
      rotateByKey(side);
    });
  }
  await turned();
  turns = true;
}

// ---- In the page ----
// Counts what the reader takes, and keeps what the camera was asked for and gave.
function watch() {
  window.problems = [];
  addEventListener("error", (event) => window.problems.push(event.message));
  addEventListener("unhandledrejection", (event) => window.problems.push(String(event.reason)));
  Object.assign(window, { looks: 0, last: null, changes: 0 });
  // A slow machine needs more than the 45 seconds a camera is on.
  const later = window.setTimeout;
  window.limit = 900_000;
  window.setTimeout = (work, ms, ...rest) => later(work, ms === 45_000 ? window.limit : ms, ...rest);
  // Safari on a busy phone may fail to give a picture. The page goes on, and what Safari said is kept here.
  window.missed = [];
  window.wishes = 0;
  const scroll = window.scrollTo;
  // Told to be deaf, it drops the wishes of six seconds, counted from the first one: the page asks for ten.
  window.scrollTo = (...where) => {
    window.wishes++;
    if (window.deaf) Object.assign(window, { deaf: false, hears: performance.now() + 6000 });
    if (!(performance.now() < window.hears)) scroll.apply(window, where);
  };
  const pen = CanvasRenderingContext2D.prototype;
  const noted = (name, work) => function (...rest) {
    try {
      return work.apply(this, rest);
    } catch (error) {
      window.missed.push(`${name}: ${error.name}: ${error.message}`);
      throw error;
    }
  };
  pen.getImageData = noted("getImageData", pen.getImageData);
  const paint = window.paint = noted("drawImage", pen.drawImage);
  pen.drawImage = function (source, ...rest) {
    paint.call(this, source, ...rest);
    if (source instanceof HTMLVideoElement) {
      window.looks++;
      window.from ??= source.parentElement.getBoundingClientRect().toJSON();
      window.last = { ctx: this, video: [source.videoWidth, source.videoHeight], part: rest.slice(0, 4).map(Math.round) };
    }
  };
  // The prototype, since Safari may throw away navigator.mediaDevices while nobody holds it, with what was put on it.
  const real = MediaDevices.prototype.getUserMedia;
  MediaDevices.prototype.getUserMedia = async function (wanted) {
    const stream = await real.call(this, wanted);
    const track = window.track = stream.getVideoTracks()[0];
    const change = track.applyConstraints.bind(track);
    track.applyConstraints = (...what) => { window.changes++; return change(...what); };
    return stream;
  };
}
// The drawn camera. The picture stands when the phone stands, and a hand is never quite still.
async function draw(text, square) {
  const { encode } = await import("/assets/aamio/qrcode-qrcast-0.5.0/symbol.js");
  window.hold = async (value) => {
    const rows = encode(value).rows();
    const code = Object.assign(document.createElement("canvas"), { width: rows.length * 8, height: rows.length * 8 });
    const pen = code.getContext("2d");
    pen.fillStyle = "#e1e4eb";
    pen.fillRect(0, 0, code.width, code.height);
    pen.fillStyle = "#181a1e";
    rows.forEach((row, y) => row.forEach((dark, x) => { if (dark) pen.fillRect(x * 8, y * 8, 8, 8); }));
    // An image, since Safari may empty a canvas that is painted once.
    const picture = new Image();
    picture.src = code.toDataURL();
    await picture.decode();
    window.code = { picture, side: rows.length * square };
  };
  window.code = null;
  if (text) await window.hold(text);
  MediaDevices.prototype.getUserMedia = async () => {
    const canvas = document.body.appendChild(document.createElement("canvas"));
    canvas.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:.01;pointer-events:none";
    const ctx = canvas.getContext("2d");
    const frame = () => {
      const [width, height] = innerWidth > innerHeight ? [1920, 1080] : [1080, 1920];
      if (canvas.width !== width) Object.assign(canvas, { width, height });
      ctx.fillStyle = "#282c34";
      ctx.fillRect(0, 0, width, height);
      if (!window.code) {
        // Something light that is never quite still.
        ctx.fillStyle = "#e1e4eb";
        return ctx.fillRect(width / 2 - 60 + (Math.random() - 0.5) * 6, height / 2 - 60, 120, 120);
      }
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

// Is the camera picture on the phone's screen too? Safari puts it there by itself, and the page cannot tell: once the box
// was empty on the phone while the page read the pictures. Only for a phone that stands.
async function shown(name) {
  const seen = [];
  for (let left = 3; left; left--) {
    seen.push(await picture(name));
    if (isCamera(seen.at(-1))) break;
    await pause(3000);
  }
  if (seen.length > 1) note(`${name}: how light the camera's place was: ${seen}`);
  assert.ok(isCamera(seen.at(-1)), `the camera picture is on the screen, and not only in the page: ${seen}`);
}

// ---- The steps ----
// The empty box is 17 and the cameras 44 to 130. Far more is a white page, or something of Safari's own that lies over it.
const EMPTY = Number(process.env.EMPTY || 25);
const isCamera = (seen) => seen > EMPTY && seen < 200;
const VIEWS = {
  Custom: { hash: "#qrcast", tab: "#mode-custom", start: "#qr-camera", stop: "#qr-cancel", out: "#qr-out", words: "Aim at one",
    parts: ["#qr-view .try-camera-picture", "#qr-zoom", "#qr-view output", "#qr-cancel", "#qr-out"] },
  Auto: { hash: "", tab: "#mode-auto", start: "#start-scan", stop: "#start-camera-stop", out: "#start-out", words: "Keep the card",
    parts: ["#start-camera .try-camera-picture", "#start-camera-stop", "#start-out"] },
};
const starts = (name, words) => document.querySelector(name).textContent.startsWith(words);
const stopped = () => window.track?.readyState === "ended";
const reading = async (more = 4) => {
  const from = await run(() => window.looks);
  await until("the camera is read", 40, (n) => window.looks > n, from + more);
};
async function visit(hash) {
  await go("POST", "/url", { url: "about:blank" });
  await go("POST", "/url", { url: PAGE + hash });
  await until("the page starts", 120, () => window.__tryAamioLoaded && document.getElementById("try-status").hidden);
  await run(watch);
}
async function open(where, drawn) {
  await visit(VIEWS[where].hash);
  if (drawn) await run(draw, drawn.text, drawn.square);
  await press(VIEWS[where].start);
}
async function ready(where) {
  const { out, words } = VIEWS[where];
  try {
    await until("the camera is ready", 60, starts, out, words);
  } catch (error) {
    throw new Error(`${error.message}. The page says: ${await run((name) => document.querySelector(name).textContent, out)}`);
  }
  await reading();
}
// The page scrolls by itself, for some seconds on a slow machine. Then all of it is there and stays. Safari can drop its
// wishes to scroll, so they are counted.
async function onScreen(where, parts = VIEWS[where].parts) {
  let got;
  for (let left = device ? 30 : 12, quiet = 0; left && quiet < 3; left--) {
    await pause(700);
    const before = got?.picture;
    got = await run(places, parts);
    quiet = !got.outside.length && got.picture === before ? quiet + 1 : 0;
  }
  assert.deepEqual(got.outside, [], `${where}, all on the screen: ${JSON.stringify(got)}`);
  assert.ok(got.sideways <= 0, `${where}, nothing sticks out: ${got.sideways} px`);
  const zoom = parts.includes("#qr-zoom") && await run(() => document.getElementById("qr-zoom").offsetWidth);
  assert.ok(zoom === false || zoom >= 120, `${where}, Zoom is long enough to drag: ${zoom} px`);
  const wishes = await run(() => { const all = window.wishes; window.wishes = 0; return all; });
  return `${got.seen}, header to ${got.header}, ${got.picture}${zoom ? `, Zoom ${zoom} px` : ""}, asked to scroll ${wishes} times`;
}
async function reads(what) {
  const began = Date.now();
  await until(what, 40, () => document.getElementById("start-review").getBoundingClientRect().height > 0);
  const took = Date.now() - began;
  assert.equal(await run(() => document.getElementById("start-owner").textContent), keys.public, "the key on the card");
  await until("the camera is off", 10, stopped);
  return `read in ${took} ms`;
}
const clean = async () => {
  assert.deepEqual(await run(() => window.problems), [], "errors on the page");
  const missed = await run(() => window.missed);
  if (missed.length) note(`${missed.length} pictures could not be read, and the page went on: ${[...new Set(missed)].join(" / ")}`);
};

// Safari puts nothing on the screen while the box is outside it. So the camera starts where the page happens to be, in
// sight and outside the screen, and the page goes away from it and back. When the box stays empty, one thing after another
// is tried until the picture is there.
async function shows(trial) {
  const place = (name, part) => run(async (which, how) => {
    for (let i = 0; i < 40; i++) {
      const by = document.querySelector(which).getBoundingClientRect().top - innerHeight * how;
      if (Math.abs(by) < 4 || (scrollY < 1 && by < 0)) break;
      scrollBy({ top: by, behavior: "instant" });
      await new Promise((done) => setTimeout(done, 150));
    }
  }, name, part);
  const tries = [
    ["three seconds more", () => pause(3000)],
    ["the element is hidden and shown", (video) => run(async (name) => {
      const one = document.querySelector(name);
      one.style.display = "none";
      one.getBoundingClientRect();
      await new Promise((done) => setTimeout(done, 100));
      one.style.display = "";
    }, video)],
    ["the camera is put into it again", (video) => run((name) => {
      const one = document.querySelector(name);
      const stream = one.srcObject;
      one.srcObject = null;
      one.srcObject = stream;
      return one.play();
    }, video)],
  ];
  const look = async (name, video) => {
    let seen = await picture(name);
    if (isCamera(seen)) return String(seen);
    const said = [`EMPTY ${seen}`];
    for (const [what, work] of tries) {
      await work(video);
      await pause(1500);
      seen = await picture(`${name}-${said.length}`);
      said.push(`${what}: ${seen}`);
      if (isCamera(seen)) break;
    }
    return said.join(", ");
  };
  const all = [];
  for (const where of ["Custom", "Auto"]) {
    const { tab, start, stop, parts: [box] } = VIEWS[where];
    for (let round = 1; round <= Number(process.env.ROUNDS || 3); round++) {
      for (const how of round === 1 ? ["as it is", "in sight", "outside"] : ["in sight", "outside"]) {
        await trial(`${round}, ${where}, ${how}`, async () => {
          const name = `${where}-${round}-${how}`.toLowerCase().replaceAll(" ", "-");
          // What the round before this one left behind when it failed.
          if (await run(() => window.track?.readyState === "live")) await press(stop);
          await press(tab);
          if (how !== "as it is") await place(start, how === "in sight" ? 0.3 : where === "Custom" ? 1.1 : -1);
          await run((deaf) => { Object.assign(window, { deaf, hears: 0, wishes: 0, from: null }); }, how === "outside");
          await press(start);
          await ready(where);
          const away = await run(() => Math.round(Math.max(0, window.from.top - innerHeight, -window.from.bottom)));
          assert.ok(how !== "outside" || away, "the first picture came while the box was outside the screen");
          await onScreen(where);
          const seen = [`started ${away ? away + " px outside the screen" : "in sight"}: ${await look(name, box + " video")}`];
          if (how === "in sight") {
            await place(".site-footer", 0.5);
            await pause(2000);
            await place(box, 0.15);
            await pause(1000);
            seen.push(`away and back: ${await look(name + "-back", box + " video")}`);
          }
          await press(stop);
          await until("the camera is off", 10, stopped);
          await clean();
          all.push(...seen);
          assert.ok(!seen.some((one) => one.includes("EMPTY")), "the camera picture is on the screen, and not only in the page: " + seen.join("; "));
          return seen.join("; ");
        });
      }
    }
  }
  note(`${all.filter((one) => one.includes("EMPTY")).length} of ${all.length} looks found the box empty`);
}

let port = 4455;
async function startDriver() {
  own?.kill();
  own = spawn("safaridriver", ["-p", String(port)], { stdio: "inherit" });
  own.on("error", (error) => note("the driver: " + error.message));
  driver = "http://127.0.0.1:" + port++;
  for (const end = Date.now() + 120_000; ;) {
    const why = await send("GET", "/status").then((answer) => (answer.ok ? "" : answer.text), (error) => error.code || error.message);
    if (!why) break;
    if (Date.now() > end) throw new Error("Safari's driver is not up: " + why);
    await pause(250);
  }
  silent = false;
}
// The driver first, while the machine is idle.
async function start() {
  byPage = !hasSimulator();
  if (!byPage) await startDriver();
  device = await turnOn(phone, version);
  if (byPage) driver = new URL(PAGE).origin;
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
      if (silent) await startDriver(); // Once it was gone after ten minutes on a busy machine.
      await pause(5000);
    }
  }
}
const trial = (name, work, possible = true) => {
  if (silent || !possible) return note(`left out, since ${silent ? "the driver is silent" : "the phone cannot be turned here"}: ${name}`);
  return step(name, work, (number) => picture("fail-" + number));
};
try {
  if (!driver) await start();
  if (byPage) note(`${phone}: the page does the work, and every camera is a drawn one`);
  else await openSafari();
  await go("POST", "/timeouts", { script: 120_000, pageLoad: 180_000 });

  // Both views on one visit, since a slow machine takes long to load a page.
  await trial("the page starts", async () => {
    await visit("#qrcast");
    if (byPage) await run(draw, "", 2.5);
    return run(() => [navigator.userAgent.match(/Version\/[\d.]+/)?.[0], `${innerWidth}x${innerHeight}`, "safe: " + isSecureContext].join(", "));
  });
  if (process.env.ONLY === "picture") {
    await shows(trial);
    throw null;
  }
  for (const where of ["Custom", "Auto"]) {
    const { tab, start, stop, out } = VIEWS[where];
    await trial(`${where} with ${byPage ? "a drawn camera" : "Safari's own test camera"}, everything on the screen`, async () => {
      await press(tab);
      await press(start);
      await ready(where);
      const said = await onScreen(where);
      await shown(where.toLowerCase());
      return said;
    });
    if (where === "Custom") await trial("what the camera gives", async () => {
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
      return JSON.stringify(got);
    });
    for (const side of [true, false]) {
      await trial(`${where}, ${side ? "laid on its side" : "stood up again"} while the camera is read`, async () => {
        const before = await run(() => window.last.video.join("x"));
        await turn(side);
        await reading();
        const said = await onScreen(where);
        await (side ? picture : shown)(where.toLowerCase() + (side ? "-side" : "-again"));
        return `${said}, camera ${before} and ${await run(() => window.last.video.join("x"))}`;
      }, turns);
    }
    if (where === "Custom") await trial("Zoom: the number, the picture and what is read", async () => {
      await run(() => {
        const zoom = document.getElementById("qr-zoom");
        zoom.value = 2.5;
        zoom.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await reading();
      const got = await run(() => ({ said: document.querySelector("#qr-view output").textContent, shown: document.getElementById("qr-video").style.transform, part: window.last.part, video: window.last.video }));
      assert.deepEqual([got.said, got.shown], ["2.5x", "scale(2.5)"]);
      assert.ok(got.part[2] <= Math.min(...got.video) / 2.5 + 1, "less of the picture is read: " + JSON.stringify(got));
      await shown("zoom");
      return JSON.stringify(got);
    });
    await trial(`${where}, stopped: the words and the button are on the screen`, async () => {
      await press(stop);
      await until("the camera is off", 10, stopped);
      const said = await onScreen(where, [start, out]);
      await clean();
      return said;
    });
  }
  // The camera stops by itself while someone reads further down.
  for (const where of ["Custom", "Auto"]) {
    const { tab, start, out } = VIEWS[where];
    await trial(`${where}, the time is up while someone reads further down`, async () => {
      await press(tab);
      await run(() => { window.limit = 12_000; });
      await press(start);
      await ready(where);
      const place = () => run(() => Math.round(document.querySelector(".site-footer").getBoundingClientRect().top - innerHeight));
      await run((by) => scrollTo({ top: scrollY + by, behavior: "instant" }), await place());
      const before = await place();
      await until("the camera is off", 40, stopped);
      const words = await run((name) => document.querySelector(name).textContent, out);
      await pause(1000);
      const after = await place();
      await run(() => { window.limit = 900_000; });
      assert.ok(Math.abs(after - before) < 3, `the page stays: ${before}, then ${after}`);
      return `${words} ${before}, then ${after}`;
    });
  }
  // The site's own menu with every level open: Safari's bars must not lie over the end of it.
  await trial("the last link in the menu", async () => {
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
  for (const [where, square] of [["Auto", 2.5], ["Custom", 2]]) {
    await trial(`${where} reads a card with squares of ${square} pixels`, async () => {
      await open(where, { text: card(), square });
      const said = await reads("the card is read");
      await clean();
      return said;
    });
  }
  for (const side of [true, false]) {
    await trial(`${side ? "laid on its side" : "stood up"} under way, then a small card`, async () => {
      await open("Auto", { text: "", square: 2.5 });
      await ready("Auto");
      await turn(side);
      await reading();
      await run((text) => window.hold(text), card());
      return reads("the card is read");
    }, turns);
  }
  await trial("a camera that is refused", async () => {
    await go("POST", "/apple/permissions", { permissions: { getUserMedia: false } });
    await open("Auto");
    await until("Auto says so", 40, starts, "#start-out", "The camera could not start.");
    await press("#mode-custom");
    await go("POST", "/url", { url: PAGE + "#qrcast" });
    await press("#qr-camera");
    await until("Custom says so", 40, starts, "#qr-out", "Could not start the camera.");
  });
} catch (error) {
  if (error) await step("the start", () => { throw error; });
} finally {
  if (session && !silent) await go("DELETE", "").catch(() => {});
  own?.kill();
}
finish();
