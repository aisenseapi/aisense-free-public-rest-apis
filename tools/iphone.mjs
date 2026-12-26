// A simulated iPhone on a Mac with Xcode, for the checks that need a real Safari.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { request } from "node:http";
import { cpus } from "node:os";
import { setTimeout as pause } from "node:timers/promises";
import { inflateSync } from "node:zlib";

export const command = (name, ...args) => execFileSync(name, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 600_000 });
const began = Date.now();
export const note = (words) => console.log(`${String(Math.round((Date.now() - began) / 1000)).padStart(4)} s  ${words}`);

// Each call has a connection of its own: one that has been idle may be closed at the other end. A busy Mac needs time.
export const send = (url, method, body) => new Promise((resolve, reject) => {
  const asked = request(url, { method, agent: false, headers: { "content-type": "application/json" }, timeout: 240_000 }, (answer) => {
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
// A connection that was never made has asked for nothing, so it can be made once more. Node gives that error no words, only
// a code for each of localhost's addresses.
export async function reach(...what) {
  for (let left = 5; ; left--) {
    try {
      return await send(...what);
    } catch (error) {
      if (error.message || !left) throw error;
      note(`the server beside this check was not reached: ${(error.errors || [error]).map((one) => one.message || one.code).join(", ")}`);
      await pause(2000);
    }
  }
}

const busy = () => {
  try {
    const free = command("memory_pressure", "-Q").match(/free percentage: *(\d+)/)?.[1];
    return command("ps", "-Arco", "pcpu,comm").trim().split("\n").slice(1, 9).map((line) => line.trim().replace(/ +/, " % ")).join(", ") + `. Memory: ${free} % free`;
  } catch { return "not known"; }
};
// Waits until the machine has time to spare: after its start a new phone keeps every processor busy for minutes.
export async function settle(most = 240) {
  const count = () => cpus().reduce(([idle, all], { times }) => [idle + times.idle, all + Object.values(times).reduce((sum, one) => sum + one)], [0, 0]);
  for (const end = Date.now() + most * 1000; ;) {
    const [idle, all] = count();
    await pause(5000);
    const [later, sum] = count();
    const free = (later - idle) / (sum - all);
    if (free > 0.4 || Date.now() > end) return note(`the machine is ${Math.round(free * 100)} % idle. Busiest: ${busy()}`);
  }
}

// The phone's number, once it is on. One the machine does not have is made, when its Xcode knows the kind. Safari has been
// open once: its very first start is slow.
export async function turnOn(phone, version) {
  const system = "com.apple.CoreSimulator.SimRuntime.iOS-" + version.replaceAll(".", "-");
  const all = JSON.parse(command("xcrun", "simctl", "list", "devices", "available", "-j")).devices;
  let found = all[system]?.find((one) => one.name === phone);
  const kind = !found && all[system] && JSON.parse(command("xcrun", "simctl", "list", "devicetypes", "-j")).devicetypes.find((one) => one.name === phone);
  if (kind) {
    found = { udid: command("xcrun", "simctl", "create", phone, kind.identifier, system).trim() };
    note(`a ${phone} with iOS ${version} is made`);
  }
  if (!found) throw new Error(`no ${phone} with iOS ${version} here: ${JSON.stringify(Object.fromEntries(Object.entries(all).map(([os, list]) => [os.split(".").pop(), list.map((one) => one.name)])))}`);
  if (found.state === "Booted") return found.udid;
  command("xcrun", "simctl", "bootstatus", found.udid, "-b");
  note("the phone is on");
  await settle(hasSimulator() ? 240 : 900); // iOS 27 has far more to do after its first start.
  command("xcrun", "simctl", "launch", found.udid, "com.apple.mobilesafari");
  await pause(15_000);
  command("xcrun", "simctl", "terminate", found.udid, "com.apple.mobilesafari");
  await settle(60);
  return found.udid;
}

// Work in the page. give hands it a script, and patience says how many times longer than usual to wait. run runs a function
// there and has its answer, and until asks again until the answer is yes. Every question has a number, and the answer has to
// have the same: on an iPhone SE each answer once began to come where the next was asked for. Then the question is put again.
// The page keeps what it has answered, so it does nothing twice.
let questions = 0;
export function inPage(give, patience = () => 3) {
  const run = async (fn, ...args) => {
    const number = ++questions;
    for (let left = 5; ; left--) {
      const got = await give(`const done = arguments[arguments.length - 1];
      const all = window.answered ||= {};
      (all[${number}] ||= (async () => (${fn})(...[...arguments].slice(0, -1)))().then((value) => ({ value }), (error) => ({ error: String(error) })))
        .then((answer) => done({ ...answer, number: ${number} }));`, args);
      if (got.number === number) {
        if (got.error) throw new Error(got.error);
        return got.value;
      }
      if (left === 5) note(`the answer to question ${got.number} came where ${number} was asked, so it is asked again`);
      if (!left) throw new Error(`no answer to question ${number}, only to ${got.number}`);
    }
  };
  const until = async (what, seconds, fn, ...args) => {
    const most = seconds * patience();
    for (const end = Date.now() + most * 1000; ;) {
      const got = await run(fn, ...args);
      if (got) return got;
      if (Date.now() > end) throw new Error(`${what}: not within ${most} seconds`);
      await pause(100);
    }
  };
  return { run, until };
}

export async function openInSafari(device, where) {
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

// The phone's window on the Mac, without a frame around it. Xcode 27 has Device Hub instead of the Simulator.
export async function show(device) {
  if (!hasSimulator()) return command("open", `devices://device/open?id=${device}`);
  try {
    command("pgrep", "-x", "Simulator");
  } catch {
    command("defaults", "write", "com.apple.iphonesimulator", "ShowChrome", "-bool", "false");
    // The phone's own keyboard, and not the Mac's.
    command("defaults", "write", "com.apple.iphonesimulator", "ConnectHardwareKeyboard", "-bool", "false");
    command("open", "-a", "Simulator", "--args", "-CurrentDeviceUDID", device);
    await pause(15_000);
    await settle(60);
  }
  command("open", "-a", "Simulator");
}

// Lays the phone on its side, or lets it stand again, from the Simulator's own menu.
const simulator = (what) => command("osascript", "-e", `tell application "System Events" to tell process "Simulator" to ${what}`);
export const rotate = (side) => simulator(`click menu item "Rotate ${side ? "Left" : "Right"}" of menu 1 of menu bar item "Device" of menu bar 1`);
export const rotateByKey = (side) => simulator(`key code ${side ? 123 : 124} using command down`);
export const keyboardByMenu = () => simulator('click menu item "Toggle Software Keyboard" of menu 1 of menu item "Keyboard" of menu 1 of menu bar item "I/O" of menu bar 1');
// Xcode 27 has no Simulator, and a command that turns the phone instead. It must not take ten minutes to say no.
export const hasSimulator = () => existsSync(command("xcode-select", "-p").trim() + "/Applications/Simulator.app");
export const rotateByCommand = (side, device) => execFileSync("xcrun", ["devicectl", "device", "orientation", "set", "--device", device, side ? "landscapeLeft" : "portrait"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 });

export const folderOf = (pictures, phone) => {
  const folder = `${pictures}/${(phone || "browser").toLowerCase().replaceAll(/[^a-z0-9]+/g, "-").replace(/-$/, "")}`;
  mkdirSync(folder, { recursive: true });
  return folder;
};
export function smaller(file) {
  command("sips", "-s", "format", "jpeg", "-s", "formatOptions", "60", "-Z", "1200", file, "--out", file.replace(/png$/, "jpg"));
  command("rm", file);
}
// A part of the camera's place on a standing phone, from a picture of its screen: how light each dot is, 0 to 255. The part
// is told in shares of the screen, from the left and the top. This one is clear of Safari's own tip.
export function cameraPlace(file, [left, top, right, bottom] = [0.12, 0.33, 0.6, 0.5]) {
  const png = readFileSync(file);
  const parts = [];
  let width, height, step, bytes;
  for (let at = 8; at < png.length;) {
    const size = png.readUInt32BE(at);
    const data = png.subarray(at + 8, at + 8 + size);
    const kind = png.toString("latin1", at + 4, at + 8);
    if (kind === "IHDR") {
      [width, height, bytes] = [data.readUInt32BE(0), data.readUInt32BE(4), data[8] / 8];
      step = { 2: 3, 6: 4 }[data[9]] * bytes;
      if (!step || bytes < 1 || data[12]) throw new Error("a kind of picture that is not read here: " + [...data.subarray(8)]);
    } else if (kind === "IDAT") parts.push(data);
    at += size + 12;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const line = width * step;
  let above = Buffer.alloc(line);
  const dots = [];
  for (let y = 0; y < Math.round(height * bottom); y++) {
    const how = raw[y * (line + 1)];
    const row = raw.subarray(y * (line + 1) + 1, (y + 1) * (line + 1));
    for (let x = 0; x < line; x++) {
      const [before, up, corner] = [x < step ? 0 : row[x - step], above[x], x < step ? 0 : above[x - step]];
      const [a, b, c] = [Math.abs(up - corner), Math.abs(before - corner), Math.abs(before + up - 2 * corner)];
      row[x] += [0, before, up, (before + up) >> 1, a <= b && a <= c ? before : b <= c ? up : corner][how];
    }
    above = row;
    if (y < height * top) continue;
    for (let x = Math.round(width * left); x < width * right; x++) dots.push(row[x * step + bytes]);
  }
  return Buffer.from(dots);
}
// The empty box is 17, and any camera picture is lighter.
export const light = (file) => {
  const dots = cameraPlace(file);
  return Math.round(dots.reduce((sum, one) => sum + one, 0) / dots.length);
};

// The whole screen with Safari's own bars. It says how light the camera's place is.
export function picture(device, file) {
  command("xcrun", "simctl", "io", device, "screenshot", file);
  const seen = light(file);
  smaller(file);
  return seen;
}

// ---- The steps of a check ----
// STEPS is for a round that looks at a part of it: only the steps with names that match.
const wanted = new RegExp(process.env.STEPS || "");
const results = [];
export async function step(name, work, failed = () => {}) {
  if (!wanted.test(name)) return;
  const from = Date.now();
  try {
    const said = await work();
    results.push(true);
    console.log(`ok    ${name} (${((Date.now() - from) / 1000).toFixed(1)} s)${said ? ": " + said : ""}`);
  } catch (error) {
    results.push(false);
    console.log(`FAIL  ${name}: ${String(error.message || error.code || error).slice(0, 900)}`);
    await Promise.resolve().then(() => failed(results.length)).catch(() => {});
  }
}
export function finish() {
  console.log(`${results.filter(Boolean).length} of ${results.length} steps passed`);
  process.exit(results.length && results.every(Boolean) ? 0 : 1);
}
