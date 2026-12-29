// No service calls. Draw the same signed links as Live desk in an actual canvas,
// resize them to phone and desktop widths, then read the pixels back locally.
"use strict";
const assert = require("node:assert/strict");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const path = require("node:path");
const root = path.resolve(__dirname, "../web");
const origin = "https://desk-qr.invalid";

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_BIN || undefined });
  try {
    const page = await browser.newPage({ locale: "nb-NO", colorScheme: "dark", serviceWorkers: "block" });
    const remote = [];
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin || route.request().method() !== "GET") {
        remote.push(url.origin);
        return route.abort();
      }
      const file = path.resolve(root, url.pathname === "/try-aamio" ? "try-aamio.html" : "." + url.pathname);
      if (!file.startsWith(root + path.sep) || !require("node:fs").existsSync(file)) return route.abort();
      return route.fulfill({ path: file });
    });
    await page.goto(origin + "/try-aamio#live-desk");
    const sizes = [195, 241, 260, 288, 320, 374, 390, 520];
    const total = await page.evaluate(async (sizes) => {
      const { Keys, scopeAddress } = await import("aamio");
      const { deskCard, drawDeskQr } = await import("/assets/try-aamio-desk.js?v=20261229b");
      const { deskLink } = await import("/assets/try-aamio-desk-link.js?v=20261229b");
      await import("/assets/aamio/qrcode-jsqr-1.4.0/jsQR.js");
      const canvas = document.getElementById("desk-qr");
      const resized = document.createElement("canvas");
      const ctx = resized.getContext("2d", { willReadFrequently: true });
      const check = (canvas, text) => {
        const size = canvas.width;
        const image = canvas.getContext("2d").getImageData(0, 0, size, size);
        if (window.jsQR(image.data, size, size, { inversionAttempts: "dontInvert" })?.data !== text) {
          throw new Error("Reader mismatch at width " + size);
        }
      };
      const options = { loadReader: async () => true, current: () => true, checkedQr: check };
      let count = 0;
      for (let i = 0; i < 20; i++) {
        const keys = new Keys(new Uint8Array(32).fill(i + 1));
        const scope = scopeAddress(String.fromCharCode(97 + i).repeat(32));
        const link = deskLink(deskCard(keys, scope, 1700000600));
        await drawDeskQr(canvas, link, options);
        if (canvas.dataset.style !== "rounded") throw new Error("Expected a checked blue QR");
        for (const size of sizes) {
          resized.width = resized.height = size;
          ctx.drawImage(canvas, 0, 0, size, size);
          check(resized, link);
          count++;
        }
        if (i === 0) {
          // An old decoder completing after a desk closes must never revive its picture.
          let resume;
          const old = drawDeskQr(canvas, link, { ...options, loadReader: () => new Promise(resolve => { resume = resolve; }), current: () => false });
          canvas.width = 0;
          resume(true);
          await old;
          if (canvas.width || canvas.dataset.style === "rounded") throw new Error("Late desk repaint");
        }
      }
      return count;
    }, sizes);
    assert.equal(total, 20 * sizes.length);
    assert.deepEqual(remote, []);
    if (process.env.DESK_QR_SAMPLE) {
      // The sample above is an expired test card. It has no live desk or visitor.
      await page.evaluate(() => {
        document.getElementById("qr-pair").hidden = false;
        document.getElementById("desk").dataset.open = "true";
      });
      await page.locator("#desk-qr").screenshot({ path: process.env.DESK_QR_SAMPLE });
    }
    console.log("PASS: " + total + " local blue QR reads, 20 signed links, widths " + sizes.join(", ") + " px, no remote requests");
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
