// The microphone and the recognizer of one dictation. The microphone opens at once, and what is said waits for the
// recognizer. Nothing is recorded that can be played back, and no sound leaves the device.
const mark = new URL(import.meta.url).search;
const LONGEST = 300000;

// audio is an AudioContext made while the visitor pressed the button, and files is a promise of the three files.
// It calls live() once, level(loudness) and words(text) as they come, and then either ended(text, why) or failed(why).
export function dictation({ audio, files, tag, live, level, words, ended, failed }) {
  const worker = new Worker(new URL("./worker.js" + mark, import.meta.url), { type: "module" });
  let stage = "opens"; // opens, listens, ends, over
  let why = "";
  let stream = null;
  let source = null;
  let node = null;
  let timer = 0;
  let early = []; // what is said before the recognizer has its files

  function quiet() {
    clearTimeout(timer);
    if (node) {
      node.port.onmessage = null;
      node.disconnect();
    }
    source?.disconnect();
    for (const track of stream?.getTracks() ?? []) {
      track.onended = null;
      track.stop();
    }
    audio.onstatechange = null;
    if (audio.state !== "closed") audio.close().catch(() => {});
    node = source = stream = null;
  }
  function over() {
    stage = "over";
    worker.terminate();
    quiet();
  }
  function fail(reason) {
    if (stage === "over") return;
    over();
    failed(reason);
  }
  const tell = (message, moved = []) => {
    if (early) early.push([message, moved]);
    else worker.postMessage(message, moved);
  };

  worker.onerror = (event) => {
    event.preventDefault();
    fail("engine");
  };
  worker.onmessage = ({ data }) => {
    if (stage === "over") return;
    if (data.type === "words") words(data.text);
    else if (data.type === "end") {
      over();
      ended(data.text, why);
    } else fail("engine");
  };
  files.then((buffers) => {
    if (stage === "over") return;
    worker.postMessage({ type: "open", tag, files: buffers }, buffers);
    for (const [message, moved] of early) worker.postMessage(message, moved);
    early = null;
  }, () => fail("files"));

  function closing() {
    if (stage !== "ends") return;
    quiet();
    tell({ type: "end" });
  }
  function stop(reason = "") {
    if (stage === "opens") {
      over();
      ended("", reason);
    } else if (stage === "listens") {
      stage = "ends";
      why = reason;
      node.port.postMessage("end");
      // A phone call can halt the sound before the last piece has come. The words so far are worth keeping.
      clearTimeout(timer);
      timer = setTimeout(closing, 600);
    }
  }

  (async () => {
    try {
      const running = audio.resume();
      running.catch(() => {}); // A dictation that ends at once closes the sound before it runs.
      const opened = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (stage === "over") {
        for (const track of opened.getTracks()) track.stop();
        return;
      }
      stream = opened;
      await Promise.all([running, audio.audioWorklet.addModule(new URL("./capture.js" + mark, import.meta.url))]);
      if (stage === "over") return;
      source = audio.createMediaStreamSource(stream);
      node = new AudioWorkletNode(audio, "speech-local", { numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit" });
      node.onprocessorerror = () => fail("microphone");
      node.port.onmessage = ({ data }) => {
        if (data === null) return closing();
        level(Math.sqrt(data.reduce((sum, value) => sum + value * value, 0) / data.length));
        tell({ type: "sound", pcm: data }, [data.buffer]);
      };
      for (const track of stream.getAudioTracks()) track.onended = () => stop("microphone");
      audio.onstatechange = () => { if (audio.state === "interrupted") stop("microphone"); };
      source.connect(node);
      node.connect(audio.destination); // It gives no sound. It keeps the sound running through.
      stage = "listens";
      timer = setTimeout(() => stop("long"), LONGEST);
      live();
    } catch (error) {
      fail(error?.name === "NotAllowedError" || error?.name === "SecurityError" ? "refused" : "microphone");
    }
  })();

  return { stop, cancel: () => { if (stage !== "over") over(); } };
}
