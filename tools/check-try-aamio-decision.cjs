// Node 24. No network, third-party installation or saved keys.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
// The bundled browser build of TweetNaCl gets its test randomness from self.crypto.
globalThis.self = globalThis;
const { sdk, decision } = require('./verify-decision.cjs').loadModules();
const { newId, Keys, verify } = sdk;
const { FORMAT, ask, answer, validWords, verifyReceipt, readQuestion, readAnswer } = decision;
const [sender, responder, other] = [Keys.generate(), Keys.generate(), Keys.generate()];
const start = 1800000000;
const make = (seconds = 120, words = 'Reserve four tripods in Tromsø?') =>
  ask(sender, newId(), responder.public, words, start, seconds);
const q = make();
const yes = answer(responder, q, 'YES', start + 1);
const good = { format: FORMAT, question: q, answer: yes };
const sealed = (from, body) => ({ from, checked: true, verified: true, encrypted: true,
  json: { decision: { format: FORMAT, ...body } } });
const one = { sealed: true, key: sender.public };
const two = { sealed: true, key: responder.public };
const question = sealed(one.key, { question: q });
const reply = sealed(two.key, { answer: yes });
const readQ = (at, msg = question, party = one) => readQuestion(msg, party, two.key, at, verify);
const readA = (at, msg = reply, party = two) => readAnswer(msg, party, q, at, verify);
const valid = data => verifyReceipt(data, verify);

for (const seconds of [10, 120, 300]) {
  const question = make(seconds, '📷' + 'å'.repeat(498));
  assert.equal(question.until - question.issued, seconds);
  for (const choice of ['YES', 'NO']) {
    for (const time of [start, question.until - 1]) {
      assert.ok(valid({ format: FORMAT, question, answer: answer(responder, question, choice, time) }));
    }
  }
}
for (const time of [9, 301, 12.5, NaN, Infinity, '120']) assert.throws(() => make(time));
for (const words of ['', ' ', ' ? ', '\u200b', '\u202espoof', 'split\nme', '\ud800', 'x'.repeat(501), null]) {
  assert.equal(validWords(words), false);
}
assert.throws(() => ask(sender, newId(), sender.public, 'Self?', start, 10));
assert.throws(() => answer(other, q, 'YES', start));
assert.throws(() => answer(responder, q, 'yes', start));
assert.throws(() => answer(responder, q, 'YES', q.until));
assert.throws(() => answer(responder, q, 'YES', start - 1));
console.log('OK: YES and NO, both time limits, text and participants');

assert.equal(readQ(start - 2), q);
assert.equal(readQ(start - 3), null);
assert.equal(readQ(q.until), null);
assert.deepEqual(readA(start), good);
assert.equal(readA(start, sealed(two.key, { answer: answer(responder, q, 'YES', start + 3) })), null);
assert.deepEqual(readA(q.until - 1), good);
assert.equal(readA(q.until), null);
assert.equal(readA(start + 1, sealed(two.key, { answer: { ...yes, at: { toString: null } } })), null);
assert.equal(readQuestion(question, one, other.public, start, verify), null);
assert.equal(readAnswer(reply, two, make(), start + 1, verify), null);
for (const change of [{ checked: false }, { verified: false }, { encrypted: false }, { error: true },
  { conflicting: true }, { from: other.public }, { json: { text: 'YES' } }, { json: {} }]) {
  assert.equal(readQ(start, { ...question, ...change }), null);
  assert.equal(readA(start + 1, { ...reply, ...change }), null);
}
assert.equal(readQ(start, question, { ...one, sealed: false }), null);
assert.equal(readA(start + 1, reply, { ...two, sealed: false }), null);
console.log('OK: addressed sealed messages, wrong inbox key, clock skew and hard deadline');

const changed = { ...good, answer: { ...yes, choice: 'NO' } };
for (const bad of [null, [], {}, { ...good, format: 'old' }, { ...good, extra: true }, changed]) {
  assert.equal(valid(bad), false);
}
for (const edit of [{ id: newId() }, { words: 'Different?' }, { from: other.public }, { to: other.public },
  { signature: yes.signature }, { issued: start - 1 }, { until: q.until + 1 }, { reply_to: 'not part of a receipt' }]) {
  assert.equal(valid({ ...good, question: { ...q, ...edit } }), false);
}
for (const edit of [{ id: newId() }, { at: start + 2 }, { signature: q.signature }, { extra: true }]) {
  assert.equal(valid({ ...good, answer: { ...yes, ...edit } }), false);
}
// Even a correctly signed new question with the same id cannot inherit a previous answer.
const again = ask(sender, q.id, two.key, 'Reserve six instead?', start, 120);
assert.equal(valid({ ...good, question: again }), false);
console.log('OK: changed fields, substituted question, cross-question reply and extra fields');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'try-receipt-'));
const file = path.join(dir, 'example.json');
const check = (bytes, code, ...args) => {
  fs.writeFileSync(file, bytes);
  const run = spawnSync(process.execPath, [path.join(__dirname, 'verify-decision.cjs'), file, ...args], { encoding: 'utf8' });
  assert.equal(run.status, code, run.stderr);
  if (code !== 0) assert.equal(run.stdout, '');
  return run.stdout;
};
try {
  assert.match(check(JSON.stringify(good), 0, '--responder', two.key), /Answer YES/);
  assert.match(check(JSON.stringify({ ...good, answer: answer(responder, q, 'NO', start) }), 0), /Answer NO/);
  check(JSON.stringify(good), 1, '--responder', other.public);
  check(JSON.stringify(good), 2, '--responder', 'short');
  check(JSON.stringify(changed), 1);
  check('{', 1);
  check(Buffer.from([0xff]), 1);
  check(' '.repeat(65537), 2);
} finally {
  fs.unlinkSync(file);
  fs.rmdirSync(dir);
}
console.log('OK: offline verifier, responder pin, malformed input, size and exit codes');
