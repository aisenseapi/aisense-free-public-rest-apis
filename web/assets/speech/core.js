// The languages a visitor can speak, what the engine has heard so far, and where the words go in a field. The language
// of the page and the language that is spoken are two choices. No address is made from what a visitor has typed.
const PACKS = {
  "en-ru-uk": [["en", "English"], ["ru", "Русский"], ["uk", "Українська"]],
  "nl-sv-no-da-is-af": [["nb", "Norsk bokmål", "no-Bokmål"], ["nn", "Norsk nynorsk", "no-Nynorsk"], ["sv", "Svenska"],
    ["da", "Dansk"], ["nl", "Nederlands"], ["is", "Íslenska"], ["af", "Afrikaans"]],
  "en-es-it-pt": [["es", "Español"], ["it", "Italiano"], ["pt", "Português"]],
  "fr-de": [["fr", "Français"], ["de", "Deutsch"]],
  "zh": [["zh-Hans", "中文（简体）"], ["zh-Hant", "中文（繁體）"]],
  "hi-mr-ur": [["hi", "हिन्दी"], ["mr", "मराठी"], ["ur", "اردو"]],
  "ja": [["ja", "日本語"]],
  "he": [["he", "עברית"]],
};
const order = new Intl.Collator("en");
export const languages = Object.entries(PACKS)
  .flatMap(([pack, rows]) => rows.map(([id, name, tag = id]) => ({ id, name, tag, pack })))
  .sort((a, b) => order.compare(a.name, b.name));

// The first of these a pack can hear. "no" is Bokmål, and Chinese is told apart by its script or its place.
export function choose(wanted) {
  for (const one of wanted) {
    if (typeof one !== "string" || !one) continue;
    const code = one.toLowerCase().replaceAll("_", "-");
    let id = code.split("-")[0];
    if (id === "no") id = "nb";
    if (id === "zh") id = /-hant\b/.test(code) || (!/-hans\b/.test(code) && /-(tw|hk|mo)\b/.test(code)) ? "zh-Hant" : "zh-Hans";
    const language = languages.find((each) => each.id === id);
    if (language) return language;
  }
  return languages.find((each) => each.id === "en");
}

// The engine tells what has changed: words that stay, and words it may still change its mind about.
export class Transcript {
  stay = [];
  open = [];
  update(events) {
    for (const event of events) {
      if (event.type === "replace") [this.stay, this.open] = [event.words, []];
      if (event.type === "commit") [this.stay, this.open] = [[...this.stay, ...event.words], []];
      if (event.type === "partial") this.open = [...event.open, ...event.tail];
    }
    return [...this.stay, ...this.open].map((word, index, words) => {
      const apart = index && !word.join && !word.text.startsWith("\n") && !words[index - 1].text.endsWith("\n");
      return (apart ? " " : "") + word.text;
    }).join("");
  }
}

// The words as they go between what stands before and after them. A space keeps them apart, in the languages that use one.
// Where the field has no room for all of it, as many whole words as it takes go in.
export function place(before, spoken, after, { id = "en", line = false, fits = () => true } = {}) {
  const words = (line ? spoken.replace(/\s*[\r\n]+\s*/g, " ") : spoken).trim();
  const spaced = !/^(?:zh|ja)/.test(id);
  const head = spaced && before && !/\s$/.test(before) ? " " : "";
  const tail = spaced && after && !/^[\s.,;:!?)]/.test(after) ? " " : "";
  if (!words) return { text: "", full: false };
  const parts = spaced ? words.split(/(?=\s)/) : Array.from(words);
  let count = parts.length;
  const text = () => head + parts.slice(0, count).join("") + tail;
  while (count && !fits(before + text() + after)) count--;
  return { text: count ? text() : "", full: count < parts.length };
}
