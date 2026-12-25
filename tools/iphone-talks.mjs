// What a workflow asks, the practice and an inbox that is closed, on /try-aamio in Safari. The page plays aamio.at itself, so
// it has to come from tools/serve-web.mjs. check-try-aamio-iphone.mjs and check-try-aamio-finger.mjs run this with
// ONLY=talk: the first presses the buttons in the page, the second has a finger and the phone's own keyboard.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { contactFragment, makeDevicePacket } from "../web/assets/try-aamio-earshot.js";

// A contact card like the one the page shows, from keys that are made here and forgotten. No inbox is behind its address.
const web = new URL("../web/", import.meta.url);
const file = (name) => readFileSync(new URL(name, web), "utf8");
const imports = JSON.parse(file("try-aamio.html").match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;
const sdk = file(imports.aamio.slice(1)).replace('"tweetnacl"', JSON.stringify(new URL(imports.tweetnacl.slice(1), web).href));
const { Keys } = await import("data:text/javascript;base64," + Buffer.from(sdk).toString("base64"));
export const keys = new Keys(new Uint8Array(randomBytes(32)));
export const card = () => {
  const now = Math.floor(Date.now() / 1000);
  return "https://aisense.no/try-aamio" + contactFragment(makeDevicePacket(keys, "abcdefghijklmnopqrst", now + 600, now));
};

export const HERE = "?aamio=here";
export const CLOSED = "Stopped. Their inbox is closed, so nothing was sent. Ask for a new contact card, or wait for their next message.";
export const QUESTION = "We are four tripods short. Should we check the second warehouse?";
export const NEWEST = "#talk-log > :last-child .try-question";

// ---- In the page ----
// A workflow asks the holder of a contact card, as the aamio node for n8n does it, with the page's own client. The answer
// has an inbox of its own, and counts when the key that was asked has signed and sealed it.
export async function workflow(link) {
  const { Aamio, Keys, hashPrefix, verify } = await import("aamio");
  const { readContactFragment } = await import("/assets/try-aamio-earshot.js");
  const client = new Aamio({ keys: Keys.generate() });
  const from = hashPrefix(client.keys.public);
  const { key, address } = readContactFragment(new URL(link).hash, verify, client.keys.public);
  const own = new Map();
  const write = async (allow, words) => {
    const inbox = await client.open({ ttl: 1800, allow });
    own.set(inbox.w, inbox);
    await client.send(address, { ...words(inbox.w.slice(0, 6).toUpperCase()), reply_to: inbox.w, from }, { encryptTo: key });
    return inbox.w;
  };
  window.tell = (text) => write(undefined, () => ({ text }));
  window.ask = (words) => write([key], (code) => ({ text: `${words}\n\nReply ${code} YES or ${code} NO within 900 seconds.`,
    reply_to_expires_at: Math.floor(Date.now() / 1000) + 900 }));
  window.got = async (w) => (await client.read(own.get(w), { wait: 1 })).messages
    .filter((one) => one.from === key && one.verified && one.encrypted).map((one) => one.json.text);
}
export const answered = () => [...document.querySelectorAll("#talk-log .try-file-status")].at(-1)?.textContent || "";
export const isThere = (name) => document.querySelector(name)?.getClientRects().length > 0;
export function write(words) {
  const field = document.getElementById("talk-text");
  field.value = words;
  field.dispatchEvent(new Event("input", { bubbles: true }));
}
// The field has the focus and stands right above the bottom edge or the keyboard, as it does when a line has just come. The
// words under it are out of sight until the page brings them.
export function toTheEdge() {
  const field = document.getElementById("talk-text");
  if (document.activeElement !== field) field.focus({ preventScroll: true });
  const { offsetTop, height } = visualViewport;
  scrollBy({ top: document.getElementById("talk-write").getBoundingClientRect().bottom + 12 - offsetTop - height, behavior: "instant" });
}
// What can be read is below the site's header and above the keyboard. The names of what is outside it, and by how much.
export function sight(names) {
  const { offsetTop, height, scale } = visualViewport;
  const top = Math.max(document.querySelector(".site-header").getBoundingClientRect().bottom, offsetTop);
  const bottom = offsetTop + height;
  const outside = [];
  for (const name of names) {
    const box = document.querySelector(name).getBoundingClientRect();
    if (!box.height) outside.push(name + " is not there");
    else if (box.top < top - 1) outside.push(`${name} starts ${Math.round(top - box.top)} px too high`);
    else if (box.bottom > bottom + 1) outside.push(`${name} ends ${Math.round(box.bottom - bottom)} px too low`);
  }
  return { outside, room: Math.round(bottom - top), keyboard: Math.round(innerHeight - height), lifted: Math.round(offsetTop), scale: Math.round(scale * 100) / 100,
    y: Math.round(scrollY), focus: document.activeElement?.id || "", wishes: window.wishes };
}

// ---- The steps without a finger ----
export async function talks({ trial, run, until, press, visit, onScreen, picture, turn, canTurn }) {
  const choose = (box, choice) => run((name, words) => [...document.querySelectorAll(name + " button")].find((one) => one.textContent === words).click(), box, choice);
  // The buttons take no press in their first half second and a little more: it was meant for what stood there before.
  const readIt = () => pause(800);
  // A step that fails with the phone on its side leaves it there for the picture, and the next one lets it stand again.
  const stand = async () => { if (await run(() => innerWidth > innerHeight)) await turn(false); };

  await trial("the practice, a yes and then a no", async () => {
    await visit("", HERE);
    await run(() => { document.getElementById("start-solo").open = true; });
    const before = await run(() => window.calls.length);
    await press("#start-answer");
    const said = [];
    for (const [choice, ...got] of [["Yes", "answered", "YES", "true"], ["No", "answered", "NO", "false"]]) {
      said.push(await onScreen("The question", ["#practice .try-question", "#practice .try-talk-words", "#start-practice h2"]));
      if (choice === "Yes") await picture("practice");
      await readIt();
      await choose("#practice .try-question", choice);
      await until("the workflow goes on", 10, isThere, "#practice-result");
      said.push(await onScreen("What the workflow gets", ["#practice-again", "#practice-got", "#practice-next"]));
      assert.deepEqual(await run(() => [...document.querySelectorAll("#practice-got dd")].map((one) => one.textContent)), got);
      if (choice !== "Yes") continue;
      await picture("practice-yes");
      await press("#practice-again");
    }
    assert.equal(await run(() => window.calls.length), before, "the practice asks for nothing outside the page");
    return said.join("; ");
  });

  let asked = 0;
  const question = async (choice, name) => {
    const w = await run((words) => window.ask(words), QUESTION);
    asked++;
    await until("the question is there", 40, (count) => document.querySelectorAll("#talk-log .try-question").length === count, asked);
    const said = await onScreen("The question", [NEWEST, "#talk-text"]);
    const cut = await run((which) => {
      const frame = document.getElementById("talk-log").getBoundingClientRect();
      const buttons = [...document.querySelectorAll(which + " button")].map((one) => one.getBoundingClientRect());
      return { count: buttons.length, low: Math.min(...buttons.map((one) => one.height)), cut: buttons.some((one) => one.top < frame.top || one.bottom > frame.bottom + 1) };
    }, NEWEST);
    assert.deepEqual([cut.count, cut.cut, cut.low >= 44], [2, false, true], "two whole buttons that a finger hits: " + JSON.stringify(cut));
    await picture(name);
    await readIt();
    await choose(NEWEST, choice);
    await until(`the page says that the answer was ${choice}`, 20, (words) => [...document.querySelectorAll("#talk-log .try-file-status")].at(-1).textContent.startsWith(words), `You answered ${choice}.`);
    assert.deepEqual(await run((at) => window.got(at), w), [`${w.slice(0, 6).toUpperCase()} ${choice.toUpperCase()}`], "what the workflow gets");
    return said;
  };
  await trial("a question from a workflow is answered yes", async () => {
    await visit("", HERE);
    await press("#start-show");
    await run(workflow, await until("the contact card is there", 40, () => document.getElementById("start-url").textContent));
    return question("Yes", "question");
  });
  await trial("the next question, with the phone on its side, is answered no", async () => {
    await turn(true);
    return question("No", "question-side");
  }, canTurn());

  // The other inbox is closed. The words under the field say so and come into sight, each time, and what was written waits.
  const WORDS = "Is anyone there?";
  const refused = async () => {
    const calls = await run(() => { window.wishes = 0; return window.calls.length; });
    await press("#talk-send");
    await until("the page has its answer", 40, (count) => window.calls.length > count && !document.getElementById("talk-send").disabled, calls);
    assert.deepEqual(await run(() => [document.querySelector("#talk-out.is-bad")?.textContent, document.getElementById("talk-text").value, document.querySelectorAll("#talk-log .is-mine").length,
      window.calls.filter((one) => one.startsWith("POST")).length]), [CLOSED, WORDS, 0, 0]);
    await pause(2000);
    return run(sight, ["#talk-out", "#talk-text"]);
  };
  await trial("a message to a closed inbox, twelve times with the field at the bottom edge", async () => {
    await stand();
    await visit(new URL(card()).hash, HERE);
    await until("the card is read", 40, isThere, "#start-review");
    await press("#start-write");
    await until("the field is there", 40, isThere, "#talk-write");
    await run(write, WORDS);
    const all = [];
    for (let i = 0; i < 12; i++) {
      await run(toTheEdge);
      await pause(300);
      all.push(await refused());
      if (all.length === 1) await picture("closed");
    }
    const bad = all.filter((one) => one.outside.length);
    assert.equal(bad.length, 0, `${bad.length} of ${all.length} times it was out of sight: ${JSON.stringify(bad.slice(0, 3))}`);
    return `${all.length} of ${all.length} in sight, ${JSON.stringify(all[0])}`;
  });
  await trial("a message to a closed inbox, with the phone on its side", async () => {
    await turn(true);
    await run(toTheEdge);
    await pause(300);
    const got = await refused();
    await picture("closed-side");
    assert.deepEqual(got.outside, [], JSON.stringify(got));
    return JSON.stringify(got);
  }, canTurn());
  await stand();
}
