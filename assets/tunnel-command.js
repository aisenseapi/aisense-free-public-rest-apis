/*
 * The command builder on /tunnel: six fields in the page become one command. It sends nothing and looks at no port.
 * What it accepts is what the program accepts (aisense-cli, src/local.rs and src/main.rs).
 */
(function () {
  'use strict';
  var box = document.getElementById('tunnel-command');
  if (!box) return;
  var field = function (name) { return box.querySelector('[name="' + name + '"]'); };
  var line = box.querySelector('.tunnel-command-line code');
  var says = box.querySelector('.try-status');
  var copy = box.querySelector('.tunnel-copy');
  var PATH = /^(?:\/|(?:\/[A-Za-z0-9_-](?:[A-Za-z0-9._~-]*[A-Za-z0-9_~-])?)+)$/;
  var TIMES = { '15m': '15 minutes', '60m': '60 minutes', '4h': '4 hours', '24h': '24 hours' };
  var START = { powershell: '.\\aisense.exe', unix: './aisense', gitbash: 'MSYS_NO_PATHCONV=1 ./aisense.exe' };

  function build() {
    var port = field('port'), path = field('path'), open = field('access').value === 'public';
    var calls = field('calls').value, time = field('ttl').value;
    var portOk = /^[0-9]{4,5}$/.test(port.value.trim()) && Number(port.value) >= 1024 && Number(port.value) <= 65535;
    var pathOk = path.value.trim().length <= 240 && PATH.test(path.value.trim());
    port.setAttribute('aria-invalid', String(!portOk));
    path.setAttribute('aria-invalid', String(!pathOk));
    copy.disabled = !(portOk && pathOk);
    if (copy.disabled) {
      says.textContent = portOk
        ? 'The path starts with a slash and has letters, digits, hyphens, underscores, dots and tildes, with no query.'
        : 'The port is a number from 1024 to 65535.';
      return;
    }
    var words = [START[field('shell').value], 'tunnel', port.value.trim()];
    if (path.value.trim() !== '/') words.push('--path', path.value.trim());
    words.push(open ? '--public' : '--visitor-key-file visitor.key');
    if (calls === '1') words.push('--once');
    else if (calls !== '1000') words.push('--max-requests', calls);
    if (time !== '60m') words.push('--ttl', time);
    line.textContent = words.join(' ');
    says.textContent = (open ? 'Anyone with the link can call it. ' : 'A caller needs the key the program writes to visitor.key. ')
      + 'It closes after ' + (calls === '1' ? 'one delivered call' : Number(calls).toLocaleString('en-US') + ' calls') + ' or ' + TIMES[time]
      + ', whichever comes first.';
  }

  function copied() {
    copy.textContent = 'Copied';
    setTimeout(function () { copy.textContent = 'Copy'; }, 1600);
  }

  copy.addEventListener('click', function () {
    var selectIt = function () {
      var range = document.createRange();
      range.selectNodeContents(line);
      var chosen = window.getSelection();
      chosen.removeAllRanges();
      chosen.addRange(range);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(line.textContent).then(copied, selectIt);
    else selectIt();
  });

  if (/Win/.test(navigator.platform || '')) field('shell').value = 'powershell';
  box.addEventListener('input', build);
  box.addEventListener('change', build);
  build();
}());
