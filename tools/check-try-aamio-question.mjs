// Run node tools/check-try-aamio-question.mjs offline. Which messages count as a yes or no question from a workflow.
// The buttons themselves, and the workflow that gets the answer, are in check-try-aamio-conversation.cjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { questionOf } from "../web/assets/try-aamio-question.js";

const now = 1797800000;
const w = "2dg2dakrq2m4xw5tbz3y";
const party = { key: "A".repeat(43), w, sealed: true };
const words = "We are four tripods short.\n\nShould we check the second warehouse?";
const last = "Reply 2DG2DA YES or 2DG2DA NO within 120 seconds.";
const read = (text, more = {}, who = party) => questionOf({ json: { text, reply_to: w, reply_to_expires_at: now + 120, ...more } }, who, now);

test("a question gives its words without the last paragraph, its code and its end", () => {
  assert.deepEqual(read(`${words}\n\n${last}`), { words, code: "2DG2DA", until: now + 120 });
  // A client may end the text with a line break. The words in front stay as they were written.
  assert.equal(read(`${words}\n\n${last}\n`).words, words);
  assert.equal(read(`${"x".repeat(5600)}\n\n${last}`).words.length, 5600);
});

test("only a sealed message with a checked signature gets buttons", () => {
  for (const who of [null, { ...party, sealed: false }, { ...party, key: null, sealed: false }]) assert.equal(read(`${words}\n\n${last}`, {}, who), null);
});

test("the end has to be a time that has not come", () => {
  for (const until of [now, now - 1, undefined, null, String(now + 120), now + 0.5, Infinity]) {
    assert.equal(read(`${words}\n\n${last}`, { reply_to_expires_at: until }), null, String(until));
  }
});

test("anything else is an ordinary message, with all of its words", () => {
  for (const text of [
    undefined, "", words, last, `\n\n${last}`, `  \n\n${last}`,
    `${words}\n${last}`, `${words} ${last}`, `${words}\n\n${last}\n\nThank you.`,
    // The code of another address, and one that is not in capitals.
    `${words}\n\nReply ABC234 YES or ABC234 NO within 120 seconds.`, `${words}\n\nReply 2DG2DA YES or ABC234 NO within 120 seconds.`,
    `${words}\n\n${last.toLowerCase()}`,
    // The question that asks for words takes no yes or no.
    `${words}\n\nStart your reply with 2DG2DA followed by a space and your answer within 120 seconds.`,
    `${words}\n\nReply 2DG2DA YES or 2DG2DA NO within a minute.`,
    `${"x".repeat(6001)}\n\n${last}`,
  ]) assert.equal(read(text), null, String(text).slice(-80));
  assert.equal(questionOf({}, party, now), null);
  assert.equal(questionOf({ json: null }, party, now), null);
});
