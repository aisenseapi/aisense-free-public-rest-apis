// The web folder of this checkout on this machine alone, with the site's own addresses: /try-aamio is try-aamio.html.
// Python's little server turns connections away when a page asks for many files at once, and then the page never starts.
//
// ?camera=own on a page: this server is told what the browser answered when the page asked for the camera, and /said
// repeats it. ?camera=drawn: the page also gets a drawn camera in place of the browser's own, with a mark that moves.
// With either, the page lets a camera be on for fifteen minutes and not 45 seconds.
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
  const file = root + (extname(path) ? path : path + ".html");
  const camera = url.searchParams.get("camera");
  try {
    if (path.includes("..")) throw new Error("outside");
    let body = await readFile(file);
    if (camera && file.endsWith(".html")) {
      const script = (camera === "drawn" ? [patient, drawn, tell] : [patient, tell]).map((one) => `(${one})();`).join("\n");
      body = body.toString().replace("<head>", () => `<head>\n<script>\n${script}\n</script>`);
    }
    response.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream" }).end(body);
  } catch {
    if (!response.headersSent) response.writeHead(404);
    response.end();
  }
}).listen(Number(process.argv[2]), "127.0.0.1", () => console.log("the page is at http://localhost:" + process.argv[2]));
