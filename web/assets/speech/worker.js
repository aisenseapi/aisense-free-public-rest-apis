// One recognizer for one dictation. The sound comes in pieces and waits its turn, also while the pack is being opened.
const mark = new URL(import.meta.url).search;
const unpack = (bytes) => new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
let run = null;
let last = "";

async function take({ type, tag, files, pcm }) {
  if (type === "open") {
    const [{ engine }, { Transcript }] = await Promise.all([import("./engine.js" + mark), import("./core.js" + mark)]);
    const [wasm, vad, pack] = files;
    run = engine(wasm, await unpack(pack), await unpack(vad), tag, Transcript);
  } else if (type === "sound") {
    const text = run.push(pcm);
    if (text !== last) postMessage({ type: "words", text: last = text });
  } else {
    postMessage({ type: "end", text: run.finish() });
    close();
  }
}

let line = Promise.resolve();
onmessage = ({ data }) => {
  line = line.then(() => take(data)).catch((error) => {
    postMessage({ type: "failed", text: String(error?.message ?? error) });
    close();
  });
};
