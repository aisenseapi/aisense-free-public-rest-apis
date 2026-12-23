// Run with node tools/check-site-menu.cjs. Uses the same Playwright settings as check-try-aamio-links.cjs.
// Follows every link in the site menu that goes to a place on the page it is on, on phones, a touch tablet and a
// computer: the menu must close, the page must not load again, and the place must come into view below the header
// with nothing over it. Then Shortcuts, which has no page of its own: its word opens the menu on a phone and a computer,
// and its links open their pages. Then the keyboard path, and that each fragment a menu link names exists once on its
// page. On phones also that the header fits, and that the open menu ends on the screen with every level open.
// Serves web/ (or the folder in MENU_WEB) and nothing else: no request leaves the machine.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(process.env.MENU_WEB || path.join(__dirname, '../web'));
const origin = 'https://menu.invalid';
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.json': 'application/json', '.wasm': 'application/wasm' };
const devices = [
  { name: 'phone, 320 px', panel: true, options: { viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } },
  { name: 'phone, 390 px', panel: true, options: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } },
  { name: 'touch tablet, 1180 px', panel: true, options: { viewport: { width: 1180, height: 820 }, isMobile: true, hasTouch: true } },
  { name: 'computer, 1101 px', panel: false, options: { viewport: { width: 1101, height: 800 } } },
  { name: 'computer, 1280 px', panel: false, options: { viewport: { width: 1280, height: 800 } } },
];

// As the web server: /name is name.html, / is the home page, and the rest of web/ as it is.
function serve(route) {
  const url = new URL(route.request().url());
  if (url.origin !== origin) return route.abort();
  let file = path.join(root, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname));
  if (!path.extname(file) && fs.existsSync(file + '.html')) file += '.html';
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, body: '' });
  return route.fulfill({ status: 200, contentType: types[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
}

function fragments() {
  const header = fs.readFileSync(path.join(root, 'index.html'), 'utf8').match(/<header class="site-header">[\s\S]*?<\/header>/)[0];
  const links = [...new Set([...header.matchAll(/href="(\/[^"#]*)#([^"]+)"/g)].map((m) => `${m[1]}#${m[2]}`))];
  for (const link of links) {
    const [page, id] = link.split('#');
    const html = fs.readFileSync(path.join(root, page === '/' ? 'index.html' : page.slice(1) + '.html'), 'utf8');
    assert.equal(html.split(`id="${id}"`).length, 2, `${link} names one place`);
  }
  return [...new Set(links.map((link) => link.split('#')[0]))];
}

// True when the link was followed on this page, the menu is closed and the place is in sight with nothing over it.
const arrived = ({ hash, panel }) => {
  if (!window.kept || location.hash !== hash) return false;
  // The line the page scrolls to: the summary of a folded part, the heading near the top of a section, or the place itself.
  const target = document.getElementById(hash.slice(1));
  const lead = target.matches('details') ? target.querySelector('summary') : target.querySelector('h1, h2, h3');
  const near = lead && lead.getBoundingClientRect().top - target.getBoundingClientRect().top < 250;
  const place = (near ? lead : target).getBoundingClientRect();
  const header = document.querySelector('.site-header').getBoundingClientRect();
  const open = panel ? getComputedStyle(document.querySelector('.site-menu-links')).display !== 'none'
    : [...document.querySelectorAll('.site-header .nav-panel')].some((p) => getComputedStyle(p).visibility === 'visible');
  if (open || place.top < header.bottom - 1 || place.bottom <= 0 || place.top >= innerHeight) return false;
  const at = document.elementFromPoint(place.left + Math.min(place.width / 2, 40), place.top + Math.min(place.height / 2, 14));
  return Boolean(at && !at.closest('.site-header'));
};

async function openMenuFor(page, device, link) {
  if (device.panel) {
    await page.click('.site-menu-button');
    // Unfold every level that holds the link, as the arrows beside them do.
    await link.evaluate((a) => {
      for (let part = a.parentElement; part && !part.matches('.site-menu-links'); part = part.parentElement) {
        const toggle = part.querySelector(':scope > .nav-sub-toggle');
        if (toggle) toggle.checked = true;
      }
    });
    return null;
  }
  const top = await link.evaluate((a) => {
    const box = a.closest('.nav-item').querySelector('.nav-top').getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  });
  await page.mouse.move(top.x, top.y);
  return top;
}

async function followSamePageLinks(page, device, pathname) {
  await page.goto(origin + pathname);
  const all = page.locator('.site-menu-links a');
  const same = await all.evaluateAll((links) => links.map((a, i) => (a.hash && a.pathname === location.pathname ? i : -1)).filter((i) => i >= 0));
  assert.ok(same.length > 0, `${pathname} has menu links to places on itself`);
  for (const index of same) {
    const link = all.nth(index);
    const { hash, name } = await link.evaluate((a) => ({ hash: a.hash, name: a.closest('.nav-item').querySelector('.nav-top').textContent.trim() }));
    const say = `${device.name}: ${pathname}${hash} from the ${name} menu`;
    await page.evaluate(() => { window.kept = true; window.scrollTo(0, 0); });
    const top = await openMenuFor(page, device, link);
    await link.click({ timeout: 5000 });
    await page.waitForFunction(arrived, { hash, panel: device.panel }, { timeout: 5000 }).catch(() => { throw new Error(`${say} does not land on its place with the menu closed`); });
    // The menu opens again: after the pointer has left the item, or with the button.
    if (device.panel) {
      await page.click('.site-menu-button');
      assert.ok(await page.isVisible('.site-menu-links'), `${say}: the menu opens again`);
      await page.click('.site-menu-button');
    } else {
      await page.mouse.move(5, 795);
      await page.mouse.move(top.x, top.y);
      await page.waitForFunction((name) => [...document.querySelectorAll('.site-header .nav-item')].some((item) => item.querySelector('.nav-top').textContent.trim() === name
        && getComputedStyle(item.querySelector('.nav-panel')).visibility === 'visible'), name, { timeout: 5000 })
        .catch(() => { throw new Error(`${say}: the menu does not open again`); });
      await page.mouse.move(5, 795);
    }
  }
  return same.length;
}

// The header is no wider than the phone, and the menu with every level open ends on the screen and scrolls to its last link.
async function fits(page, device) {
  const { width } = device.options.viewport;
  await page.goto(origin + '/');
  assert.equal(await page.evaluate(() => innerWidth), width, `${device.name}: the header makes the page wider than the screen`);
  await page.click('.site-menu-button');
  const [bottom, last, height] = await page.evaluate(() => {
    const menu = document.querySelector('.site-menu-links');
    for (const level of menu.querySelectorAll('.nav-sub-toggle')) level.checked = true;
    menu.scrollTop = menu.scrollHeight;
    const links = [...menu.querySelectorAll('a')].filter((link) => link.getClientRects().length);
    return [menu.getBoundingClientRect().bottom, links.at(-1).getBoundingClientRect().bottom, innerHeight];
  });
  assert.ok(bottom <= height && last <= bottom, `${device.name}: the menu ends at ${bottom} and its last link at ${last} of ${height}`);
}

// The word Shortcuts opens its list and loads nothing. A link in the list opens its page, and on a computer a click
// elsewhere closes the list.
async function shortcutsWord(page, device) {
  await page.goto(origin + '/');
  await page.evaluate(() => { window.kept = true; });
  if (device.panel) await page.click('.site-menu-button');
  await page.click('.site-menu-links .nav-top-word');
  const list = '.site-menu-links .nav-item:has(> .nav-top-word) > .nav-panel';
  await page.waitForFunction((list) => { const box = document.querySelector(list); return getComputedStyle(box).visibility === 'visible' && getComputedStyle(box).display !== 'none' && box.getBoundingClientRect().height > 0; }, list, { timeout: 5000 })
    .catch(() => { throw new Error(`${device.name}: the word Shortcuts does not open its list`); });
  assert.equal(await page.evaluate(() => window.kept === true && location.pathname + location.hash), '/', `${device.name}: the word Shortcuts goes nowhere`);
  if (!device.panel) {
    await page.mouse.click(640, 700);
    await page.waitForFunction((list) => getComputedStyle(document.querySelector(list)).visibility === 'hidden', list, { timeout: 5000 })
      .catch(() => { throw new Error(`${device.name}: a click elsewhere does not close Shortcuts`); });
    await page.click('.site-menu-links .nav-top-word');
  }
  await page.click(`${list} a[href="/try-aamio#start"]`);
  await page.waitForURL((url) => url.pathname === '/try-aamio', { timeout: 5000 }).catch(() => { throw new Error(`${device.name}: Try aamio under Shortcuts went to ${page.url()}`); });
}

// The arrow beside a menu opens it with the space bar, and Enter on a link to this page closes it.
async function keyboard(page, device) {
  await page.goto(origin + '/free-public-apis');
  await page.evaluate(() => { window.kept = true; });
  await page.mouse.move(5, 795); // The pointer waits outside the menu while the keyboard works.
  await page.focus('#nav-sub-shortcuts');
  await page.keyboard.press('Space');
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#nav-sub-shortcuts ~ .nav-panel')).visibility === 'visible');
  for (let n = 0; n < 12 && await page.evaluate(() => document.activeElement.getAttribute('href')) !== '/free-public-apis#images'; n++) await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('href')), '/free-public-apis#images', `${device.name}: Tab reaches Image tools`);
  await page.keyboard.press('Enter');
  await page.waitForFunction(arrived, { hash: '#images', panel: false }, { timeout: 5000 }).catch(() => { throw new Error(`${device.name}: Enter on Image tools does not land on the images`); });
  // The first hover after the keyboard opens the same menu.
  const word = await page.evaluate(() => { const box = document.querySelector('.site-menu-links .nav-top-word').getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; });
  await page.mouse.move(word.x, word.y);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.site-menu-links .nav-item:has(> .nav-top-word) > .nav-panel')).visibility === 'visible', null, { timeout: 3000 })
    .catch(() => { throw new Error(`${device.name}: after the keyboard, the first hover over Shortcuts does not open it`); });
}

(async () => {
  const pages = fragments();
  // On an iPhone vh is more than the screen shows while Safari's bars are there, and no browser here tells them apart.
  const heights = fs.readFileSync(path.join(root, 'assets/aisense.css'), 'utf8').match(/max-height: calc\(100d?vh - 90px\);/g);
  assert.deepEqual(heights?.map((rule) => rule.includes('dvh')), [false, true, false, true], 'the menu is measured with what the phone shows now');
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_BIN || undefined, headless: true });
  let followed = 0;
  try {
    const run = async (device) => {
      const context = await browser.newContext({ ...device.options, serviceWorkers: 'block', reducedMotion: 'reduce' });
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      await page.route('**/*', serve);
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      let here = 0;
      for (const pathname of pages) here += await followSamePageLinks(page, device, pathname);
      followed += here;
      if (device.panel) await fits(page, device);
      await shortcutsWord(page, device);
      if (!device.panel) await keyboard(page, device);
      assert.deepEqual(errors, [], `${device.name}: no page errors`);
      await context.close();
      console.log(`OK: ${device.name}, ${here} links`);
    };
    // Three at a time: more pages at once made the waits run out.
    const queue = [...devices];
    await Promise.all(Array.from({ length: 3 }, async () => { while (queue.length) await run(queue.shift()); }));
  } finally {
    await browser.close();
  }
  console.log(`OK: ${followed} menu links to places on the same page, on ${pages.join(', ')}, close the menu and land in sight`);
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
