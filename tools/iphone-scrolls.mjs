// What Safari does with each way to scroll while the phone's keyboard is up. seen is where the field is on the screen.
export async function scrolled(way, by) {
  const field = document.getElementById("talk-text");
  const view = visualViewport;
  const state = () => ({ y: Math.round(scrollY), page: Math.round(view.pageTop), off: Math.round(view.offsetTop), high: Math.round(view.height), seen: Math.round(field.getBoundingClientRect().top - view.offsetTop) });
  const before = state();
  if (way === "scrollBy") scrollBy({ top: by, behavior: "instant" });
  if (way === "scrollTo from scrollY") scrollTo({ top: scrollY + by, behavior: "instant" });
  if (way === "the same, smooth") scrollTo({ top: scrollY + by, behavior: "smooth" });
  if (way === "scrollTo from pageTop") scrollTo({ top: view.pageTop + by, behavior: "instant" });
  if (way === "from pageTop, smooth") scrollTo({ top: view.pageTop + by, behavior: "smooth" });
  if (way === "scrollIntoView end") document.getElementById("talk-out").scrollIntoView({ block: "end", behavior: "instant" });
  if (way === "scrollIntoView start") document.getElementById("talk-out").scrollIntoView({ block: "start", behavior: "instant" });
  const after = [];
  for (const ms of [0, 200, 800, 1500]) {
    await new Promise((done) => setTimeout(done, ms));
    after.push(state());
  }
  const words = (one) => `y ${one.y} page ${one.page} off ${one.off} high ${one.high} seen ${one.seen}`;
  return `${way} ${by}: moved ${before.seen - after.at(-1).seen}. ${words(before)} > ${after.map(words).filter((one, i, all) => one !== all[i - 1]).join(" > ")}`;
}
export const WAYS = [["scrollBy", 60], ["scrollBy", -60], ["scrollTo from scrollY", 60], ["scrollTo from scrollY", -60], ["the same, smooth", 60], ["the same, smooth", -60],
  ["scrollTo from pageTop", 60], ["scrollTo from pageTop", -60], ["from pageTop, smooth", 60], ["from pageTop, smooth", -60], ["scrollIntoView end", 0], ["scrollBy", -100],
  ["scrollIntoView start", 0], ["scrollTo from scrollY", -150], ["scrollTo from scrollY", 100]];
