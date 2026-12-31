// The C interface of TinyASR in WebAssembly, on one thread. A worker makes one of these for each dictation.
// See LICENSE.txt (Apache 2.0) and LICENSE-SILERO.txt (MIT).
const BEAM = 1; // how many readings of a sentence are weighed: one, as in the demo of the engine's own author
const LIGHT = 1; // look less often at a sentence that is not over, so that a slow phone is done sooner

export function engine(wasm, pack, vad, tag, Transcript) {
  const lib = new WebAssembly.Instance(new WebAssembly.Module(wasm), { env: { now: () => performance.now() / 1000 } }).exports;
  const memory = () => new Uint8Array(lib.memory.buffer);
  function room(size) {
    const at = lib.tinyasr_alloc(size);
    if (!at) throw new Error("memory");
    return at;
  }
  function put(data) {
    const at = room(data.byteLength);
    memory().set(new Uint8Array(data.buffer ?? data, data.byteOffset ?? 0, data.byteLength), at);
    return at;
  }
  function events(at) {
    const bytes = memory();
    const end = at ? bytes.indexOf(0, at) : -1;
    if (end < 0) throw new Error("output");
    return JSON.parse(new TextDecoder().decode(bytes.subarray(at, end)));
  }
  const why = room(512);
  const packAt = put(pack);
  const vadAt = put(vad);
  const models = lib.tinyasr_load(packAt, pack.byteLength, vadAt, vad.byteLength, why, 512);
  lib.tinyasr_dealloc(packAt, pack.byteLength);
  lib.tinyasr_dealloc(vadAt, vad.byteLength);
  if (!models) throw new Error("pack");
  const name = new TextEncoder().encode(tag + "\0");
  const nameAt = put(name);
  const session = lib.tinyasr_session_new(models, nameAt, lib.tinyasr_clock(), BEAM, LIGHT, why, 512);
  lib.tinyasr_dealloc(nameAt, name.length);
  lib.tinyasr_dealloc(why, 512);
  if (!session) throw new Error("language");
  const heard = new Transcript();
  return {
    push(pcm) {
      const at = put(pcm);
      try { return heard.update(events(lib.tinyasr_session_push(session, at, pcm.length))); }
      finally { lib.tinyasr_dealloc(at, pcm.byteLength); }
    },
    finish() {
      try { return heard.update(events(lib.tinyasr_session_finish(session))); }
      finally { lib.tinyasr_session_free(session); }
    },
  };
}
