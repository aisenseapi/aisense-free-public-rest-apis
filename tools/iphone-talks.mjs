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
export const NOTICE = ".try-notice[data-kind=talk]";
// How far down the messages stand from the top of what is seen, and whether the field is out of sight below.
export const where = () => {
  const [at, field] = ["talk", "talk-write"].map((id) => document.getElementById(id).getBoundingClientRect().top);
  return { at: Math.round(at), away: field > visualViewport.height };
};
// Up the page as a finger does it: the page learns of the finger first.
export const afar = () => {
  dispatchEvent(new Event("touchmove"));
  scrollTo({ top: Math.max(0, scrollY - 500), behavior: "instant" });
};
// How many lines have gone out from here.
export const mine = () => document.querySelectorAll("#talk-log .is-mine").length;
export const answered = () => [...document.querySelectorAll("#talk-log .try-file-status")].at(-1)?.textContent || "";
export const isThere = (name) => document.querySelector(name)?.getClientRects().length > 0;
export function write(words) {
  const field = document.getElementById("talk-text");
  field.value = words;
  field.dispatchEvent(new Event("input", { bubbles: true }));
}
// The field has the focus and stands right above the bottom edge or the keyboard, as it does when a line has just come. The
// words under it are out of sight until the page brings them. Once the page has been scrolled, Safari 27 leaves the bar above
// the keys out of what it says is covered, and nobody can press what lies behind that.
export function toTheEdge() {
  const field = document.getElementById("talk-text");
  if (document.activeElement !== field) field.focus({ preventScroll: true });
  const bar = visualViewport.height < innerHeight - 150 && visualViewport.height > 200 && /Version\/2[7-9]/.test(navigator.userAgent) ? 57 : 0;
  scrollBy({ top: document.getElementById("talk-write").getBoundingClientRect().bottom + 12 + bar - visualViewport.height, behavior: "instant" });
}
// What can be read is below the site's header and above the keyboard. The names of what is outside it, and by how much.
// Safari measures from the top of what is seen, also when the keyboard has lifted it. The phone's own screen has the last
// word: where the page says that Send is, the letters must be. In Safari 27 the bar above the keys counts as covered, except on
// a phone on its side, where there is hardly room for more than the words.
export function sight(names) {
  const { offsetTop, height, scale } = visualViewport;
  const head = document.querySelector(".site-header").getBoundingClientRect().bottom;
  const top = Math.max(head, 0);
  const bottom = height - (height < innerHeight - 150 && height > 200 && /Version\/2[7-9]/.test(navigator.userAgent) ? 57 : 0);
  const outside = [];
  const at = [];
  for (const name of names) {
    const element = document.querySelector(name);
    const box = element.getBoundingClientRect();
    // The header covers what scrolls under it. The emoji and an open window lie in front of the page and of the header.
    const first = element.closest("dialog[open]") || getComputedStyle(element).position === "fixed" ? 0 : top;
    at.push([Math.round(box.top), Math.round(box.bottom)]);
    if (!box.height) outside.push(name + " is not there");
    else if (box.top < first - 1) outside.push(`${name} starts ${Math.round(first - box.top)} px too high`);
    else if (box.bottom > bottom + 1) outside.push(`${name} ends ${Math.round(box.bottom - bottom)} px too low`);
  }
  return { outside, at, head: Math.round(head), room: Math.round(height - top), keyboard: Math.round(innerHeight - height), lifted: Math.round(offsetTop), scale: Math.round(scale * 100) / 100,
    y: Math.round(scrollY), focus: document.activeElement?.id || "", wishes: window.wishes };
}

// What happens in the page, in order: where it is touched, what gets the focus, each wish to scroll, and where the page and
// what is seen of it are at that moment. The size of the page itself is told when it is another than the last time.
export function follow(count = false) {
  const began = performance.now();
  const tale = window.tale = [];
  window.submits = 0;
  if (count) window.wishes = 0;
  let size = "";
  const tell = (what, more = "") => {
    const now = `${innerWidth} x ${innerHeight}`;
    tale.push(`${Math.round(performance.now() - began)} ${what} ${more} y ${Math.round(scrollY)} off ${Math.round(visualViewport.offsetTop)} high ${Math.round(visualViewport.height)}${now === size ? "" : ` in ${now}`}`.replace("  ", " "));
    size = now;
  };
  const name = (element) => element.id || (typeof element.className === "string" && element.className.split(" ")[0]) || element.localName || "the page";
  for (const kind of ["pointerdown", "click"]) addEventListener(kind, (event) => {
    if (kind === "pointerdown") window.touched = { x: event.clientX, y: event.clientY, on: event.target };
    else window.clicked = event.target;
    tell(kind, `${name(event.target)} ${Math.round(event.clientX)},${Math.round(event.clientY)}`);
  }, { capture: true, passive: true });
  for (const kind of ["focusin", "focusout"]) addEventListener(kind, (event) => tell(kind, name(event.target)), true);
  addEventListener("submit", (event) => { window.submits++; tell("submit", name(event.target)); }, true);
  visualViewport.addEventListener("resize", () => tell("resize"));
  addEventListener("resize", () => tell("page resize"));
  // A movement is told once when it has ended, or while it goes on, four times a second.
  let moved = 0;
  const moving = () => { moved ||= setTimeout(() => { moved = 0; tell("moved"); }, 250); };
  addEventListener("scroll", moving, { passive: true });
  visualViewport.addEventListener("scroll", moving);
  for (const [way, words] of [["scrollTo", "to"], ["scrollBy", "by"]]) {
    const real = window[way];
    window[way] = (...where) => {
      if (count) window.wishes++;
      tell("wish", `${words} ${Math.round(where[0]?.top ?? where[1])}`);
      real.apply(window, where);
    };
  }
}

// ---- The steps without a finger ----
export async function talks({ trial, run, until, press, visit, onScreen, picture, turn, canTurn }) {
  const choose = (box, choice) => run((name, words) => [...document.querySelectorAll(name + " button")].find((one) => one.textContent === words).click(), box, choice);
  // The buttons take no press in their first half second and a little more: it was meant for what stood there before.
  const readIt = () => pause(800);
  // A step that fails with the phone on its side leaves it there for the picture, and the next one lets it stand again.
  const stand = async () => { if (await run(() => innerWidth > innerHeight)) await turn(false); };
  // The page and a keyboard that may have come stand still, as when someone has written and then presses Send.
  const still = async () => {
    await run(() => { window.stood = null; });
    return until("the page stands still", 10, () => {
      const at = [scrollY, visualViewport.offsetTop, visualViewport.height].join();
      if (window.stood?.at !== at) window.stood = { at, since: performance.now() };
      return performance.now() - window.stood.since > 700;
    });
  };

  await trial("the practice, a yes and then a no", async () => {
    await visit("", HERE);
    await run(() => { document.getElementById("start-solo").open = true; });
    // The page brings what was opened into sight, and nobody presses a button that is still on its way. A press in the middle
    // of it finds the practice in sight, and then the page goes on to where it was going and hides the heading.
    await still();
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
  // A keyboard that the focus brings takes a while to come.
  const focus = async () => {
    await run(() => document.getElementById("talk-text").focus());
    await pause(1500);
    await still();
  };
  const refused = async () => {
    const before = await run(sight, ["#talk-text"]);
    const calls = await run(() => { window.wishes = window.tale.length = 0; return window.calls.length; });
    await press("#talk-send");
    await until("the page has its answer", 40, (count) => window.calls.length > count && !document.getElementById("talk-send").disabled, calls);
    assert.deepEqual(await run(() => [document.querySelector("#talk-out.is-bad")?.textContent, document.getElementById("talk-text").value, document.querySelectorAll("#talk-log .is-mine").length,
      window.calls.filter((one) => one.startsWith("POST")).length]), [CLOSED, WORDS, 0, 0]);
    await pause(2000);
    const got = await run(sight, ["#talk-out", "#talk-text"]);
    return got.outside.length ? { ...got, before, tale: await run(() => window.tale.slice(0, 16)) } : got;
  };
  const verdict = (all) => {
    const bad = all.filter((one) => one.outside.length);
    assert.equal(bad.length, 0, `${bad.length} of ${all.length} times it was out of sight: ${JSON.stringify(bad.slice(0, 4))}`);
    return `${all.length} of ${all.length} in sight, ${JSON.stringify(all[0])}. Room and end, each time: ${all.map((one) => `${one.room}/${one.at[0][1]}`).join(" ")}`;
  };
  const asking = (all) => {
    const most = all.reduce((one, other) => (other.wishes > one.wishes ? other : one));
    return `Asked to scroll, each time: ${all.map((one) => one.wishes).join(" ")}. Where it asked most: ${most.tale.join(" / ")}`;
  };
  // With a keyboard up, someone looks at each of them.
  const shot = (all, name) => (all.at(-1).keyboard > 150 ? picture(`${name}-${all.length}`) : all.length === 1 && picture(name));
  await trial("a message to a closed inbox, twelve times with the field at the bottom edge", async () => {
    await stand();
    await visit(new URL(card()).hash, HERE);
    await until("the card is read", 40, isThere, "#start-review");
    await press("#start-write");
    await until("the field is there", 40, isThere, "#talk-write");
    await run(follow);
    await run(write, WORDS);
    const all = [];
    for (let i = 0; i < 12; i++) {
      await run(toTheEdge);
      await still();
      await run(toTheEdge); // A keyboard that came with the focus has taken its place.
      await still();
      all.push(await refused());
      await shot(all, "closed");
    }
    return verdict(all);
  });
  await trial("a message to a closed inbox, six times where the phone itself puts the field", async () => {
    const all = [];
    for (let i = 0; i < 6; i++) {
      await run(() => document.activeElement.blur());
      await still();
      await focus();
      all.push(await refused());
      await shot(all, "closed-focus");
    }
    return verdict(all);
  });
  await trial("a message to a closed inbox, with the phone on its side", async () => {
    await turn(true);
    // Safari lays the page out anew, and a wish to scroll in the middle of that is lost. Then the field stays behind the
    // keyboard, as it can for someone who turns the phone, and nobody has pressed anything yet.
    let ready;
    for (let i = 0; i < 4 && !ready; i++) {
      await still();
      await run(toTheEdge);
      await still();
      ready = !(await run(sight, ["#talk-text"])).outside.length;
    }
    assert.ok(ready, `the field could not be brought above the keyboard before the press: ${JSON.stringify(await run(sight, ["#talk-text"]))}`);
    const got = await refused();
    await picture("closed-side");
    // Above a keyboard there is only room for the words there.
    assert.deepEqual(got.outside.filter((one) => got.room > 160 || one.startsWith("#talk-out")), [], JSON.stringify(got));
    return JSON.stringify(got);
  }, canTurn());

  // The newest line and the field are in sight each time, whether or not there is a keyboard.
  await trial("lines come while someone writes, eight times", async () => {
    await stand();
    await visit("", HERE);
    await press("#start-show");
    await run(workflow, await until("the contact card is there", 40, () => document.getElementById("start-url").textContent));
    await run(() => window.tell("Are you at the shop today?"));
    await until("the field is there", 40, isThere, "#talk-write");
    await focus();
    const all = [];
    for (let i = 1; i <= 8; i++) {
      await run((n) => window.tell(`The van leaves in ${n * 5} minutes, and there is room for ${n} more boxes in the back.`), i);
      await until("the line is there", 20, (count) => document.querySelectorAll("#talk-log > .is-theirs").length > count, i);
      await pause(1500);
      all.push(await run(sight, ["#talk-write", "#talk-log > :last-child"]));
      await shot(all, "line");
    }
    return verdict(all);
  });

  // Someone has scrolled away from the field to read, and it is still in focus, as it is for as long as the keyboard is up. A
  // new line leaves them there, with a notice where they can see it. Open leads to the line and the field.
  await trial("a line comes while someone reads further up, and they stay there", async () => {
    await focus();
    await run(afar);
    await still();
    const before = await run(where);
    await run(() => window.tell("The van is here."));
    await until("the notice is there", 20, isThere, NOTICE);
    await pause(1500);
    const got = await run(sight, [NOTICE]);
    await picture("reader");
    const after = await run(where);
    assert.ok(before.away && Math.abs(after.at - before.at) < 3, `the reader stays: ${JSON.stringify([before, after])}`);
    assert.deepEqual(got.outside, [], `the notice is in sight: ${JSON.stringify(got)}`);
    await press(NOTICE + " .try-notice-go");
    await still();
    const back = await run(sight, ["#talk-write", "#talk-log > :last-child"]);
    await picture("reader-open");
    assert.deepEqual([back.outside, await run(isThere, NOTICE)], [[], false], `back at the line and the field: ${JSON.stringify(back)}`);
    return `${JSON.stringify(before)}, the notice at ${got.at[0]} of ${got.room}, then ${JSON.stringify(back.at)}`;
  });
  // The keyboard's own key sends the form as this does, wherever on the page someone reads. Safari 27.2 dropped the page's
  // one wish to scroll here in one of two rounds. So it is done eight times, and it is told how often the page has asked.
  await trial("a line is sent from further up the page, eight times, and is in sight with the field", async () => {
    await focus();
    await run(follow);
    const all = [];
    for (let i = 1; i <= 8; i++) {
      await run(write, `${WORDS} ${i}`);
      await run(afar);
      await still();
      const before = await run(where);
      assert.ok(before.away, `the field was out of sight: ${JSON.stringify(before)}`);
      const count = await run(mine);
      await run(() => { window.wishes = window.tale.length = 0; });
      await run(() => document.getElementById("talk-write").requestSubmit());
      await until("the line is sent", 20, (n) => document.querySelectorAll("#talk-log .is-mine").length > n, count);
      await pause(2000);
      all.push({ ...await run(sight, ["#talk-write", "#talk-log > :last-child"]), before: before.at, tale: await run(() => window.tale.slice(0, 12)) });
      await shot(all, "sent");
    }
    return `${verdict(all)}. ${asking(all)}`;
  });
  // Whoever writes sees the field, also when the phone has been turned. Safari lays the page out anew, drops wishes to scroll
  // until it is done, and left the field up to 290 px behind the keyboard of an iPhone Air. The page has a few seconds to
  // bring it back, and nothing here helps it.
  await trial("the phone is turned while someone writes, three times each way, and the field is in sight", async () => {
    await focus();
    await run(toTheEdge);
    await still();
    if (!await run(() => Boolean(window.tale))) await run(follow);
    const all = [];
    for (let i = 1; i <= 6; i++) {
      const side = i % 2 === 1;
      await run(() => { window.wishes = window.tale.length = 0; });
      await turn(side);
      await pause(5000);
      all.push({ ...await run(sight, side ? ["#talk-write"] : ["#talk-write", "#talk-log > :last-child"]), side, tale: await run(() => window.tale.slice(0, 24)) });
      await picture(`turned-${i}`);
    }
    return `${verdict(all)}. ${asking(all)}`;
  }, canTurn());
  await stand();
}
