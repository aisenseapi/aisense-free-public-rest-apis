// The web folder of this checkout on this machine alone, with the site's own addresses: /try-aamio is try-aamio.html.
// Python's little server turns connections away when a page asks for many files at once, and then the page never starts.
//
// ?camera=own on a page: this server is told what the browser answered when the page asked for the camera, and /said
// repeats it. ?camera=drawn: the page also gets a drawn camera in place of the browser's own, with a mark that moves.
// With either, the page lets a camera be on for fifteen minutes and not 45 seconds.
//
// ?drive=<number> on a page: the page asks this server what to do, does it and tells the answer. It is for a check on a
// phone that Safari's own driver does not find. The check sends its script to /drive/do?page=<number>.
//
// ?aamio=here on a page: the page plays aamio.at itself, by the same rules, so messages, questions and answers are sealed,
// signed and read as always, and nothing leaves the machine.
//
//   node tools/serve-web.mjs 8461
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../web", import.meta.url));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".woff2": "font/woff2", ".wasm": "application/wasm", ".wav": "audio/wav", ".mp3": "audio/mpeg" };
const said = [];

// These run in the page, before its own scripts.
// A slow machine needs half a minute for one look at the screen, so 45 seconds are over before a finger has done anything.
function patient() {
  const later = window.setTimeout;
  window.setTimeout = (work, ms, ...rest) => later(work, ms === 45_000 ? 900_000 : ms, ...rest);
}
// The next two change the prototype, since Safari may throw away navigator.mediaDevices while nobody holds it, with
// everything that was put on it.
function drawn() {
  MediaDevices.prototype.getUserMedia = async () => {
    const canvas = document.body.appendChild(Object.assign(document.createElement("canvas"), { width: 720, height: 1280 }));
    canvas.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:.01;pointer-events:none";
    const pen = canvas.getContext("2d");
    let at = 0;
    const paint = () => {
      pen.fillStyle = "#282c34";
      pen.fillRect(0, 0, 720, 1280);
      pen.fillStyle = "#e1e4eb";
      pen.fillRect(60 + (at++ * 40) % 540, 580, 60, 120);
    };
    paint();
    const stream = canvas.captureStream(10);
    const [track] = stream.getVideoTracks();
    const timer = setInterval(() => {
      if (track.readyState === "live") return paint();
      clearInterval(timer);
      canvas.remove();
    }, 100);
    return stream;
  };
}
function tell() {
  const say = (words) => fetch("/said", { method: "POST", body: words, keepalive: true }).catch(() => {});
  say(`the page is open, ${isSecureContext ? "" : "not "}secure, and ${navigator.mediaDevices ? "may" : "may not"} ask for a camera`);
  if (!navigator.mediaDevices) return;
  const ask = MediaDevices.prototype.getUserMedia;
  MediaDevices.prototype.getUserMedia = async function (wanted) {
    const began = Date.now();
    say("the page asks for the camera");
    try {
      const stream = await ask.call(this, wanted);
      say(`the camera is given after ${Date.now() - began} ms: ${stream.getVideoTracks()[0].label.slice(0, 40) || "no name"}`);
      return stream;
    } catch (error) {
      const devices = await navigator.mediaDevices.enumerateDevices().then((all) => all.map((one) => one.kind).join(" ") || "none", String);
      const permission = await navigator.permissions?.query({ name: "camera" }).then(({ state }) => state, String);
      say(`no camera after ${Date.now() - began} ms: ${error.name}: ${error.message}. Devices: ${devices}. Permission: ${permission}. The page has ${document.hasFocus() ? "" : "no "}focus and is ${document.visibilityState}`);
      throw error;
    }
  };
}

// aamio.at in the page: inboxes with a gate, and a message to an address without one opens it. window.calls tells what was
// asked for. Every other service says no.
function here() {
  const real = window.fetch;
  const inboxes = new Map();
  const calls = window.calls = [];
  const now = () => Math.floor(Date.now() / 1000);
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
  window.fetch = async (input, init = {}) => {
    const url = new URL(input.url ?? input, location.href);
    if (url.origin === location.origin) return real(input, init);
    if (url.origin !== "https://aamio.at") return json({ error: "not on this machine" }, 503);
    const [, w, action, after] = url.pathname.split("/");
    const method = (init.method || "GET").toUpperCase();
    const headers = new Headers(init.headers);
    const said = (name) => headers.get(name) ?? undefined;
    if (method !== "GET" || action === "gate") calls.push(`${action === "gate" ? "gate" : method} ${w}`);
    if (method === "PUT") {
      const allow = said("x-allow")?.split(",") || [];
      inboxes.set(w, []);
      return json({ allow, created_at: now(), expire_at: now() + Number(said("x-ttl")) }, 201);
    }
    if (method === "DELETE") {
      inboxes.delete(w);
      return json({ deleted: true });
    }
    if (action === "gate") return inboxes.has(w) ? json({}) : json({ error: "No thread" }, 404);
    if (method === "POST") {
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(init.body)));
      if (!inboxes.has(w)) inboxes.set(w, []);
      const inbox = inboxes.get(w);
      inbox.push({ body: init.body, seq: inbox.length + 1, at: now(), from: said("x-key"), sig: said("x-sig"),
        sha256: Array.from(digest, (one) => one.toString(16).padStart(2, "0")).join(""), met: { pow: 0 } });
      return json({ seq: inbox.length, met: { pow: 0 } }, 201);
    }
    for (const end = Date.now() + 1200; Date.now() < end && inboxes.get(w)?.length <= Number(after);) {
      if (init.signal?.aborted) throw new DOMException("stopped", "AbortError");
      await new Promise((done) => setTimeout(done, 50));
    }
    const inbox = inboxes.get(w);
    return inbox ? json({ exists: true, messages: inbox.slice(Number(after)), next: inbox.length }) : json({ error: "Thread has expired" }, 410);
  };
}

async function driven() {
  const page = new URLSearchParams(location.search).get("drive");
  const tell = (path, body) => fetch(`/drive/${path}&page=${page}`, { method: "POST", body });
  if (document.readyState !== "complete") await new Promise((done) => addEventListener("load", done, { once: true }));
  for (let first = 1; ;) {
    try {
      const work = await tell("next?first=" + first);
      first = 0;
      if (work.status !== 200) continue;
      const { id, script, args } = await work.json();
      const answer = await new Promise((done) => new Function(script).apply(null, [...args, (value) => done({ value })])).catch((error) => ({ error: String(error) }));
      await tell("done?id=" + id, JSON.stringify(answer));
    } catch {
      await new Promise((done) => setTimeout(done, 300));
    }
  }
}

// One piece of work at a time goes to a page, and its answer goes back in the words a WebDriver uses.
const pages = new Map();
const asked = new Map();
let count = 0;
function drive(what, { searchParams: said }, words, response) {
  const number = said.get("page");
  const page = pages.get(number) || { starts: 0, work: [], idle: null };
  pages.set(number, page);
  const give = (to, value, status = 200) => to.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
  const answer = (id, { value = null, error }) => {
    const to = asked.get(id);
    asked.delete(id);
    if (to) give(to, { value: error ? { error: "page", message: error } : value }, error ? 500 : 200);
  };
  const again = { error: `Safari loaded page ${number} again by itself` };
  if (what === "do") {
    const id = String(++count);
    asked.set(id, response);
    if (page.starts > 1) return answer(id, again);
    page.work.push({ ...JSON.parse(words), id });
    page.last = id;
    const seconds = Number(said.get("seconds")) || 120;
    setTimeout(answer, seconds * 1000, id, { error: `no answer from page ${number} in ${seconds} seconds` });
  } else if (what === "next") {
    page.idle = response;
    if (said.get("first") === "1" && ++page.starts > 1) {
      page.work = [];
      answer(page.last, again);
    }
    setTimeout(() => { if (page.idle === response) { page.idle = null; response.writeHead(204).end(); } }, 20_000);
  } else {
    answer(said.get("id"), JSON.parse(words));
    response.writeHead(204).end();
  }
  if (page.idle && page.work.length) {
    give(page.idle, page.work.shift());
    page.idle = null;
  }
}

createServer(async (request, response) => {
  const url = new URL(request.url, "http://localhost");
  const path = normalize(decodeURIComponent(url.pathname)).replaceAll("\\", "/");
  if (path === "/said") {
    if (request.method === "GET") return void response.end(said.join("\n"));
    let words = "";
    for await (const part of request) words += part;
    said.push(words.slice(0, 600));
    return void response.writeHead(204).end();
  }
  if (request.method === "POST" && /^\/drive\/(do|next|done)$/.test(path)) {
    let words = "";
    for await (const part of request.setEncoding("utf8")) words += part;
    return void drive(path.slice(7), url, words, response);
  }
  const file = root + (extname(path) ? path : path + ".html");
  const camera = url.searchParams.get("camera");
  const scripts = [...(camera ? [patient] : []), ...(camera === "drawn" ? [drawn] : []), ...(camera ? [tell] : []),
    ...(url.searchParams.get("aamio") === "here" ? [here] : []), ...(url.searchParams.has("drive") ? [driven] : [])];
  try {
    if (path.includes("..")) throw new Error("outside");
    let body = await readFile(file);
    if (scripts.length && file.endsWith(".html")) {
      const script = scripts.map((one) => `(${one})();`).join("\n");
      body = body.toString().replace("<head>", () => `<head>\n<script>\n${script}\n</script>`);
    }
    response.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream" }).end(body);
  } catch {
    if (!response.headersSent) response.writeHead(404);
    response.end();
  }
}).listen(Number(process.argv[2]), "127.0.0.1", () => console.log("the page is at http://localhost:" + process.argv[2]));
