// /try-aamio under a finger, in Safari on a simulated iPhone as anyone uses it, without a driver. The words on the phone's
// screen are read, and the mouse presses on them, which the Simulator makes into a finger. It needs a Mac with Xcode.
//
// It starts and stops the camera, moves Zoom, turns the phone and leaves Safari for a while. It opens no inbox and sends
// nothing. Ordinary Safari on a simulator has no camera, so a drawn one takes its place.
//
//   node tools/serve-web.mjs 8461 &
//   node tools/check-try-aamio-finger.mjs "iPhone 17" 26.5 [folder for pictures]
//
// PAGE is the page to try. It has to come from tools/serve-web.mjs, which is told what the page got from the camera.
//
// ONLY=talk writes with the phone's own keyboard instead: to an inbox that is closed, many times, and while a question from
// a workflow arrives. The page plays aamio.at itself then.
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { cameraPlace, command, finish, folderOf, inPage, keyboardByMenu, note, openInSafari, picture, rotate, show, smaller, step, turnOn } from "./iphone.mjs";
import { CLOSED, NEWEST, QUESTION, card, isThere, sight, toTheEdge, workflow } from "./iphone-talks.mjs";

const PAGE = process.env.PAGE || "http://localhost:8461/try-aamio";
const [phone, version, pictures = "pictures"] = process.argv.slice(2);
const folder = folderOf(pictures, phone);
const work = mkdtempSync(join(tmpdir(), "finger-"));
const finger = join(work, "finger");
const shot = join(work, "screen.png");
// The two views with a camera: where they are, what shows that the page is there, the button, and what it says when it is on.
const Custom = { hash: "#qrcast", there: /^(Read a card or a poke link|Start camera)$/, button: /^Start camera$/, ready: /^Aim at one QR code/ };
const Auto = { hash: "", there: /Scan a contact card$/, button: /Scan a contact card$/, ready: /^Keep the card/ };
const STOP = /^Stop camera$/;
const NOT = /could not start/i;
let device;
let screen;
let camera = "own";
let looks = 0;
let looking = 0;

const take = () => command("xcrun", "simctl", "io", device, "screenshot", shot);
// The last pictures of the screen, for when something went by between two of them.
const LAST = 8;
const lately = (n) => join(work, `look-${n}.png`);
function keepLately(name) {
  for (let i = 0; i < LAST; i++) {
    const from = lately((looks + i) % LAST);
    if (!existsSync(from)) continue;
    copyFileSync(from, `${folder}/${name}-${i}.png`);
    smaller(`${folder}/${name}-${i}.png`);
  }
}
// The lines of words on the phone, in its own points, and where those points are on the Mac.
function see() {
  const began = Date.now();
  take();
  copyFileSync(shot, lately(looks++ % LAST));
  const [left, top, width, height] = command(finger, "window").trim().split(" ").map(Number);
  assert.ok(width > 100, "the phone has a window on the Mac");
  if (width > height) command("sips", "-r", "270", shot); // The picture always stands, also when the phone does not.
  const [size, ...lines] = command(finger, "see", shot).trim().split("\n");
  looking += Date.now() - began;
  const dots = Math.min(...size.split(" ").map(Number)) > 1000 ? 3 : 2;
  const [w, h] = size.split(" ").map((one) => Number(one) / dots);
  // The window has a title above the phone's own screen, in two rows on a narrow phone.
  const scale = width / w;
  const title = height - h * scale;
  assert.ok(title > 15 && title < 100, `the window is the phone's screen and a title: ${[left, top, width, height]} for ${w} x ${h}`);
  screen = { width: w, height: h, box: [left, top, width, height], place: (x, y) => [left + x * scale, top + height - (h - y) * scale] };
  return lines.map((line) => /^(-?\d+) (-?\d+) (\d+) (\d+) (.+)$/.exec(line)).filter(Boolean).map(([, ...found]) => {
    const [x, y, wide, high] = found.slice(0, 4).map((one) => Number(one) / dots);
    return { x, y, w: wide, cx: x + wide / 2, cy: y + high / 2, words: found[4].trim() };
  });
}
const touch = (x, y, x2 = x, y2 = y, seconds = 0) => command(finger, "drag", ...[...screen.place(x, y), ...screen.place(x2, y2), seconds].map(String));
const find = (lines, words) => lines.find((line) => words.test(line.words));
const all = (lines) => lines.map((line) => line.words).join(" | ");

// A slow machine needs half a minute for one look, and one look can miss a word, so there are always at least six of them.
async function waitFor(words, seconds, also = () => {}) {
  const end = Date.now() + seconds * 1000;
  for (let left = 5; ; left--) {
    const lines = see();
    const found = [words].flat().map((one) => find(lines, one));
    if (found.every(Boolean)) return Array.isArray(words) ? found : found[0];
    if (left < 1 && Date.now() > end) throw new Error(`${[words].flat().join(" and ")} not on the screen within ${seconds} seconds. It says: ${all(lines)}`);
    await also(lines);
    await pause(300);
  }
}
// Safari's own tip about its menu lies over the page until someone presses its cross.
async function noTip(lines) {
  const tip = find(lines, /^View Bookmarks/);
  if (!tip) return false;
  note("Safari's own tip lies over the page, and its cross is pressed");
  touch(screen.width - 38, tip.cy);
  await pause(1500);
  return true;
}
// Presses on words. When they are not there, or under Safari's bars, the page is pushed up first, as anyone would do.
async function press(words) {
  for (let left = 8; ; left--) {
    const lines = see();
    if (left && await noTip(lines)) continue;
    const found = find(lines, words);
    if (found && found.cy < screen.height * 0.84) return void touch(found.cx, found.cy);
    if (!left) throw new Error(`${words} is not there to press. It says: ${all(lines)}`);
    if (lines.length > 3) touch(screen.width / 2, screen.height * 0.6, screen.width / 2, screen.height * 0.35, 0.4);
    await pause(1500);
  }
}
// What the page has told the server about the camera.
const told = (words = "") => command("curl", "-s", new URL("/said", PAGE).href).split("\n").filter((line) => line.startsWith(words));
// Presses the button that starts the camera, and says yes when Safari asks for it. On a slow machine a press may become a
// long one, which marks the words and starts nothing, so it is repeated while the page has not asked for the camera.
let asked = 0;
async function pressStart({ button, ready }) {
  const [asks, noes] = [told("the page asks").length, told("no camera").length];
  await press(button);
  let pressed = Date.now();
  return waitFor(ready, 90, async (lines) => {
    const yes = find(lines, /^(Don.t Allow )?Allow$/);
    const no = told("no camera");
    if (yes) {
      asked++;
      touch(yes.x + yes.w - 20, yes.cy);
      await pause(800);
    } else if (no.length > noes || find(lines, NOT)) {
      await pause(3000);
      const why = told("no camera").slice(noes).at(-1) || `it says "${find(see(), NOT)?.words}", and the page has told: ${told().slice(-4).join(" / ")}`;
      throw Object.assign(new Error(why), { refused: true });
    } else if (told("the page asks").length === asks && Date.now() - pressed > 12_000) {
      note("pressed once more");
      await press(button);
      pressed = Date.now();
    }
  });
}
async function go({ hash, there }) {
  command("xcrun", "simctl", "openurl", device, `${PAGE}?camera=${camera}${hash}`);
  await pause(3000);
  await waitFor(there, 90, noTip);
}
// A simulator has no camera for ordinary Safari, so a drawn one takes its place once Safari has said no.
async function open(view) {
  await go(view);
  try {
    await pressStart(view);
  } catch (error) {
    if (!error.refused || camera === "drawn") throw error;
    note(`Safari's own camera: ${error.message}. From here on it is a drawn one`);
    keepLately("finger-refused");
    camera = "drawn";
    await go(view);
    await pressStart(view);
  }
}
const on = async () => { if (!find(see(), Custom.ready)) await open(Custom); };
const said = () => `Safari asked the person ${asked} time${asked === 1 ? "" : "s"}, and ${told("the camera is given").at(-1)}`;
// Two pictures of a camera that is on are never the same. On a standing phone only the camera's own place counts, since
// Safari has things that move as well. It has to change twice in a row: the page itself may still be on its way there.
const MIDDLE = [0.1, 0.31, 0.82, 0.57];
async function changes(wanted, times, seconds) {
  const look = () => { take(); return wanted && screen.width < screen.height ? cameraPlace(shot, MIDDLE) : readFileSync(shot); };
  let last = look();
  let row = 0;
  const end = Date.now() + seconds * 1000;
  for (let left = 8; left > 0 || Date.now() < end; left--) {
    await pause(1000);
    const next = look();
    row = last.equals(next) === wanted ? 0 : row + 1;
    if (row === times) return true;
    last = next;
  }
  return false;
}
const moves = () => changes(true, 2, 15);
const rests = () => changes(false, 1, 20);
// Drags Zoom from where its round handle stands to this part of its length. The number follows, and the page stays.
const NUMBER = /^\d[.,]?\dx$/i;
const valueOf = (line) => Number(line.words.replace(/\D/g, "")) / 10;
async function zoom(part) {
  const [label, number] = await waitFor([/^Zoom/, NUMBER], 30);
  // The handle's first and last place: after the word, and before the number.
  const [first, last] = [label.x + 63, number.x - 29];
  const x = (value) => first + (last - first) * (value - 1) / 3;
  const wanted = 1 + 3 * part;
  touch(x(valueOf(number)), label.cy, x(wanted), label.cy, 1.2);
  await pause(600);
  const [after, now] = await waitFor([/^Zoom/, NUMBER], 30);
  assert.ok(Math.abs(valueOf(now) - wanted) < 0.7, `the number follows the finger to ${wanted}: ${number.words}, then ${now.words}`);
  const moved = Math.abs(after.cy - label.cy);
  assert.ok(moved < 3, `the page stays where it is: ${moved}`);
  assert.ok(await moves(), "the picture moves");
  return `${number.words}, then ${now.words}`;
}
const shoot = (name) => picture(device, `${folder}/${name}.png`);
const failed = (number) => {
  shoot("finger-fail-" + number);
  const mac = `${folder}/finger-fail-${number}-mac.png`;
  command("screencapture", "-x", mac);
  smaller(mac);
  // The next step starts with a phone that stands.
  see();
  if (screen.width > screen.height) rotate(false);
};

// ---- The phone's keyboard ----
// It takes the lower part of the screen, and the field keeps the focus after a press on Send. The page tells where things
// are, since one look at the screen takes half a minute. Looks at the start and the end say the same as the page does.
async function keyboard() {
  let number = 0;
  let top = 0; // Where the page begins on the phone's screen.
  const { run, until } = inPage(async (script, args) => {
    const answer = await fetch(new URL(`/drive/do?page=${number}&seconds=120`, PAGE), { method: "POST", body: JSON.stringify({ script, args }) });
    const { value } = await answer.json();
    if (!answer.ok) throw new Error(value.message);
    return value;
  });
  const visit = async (hash) => {
    number = Date.now();
    const next = new URL(PAGE);
    next.search = `?aamio=here&drive=${number}`;
    next.hash = hash;
    await openInSafari(device, next.href);
    await until("the page starts", 60, () => window.__tryAamioLoaded && document.getElementById("try-status").hidden);
    await run(() => {
      window.wishes = 0;
      const scroll = window.scrollTo;
      window.scrollTo = (...where) => { window.wishes++; scroll.apply(window, where); };
    });
  };
  // The middle of something in the page, from the top of what is seen of it.
  const middle = (name) => run((which) => {
    const box = document.querySelector(which).getBoundingClientRect();
    return [box.left + box.width / 2 - visualViewport.offsetLeft, box.top + box.height / 2 - visualViewport.offsetTop];
  }, name);
  const tap = async (name) => {
    const [x, y] = await middle(name);
    touch(x, top + y);
  };
  // The same button on the screen and in the page tells where the page begins.
  async function align(words, name) {
    for (let left = 8; ; left--) {
      const [, before] = await middle(name);
      const lines = see();
      if (left && await noTip(lines)) continue;
      const [, y] = await middle(name);
      const found = find(lines, words);
      if (found && Math.abs(y - before) < 1) {
        top = found.cy - y;
        return note(`the page begins ${Math.round(top)} points down the screen`);
      }
      if (!left) throw new Error(`${words} is not there to measure from. It says: ${all(lines)}`);
      await pause(1500);
    }
  }
  // The rows of a keyboard are 54 points high, and a phone without a round button has 75 points below them.
  const below = () => (screen.height > 800 ? 75 : 0);
  const letter = (part) => touch(screen.width * part, screen.height - below() - 135);
  const sendKey = () => touch(screen.width - 46, screen.height - below() - 27);
  const isUp = () => visualViewport.height < innerHeight - 150;
  const isDown = () => visualViewport.height > innerHeight - 100;
  const typed = () => document.getElementById("talk-text").value;
  async function writeIn() {
    await tap("#talk-text");
    await until("the keyboard is up", 10, isUp).catch(async (error) => {
      note(error.message + ". The Simulator's own menu brings it");
      keyboardByMenu();
      await until("the keyboard is up, from the menu", 10, isUp);
    });
    for (let left = 3; !await run(typed); left--) {
      for (const part of [0.35, 0.55, 0.75]) letter(part);
      await pause(1000);
      if (await run(typed)) break;
      // The first time the phone may tell about its keyboard, with a button to go on.
      const lines = see();
      const on = find(lines, /^Continue$/);
      if (!left) throw new Error("no letter arrives. It says: " + all(lines));
      note(`no letter yet${on ? ", and the phone tells about its keyboard" : ""}`);
      if (on) touch(on.cx, on.cy);
      await pause(1500);
    }
    return run(typed);
  }

  await step("a finger in the field brings the phone's keyboard, and its letters arrive", async () => {
    command("xcrun", "simctl", "spawn", device, "defaults", "write", "com.apple.keyboard.preferences", "DidShowContinuousPathIntroduction", "-bool", "true");
    await visit(new URL(card()).hash);
    await until("the card is read", 20, isThere, "#start-review");
    await align(/^I checked the key/, "#start-write");
    await tap("#start-write");
    await until("the field is there", 10, isThere, "#talk-write");
    await pause(2000);
    const words = await writeIn();
    await pause(1000);
    const got = await run(sight, ["#talk-text"]);
    shoot("keyboard");
    assert.equal(got.scale, 1, "the phone does not make the page larger to write in it");
    assert.deepEqual(got.outside, []);
    return `"${words}", ${JSON.stringify(got)}`;
  }, failed);

  // A press, and where the words are two seconds after the page has its answer.
  const rounds = [];
  async function refused(how, press) {
    const calls = await run(() => { window.wishes = 0; return window.calls.length; });
    const hasAnswer = [(count) => window.calls.length > count && !document.getElementById("talk-send").disabled, calls];
    await press();
    await until("the page has its answer", 8, ...hasAnswer).catch(async (error) => {
      note(`${how}: ${error.message}. It is pressed once more`);
      shoot(`keyboard-missed-${rounds.length + 1}`);
      await press();
      await until("the page has its answer", 8, ...hasAnswer);
    });
    assert.equal(await run(() => document.querySelector("#talk-out.is-bad")?.textContent), CLOSED);
    await pause(2000);
    const got = { how, ...await run(sight, ["#talk-out", "#talk-text"]) };
    rounds.push(got);
    if (got.outside.length && rounds.filter((one) => one.outside.length).length < 5) {
      shoot(`keyboard-hidden-${rounds.length}`);
      await pause(8000);
      got.later = (await run(sight, ["#talk-out", "#talk-text"])).outside;
    }
    return got;
  }
  const verdict = (from) => {
    const mine = rounds.slice(from);
    const bad = mine.filter((one) => one.outside.length);
    assert.equal(bad.length, 0, `${bad.length} of ${mine.length} times the words were out of sight: ${JSON.stringify(bad.slice(0, 4))}`);
    return `${mine.length} of ${mine.length} in sight, ${JSON.stringify(mine[0])}`;
  };
  await step("a closed inbox: the keyboard comes up, then a finger on Send, six times", async () => {
    const from = rounds.length;
    for (let i = 0; i < 6; i++) {
      await run(() => document.activeElement.blur());
      await until("the keyboard is down", 10, isDown);
      await pause(1000);
      await writeIn();
      await pause(i % 2 ? 300 : 1500);
      await refused("from rest", () => tap("#talk-send"));
      if (!i) shoot("keyboard-closed");
    }
    return verdict(from);
  }, failed);
  await step("a closed inbox: a finger on Send with the field right above the keyboard, twelve times", async () => {
    const from = rounds.length;
    for (let i = 0; i < 12; i++) {
      await run(toTheEdge);
      await pause(500);
      await refused("at the edge", () => tap("#talk-send"));
    }
    return verdict(from);
  }, failed);
  await step("a closed inbox: the send key of the keyboard, eight times", async () => {
    const from = rounds.length;
    for (let i = 0; i < 8; i++) {
      await run(toTheEdge);
      await pause(500);
      await refused("the send key", sendKey);
    }
    return verdict(from);
  }, failed);
  await step("the words are on the phone's own screen, above the keyboard", async () => {
    const end = top + await run(() => visualViewport.height);
    const lines = see();
    shoot("keyboard-words");
    const found = [/inbox is closed/, /next message/].map((words) => find(lines, words));
    assert.ok(found.every(Boolean), "both ends of the words can be read. It says: " + lines.map((line) => line.words).join(" | "));
    assert.ok(found.every((line) => line.cy < end), `above ${Math.round(end)}: ${found.map((line) => Math.round(line.cy))}`);
    return `lines at ${found.map((line) => Math.round(line.cy))}, and the keyboard begins at ${Math.round(end)}`;
  }, failed);

  await step("a question from a workflow arrives while someone writes, and a finger answers it", async () => {
    await visit("");
    await run(() => document.getElementById("start-show").click());
    await run(workflow, await until("the contact card is there", 20, () => document.getElementById("start-url").textContent));
    await run(() => window.tell("Are you at the shop today?"));
    await until("the field is there", 20, isThere, "#talk-write");
    await pause(3000);
    const draft = await writeIn();
    const w = await run((words) => window.ask(words), QUESTION);
    await until("the question is there", 20, isThere, NEWEST);
    await pause(2000);
    const got = await run(sight, [NEWEST, "#talk-text"]);
    shoot("keyboard-question");
    await tap(NEWEST + " button");
    await until("the page says that the answer was Yes", 10, () => [...document.querySelectorAll("#talk-log .try-file-status")].at(-1).textContent.startsWith("You answered Yes."));
    await pause(1500);
    const after = await run(sight, ["#talk-log > :last-child .try-file-status", "#talk-text"]);
    shoot("keyboard-answered");
    assert.deepEqual(await run((at) => window.got(at), w), [w.slice(0, 6).toUpperCase() + " YES"], "what the workflow gets");
    assert.equal(await run(typed), draft, "what was being written stays");
    assert.deepEqual([got.outside, after.outside], [[], []], "the question, and then what was answered, are in sight: " + JSON.stringify([got, after]));
    return JSON.stringify([got, after]);
  }, failed);
}

try {
  command("swiftc", "-O", fileURLToPath(new URL("iphone-finger.swift", import.meta.url)), "-o", finger);
  device = await turnOn(phone, version);
  command("xcrun", "simctl", "status_bar", device, "override", "--time", "9:41");
  await show(device);
  see();
  note(`the phone has ${screen.width} x ${screen.height} points, in a window at ${screen.box}`);
  if (process.env.ONLY === "talk") {
    await keyboard();
    throw null;
  }

  await step("a finger starts the camera in Custom", async () => {
    await open(Custom);
    assert.ok(await moves(), "the picture moves");
    shoot("finger-custom");
    return said();
  }, (number) => { keepLately("finger-start"); return failed(number); });
  await step("a finger on Zoom", async () => {
    await on();
    const said = await zoom(0.6);
    shoot("finger-zoom");
    return said;
  }, failed);
  await step("the phone turned on its side and back", async () => {
    const parts = [Custom.ready, /^Zoom/, STOP];
    const said = [];
    await on();
    for (const side of [true, false]) {
      rotate(side);
      await pause(3000);
      await waitFor(parts, 60);
      assert.equal(screen.width > screen.height, side, "the phone is turned");
      said.push(await zoom(side ? 0.2 : 0.7));
      shoot(side ? "finger-side" : "finger-back-up");
    }
    return said.join(". On its feet again ");
  }, failed);
  await step("away from Safari and back", async () => {
    await on();
    command("xcrun", "simctl", "launch", device, "com.apple.Preferences");
    for (let left = 12; find(see(), Custom.ready); left--) {
      assert.ok(left, "Safari is away");
      await pause(2000);
    }
    command("xcrun", "simctl", "launch", device, "com.apple.mobilesafari");
    const words = (await waitFor(/^(Aim at one QR code|Camera stopped|Camera time is up|Could not)/, 60)).words;
    const runs = await moves();
    shoot("finger-returned");
    assert.ok(runs || !Custom.ready.test(words), "a camera that says it is on shows a moving picture");
    return `it says "${words}", and the picture ${runs ? "moves" : "is gone"}`;
  }, failed);
  await step("a finger stops it", async () => {
    await on();
    await press(STOP);
    await waitFor([/^Camera stopped/, Custom.button], 45);
    assert.ok(await rests(), "nothing moves with the camera off");
  }, failed);
  await step("a finger starts and stops the camera in Auto", async () => {
    asked = 0;
    await open(Auto);
    assert.ok(await moves(), "the picture moves");
    shoot("finger-auto");
    await press(STOP);
    await waitFor(/^Camera stopped/, 45);
    return said();
  }, failed);
} catch (error) {
  if (error) await step("the start", () => { throw error; }, failed);
}
if (looks) note(`${looks} looks at the screen, ${(looking / looks / 1000).toFixed(1)} s each`);
finish();
