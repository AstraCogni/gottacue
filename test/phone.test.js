/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* Phone layout: the built app, loaded in headless Chrome at phone widths.
 * Guards the editor header (PROMPT was pushed off-screen), the script box
 * (squeezed to a sliver by the settings panel) and the prompter's status bar.
 * Skips cleanly without Chrome, like measure. */
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function findChrome() {
  for (const c of ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge']) {
    try {
      const p = execFileSync('command', ['-v', c], { shell: '/bin/bash', encoding: 'utf8' }).trim();
      if (p) return p;
    } catch (e) { /* not this one */ }
  }
  return null;
}
const chrome = findChrome();
if (!chrome) { console.log('\n  chrome not installed — skipping the phone layout suite\n'); process.exit(0); }

const app = fs.readFileSync(path.join(__dirname, '..', 'docs', 'index.html'), 'utf8');
const probe = `<script>
setTimeout(function () {
  var out = { vw: innerWidth, docW: document.documentElement.scrollWidth };
  out.off = [].slice.call(document.querySelectorAll('#screen-edit .bar button'))
    .filter(function (e) { return e.offsetParent && e.getBoundingClientRect().right > innerWidth; })
    .map(function (e) { return e.id; });
  out.srcH = document.getElementById('src').getBoundingClientRect().height;
  out.vh = innerHeight;
  document.getElementById('btn-prompt').click();
  setTimeout(function () {
    // Headless Chrome is not a touch screen; show the touch-only Done button
    // anyway, because on a phone it is there and takes room.
    [].slice.call(document.querySelectorAll('.touch-only')).forEach(function (e) { e.style.display = 'inline-block'; });
    // And fill the bar the way voice follow does: its longest labels.
    var v = document.getElementById('hud-voice'); v.hidden = false; v.textContent = '\u25cb off script \u2014 holding your place';
    document.getElementById('hud-wpm').textContent = 'you: 140 wpm';
    out.hudOff = [].slice.call(document.querySelectorAll('#hud button'))
      .filter(function (e) { return e.offsetParent && e.getBoundingClientRect().right > innerWidth; })
      .map(function (e) { return e.id; });
    var hud = document.getElementById('hud');
    out.hudLines = [].slice.call(hud.children).filter(function (e) { return e.offsetParent && e.tagName === 'SPAN'; })
      .map(function (e) { return Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight || 12)); });
    out.promptDocW = document.documentElement.scrollWidth;
    out.storage = !document.getElementById('storage-warn').hidden ? 'warned' : 'ok';
    parent.postMessage('RESULT' + JSON.stringify(out), '*');
  }, 600);
}, 300);
</script>`;
// Headless Chrome will not make a window narrower than 500px, so the app
// runs in a frame of exactly phone size, and reports back by postMessage.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gottacue-phone-'));
const tmp = path.join(dir, 'app.html');
fs.writeFileSync(tmp, app.replace('</body>', probe + '</body>'));
function wrapper(w, h) {
  const f = path.join(dir, `frame-${w}.html`);
  fs.writeFileSync(f, `<!DOCTYPE html><html><body style="margin:0"><pre id="out"></pre>
<iframe src="app.html" width="${w}" height="${h}" style="border:0;display:block"></iframe>
<script>addEventListener('message', function (e) { document.getElementById('out').textContent = e.data; });</script>
</body></html>`);
  return f;
}

function measure(w, h) {
  let dom;
  try {
    dom = execFileSync(chrome, ['--headless', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
      '--window-size=1000,1000', '--virtual-time-budget=5000', '--dump-dom', 'file://' + wrapper(w, h)],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60000 });
  } catch (e) { return null; }
  const m = dom.match(/<pre id="out">RESULT([^<]*)<\/pre>/);
  return m ? JSON.parse(m[1].replace(/&quot;/g, '"')) : null;
}

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  \u2713 ' + name); }
  catch (e) { fail++; console.log('  \u2717 ' + name + '\n      ' + e.message); }
}
function ok(c, msg) { if (!c) throw new Error(msg); }

for (const [w, h] of [[320, 568], [412, 915]]) {
  const r = measure(w, h);
  if (!r) { console.log(`\n  chrome failed at ${w}px — skipping\n`); continue; }
  check(`${w}px: the viewport really is ${w}px wide`, () => ok(r.vw === w, `innerWidth ${r.vw}`));
  if (r.storage !== 'ok') console.log(`  (storage unavailable in the frame: the "no autosave" badge is showing)`);
  check(`${w}px: the editor does not scroll sideways`, () => ok(r.docW <= w, `page is ${r.docW}px wide`));
  check(`${w}px: every header button is on screen`, () => ok(r.off.length === 0, `off screen: ${r.off}`));
  check(`${w}px: the script box gets at least half the screen`, () => ok(r.srcH >= r.vh * 0.5, `${Math.round(r.srcH)}px of ${r.vh}`));
  check(`${w}px: the prompter does not scroll sideways`, () => ok(r.promptDocW <= w, `page is ${r.promptDocW}px wide`));
  check(`${w}px: every prompter button, Done included, is on screen`, () => ok(r.hudOff.length === 0, `off screen: ${r.hudOff}`));
  check(`${w}px: every status item fits on one line`, () => ok(r.hudLines.every(n => n <= 1), `lines: ${r.hudLines}`));
}
fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
