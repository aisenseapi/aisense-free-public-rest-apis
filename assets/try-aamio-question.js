// A yes or no question from a workflow, as the aamio node for n8n asks it: the words, and a last paragraph that says how
// to type the answer. Two buttons stand in place of that paragraph, and they send what the typed answer would be.
//
// The code in the paragraph is the start of the address the answer goes to, so an answer fits its own question only. Who
// asked takes the first valid answer and no other, and closes that address afterwards. So the first press decides. A send
// that fails may have arrived all the same, and then only the same answer can be sent again.

import { again, mark, t, timeLeft, together } from "./try-aamio-words.js?v=20261228b";

// The node stops at 5,600 characters. A longer text is an ordinary message here.
const MOST_WORDS = 6000;
// Nobody has read a question this soon. Such a press was meant for what stood there before it.
const TOO_SOON_MS = 600;
const OVER = mark("The time is over. Your answer was not confirmed.");
const UNSURE = mark("Could not confirm your answer.");
const SAME_ONLY = mark("It may have arrived, so only the same answer can be sent again.");
// The words on the buttons. What goes out is YES or NO in every language, as the workflow expects.
const CHOICES = [mark("Yes"), mark("No")];

const item = (tag, className, props = {}) => Object.assign(document.createElement(tag), { className, ...props });
let count = 0;

// party says where an answer goes and whose signature was checked in this tab. Only a sealed message has both.
export function questionOf(message, party, now = Date.now() / 1000) {
  const { text, reply_to_expires_at: until } = message.json ?? {};
  if (!party?.sealed || !party.key || typeof text !== "string" || !Number.isInteger(until) || until <= now) return null;
  const code = party.w.slice(0, 6).toUpperCase();
  const [, words] = new RegExp(`^([\\s\\S]{1,${MOST_WORDS}})\\n\\nReply ${code} YES or ${code} NO within \\d{1,6} seconds\\.\\s*$`).exec(text) ?? [];
  return words?.trim() ? { words, code, until } : null;
}

// line is the question's line in the box. answer(text) sends one answer and resolves once it is delivered. ended is told
// the choice, or nothing when the time ran out. was is how it stood when the line was kept on this device, and extra() what
// else belongs to it there.
export function mountQuestion({ line, words, code = "", until, answer, settle, setWaiting, describe, closed = () => false, ended = () => {}, was = {}, extra = () => ({}) }) {
  const came = performance.now();
  const text = line.querySelector(".try-talk-words");
  const status = item("div", "try-file-status", { tabIndex: -1 });
  const row = item("div", "try-question");
  const left = item("span", "try-left");
  const buttons = CHOICES.map((choice) => item("button", "try-small-button", { type: "button", textContent: t(choice), onclick: () => press(choice) }));
  let open = true;
  let tried = was.tried || "";
  let over = was.over || null;
  let clock = null;
  // The answer is to every word, so all of them are shown, also where the box would have cut an ordinary message short.
  text.textContent = words;
  text.id = "question-" + ++count;
  status.setAttribute("role", "status");
  row.setAttribute("role", "group");
  row.setAttribute("aria-labelledby", text.id);
  row.append(...buttons, left);
  text.after(status, row);

  // When the buttons go, someone who uses the keyboard keeps their place.
  function show(open, ...said) {
    const here = row.contains(document.activeElement);
    row.hidden = !open;
    status.replaceChildren(...said);
    if (here && !open) status.focus({ preventScroll: true });
    settle();
  }

  // The words, and more of them for those who look at the details.
  const last = ([said, detail]) => [said, ...(detail ? [item("span", "try-talk-detail", { textContent: " " + detail })] : [])];
  function end(choice, ...said) {
    clearInterval(clock);
    open = false;
    over = said;
    show(false, ...last(said));
    ended(choice);
  }

  // Once an answer may have arrived, only the same one can be sent again.
  function only(choice) {
    const [mine, other] = choice === "Yes" ? buttons : [...buttons].reverse();
    tried = choice;
    other.remove();
    return mine;
  }

  function tick() {
    const seconds = Math.ceil(until - Date.now() / 1000);
    if (!line.isConnected) clearInterval(clock);
    else if (open && seconds > 0 && closed()) end(undefined, t("This question is closed."));
    else if (seconds > 0) left.textContent = timeLeft(seconds);
    else if (open) end(undefined, t(tried ? OVER : mark("The time to answer is over.")));
  }

  async function press(choice) {
    tick();
    if (!open || performance.now() - came < TOO_SOON_MS) return;
    open = false;
    const mine = only(choice);
    show(false);
    setWaiting(status, t("Sending your answer..."));
    settle();
    const reply = `${code} ${choice.toUpperCase()}`.trim();
    try {
      await answer(reply);
    } catch (error) {
      if ([404, 410].includes(error.status)) return end(undefined, t("This question is closed. Your answer was not confirmed."));
      open = true;
      mine.textContent = t("Send {choice} again", { choice: [choice] });
      // A connection that breaks says so in the browser's own words, and they help nobody here.
      show(true, together(t(UNSURE), error instanceof TypeError ? t(SAME_ONLY) : describe(error)));
      tick();
      return;
    }
    // The workflow stops waiting when the clock here runs out, so an answer that took longer may have come too late.
    if (Date.now() / 1000 >= until) return end(undefined, t(OVER));
    end(choice, t("You answered {choice}.", { choice: [choice] }), code && t("Sent as {reply}.", { reply }));
  }

  line.extra = () => ({ question: { words, code, until, tried, over: over?.map((part) => part && again(part)) ?? null }, ...extra() });
  if (over) return show(false, ...last(over));
  if (tried) {
    only(tried).textContent = t("Send {choice} again", { choice: [tried] });
    show(true, together(t(UNSURE), t(SAME_ONLY)));
  }
  clock = setInterval(tick, 1000);
  tick();
  settle();
}
