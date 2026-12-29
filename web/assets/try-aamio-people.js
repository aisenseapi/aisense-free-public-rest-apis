// A label travels with a key. Only the full key or address ever selects a draft or a destination.
import { sha256hex } from "aamio";
import { draftId } from "./try-aamio-talk.js?v=20261229a";
import { again, mark, parts, spoken, t, together } from "./try-aamio-words.js?v=20261228d";

const names = ["Hugin", "Munin", "Mimir", "Heimdall", "Bifrost", "Vala", "Norn", "Tyr", "Brage", "Balder", "Idun", "Skadi", "Saga", "Freya"];

export function identity(key) {
  const hash = sha256hex(key);
  const n = parseInt(hash.slice(0, 8), 16);
  const index = n % names.length;
  const code = Math.floor(n / names.length);
  const letter = String.fromCharCode(65 + code % 26);
  const digits = String(Math.floor(code / 26) % 100).padStart(2, "0");
  // The colour comes from other bits than the name, so two people with the same name usually differ in colour too.
  return { name: names[index] + " " + letter + digits, color: parseInt(hash.slice(8, 10), 16) % 7 };
}

export function makePeople({ talk, own, select }) {
  const records = new Map();
  const labels = new Map([[own, identity(own)]]);
  const row = document.createElement("div");
  row.id = "talk-recipients";
  row.className = "try-recipients";
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", t("Choose a contact"));
  const hint = document.createElement("p");
  hint.id = "talk-private";
  hint.className = "try-hint";
  hint.setAttribute("role", "status");
  const keys = document.createElement("details");
  keys.id = "talk-keys";
  const summary = document.createElement("summary");
  summary.textContent = t("Check keys and delivery");
  const compare = document.createElement("div");
  const receipt = document.createElement("p");
  receipt.id = "talk-receipt";
  keys.append(summary, compare, receipt);
  talk.element.querySelector(".try-talk-box").before(row);
  talk.form.before(hint);
  talk.element.append(keys);
  const title = talk.element.querySelector("#talk-name");
  const whom = talk.element.querySelector("#talk-with");
  const send = talk.form.querySelector('[type="submit"]');
  let custom = false;
  let collision = false;
  let view = "";

  function remember(party) {
    if (!party?.w) return;
    const id = draftId(party);
    const previous = records.get(id);
    // A signed but open line never downgrades the sealed reply address of a known correspondent.
    if (previous?.party.sealed && !party.sealed) party = { ...party, sealed: true };
    if (party.key && !labels.has(party.key)) labels.set(party.key, identity(party.key));
    if (previous) previous.party = party;
    else records.set(id, { party, count: 0 });
  }

  // Even with matching names and numbers the two buttons must look different. Use as much of each key as needed.
  function label(party) {
    if (!party?.key) return party?.w || t("the card's owner");
    const key = party.key;
    const { name } = labels.get(key) || identity(key);
    let length = custom ? 8 : 0;
    if (!custom && !collision) return name;
    for (const [other, entry] of labels) {
      if (other === key || name !== entry.name) continue;
      length = Math.max(length, 8);
      while (length < key.length && other.slice(0, length) === key.slice(0, length)) length++;
    }
    return length ? name + " · " + key.slice(0, length) + (length < key.length ? "..." : "") : name;
  }

  function tag(party) {
    const span = document.createElement("span");
    span.textContent = label(party);
    if (party.key) {
      span.className = "try-person";
      span.dataset.color = (labels.get(party.key) || identity(party.key)).color;
    }
    return span;
  }

  function checkKeys(peer) {
    compare.replaceChildren(t("Names can repeat. Compare the full keys on both screens before sharing anything private."));
    for (const [who, key] of [[t("You"), own], [t("Recipient"), peer?.key]]) {
      if (!key) continue;
      const code = document.createElement("code");
      code.dir = "ltr";
      code.textContent = key;
      compare.append(document.createElement("br"), who + " · ", code);
    }
  }

  function received(party, peer, previous) {
    if (!party) return;
    const id = draftId(party);
    // A reply can identify a recipient known only by address. Do not leave a second, open route beside the key.
    if (previous?.w && !previous.key && peer?.key && id === draftId(peer)) records.delete(draftId(previous));
    const fresh = !records.has(id);
    remember(party);
    if (id !== draftId(peer)) {
      records.get(id).count++;
      if (fresh && peer?.w) return party;
    }
  }

  function show(peer, isCustom, newcomer) {
    custom = isCustom;
    remember(peer);
    const selected = draftId(peer);
    // Keep the directory bounded by the conversation, even in an inbox whose address was made public.
    const lines = talk.lines();
    if (records.size > 200) {
      const keep = new Set([selected, ...lines.map(line => draftId(line.party))]);
      for (const [id, { party }] of records) if (!keep.has(id)) {
        records.delete(id);
        if (party.key && party.key !== own) labels.delete(party.key);
      }
    }
    collision = new Set([...labels.values()].map(entry => entry.name)).size !== labels.size;
    title.replaceChildren(...parts(mark("You are {name}"), { name: tag({ key: own }) }));
    if (peer?.w) whom.replaceChildren(...parts(mark("with {name}"), { name: tag(peer) }));
    if (compare.dataset.recipient !== (peer?.key || "") || compare.lang !== spoken()) {
      compare.dataset.recipient = peer?.key || "";
      compare.lang = spoken();
      checkKeys(peer);
    }
    const multi = records.size > 1;
    const choose = multi || (!records.has(selected) && records.size > 0);
    row.hidden = !choose;
    const focused = row.contains(document.activeElement) ? document.activeElement : null;
    const top = row.scrollTop;
    let refocus, unseen = 0;
    row.replaceChildren();
    for (const [id, record] of records) {
      const active = id === selected;
      if (active) record.count = 0;
      if (!choose) continue;
      unseen += record.count;
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("aria-controls", "talk-log");
      button.setAttribute("aria-pressed", String(active));
      if (record.button === focused) refocus = button;
      record.button = button;
      button.append(tag(record.party));
      if (record.count) button.append(" ", t("({n} new)", { n: record.count }));
      button.addEventListener("click", () => select(record.party));
      row.append(button);
    }
    row.scrollTop = top;
    refocus?.focus({ preventScroll: true });
    const info = [];
    if (collision) info.push(t("Two people share a name and number. Check their keys."));
    if (newcomer) info.push(t("{newcomer} wrote too. You still write to {name}.", { newcomer: label(newcomer), name: label(peer) }));
    else if (multi && peer?.w) {
      if (custom) info.push(t("Showing everyone."));
      info.push(t(peer.sealed ? mark("Private to {name}.") : mark("Sending to {name}."), { name: label(peer) }));
      if (unseen) info.push(t("{n} new from others.", { n: unseen }));
    }
    if (!custom && peer && !(peer.sealed && peer.key && peer.w)) info.push(t("This contact needs Custom to reply."));
    if (peer?.w) send.setAttribute("aria-label", t("Send to {name}", { name: label(peer) }));
    else send.removeAttribute("aria-label");

    // Keep every transfer, reaction and reply button mounted. Auto only reveals this key's conversation.
    // Custom is the inbox view, with the same active recipient and the other lines in arrival order.
    const nextView = custom ? "all" : selected;
    let visible = 0, unassigned = 0, lastReceipt = "";
    const met = new Set([selected]);
    for (const line of lines.reverse()) {
      const id = draftId(line.party);
      line.hidden = !custom && !line.sessionNote && (!id || id !== selected);
      if (!line.hidden) visible++;
      else if (!id && !line.classList.contains("is-note")) unassigned++;
      if (!line.party) continue;
      if (id === selected && !lastReceipt && line.delivery) lastReceipt = line.delivery;
      const name = label(line.party);
      if (line.answer) {
        line.answer.hidden = met.has(id);
        met.add(id);
        if (line.by.textContent !== name) line.by.replaceChildren(tag(line.party));
      } else if (line.classList.contains("is-mine")) {
        const to = spoken() + (multi ? name : "");
        if (line.by.dataset.to === to) continue;
        line.by.dataset.to = to;
        line.by.replaceChildren(...(multi ? parts(mark("You to {name}"), { name: tag(line.party) }) : [t("You")]));
      }
    }
    if (unassigned) info.push(t("Messages without a reply address are in Custom."));
    const words = together(...info);
    if (hint.textContent !== words) hint.textContent = words;
    hint.hidden = !info.length;
    receipt.hidden = !lastReceipt;
    receipt.textContent = lastReceipt ? together(t("Last delivery to this inbox."), again(lastReceipt), t("This does not confirm that it was read.")) : "";
    talk.element.dataset.empty = String(visible === 0);
    if (nextView !== view) {
      view = nextView;
      talk.jump();
    } else talk.settle();
    talk.holdField();
  }

  return {
    received, show, label,
    latest: party => records.get(draftId(party))?.party || party,
    list: () => [...records.values()].map(({ party, count }) => ({ party, count })),
    put(party, count) {
      remember(party);
      records.get(draftId(party)).count = count;
    },
    clear() {
      records.clear();
      labels.clear();
      labels.set(own, identity(own));
      keys.open = false;
      view = "";
    },
  };
}
