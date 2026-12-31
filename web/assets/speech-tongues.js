// The choice of language for the microphone and for the loudspeaker. It comes over the row of buttons when one of them is
// turned on, and one press on a language does it.
//
// Where nothing has to be asked, the button does its work at once, in the language from the last time. The choice is then one
// line of the languages this visitor is likely to want, and goes away by itself. The first time it is the whole list, with
// what each language costs beside its name: a download, or a voice that is not on this device. The one line has no room for
// that, so a language that costs something is taken from the whole list there too.

import { choose, languages } from "./speech/core.js?v=20261231e";
import { seen } from "./try-aamio-talk.js?v=20261231e";

const make = (tag, className = "", props = {}) => Object.assign(document.createElement(tag), { className, ...props });
export const nameOf = (id) => languages.find((one) => one.id === id)?.name ?? id;
// Two letters on a button say which language it is on. Bokmål is what most people look for as NO.
export const badgeOf = (id) => (id === "nb" ? "NO" : (id ?? "").split("-")[0].toUpperCase());

const used = []; // what has been chosen in this tab, the newest first
let open = null; // one choice at a time

export function makeTongues({ form, button, t }) {
  const panel = make("div", "tongues", { hidden: true });
  const lead = make("p", "tongues-lead");
  const list = make("div", "tongues-list");
  const more = make("button", "tongues-row tongues-more", { type: "button", textContent: t("More") });
  const work = make("div", "tongues-work");
  const bar = make("progress", "", { max: 1 });
  const count = make("span");
  const cancel = make("button", "speech-link", { type: "button", textContent: t("Cancel") });
  const foot = make("div", "tongues-foot");
  work.append(bar, count, cancel);
  panel.append(lead, list, more, foot, work);
  panel.setAttribute("role", "group");
  button.after(panel);
  button.setAttribute("aria-expanded", "false");
  let timer = 0;
  let asked = {};

  function close() {
    if (panel.hidden) return;
    clearTimeout(timer);
    const { gone } = asked;
    asked = {};
    const inside = panel.contains(document.activeElement);
    panel.hidden = true;
    button.setAttribute("aria-expanded", "false");
    if (open === self) open = null;
    if (inside) button.focus({ preventScroll: true });
    gone?.();
  }
  // The whole list stands over the buttons, where the hand is not. Where there is no room for it there, it stands under them.
  function place() {
    const top = Math.max(seen().top, document.querySelector(".site-header")?.getBoundingClientRect().bottom ?? 0);
    const over = form.getBoundingClientRect().top - top - 14;
    const under = panel.dataset.shape === "whole" && over < 220;
    panel.classList.toggle("is-under", under);
    panel.style.setProperty("--room", Math.round(under ? Math.min(seen().bottom - top - 8, 300) : Math.min(over, 460)) + "px");
    if (under) panel.scrollIntoView({ block: "nearest", behavior: "instant" });
  }

  function show(ask, brief = ask.brief) {
    open?.close();
    open = self;
    const { words, likely = [], current = null, front = null, side = () => "", below = [], pick, gone = null } = asked = { ...ask };
    asked.gone = gone;
    lead.textContent = words;
    panel.setAttribute("aria-label", words);
    const first = [...new Set([...[current, front].filter(Boolean), ...used, ...likely.filter(Boolean).map((one) => choose([one]).id)])].slice(0, brief ? 3 : 4);
    const rows = brief ? first : [...first, ...languages.map(({ id }) => id).filter((id) => !first.includes(id))];
    list.replaceChildren(...rows.map((id, at) => {
      const row = make("button", "tongues-row" + (at === first.length - 1 ? " is-last" : ""), { type: "button" });
      row.dataset.tongue = id;
      row.setAttribute("aria-pressed", String(id === current));
      row.append(make("span", "", { textContent: nameOf(id), lang: id, translate: false }), make("small", "", { textContent: side(id) }));
      row.addEventListener("click", () => {
        if (brief && asked.costs?.(id)) return whole(id);
        asked.gone = null;
        if (used.includes(id)) used.splice(used.indexOf(id), 1);
        used.unshift(id);
        pick(id);
      });
      return row;
    }));
    foot.replaceChildren(...below);
    panel.dataset.shape = brief ? "brief" : "whole";
    panel.hidden = false;
    button.setAttribute("aria-expanded", "true");
    list.scrollTop = 0;
    place();
    clearTimeout(timer);
    if (brief) timer = setTimeout(close, 6000);
  }
  function whole(front = null) {
    const ask = { ...asked, front };
    asked = {};
    show(ask, false);
    [...list.children].find((row) => !front || row.dataset.tongue === front).focus({ preventScroll: true });
  }
  more.addEventListener("click", () => whole());
  // The list makes room for how far a download has come.
  function busy(share, words, stop) {
    clearTimeout(timer);
    panel.dataset.shape = "work";
    bar.value = share;
    count.textContent = words;
    cancel.onclick = stop;
  }

  // A phone's keyboard that goes away leaves more room.
  window.visualViewport?.addEventListener("resize", () => { if (!panel.hidden) place(); });
  for (const type of ["pointerdown", "focusin"]) panel.addEventListener(type, () => clearTimeout(timer));
  document.addEventListener("pointerdown", ({ target }) => {
    if (panel.dataset.shape !== "work" && !panel.contains(target) && !button.contains(target)) close();
  }, true);
  // Escape closes the choice first, wherever the caret is. What goes on meanwhile takes one more.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || panel.hidden) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (panel.dataset.shape === "work") cancel.click();
    else close();
  }, true);
  button.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" || panel.hidden) return;
    event.preventDefault();
    list.firstElementChild.focus({ preventScroll: true });
  });
  panel.addEventListener("keydown", (event) => {
    const rows = [...panel.querySelectorAll(".tongues-row")].filter((row) => row.getClientRects().length);
    const at = rows.indexOf(document.activeElement);
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (step) rows[Math.max(0, Math.min(rows.length - 1, at + step))].focus();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });

  const self = { element: panel, show, busy, close, shown: () => !panel.hidden,
    // What is known a moment after the list was opened.
    sides(side, costs) {
      Object.assign(asked, { side, costs });
      for (const row of list.children) row.lastChild.textContent = side(row.dataset.tongue);
    },
    below(...parts) {
      asked.below = parts;
      foot.replaceChildren(...parts);
    } };
  return self;
}
