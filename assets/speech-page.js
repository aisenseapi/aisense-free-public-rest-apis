// The page /speech-to-text: a note that is spoken or typed, and taken along as text.
import { able, dictate } from "./speech-ui.js?v=20261231e";

const $ = (id) => document.getElementById("note" + id);
const note = $("");
const say = (words) => { $("-status").textContent = words; };

dictate(note);
$("-lacks").hidden = able;
if (!able) note.placeholder = "Type here.";

function changed() {
  for (const id of ["-copy", "-save", "-share"]) $(id).disabled = !note.value.trim();
  say("");
}
note.addEventListener("input", changed);
changed();

$("-copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(note.value);
    say("Copied.");
  } catch {
    note.focus();
    note.select();
    say("The note is selected. Copy it with your device.");
  }
});
$("-save").addEventListener("click", () => {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([note.value], { type: "text/plain;charset=utf-8" }));
  link.download = "note.txt";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
});
if (navigator.share) {
  $("-share").hidden = false;
  $("-share").addEventListener("click", () => navigator.share({ text: note.value })
    .catch((error) => { if (error.name !== "AbortError") say("Your device could not share it. Copy the text instead."); }));
}
