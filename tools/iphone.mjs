// A simulated iPhone on a Mac with Xcode, for the checks that need a real Safari.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { cpus } from "node:os";
import { setTimeout as pause } from "node:timers/promises";

export const command = (name, ...args) => execFileSync(name, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 600_000 });
const began = Date.now();
export const note = (words) => console.log(`${String(Math.round((Date.now() - began) / 1000)).padStart(4)} s  ${words}`);

const busy = () => {
  try {
    return command("ps", "-Arco", "pcpu,comm").trim().split("\n").slice(1, 9).map((line) => line.trim().replace(/ +/, " % ")).join(", ");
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
  await settle();
  command("xcrun", "simctl", "launch", found.udid, "com.apple.mobilesafari");
  await pause(15_000);
  command("xcrun", "simctl", "terminate", found.udid, "com.apple.mobilesafari");
  await settle(60);
  return found.udid;
}

// The phone's window on the Mac, without a frame around it.
export async function show(device) {
  try {
    command("pgrep", "-x", "Simulator");
  } catch {
    command("defaults", "write", "com.apple.iphonesimulator", "ShowChrome", "-bool", "false");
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

export const folderOf = (pictures, phone) => {
  const folder = `${pictures}/${(phone || "browser").toLowerCase().replaceAll(/[^a-z0-9]+/g, "-").replace(/-$/, "")}`;
  mkdirSync(folder, { recursive: true });
  return folder;
};
export function smaller(file) {
  command("sips", "-s", "format", "jpeg", "-s", "formatOptions", "60", "-Z", "1200", file, "--out", file.replace(/png$/, "jpg"));
  command("rm", file);
}
// The whole screen with Safari's own bars.
export function picture(device, file) {
  command("xcrun", "simctl", "io", device, "screenshot", file);
  smaller(file);
}

// What the phone's own log says about the camera.
export function cameraLog(device) {
  const about = ["camera", "usermedia", "capture"].map((word) => `eventMessage CONTAINS[c] "${word}"`).join(" OR ");
  const wanted = `(process == "MobileSafari" OR process CONTAINS "WebKit" OR process == "tccd") AND (category == "WebRTC" OR ${about})`;
  try {
    return execFileSync("xcrun", ["simctl", "spawn", device, "log", "show", "--last", "2m", "--style", "compact", "--info", "--predicate", wanted],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 240_000, maxBuffer: 1 << 26 }).trim().split("\n").slice(-45).map((line) => line.slice(0, 300)).join("\n");
  } catch (error) { return "no log: " + error.message.slice(0, 300); }
}

// ---- The steps of a check ----
const results = [];
export async function step(name, work, failed = () => {}) {
  const from = Date.now();
  try {
    const said = await work();
    results.push(true);
    console.log(`ok    ${name} (${((Date.now() - from) / 1000).toFixed(1)} s)${said ? ": " + said : ""}`);
  } catch (error) {
    results.push(false);
    console.log(`FAIL  ${name}: ${String(error.message).slice(0, 900)}`);
    await Promise.resolve().then(() => failed(results.length)).catch(() => {});
  }
}
export function finish() {
  console.log(`${results.filter(Boolean).length} of ${results.length} steps passed`);
  process.exit(results.length && results.every(Boolean) ? 0 : 1);
}
