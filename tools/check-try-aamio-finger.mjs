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
import { cameraPlace, command, finish, folderOf, hasSimulator, inPage, keyboardByMenu, note, openInSafari, picture, reach, rotate, rotateByCommand, show, smaller, step, turnOn } from "./iphone.mjs";
import { write, CLOSED, NEWEST, NOTICE, QUESTION, card, follow, isThere, mine, sight, toTheEdge, where, workflow } from "./iphone-talks.mjs";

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
// Device Hub draws the phone smaller, in the middle of a wider window. This tells where a point is, once two presses have shown it.
let hub = null;
// How this Mac reads words. When it cannot, the page's own numbers count, and the pictures are for someone to look at.
let way = "usual";
const blind = () => way === "none";
const readable = () => (blind() ? "are in sight by the page's own numbers, and the pictures are to be looked at" : "can be read on the screen");
const windowOf = () => command(finger, "window", hasSimulator() ? "Simulator" : "Device Hub").trim().split(" ").map(Number);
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
  const [left, top, width, height] = windowOf();
  assert.ok(width > 100, "the phone has a window on the Mac");
  if (width > height && hasSimulator()) command("sips", "-r", "270", shot); // The Simulator's picture always stands, also when the phone does not.
  const [size, ...lines] = command(finger, "see", shot, way).trim().split("\n");
  looking += Date.now() - began;
  const [wide, high, how = "usual", ...why] = size.split(" ");
  if (how !== way) note(`this Mac reads words this way: ${how}. ${why.join(" ").slice(0, 900)}`);
  way = how;
  const dots = Math.min(wide, high) > 1000 ? 3 : 2;
  const [w, h] = [wide, high].map((one) => Number(one) / dots);
  // The Simulator's window has a title above the phone's own screen, in two rows on a narrow phone.
  const scale = width / w;
  const title = height - h * scale;
  assert.ok(hub || !hasSimulator() || (title > 15 && title < 100), `the window is the phone's screen and a title: ${[left, top, width, height]} for ${w} x ${h}`);
  screen = { width: w, height: h, box: [left, top, width, height], place: hub || ((x, y) => [left + x * scale, top + height - (h - y) * scale]) };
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
  if (screen.width > screen.height) turn(false);
};
const turn = (side) => (hasSimulator() ? rotate(side) : rotateByCommand(side, device));

// ---- The phone's keyboard ----
// It takes the lower part of the screen, and the field keeps the focus after a press on Send. The page tells where things
// are and where a finger has hit it, and the phone's own screen has the last word.
async function keyboard() {
  let number = 0;
  let top = 0; // Where the page begins on the phone's screen.
  const { run, until } = inPage(async (script, args) => {
    const { ok, text } = await reach(new URL(`/drive/do?page=${number}&seconds=120`, PAGE), "POST", { script, args });
    const { value } = JSON.parse(text);
    if (!ok) throw new Error(value.message);
    return value;
  });
  const visit = async (hash) => {
    number = Date.now();
    const next = new URL(PAGE);
    next.search = `?aamio=here&drive=${number}`;
    next.hash = hash;
    await openInSafari(device, next.href);
    await until("the page starts", 60, () => window.__tryAamioLoaded && document.getElementById("try-status").hidden);
    await run(follow, true);
  };
  const tale = () => run(() => window.tale.splice(0));
  // The middle of something in the page, from the top of what is seen of it.
  const middle = (name) => run((which) => {
    window.aim = document.querySelector(which);
    const box = window.aim.getBoundingClientRect();
    window.touched = window.clicked = null;
    return [box.left + box.width / 2, box.top + box.height / 2];
  }, name);
  // The page tells what was hit. A press that went elsewhere is told, and made once more, or the whole round is.
  class Missed extends Error {}
  async function tap(name, again = 1) {
    for (let left = again; ; left--) {
      const [x, y] = await middle(name);
      touch(x, top + y);
      const hit = await until("the page is touched", 4, () => Boolean(window.touched)).then(() => run((which) => {
        const { x: atX, y: atY, on } = window.touched;
        const box = document.querySelector(which)?.getBoundingClientRect();
        return { right: window.aim.contains(on), on: on.id || on.className || on.localName, at: [Math.round(atX), Math.round(atY)], box: box && [box.top, box.bottom].map(Math.round), off: Math.round(visualViewport.offsetTop) };
      }, name), (error) => ({ right: false, on: error.message }));
      if (hit.right) {
        // On a busy Mac a short press can last too long to be one, and then the phone gives no click.
        const done = await until("the click", 3, () => Boolean(window.clicked && window.aim.contains(window.clicked))).then(() => true, () => false);
        if (done) return;
        hit.right = "no click";
      }
      note(`a press on ${name}, ${Math.round(y)} points down, ${hit.right ? "gave no click" : "went elsewhere"}: ${JSON.stringify(hit)}`);
      if (!left) throw new Missed(`${name} could not be pressed: ${JSON.stringify(hit)}. ${(await tale()).join(" / ")}`);
      await pause(1500);
    }
  }
  // Two presses in the middle of Device Hub's window. A veil over the page takes them, and the page tells where they were.
  async function measure() {
    const [x, y, width, height] = windowOf();
    const middleX = x + width / 2, middleY = y + height / 2;
    await run(() => document.body.append(Object.assign(document.createElement("div"), { id: "veil", style: "position:fixed;inset:0;z-index:9999" })));
    const press = async (atX, atY) => {
      for (let left = 5; ; left--) {
        await run(() => { window.touched = null; });
        command(finger, "drag", ...[atX, atY, atX, atY, 0].map(String));
        const hit = await until("the page is touched", 3, () => window.touched && [window.touched.x, window.touched.y]).catch(() => null);
        if (hit) return hit;
        note(`no touch from ${Math.round(atX)},${Math.round(atY)} in the window at ${windowOf()}`);
        if (!left) throw new Error("Device Hub's window gives the phone no touch");
        await pause(4000);
      }
    };
    const first = await press(middleX, middleY);
    const second = await press(middleX + width / 6, middleY + height / 8);
    await run(() => document.getElementById("veil").remove());
    const scale = [width / 6 / (second[0] - first[0]), height / 8 / (second[1] - first[1])];
    note(`the window is at ${[x, y, width, height]}. Its middle is ${first.map(Math.round)} in the page, and one point there is ${scale.map((part) => part.toFixed(3))} on the Mac`);
    assert.ok(scale.every((part) => part > 0.15) && Math.abs(scale[0] / scale[1] - 1) < 0.15, "the phone is drawn in one scale");
    hub = (toX, toY) => [middleX + (toX - first[0]) * scale[0], middleY + (toY - top - first[1]) * scale[1]];
    see();
  }
  // The rows of a keyboard are 54 points high, and a phone without a round button has 75 points below them.
  const below = () => (screen.height > 800 ? 75 : 0);
  // The same button on the screen and in the page tells where the page begins.
  async function align(words, name) {
    if (blind()) {
      top = below() ? 68 : 20; // An iPhone Air, and one with a round button.
      return note(`the page should begin ${top} points down the screen`);
    }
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
  const letter = (part) => touch(screen.width * part, screen.height - below() - 135);
  const sendKey = () => touch(screen.width - 46, screen.height - below() - 27);
  const isUp = () => visualViewport.height < innerHeight - 150;
  const isDown = () => visualViewport.height > innerHeight - 100;
  const typed = () => document.getElementById("talk-text").value;
  async function writeIn() {
    if (!await run(isUp)) {
      await tap("#talk-text");
      await until("the keyboard is up", 10, isUp).catch(async (error) => {
        if (!hasSimulator()) throw error;
        // The menu takes away a keyboard that has only been late.
        if (await run(isUp)) return;
        note(error.message + ". The Simulator's own menu brings it");
        keyboardByMenu();
        await until("the keyboard is up, from the menu", 10, isUp);
      });
      await pause(2000);
    }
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
  // Where the page says that things are, a look at the screen, and whether the page has moved meanwhile. What the screen
  // shows is what counts. Send is the measure of the page's own numbers: it stands where they say, or they are wrong.
  async function look(name, parts, words, [button, label] = ["#talk-send", /^Send$/]) {
    const page = await run(sight, parts);
    const [, y] = await middle(button);
    const lines = see();
    copyFileSync(shot, `${folder}/${name}.png`);
    smaller(`${folder}/${name}.png`);
    const later = await run(sight, parts);
    const send = find(lines, label);
    const says = (seen, one) => one.test(seen.map((line) => line.words).join(" ")) || find(seen, one);
    const unread = (seen) => words.filter((one) => !says(seen, one));
    let missing = blind() ? page.outside : unread(lines);
    // A word can be misread. What the page says is in sight, and has not moved, gets two more looks. One of them has to show all
    // of the words, and that picture is kept as well.
    for (let left = 2; left && !blind() && missing.length && !page.outside.length && later.y === page.y; left--) {
      const again = see();
      note(`not read at first: ${missing.join(", ")}. It says: ${all(lines)}`);
      missing = unread(again);
      copyFileSync(shot, `${folder}/${name}-later.png`);
      smaller(`${folder}/${name}-later.png`);
    }
    missing = missing.map(String);
    const wrong = page.outside.length ? !missing.length : missing.length > 0;
    if (wrong || (send && Math.abs(send.cy - top - y) > 12)) note(`the page and the screen do not agree about ${name}. The screen says: ${all(lines)}`);
    return { ...page, moved: later.y - page.y, send: [Math.round(top + y), send ? Math.round(send.cy) : null], missing };
  }

  // A contact card lasts for ten minutes, and on a busy Mac the rounds take longer than that.
  let since = 0;
  const contact = async () => {
    await visit(new URL(card()).hash);
    since = performance.now();
    await until("the card is read", 20, isThere, "#start-review");
  };
  const newest = async () => {
    if (performance.now() - since < 300_000) return;
    await contact();
    await run(() => document.getElementById("start-write").click());
    await until("the field is there", 10, isThere, "#talk-write");
    await pause(1500);
    await run(() => { window.tale.length = 0; });
  };

  const PARTS = ["#talk-out", "#talk-text"];
  await step("a finger in the field brings the phone's keyboard, and its letters arrive", async () => {
    command("xcrun", "simctl", "spawn", device, "defaults", "write", "com.apple.keyboard.preferences", "DidShowContinuousPathIntroduction", "-bool", "true");
    await contact();
    if (!hasSimulator()) await measure();
    await align(/^I checked the key/, "#start-write");
    await tap("#start-write");
    await until("the field is there", 10, isThere, "#talk-write");
    await pause(2000);
    const words = await writeIn();
    await pause(1000);
    const got = await look("keyboard", ["#talk-text"], [/^Send$/]);
    note((await tale()).join(" / "));
    assert.equal(got.scale, 1, "the phone does not make the page larger to write in it");
    assert.deepEqual(got.missing, [], JSON.stringify(got));
    return `"${words}", ${JSON.stringify(got)}`;
  }, failed);

  // A press on Send, and what the page and the screen say about the words two seconds after the page has its answer. Only a
  // press that the page has not taken is made again.
  const rounds = [];
  async function refused(how, press) {
    const calls = await run(() => { window.wishes = window.submits = 0; window.tale.length = 0; return window.calls.length; });
    const answer = (seconds) => until("the page has its answer", seconds, (count) => window.calls.length > count && !document.getElementById("talk-send").disabled, calls);
    await press();
    await answer(8).catch(async (error) => {
      if (!await run(() => window.submits)) throw new Missed(error.message);
      await answer(8);
    });
    const did = await run((count) => ({ presses: window.submits, sent: window.calls.slice(count).filter((one) => one.startsWith("POST ")).length }), calls);
    assert.deepEqual(did, { presses: 1, sent: 0 }, "one press, and nothing is sent");
    assert.equal(await run(() => document.querySelector("#talk-out.is-bad")?.textContent), CLOSED);
    await pause(2000);
    const got = { how, ...await look(`keyboard-${rounds.length + 1}`, PARTS, [/inbox is closed/, /next message/]) };
    rounds.push(got);
    note(`${JSON.stringify(got)} ${(await tale()).join(" / ")}`);
    return got;
  }
  const verdict = (from) => {
    const mine = rounds.slice(from);
    const bad = mine.filter((one) => one.missing.length);
    assert.equal(bad.length, 0, `${bad.length} of ${mine.length} times the words could not be read on the screen`);
    assert.ok(mine.every((one) => one.keyboard > 150), "the keyboard is up each time");
    return `${mine.length} of ${mine.length} ${readable()}${missed ? `, and ${missed} presses that missed were made again` : ""}`;
  };
  // A press that missed says nothing about the words, and the keyboard may have gone with it. So the round begins again.
  let missed = 0;
  async function round(work) {
    for (let left = 2; ; left--) {
      try {
        await newest();
        return await work();
      } catch (error) {
        if (!(error instanceof Missed) || !left) throw error;
        missed++;
        note(`the round begins again: ${error.message}. ${(await tale()).slice(-12).join(" / ")}`);
        see();
        copyFileSync(shot, `${folder}/keyboard-again-${missed}.png`);
        smaller(`${folder}/keyboard-again-${missed}.png`);
      }
    }
  }
  const kinds = [
    ["the keyboard comes up, then a finger on Send", 4, async () => {
      await run(() => document.activeElement.blur());
      await until("the keyboard is down", 10, isDown);
      await pause(1000);
      await writeIn();
      await refused("from rest", () => tap("#talk-send", 0));
    }],
    ["a finger on Send with the field right above the keyboard", 6, async () => {
      await writeIn();
      await run(toTheEdge);
      await pause(1000);
      await refused("at the edge", () => tap("#talk-send", 0));
    }],
    ["the keyboard's own send key", 5, async () => {
      await writeIn();
      await run(toTheEdge);
      await pause(1000);
      await refused("the send key", sendKey);
    }],
  ];
  for (const [what, times, work] of kinds) {
    await step(`a closed inbox: ${what}, ${times} times`, async () => {
      const from = rounds.length;
      missed = 0;
      for (let i = 0; i < times; i++) await round(work);
      return verdict(from);
    }, async (count) => { note("the page tells: " + (await tale()).slice(-30).join(" / ")); return failed(count); });
  }

  await step("Send without any words says so above the keyboard", async () => {
    const got = await round(async () => {
      await writeIn();
      await run(write, "");
      await run(toTheEdge);
      await pause(1000);
      await tap("#talk-send", 0);
      await pause(2000);
      return look("keyboard-empty", PARTS, [/Write a message first/]);
    });
    note(`${JSON.stringify(got)} ${(await tale()).join(" / ")}`);
    assert.deepEqual([got.missing, got.keyboard > 150], [[], true], "the words can be read on the screen, and the keyboard is up");
    return "they " + readable();
  }, failed);

  await step("the emoji open beside their button above the keyboard, and a finger picks one", async () => {
    await round(async () => {
      await writeIn();
      await tap("#talk-emoji", 0);
    });
    await until("the emoji are there", 10, isThere, "#talk-emojis");
    await pause(1500);
    const got = await look("keyboard-emoji", ["#talk-emojis"], []);
    const gap = await run(() => {
      const [panel, button] = ["talk-emojis", "talk-emoji"].map((id) => document.getElementById(id).getBoundingClientRect());
      return Math.round(Math.max(button.top - panel.bottom, panel.top - button.bottom));
    });
    note(`${JSON.stringify(got)} ${gap} px from the button. ${(await tale()).join(" / ")}`);
    assert.deepEqual(got.outside, [], "all of them are in sight");
    // One in the first row, which is where something could lie over them.
    await tap("#talk-emojis button:nth-child(3)");
    await until("the emoji is in the field", 5, () => document.getElementById("talk-text").value.includes("\u{1F60A}"));
    return `${gap} px from the button`;
  }, failed);

  // The card is shown, the other device has written, and there is a field to answer in.
  let answered = false;
  async function connected() {
    answered = false;
    await visit("");
    await run(() => document.getElementById("start-show").click());
    await run(workflow, await until("the contact card is there", 20, () => document.getElementById("start-url").textContent));
    await run(() => window.tell("Are you at the shop today?"));
    await until("the field is there", 20, isThere, "#talk-write");
    await pause(3000);
    answered = true;
  }
  // A step that stopped halfway may have left no field for the next one, and the closed inbox above has one of its own.
  const stillConnected = async () => { if (!answered || !await run(isThere, "#talk-write")) await connected(); };
  await step("a question from a workflow arrives while someone writes, and a finger answers it", async () => {
    await connected();
    const draft = await writeIn();
    note("before it: " + (await tale()).join(" / "));
    const w = await run((words) => window.ask(words), QUESTION);
    await until("the question is there", 20, isThere, NEWEST);
    await pause(2000);
    const got = await look("keyboard-question", [NEWEST, "#talk-text"], [/^Yes$/, /^Send$/]);
    note(`${JSON.stringify(got)} ${(await tale()).join(" / ")}`);
    await tap(NEWEST + " button");
    await until("the page says that the answer was Yes", 10, () => [...document.querySelectorAll("#talk-log .try-file-status")].at(-1).textContent.startsWith("You answered Yes."));
    await pause(1500);
    const after = await look("keyboard-answered", ["#talk-log > :last-child .try-file-status", "#talk-text"], [/You answered Yes/]);
    note(`${JSON.stringify(after)} ${(await tale()).join(" / ")}`);
    assert.deepEqual(await run((at) => window.got(at), w), [w.slice(0, 6).toUpperCase() + " YES"], "what the workflow gets");
    assert.equal(await run(typed), draft, "what was being written stays");
    assert.deepEqual([got.missing, after.missing], [[], []], "the question, and then what was answered, can be read on the screen");
    assert.deepEqual(got.outside, [], "the question and the whole field stand above the keyboard");
    return "both are in sight";
  }, failed);

  // With the keyboard up a finger moves the page to what stands further up. It moves in the margin, beside the lines, which
  // have a scroll of their own.
  async function goUp() {
    const high = await run(() => visualViewport.height);
    for (let left = 5; !(await run(where)).away; left--) {
      if (!left) throw new Error("the finger does not move the page: " + (await tale()).join(" / "));
      touch(10, top + high * 0.3, 10, top + high * 0.85, 0.6);
      await pause(1800);
    }
    note("before it: " + (await tale()).join(" / "));
  }
  await step("a finger moves the page up to read, a line comes, and a notice says so above the keyboard", async () => {
    await stillConnected();
    const draft = await writeIn();
    await goUp();
    const before = await run(where);
    // Longer than the room above the keyboard, which goes away with the press on Open. Then there is room for all of it.
    await run(() => window.tell("The van is here. It has room for two boxes in the back, the keys lie by the door, and it leaves in five minutes."));
    await until("the notice is there", 20, isThere, NOTICE);
    await pause(2000);
    const got = await look("keyboard-reader", [NOTICE], [/New message/, /^Open$/]);
    const after = await run(where);
    note(`${JSON.stringify([before, after, got])} ${(await tale()).join(" / ")}`);
    await tap(NOTICE + " .try-notice-go");
    await pause(2000);
    const back = await look("keyboard-back", ["#talk-log > :last-child", "#talk-text"], [/van is here/, /^Send$/]);
    note(`${JSON.stringify(back)} ${(await tale()).join(" / ")}`);
    assert.ok(Math.abs(after.at - before.at) < 3, `the reader stays: ${JSON.stringify([before, after])}`);
    assert.deepEqual([got.missing, got.outside, got.keyboard > 150], [[], [], true], "the notice can be read above the keyboard");
    assert.deepEqual([back.missing, back.outside], [[], []], "Open leads to the line and the field");
    assert.equal(await run(typed), draft, "what was being written stays");
    return `${after.at - before.at} px, and the notice ${readable()}`;
  }, failed);
  await step("the keyboard's own send key from further up the page leads back to the line and the field", async () => {
    await stillConnected();
    await writeIn();
    await goUp();
    const count = await run(mine);
    sendKey();
    await until("the line is sent", 10, (n) => document.querySelectorAll("#talk-log .is-mine").length > n, count);
    await pause(2000);
    const got = await look("keyboard-sent", ["#talk-log > :last-child", "#talk-text"], [/^Send$/]);
    note(`${JSON.stringify(got)} ${(await tale()).join(" / ")}`);
    assert.deepEqual([got.missing, got.outside, got.keyboard > 150], [[], [], true], "the line and the field stand above the keyboard");
    return "they " + readable();
  }, failed);

  // The keyboard stays up while the phone is turned, and so does whoever writes. The page has a few seconds to bring the field
  // back above the keys, with the words above it where there is room, and nothing here helps it. TURNS is how many times.
  const turns = Array.from({ length: Number(process.env.TURNS || 4) }, (_, i) => i % 2 === 0);
  await step(`the phone is turned while someone writes, ${turns.length} times, and the field stands above the keyboard`, async () => {
    await stillConnected();
    const draft = await writeIn();
    await run(toTheEdge);
    await pause(1000);
    const all = [];
    for (const side of turns) {
      await run(() => { window.wishes = window.tale.length = 0; });
      turn(side);
      await until(side ? "the phone lies on its side" : "the phone stands", 30, (wide) => (innerWidth > innerHeight) === wide, side);
      await pause(5000);
      all.push(await look(`keyboard-turned-${all.length + 1}`, side ? ["#talk-write"] : ["#talk-log > :last-child", "#talk-write"], [/^Send$/]));
      note(`${JSON.stringify(all.at(-1))} ${(await tale()).join(" / ")}`);
    }
    const bad = all.filter((one) => one.missing.length || one.outside.length);
    assert.equal(bad.length, 0, `${bad.length} of ${all.length} times it was out of sight: ${JSON.stringify(bad.map((one) => [one.outside, one.missing, one.room]))}`);
    assert.ok(all.every((one) => one.keyboard > 150), "the keyboard is up each time");
    assert.equal(await run(typed), draft, "what was being written stays");
    return `${all.length} of ${all.length} times. The words ${readable()}`;
  }, failed);

  // A question of one's own has a window over the page. What is written and both buttons stand above the keyboard, also with
  // the phone on its side, where there is room for one row of the field. The keyboard's own key sends it.
  await step("a question of one's own in its window, the phone turned there and back, and the send key sends it", async () => {
    await stillConnected();
    await run(() => document.activeElement.blur());
    await until("the keyboard is down", 10, isDown);
    await run(() => document.getElementById("talk-decision").scrollIntoView({ block: "center", behavior: "instant" }));
    await pause(1000);
    await tap("#talk-decision");
    await until("the window is open", 5, () => document.getElementById("decision-dialog").open);
    await pause(2000);
    const byItself = await run(isUp);
    if (!byItself) await tap("#decision-words");
    await until("the keyboard is up", 10, isUp);
    await pause(1000);
    const written = () => document.getElementById("decision-words").value;
    for (let left = 3; !await run(written); left--) {
      if (!left) throw new Error("no letter arrives in the window");
      for (const part of [0.35, 0.55, 0.75]) letter(part);
      await pause(1000);
    }
    const letters = await run(written);
    // The letters came from the keys. These words can be read in a picture as well.
    const words = "Shall I send the van now?";
    await run((text) => {
      const field = document.getElementById("decision-words");
      field.value = text;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }, words);
    const row = () => {
      const [field, send, cancel] = ["decision-words", "decision-send", "decision-cancel"].map((id) => document.getElementById(id).getBoundingClientRect());
      const frame = document.querySelector(".decision-fields").getBoundingClientRect();
      return Math.round(Math.min(field.bottom, frame.bottom, send.top, cancel.top) - Math.max(field.top, frame.top, 0));
    };
    const all = [];
    for (const side of [false, true, false]) {
      if (all.length) {
        await run(() => { window.tale.length = 0; });
        turn(side);
        await until(side ? "the phone lies on its side" : "the phone stands", 30, (wide) => (innerWidth > innerHeight) === wide, side);
        await pause(3000);
      }
      const got = await look(`window-${all.length + 1}`, ["#decision-send", "#decision-cancel"], [/^Send question$/, /^Cancel$/, /send the van/i], ["#decision-send", /^Send question$/]);
      all.push({ ...got, row: await run(row) });
      note(`${JSON.stringify(all.at(-1))} ${(await tale()).join(" / ")}`);
    }
    assert.equal(await run(written), words, "what was written stays");
    sendKey();
    await until("the window is closed", 10, () => !document.getElementById("decision-dialog").open);
    await until("the question is out", 10, () => /^Waiting/.test(document.querySelector("#talk-log > :last-child .try-decision-result")?.textContent || ""));
    await pause(3000);
    const sent = await look("window-sent", ["#talk-log > :last-child"], [/^Waiting/]);
    note(`${JSON.stringify(sent)} ${(await tale()).join(" / ")}`);
    const bad = all.filter((one) => one.missing.length || one.outside.length || one.row < 30);
    assert.equal(bad.length, 0, `${bad.length} of ${all.length} times something was out of sight: ${JSON.stringify(bad.map((one) => [one.outside, one.missing, one.row, one.room]))}`);
    assert.ok(all.every((one) => one.keyboard > 150), "the keyboard is up each time");
    assert.deepEqual([sent.missing, sent.outside], [[], []], "the question that was sent is in sight");
    return `the keyboard came ${byItself ? "by itself" : "with a press in the field"}, its letters were ${JSON.stringify(letters)}, and both buttons and the words ${readable()}, ${all.length} of ${all.length} times`;
  }, failed);
}

try {
  command("swiftc", "-O", fileURLToPath(new URL("iphone-finger.swift", import.meta.url)), "-o", finger);
  device = await turnOn(phone, version);
  command("xcrun", "simctl", "status_bar", device, "override", "--time", "9:41");
  await show(device);
  for (let left = 36; !hasSimulator() && windowOf()[2] < 100 && left; left--) await pause(5000); // Device Hub's first start.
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
