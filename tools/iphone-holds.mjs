// A measurement, for a while: which ways to keep the field above the phone's keyboard last in Safari when the lines above it
// grow. Safari has taken such a movement back a quarter of a second later. Each line tells the page, how far what is seen
// is lifted, and the lower edge of the field, before it and then for a second.
export async function holds(up) {
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const form = document.getElementById("talk-write");
  const log = document.getElementById("talk-log");
  const need = () => form.getBoundingClientRect().bottom + 12 - visualViewport.height;
  const at = () => [scrollY, visualViewport.offsetTop, form.getBoundingClientRect().bottom].map((one) => Math.round(one * 10) / 10).join("/");
  const by = (top, behavior = "instant") => scrollBy({ top, behavior });
  const to = (top, behavior = "instant") => scrollTo({ top: scrollY + top, behavior });
  const spacer = document.createElement("div");
  form.before(spacer);
  if (up) { to(-up); await wait(900); }
  const start = scrollY;
  const grow = () => { spacer.style.height = Math.max(0, 21 - need()) + "px"; };
  const ways = {
    "by": () => by(21),
    "to": () => to(21),
    "grown, by": () => { grow(); by(need()); },
    "grown, to": () => { grow(); to(need()); },
    "grown, by twice": async () => { grow(); by(need()); await wait(5); by(0.4); },
    "grown, to twice": async () => { grow(); to(need()); await wait(5); to(0.4); },
    "grown, by a frame later": async () => { grow(); await new Promise(requestAnimationFrame); by(need()); },
    "grown, smooth": () => { grow(); to(need(), "smooth"); },
    "grown, by, and to after 300 ms": () => { grow(); by(need()); setTimeout(() => { if (need() > 1) to(need()); }, 300); },
    "a line comes": async () => {
      const lines = log.childElementCount;
      await window.tell("One more thing about the second warehouse, before you answer.");
      for (let left = 800; left && log.childElementCount === lines; left--) await wait(20);
    },
  };
  const told = [];
  for (const [way, act] of Object.entries(ways)) {
    const before = at();
    window.tale.length = 0;
    await act();
    const began = performance.now();
    const seen = [];
    for (const ms of [0, 16, 60, 120, 250, 400, 700, 1000]) {
      await wait(Math.max(0, ms - (performance.now() - began)));
      seen.push(at());
    }
    const need1 = Math.round(need());
    told.push(`${up} up, ${way}: ${before} > ${seen.join(" ")}, ${need1 > 1 ? need1 + " px too low" : "in sight"}. ${way.startsWith("a line") ? window.tale.join(" / ") : ""}`);
    spacer.style.height = "0px";
    await wait(100);
    for (let left = 3; left && Math.abs(scrollY - start) > 2; left--) { scrollTo({ top: start, behavior: "instant" }); await wait(500); }
  }
  spacer.remove();
  return told;
}
