import { seen } from "./try-aamio-talk.js?v=20261229a";
import { mark, spoken, t, together } from "./try-aamio-words.js?v=20261228d";

// Emoji in a draft are ordinary text. A reaction is a separate sealed message to the other person
// on that particular line, even when the field now writes to someone else.
const EMOJI = [
  "😀", "😂", "😊", "😍", "😎", "🤔", "😢", "😮", "👍", "👎", "👋", "🙏",
  "👏", "💪", "🤝", "👌", "❤️", "💚", "🔥", "🎉", "🚀", "⭐", "✅", "❌",
];
const REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
// Ordinary lines use a chat id. Both ends of a file offer already know the transfer id.
const LINE_ID = /^(?:[a-z0-9]{26}|file:[a-f0-9]{32})$/;

// Keep one picker outside the scrolling log. The keyboard may change the visible part of the screen.
function makePicker() {
  const panel = document.createElement("div");
  panel.id = "talk-emojis";
  panel.setAttribute("role", "group");
  panel.hidden = true;
  document.body.append(panel);
  let anchor = null;

  function close() {
    if (!anchor) return;
    anchor.setAttribute("aria-expanded", "false");
    anchor = null;
    panel.hidden = true;
    panel.replaceChildren();
  }
  function position() {
    if (!anchor) return;
    if (!anchor.getClientRects().length) return close();
    const box = anchor.getBoundingClientRect();
    const view = seen();
    const left = view.left + 8;
    const top = view.top + 8;
    const width = view.width - 16;
    const height = view.height - 16;
    // On a long message the visitor can hold the text even when the button itself has scrolled away.
    const line = anchor.closest(".can-react");
    const target = line?.getBoundingClientRect() || box;
    const log = line?.parentElement.getBoundingClientRect();
    const first = Math.max(top, log?.top ?? top);
    if (target.bottom < first || target.top > Math.min(top + height, log?.bottom ?? Infinity)) return close();
    panel.style.maxWidth = width + "px";
    panel.style.maxHeight = height + "px";
    // What stays put on the screen can be counted from another top than what is measured, so the picker shows its own start.
    panel.style.left = panel.style.top = "0px";
    const start = panel.getBoundingClientRect();
    const x = box.right - panel.offsetWidth;
    const above = Math.max(first, box.top) - panel.offsetHeight - 6;
    const y = above >= top ? above : Math.max(first, box.bottom) + 6;
    panel.style.left = Math.max(left, Math.min(x, left + width - panel.offsetWidth)) - start.left + "px";
    panel.style.top = Math.max(top, Math.min(y, top + height - panel.offsetHeight)) - start.top + "px";
  }
  function outside(event) {
    if (anchor && !anchor.contains(event.target) && !panel.contains(event.target)) close();
  }
  document.addEventListener("pointerdown", outside);
  document.addEventListener("focusin", outside);
  window.addEventListener("resize", position);
  window.addEventListener("scroll", position, true);
  window.visualViewport?.addEventListener("resize", position);
  window.visualViewport?.addEventListener("scroll", position);
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      const trigger = anchor;
      close();
      trigger.focus({ preventScroll: true });
    } else {
      const offset = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -6, ArrowDown: 6 }[event.key];
      if (!offset) return;
      const buttons = [...panel.children];
      buttons[(buttons.indexOf(event.target) + buttons.length + offset) % buttons.length].focus();
    }
    event.preventDefault();
  });

  function pick(trigger, choices, choose, selected) {
    const same = anchor === trigger;
    close();
    if (same) return;
    anchor = trigger;
    trigger.setAttribute("aria-expanded", "true");
    panel.lang = spoken();
    panel.setAttribute("aria-label", t(selected === undefined ? mark("Insert emoji") : mark("React to this message")));
    for (const emoji of choices) {
      const option = document.createElement("button");
      option.type = "button";
      option.textContent = emoji;
      if (selected !== undefined) option.setAttribute("aria-pressed", String(selected === emoji));
      if (selected === emoji) option.title = t("Remove reaction");
      option.addEventListener("click", () => {
        // A pending click from a dismissed picker must not alter a different draft.
        if (anchor !== trigger || option.parentElement !== panel) return;
        close();
        if (!trigger.getClientRects().length) return;
        trigger.focus({ preventScroll: true });
        choose(emoji);
      });
      panel.append(option);
    }
    panel.hidden = false;
    position();
    panel.firstElementChild?.focus({ preventScroll: true });
  }
  return { pick, close };
}

function longPress(line, open, currentView) {
  let timer;
  let start;
  let held = false;
  function cancel() {
    clearTimeout(timer);
    start = null;
  }
  line.addEventListener("pointerdown", (event) => {
    cancel();
    held = false;
    if (event.pointerType === "mouse" || !event.isPrimary || event.target.closest("button, a")) return;
    start = event;
    const view = currentView();
    timer = setTimeout(() => {
      cancel();
      if (view !== currentView() || !line.isConnected) return;
      held = true;
      open();
    }, 450);
  });
  line.addEventListener("pointermove", (event) => {
    if (start && Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) > 10) cancel();
  });
  for (const type of ["pointerup", "pointercancel", "pointerleave"]) line.addEventListener(type, cancel);
  // Lifting the finger after a long press must not click the log and dismiss the picker.
  line.addEventListener("touchend", (event) => {
    if (held && event.cancelable) event.preventDefault();
    held = false;
  }, { passive: false });
  line.addEventListener("contextmenu", (event) => {
    if (start || held) event.preventDefault();
  });
}

export function mountEmoji({ talk, button, send, describe }) {
  const { pick, close: dismiss } = makePicker();
  let view = 0;
  // A link can change recipients or views with no click or focus event outside the picker.
  function close() {
    view++;
    dismiss();
  }
  const { field } = talk;
  button.setAttribute("aria-controls", "talk-emojis");
  button.setAttribute("aria-expanded", "false");
  button.addEventListener("click", () => pick(button, EMOJI, (emoji) => {
    field.focus({ preventScroll: true });
    const added = emoji.length - (field.selectionEnd - field.selectionStart);
    if (field.maxLength >= 0 && field.value.length + added > field.maxLength) {
      talk.say(t("There is no room for that emoji. Shorten the message first."), "is-bad");
      return;
    }
    field.setRangeText(emoji, field.selectionStart, field.selectionEnd, "end");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }));

  // Lookup is bounded by the log. Clearing it or dropping an old line forgets that line's reactions.
  const states = new WeakMap();
  function valid(party, id) {
    return party?.sealed === true && party.key && typeof id === "string" && LINE_ID.test(id);
  }
  function find(party, id) {
    for (const line of talk.lines()) {
      const state = states.get(line);
      if (state?.id === id && state.key === party.key) return state;
    }
  }
  function display(badge, emoji, who) {
    badge.textContent = emoji;
    badge.hidden = !emoji;
    badge.title = who;
    badge.setAttribute("role", "img");
    badge.setAttribute("aria-label", together(who, emoji));
    if (badge.isConnected && !badge.parentElement.closest("[hidden]")) talk.settle();
  }
  function bind(line, party, id, marks = {}) {
    if (!valid(party, id) || find(party, id)) return;
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "try-react";
    trigger.title = t("React to this message");
    trigger.setAttribute("aria-label", trigger.title);
    trigger.setAttribute("aria-controls", "talk-emojis");
    trigger.setAttribute("aria-expanded", "false");
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(icon.namespaceURI, "path");
    path.setAttribute("d", "M20 11a9 9 0 1 1-7-7.78M8 11h.1m5.9 0h.1M8 15q3 3 6 0M19 2v6m-3-3h6");
    icon.append(path);
    trigger.append(icon);
    const row = document.createElement("div");
    row.className = "try-reactions";
    const mine = document.createElement("span");
    const other = document.createElement("span");
    mine.className = "is-you";
    other.className = "is-other";
    mine.hidden = other.hidden = true;
    row.append(mine, other);
    line.append(trigger, row);
    line.classList.add("can-react");
    states.set(line, { id, key: party.key, mine, other });
    if (marks.mine) display(mine, marks.mine, t("Your reaction"));
    if (marks.other) display(other, marks.other, t("Their reaction"));
    function open() {
      if (trigger.hasAttribute("aria-disabled")) return;
      pick(trigger, REACTIONS, async (choice) => {
        if (!line.isConnected || trigger.hasAttribute("aria-disabled")) return;
        const emoji = choice === mine.textContent ? "" : choice;
        const started = view;
        trigger.setAttribute("aria-disabled", "true");
        try {
          await send(party, { reaction: { id, emoji } });
          display(mine, emoji, t("Your reaction"));
        } catch (error) {
          if (view === started && line.isConnected) talk.say(together(t("Could not send your reaction."), describe(error)), "is-bad");
        } finally {
          trigger.removeAttribute("aria-disabled");
        }
      }, mine.textContent);
    }
    trigger.addEventListener("click", open);
    longPress(line, open, () => view);
    if (!line.hidden) talk.settle();
  }
  function receive(party, reaction) {
    if (!valid(party, reaction?.id) || Object.keys(reaction).length !== 2 || (reaction.emoji !== "" && !REACTIONS.includes(reaction.emoji))) return false;
    const state = find(party, reaction.id);
    if (!state || state.other.textContent === reaction.emoji) return false;
    display(state.other, reaction.emoji, t("Their reaction"));
    return true;
  }
  // What a line needs to take reactions again, and the two it has.
  function marks(line) {
    const state = states.get(line);
    return state && { id: state.id, mine: state.mine.textContent, other: state.other.textContent };
  }
  return { bind, receive, close, marks };
}
