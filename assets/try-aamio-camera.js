// The camera behind both scanners on /try-aamio: Scan a contact card in Auto, and QR & Sound in Custom. A small code on a
// small bright screen, as on a Cardputer, needs two things a camera does not give by itself.
//
// Detail: jsQR loses a code when each of its squares covers less than about two camera pixels. So the camera is asked
// for 1920 x 1080, and the middle of the picture is read without shrinking it. That works on every phone, also where the
// browser offers no zoom of its own.
//
// Light: a bright screen in a dim room turns all white in the picture, and a filter cannot bring back what is gone. It
// has to be darker when the camera takes it (exposureCompensation), and not every camera lets the page ask for that.
//
// Custom has a slider for each. Auto has none and does both by itself. Frames stay in this tab.

const PICTURE = { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } };
// More pixels than this at once make the reader slow on a phone.
const SIDE = 720;
const SECONDS = 45;
// This many pictures in a row that cannot be read, over at least this many seconds, and there is no use in going on.
const MISSES = 10;
const PATIENCE = 5;
// Auto: how much of the dimming the camera offers, in turn, once a few seconds have given nothing.
const DIMMING = [0, 0.5, 1];

// The part of the camera picture that its box shows: the middle, as large as the picture allows, at this zoom. The page
// shows it with object-fit: cover and a scale, and the reader takes the same part.
export function shownPart(width, height, ratio, zoom = 1) {
  const w = Math.min(width, height * ratio) / zoom;
  const h = w / ratio;
  return { x: (width - w) / 2, y: (height - h) / 2, width: w, height: h };
}

// What the reader takes in one turn. A part that is too large is shrunk to fit, and every other turn its middle is taken
// as it is, since that is where a small code is found. Whole pixels, so a part that is not shrunk is an exact copy.
export function readPart(part, turn) {
  const long = Math.max(part.width, part.height);
  const cut = turn % 2 && long > SIDE ? SIDE / long : 1;
  const width = Math.floor(part.width * cut);
  const height = Math.floor(part.height * cut);
  return {
    x: Math.round(part.x + (part.width - width) / 2),
    y: Math.round(part.y + (part.height - height) / 2),
    width,
    height,
    scale: Math.min(1, SIDE / Math.max(width, height)),
  };
}

// Opens the camera and reads until stop(). onCode gets every code that is read, onReady is told whether there is light
// to turn, and onEnd says why the camera stopped by itself: "start", "picture" or "time". onTurn comes when the phone
// has been turned, since the page then moves away under the picture. zoom and light are the two sliders, each in its own
// label.
export function openCamera({ video, zoom = null, light = null, onReady, onCode, onEnd, onTurn }) {
  const box = video.parentElement;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const open = new AbortController();
  const running = () => !open.signal.aborted;
  let stream = null;
  let track = null;
  let next = 0;
  let limit = 0;
  let turning = 0;
  let times = 0;
  let turn = 0;
  let missed = 0;
  let good = 0;
  let since = 0;
  // The light: what the camera offers, what it had from the start, what it was told last, and what is wished for now.
  let range = null;
  let first = 0;
  let given = 0;
  let wish = 0;
  let change = null;

  function stop() {
    if (!running()) return;
    open.abort();
    clearTimeout(next);
    clearTimeout(limit);
    clearTimeout(turning);
    video.srcObject = null;
    video.style.transform = "";
    const off = () => stream?.getTracks().forEach((item) => item.stop());
    if (given === first && !change) return off();
    // A webcam on a computer can keep the light it was given, also for other programs, so it is put back first.
    setTimeout(off, 500);
    shine(first).then(off);
  }

  function end(reason) {
    if (!running()) return;
    stop();
    onEnd(reason);
  }

  // The time starts again with every touch of a slider, so the camera never stops in the middle of an adjustment.
  function wait() {
    clearTimeout(limit);
    limit = setTimeout(() => end("time"), SECONDS * 1000);
  }

  // One change at a time, and the last one wished for wins. A camera that refuses keeps the light it has.
  function shine(value) {
    wish = value;
    if (given !== wish) change ??= turnLight();
    return change;
  }

  async function turnLight() {
    while (given !== wish) {
      given = wish;
      await track.applyConstraints({ advanced: [{ exposureCompensation: given }] }).catch(() => {});
    }
    change = null;
  }

  // Some browsers know what the camera offers only a moment after it has started.
  function findLight() {
    const found = track.getCapabilities?.().exposureCompensation;
    if (!found || !(found.max > found.min)) return;
    range = found;
    first = given = wish = Math.min(found.max, Math.max(found.min, track.getSettings().exposureCompensation ?? 0));
    if (!light) return;
    light.min = found.min;
    light.max = found.max;
    light.step = found.step || "any";
    light.value = first;
    light.closest("label").hidden = false;
  }

  function showZoom() {
    const value = zoom.valueAsNumber;
    video.style.transform = value > 1 ? `scale(${value})` : "";
    zoom.closest("label").querySelector("output").textContent = value.toFixed(1) + "x";
  }

  function look() {
    const ratio = box.clientWidth / box.clientHeight || video.videoWidth / video.videoHeight;
    const shown = shownPart(video.videoWidth, video.videoHeight, ratio, zoom ? zoom.valueAsNumber : 1);
    const part = readPart(shown, turn++);
    canvas.width = Math.max(1, Math.round(part.width * part.scale));
    canvas.height = Math.max(1, Math.round(part.height * part.scale));
    ctx.drawImage(video, part.x, part.y, part.width, part.height, 0, 0, canvas.width, canvas.height);
    const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return window.jsQR(frame.data, frame.width, frame.height, { inversionAttempts: "dontInvert" })?.data;
  }

  function read() {
    if (!running()) return;
    const began = performance.now();
    let code = "";
    try {
      if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) code = look();
      missed = 0;
      good = began;
    } catch {
      // A busy phone can fail to give pictures for a moment, and then they are fine. The camera stops when none comes.
      missed++;
      if (missed >= MISSES && began - good > PATIENCE * 1000) {
        end("picture");
        return;
      }
    }
    if (code) onCode(code);
    if (!running()) return;
    if (!range) findLight();
    if (range?.min < 0 && !light) {
      const late = began - since - 3000;
      shine(first + (range.min - first) * DIMMING[late < 0 ? 0 : (Math.floor(late / 2000) + 1) % DIMMING.length]);
    }
    // At least as long a pause as the reading took, so a slow phone still follows the finger on a slider.
    next = setTimeout(read, Math.max(100, performance.now() - began));
  }

  if (zoom) {
    zoom.value = 1;
    showZoom();
    zoom.addEventListener("input", () => { showZoom(); wait(); }, { signal: open.signal });
  }
  if (light) {
    light.closest("label").hidden = true;
    light.addEventListener("input", () => { shine(light.valueAsNumber); wait(); }, { signal: open.signal });
  }
  // Safari moves the page itself while the phone turns, and drops every other wish to scroll until that is over. A slow
  // phone takes longer, so onTurn comes a few times. A hand that moves the page after the first of them decides.
  const turned = () => {
    times++;
    onTurn();
    if (times < 8) turning = setTimeout(turned, 500);
  };
  matchMedia("(orientation: portrait)").addEventListener("change", () => {
    clearTimeout(turning);
    times = 0;
    turning = setTimeout(turned, 500);
  }, { signal: open.signal });
  for (const hand of ["touchmove", "wheel", "keydown"]) {
    addEventListener(hand, () => { if (times) clearTimeout(turning); }, { passive: true, signal: open.signal });
  }
  wait();
  (async () => {
    try {
      const got = await navigator.mediaDevices.getUserMedia({ audio: false, video: PICTURE });
      // Permission can come after Stop, and then the camera is let go at once.
      if (!running()) {
        got.getTracks().forEach((item) => item.stop());
        return;
      }
      stream = got;
      track = got.getVideoTracks()[0];
      video.srcObject = got;
      await Promise.all([video.play(), import("./aamio/qrcode-jsqr-1.4.0/jsQR.js")]);
    } catch {
      end("start");
      return;
    }
    if (!running()) return;
    since = good = performance.now();
    wait();
    findLight();
    onReady(Boolean(range));
    read();
  })();
  return { stop };
}
