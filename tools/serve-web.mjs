// The web folder of this checkout on this machine alone, with the site's own addresses: /try-aamio is try-aamio.html.
// Python's little server turns connections away when a page asks for many files at once, and then the page never starts.
//
//   node tools/serve-web.mjs 8461
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../web", import.meta.url));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".woff2": "font/woff2", ".wasm": "application/wasm", ".wav": "audio/wav", ".mp3": "audio/mpeg" };

createServer(async (request, response) => {
  const path = normalize(decodeURIComponent(new URL(request.url, "http://localhost").pathname));
  const file = root + (extname(path) ? path : path + ".html");
  try {
    if (path.includes("..")) throw new Error("outside");
    response.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream" }).end(await readFile(file));
  } catch {
    if (!response.headersSent) response.writeHead(404);
    response.end();
  }
}).listen(Number(process.argv[2]), "127.0.0.1", () => console.log("the page is at http://localhost:" + process.argv[2]));
