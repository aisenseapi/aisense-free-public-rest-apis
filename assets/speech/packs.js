// The engine and the language packs. Each file is fetched once, checked against models.json and kept in this browser
// until the visitor takes it away. A download that breaks goes on from where it was.
const here = new URL("./", import.meta.url);
const STORE = "aisense-speech";
const QUIET = 20000; // how long a download may stand still before it is tried again
const TRIES = 4;
const held = new Map(); // for a browser that keeps nothing: the files last as long as the page
const begun = new Map(); // what has come of a file that is not all here yet
let asked = null;

async function list() {
  asked ??= fetch(new URL("models.json" + new URL(import.meta.url).search, here), { credentials: "omit", redirect: "error" })
    .then((answer) => {
      if (!answer.ok) throw new Error("list");
      return answer.json();
    });
  try { return await asked; } catch (error) {
    asked = null;
    throw error;
  }
}
const needed = (language) => ["engine", "vad", language.pack];
const address = (rev, name) => new URL(`${rev}/${name}.bin`, here).href;

async function kept(url) {
  if (held.has(url)) return true;
  try { return await caches.has(STORE) && Boolean(await (await caches.open(STORE)).match(url)); } catch { return false; }
}

// How many bytes a language takes before it can be spoken. Nothing when all of it is here.
export async function missing(language) {
  const { rev, files } = await list();
  const sizes = await Promise.all(needed(language).map(async (name) => (await kept(address(rev, name)) ? 0 : files[name].bytes)));
  return sizes.reduce((sum, size) => sum + size, 0);
}

// How many bytes this browser keeps for dictation, in all languages.
export async function stored() {
  const { rev, files } = await list();
  const sizes = await Promise.all(Object.keys(files).map(async (name) => (await kept(address(rev, name)) ? files[name].bytes : 0)));
  return sizes.reduce((sum, size) => sum + size, 0);
}

export async function clear() {
  held.clear();
  begun.clear();
  try { await caches.delete(STORE); } catch { /* It kept nothing. */ }
}

const pause = (time) => new Promise((done) => setTimeout(done, time));

// Reads one file. What has come is counted as it comes, and taken back if the server has to start over.
async function pull(url, size, signal, more) {
  const part = begun.get(url) ?? { bytes: new Uint8Array(size), at: 0 };
  begun.set(url, part);
  more(part.at);
  for (let tries = 0; part.at < size;) {
    const stop = new AbortController();
    const end = () => stop.abort();
    signal.addEventListener("abort", end);
    let quiet = setTimeout(end, QUIET);
    try {
      signal.throwIfAborted();
      const answer = await fetch(url, { signal: stop.signal, cache: "no-store", credentials: "omit", redirect: "error",
        headers: part.at ? { Range: `bytes=${part.at}-` } : {} });
      if (!answer.ok || !answer.body) throw new Error("answer");
      if (part.at && answer.status !== 206) {
        more(-part.at);
        part.at = 0;
      }
      const reader = answer.body.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (part.at + value.length > size) throw new Error("length");
        part.bytes.set(value, part.at);
        part.at += value.length;
        tries = 0;
        clearTimeout(quiet);
        quiet = setTimeout(end, QUIET);
        more(value.length);
      }
      if (part.at < size) throw new Error("short");
    } catch (error) {
      if (signal.aborted || ++tries >= TRIES || error.message === "length") throw error;
      await pause(tries * 700);
    } finally {
      clearTimeout(quiet);
      signal.removeEventListener("abort", end);
    }
  }
  begun.delete(url);
  return part.bytes.buffer;
}

// The three files a dictation needs, from this browser or from the server. A file is kept as soon as it has been checked,
// so a visitor who stops halfway does not start over.
export async function load(language, { signal = new AbortController().signal, more = () => {} } = {}) {
  const { rev, files } = await list();
  let store = null;
  try { store = await caches.open(STORE); } catch { /* A private window may keep nothing. */ }
  const result = [];
  for (const name of needed(language)) {
    const url = address(rev, name);
    let bytes = held.get(url)?.slice(0) ?? await (await store?.match(url).catch(() => null))?.arrayBuffer();
    if (bytes?.byteLength !== files[name].bytes) {
      bytes = await pull(url, files[name].bytes, signal, more);
      const sum = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (n) => n.toString(16).padStart(2, "0")).join("");
      if (sum !== files[name].sha256) throw new Error("sum");
      try { await store.put(url, new Response(bytes)); } catch { held.set(url, bytes.slice(0)); }
    }
    result.push(bytes);
  }
  // An earlier version of the engine leaves nothing behind.
  for (const { url } of await store?.keys().catch(() => []) ?? []) if (!url.includes(`/${rev}/`)) await store.delete(url);
  return result;
}
