/*
 * aisense-theme.js - the moon button in the header, closing its menus when a link in one goes to a place on the same
 * page, and bringing what a press gave into sight.
 *
 * Pages follow the system setting through prefers-color-scheme in
 * aisense.css. The button fixes the other theme with data-theme on <html> and
 * remembers it in localStorage. A choice that matches the system setting is
 * dropped, so the page follows the system again.
 *
 * Loaded in <head> without defer, so a stored choice is applied before the
 * first paint and a dark page never flashes light. tools/site_nav.py writes
 * the script tag and the button into every page.
 */
(function () {
  var root = document.documentElement;
  var KEY = 'aisense-theme';
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function systemDark() { return !!(media && media.matches); }

  function stored() {
    try { return window.localStorage.getItem(KEY); } catch (error) { return null; }
  }

  function remember(theme) {
    try {
      if (theme) { window.localStorage.setItem(KEY, theme); } else { window.localStorage.removeItem(KEY); }
    } catch (error) { /* Private mode or blocked storage: the choice lasts for this page only. */ }
  }

  function apply(theme) {
    if (theme === 'dark' || theme === 'light') { root.setAttribute('data-theme', theme); } else { root.removeAttribute('data-theme'); }
  }

  function isDark() {
    var theme = root.getAttribute('data-theme');
    return theme ? theme === 'dark' : systemDark();
  }

  function sync() {
    var buttons = document.querySelectorAll('.theme-toggle');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute('aria-pressed', isDark() ? 'true' : 'false');
    }
  }

  apply(stored());

  document.addEventListener('click', function (event) {
    var button = event.target && event.target.closest ? event.target.closest('.theme-toggle') : null;
    if (!button) { return; }
    var next = isDark() ? 'light' : 'dark';
    var follow = (next === 'dark') === systemDark();
    apply(follow ? null : next);
    remember(follow ? null : next);
    sync();
  });

  // The menus are CSS only and open without this script. A link in one to a place on the same page loads no new page, so
  // the menu stayed open over that place: the phone panel covered the shortcuts on the home page, and a menu opened by
  // hovering stayed under the pointer. Following such a link closes the menu it was in.
  document.addEventListener('click', function (event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) { return; }
    var link = event.target && event.target.closest ? event.target.closest('.site-menu-links a[href*="#"]') : null;
    if (!link || !link.hash || link.host !== window.location.host || link.pathname !== window.location.pathname || link.search !== window.location.search) { return; }
    var panel = document.getElementById('site-menu-toggle');
    if (panel) { panel.checked = false; }
    var item = link.closest('.nav-item');
    if (!item) { return; }
    var levels = item.querySelectorAll('.nav-sub-toggle');
    for (var i = 0; i < levels.length; i++) { levels[i].checked = false; }
    // Hovering keeps a menu open; is-followed closes it until the pointer has left the item. A link followed with the
    // keyboard has no pointer over it, and marking it then would keep the menu shut at the first hover.
    if (item.matches(':hover')) {
      item.classList.add('is-followed');
      item.addEventListener('mouseleave', function () { item.classList.remove('is-followed'); }, { once: true });
    }
    if (document.activeElement && item.contains(document.activeElement)) { document.activeElement.blur(); }
  });

  // What a press gives comes under its button, and that is often below the screen: nothing seems to happen, and the
  // visitor has to look for it. A page calls this at the press, with the button and what the answer comes in, one
  // element or more, and the page then follows them while they fill. It moves only as far as it takes to show the end
  // of the last one, and never so far that the button goes under the header, so a tall answer starts there. It does not
  // move up, and not at all when everything is in sight. It ends when the visitor scrolls, types or presses something
  // else. The first moment is left to a double click, which would land on something else if the page moved under it.
  var stop = null;
  window.aisenseShow = function (button) {
    var answer = Array.prototype.slice.call(arguments, 1);
    var header = document.querySelector('.site-header');
    var view = window.visualViewport;
    var taken = ['wheel', 'pointerdown', 'keydown'];
    var early = { capture: true, passive: true };
    var size = null;
    function bring() {
      var seen = view ? Math.min(window.innerHeight, view.height) : window.innerHeight;
      var end = Math.max.apply(null, answer.map(function (part) { return part.getBoundingClientRect().bottom; }));
      var room = button.getBoundingClientRect().top - (header ? header.getBoundingClientRect().bottom : 0) - 14;
      var missing = end + 14 - seen;
      if (missing > 0 && room > 0) { window.scrollBy(0, Math.min(room, missing)); }
    }
    // A second press on the button is no leaving. A button that is off is not the target of it, so its place counts.
    function leave(event) {
      var box = button.getBoundingClientRect();
      if (event.type === 'pointerdown' && event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom) { return; }
      stop();
    }
    if (stop) { stop(); }
    var first = setTimeout(function () {
      bring();
      if (window.ResizeObserver) {
        size = new ResizeObserver(bring);
        answer.forEach(function (part) { size.observe(part); size.observe(part.parentNode); });
      }
      if (view) { view.addEventListener('resize', bring); } // a phone closes its keyboard after the press
      taken.forEach(function (name) { window.addEventListener(name, leave, early); });
    }, 300);
    stop = function () {
      stop = null;
      clearTimeout(first);
      if (size) { size.disconnect(); }
      if (view) { view.removeEventListener('resize', bring); }
      taken.forEach(function (name) { window.removeEventListener(name, leave, early); });
    };
  };

  document.addEventListener('DOMContentLoaded', sync);
  if (media && media.addEventListener) { media.addEventListener('change', sync); }
})();
