// The fields outside Try aamio that can be spoken into. Each is named here, so no key, code or secret gets a microphone.
import { dictate } from "./speech-ui.js?v=20261231e";

const $ = (id) => document.getElementById(id);
const within = (most) => (value) => new TextEncoder().encode(value).length <= most;
const untouched = (field) => (value) => value !== "" && value === field.defaultValue;

dictate($("up-text"), { send: $("up-send") });
dictate($("semantic-query"), { send: $("semantic-search") });

const box = document.querySelector('.try-api:is([data-try-endpoint="qrcode_encode"], [data-try-endpoint="morse_encode"])');
if (box) {
  const field = box.querySelector(".try-input");
  dictate(field, { send: box.querySelector(".try-run"), fits: within(Number(box.dataset.tryLimit)), example: untouched(field) });
}

// A sound takes words, and no keypad sequence or Base64.
const sound = $("audio-data");
if (sound) {
  const speech = dictate(sound, { fits: within(128), example: untouched(sound),
    when: () => $("audio-method").value !== "dtmf" && $("audio-input-encoding").value === "utf8" });
  sound.form.addEventListener("change", () => speech?.refresh());
}
