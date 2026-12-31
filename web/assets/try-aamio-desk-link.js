// Only the fixed Live desk card fits this shorthand. Keep the original signed bytes
// and proof so that the single QR and the two legacy codes identify the same desk.
import { makeCard, PROOF_PREFIX, CARD_SLACK_SECONDS } from "./try-aamio-earshot.js?v=20261225a";
import { verifyDeskCard } from "./try-aamio-desk.js?v=20261231e";

const FORMAT = /^#desk1=([a-z2-7]{20})\.([1-9][0-9]{9})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{86})$/;
const invalid = () => new Error("Invalid Live desk link.");
const rebuild = (address, expires, key) => makeCard({ name: "live-desk", address, expires, key }).card;

export function deskLink({ card, proof }) {
  // Formatting is independent of the recipient's clock. Only readDeskLink opens a link.
  const { address, expires_at, key } = verifyDeskCard(card, proof, null);
  const fragment = "#desk1=" + [address, expires_at, key, proof.slice(PROOF_PREFIX.length)].join(".");
  if (!FORMAT.test(fragment) || rebuild(address, expires_at, key) !== card) throw invalid();
  return "https://aisense.no/try-aamio" + fragment;
}

export function readDeskLink(fragment, at, ownKey) {
  const match = typeof fragment === "string" && FORMAT.exec(fragment);
  if (!match || !Number.isSafeInteger(at) || at < 0) throw invalid();
  const [, address, time, key, signature] = match;
  const expires = Number(time);
  // makeCard and verifyDeskCard enforce canonical key and proof encodings.
  const card = verifyDeskCard(rebuild(address, expires, key), PROOF_PREFIX + signature, at, ownKey);
  // A desk lasts ten minutes by its host's clock, and the visitor's clock may be behind it.
  if (expires > at + 600 + CARD_SLACK_SECONDS) throw Object.assign(invalid(), { code: "clock" });
  return card;
}
