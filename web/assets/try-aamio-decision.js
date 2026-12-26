// Each side signs the text a reader of the exported receipt will see.
// A sealed envelope alone authenticates the ciphertext. A receipt is deliberately readable.
// Fixed-order JSON arrays, UTF-8, signed with the tab's existing Aamio keys.
export const FORMAT = "aisense-decision-v1";
// A receiver may lag or lead the sender. Never move the sender's acceptance deadline.
const CLOCK_SKEW = 2;
const exact = (value, fields) => value !== null && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === fields.length && fields.every((name) => Object.hasOwn(value, name));
const key = (s) => typeof s === "string" && /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(s);
const signature = (s) => typeof s === "string" && /^[A-Za-z0-9_-]{85}[AQgw]$/.test(s);
const instant = (n) => Number.isSafeInteger(n) && n > 0 && n < 253402300800;
const fields = (q) => [q.id, q.from, q.to, q.words, q.issued, q.until];
const questionText = (q) => JSON.stringify([FORMAT, "question", ...fields(q)]);
const answerText = (q, a) => JSON.stringify([FORMAT, "answer", ...fields(q), q.signature, a.id, a.choice, a.at]);

export function validWords(words) {
  // Single unambiguous prompt. Normal Unicode (including emoji) is welcome.
  return typeof words === "string" && words.length <= 500 && words === words.trim() &&
    /[\p{L}\p{N}\p{S}]/u.test(words) &&
    !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(words);
}

function validQuestion(q) {
  return exact(q, ["id", "from", "to", "words", "issued", "until", "signature"]) &&
    typeof q.id === "string" && /^[a-z0-9]{26}$/.test(q.id) && key(q.from) && key(q.to) && q.from !== q.to &&
    validWords(q.words) && instant(q.issued) && instant(q.until) &&
    q.until - q.issued >= 10 && q.until - q.issued <= 300 && signature(q.signature);
}

export function ask(keys, id, to, words, issued, seconds) {
  const q = { id, from: keys.public, to, words, issued, until: issued + seconds };
  q.signature = keys.sign(questionText(q));
  if (!validQuestion(q)) throw new Error("Check the question, contact and time limit.");
  return q;
}

export function answer(keys, q, choice, at) {
  if (keys.public !== q.to || !["YES", "NO"].includes(choice) || !instant(at) || at < q.issued || at >= q.until) {
    throw new Error("This question is no longer available.");
  }
  const a = { id: q.id, choice, at };
  return { ...a, signature: keys.sign(answerText(q, a)) };
}

// Device times describe the exchange. Only a live tab can decide whether a reply arrived in time.
export function verifyReceipt(receipt, verify) {
  if (!exact(receipt, ["format", "question", "answer"]) || receipt.format !== FORMAT) return false;
  const { question: q, answer: a } = receipt;
  return validQuestion(q) && exact(a, ["id", "choice", "at", "signature"]) &&
    a.id === q.id && (a.choice === "YES" || a.choice === "NO") && instant(a.at) &&
    a.at >= q.issued && a.at < q.until && signature(a.signature) &&
    verify(q.from, questionText(q), q.signature) === true && verify(q.to, answerText(q, a), a.signature) === true;
}

function sealed(message, party) {
  return Boolean(party?.sealed && party.key && message.checked === true && message.verified === true &&
    message.encrypted === true && !message.error && !message.conflicting && message.from === party.key);
}

export function readQuestion(message, party, own, now, verify) {
  const d = message.json?.decision;
  if (!sealed(message, party) || !exact(d, ["format", "question"]) || d.format !== FORMAT) return null;
  const q = d.question;
  if (!validQuestion(q) || q.to !== own || q.from !== party.key || q.issued > now + CLOCK_SKEW || now >= q.until ||
      !verify(q.from, questionText(q), q.signature)) return null;
  return q;
}

export function readAnswer(message, party, q, now, verify) {
  const d = message.json?.decision;
  if (!sealed(message, party) || !exact(d, ["format", "answer"]) || d.format !== FORMAT ||
      q.to !== party.key || now < q.issued || now >= q.until || !instant(d.answer?.at) || d.answer.at > now + CLOCK_SKEW) return null;
  const receipt = { format: FORMAT, question: q, answer: d.answer };
  return verifyReceipt(receipt, verify) ? receipt : null;
}
