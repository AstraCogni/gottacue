/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* Static text checks on the stylesheet and markup.  Run: node test/css.test.js
 *
 * These read the CSS and HTML as TEXT, on purpose. Everything guarded here is
 * invisible to a DOM test:
 *
 *   · jsdom's getComputedStyle reports display:none for any [hidden] element
 *     regardless of the author cascade, so a DOM test passes against provably
 *     broken CSS. This has been a real shipped bug.
 *
 *   · The measure pass depends on #track being the offsetParent and on blocks
 *     NOT establishing their own containing block. Break either and the
 *     geometry silently comes out wrong — no error, no failing DOM assertion,
 *     just a prompter that scrolls to the wrong place.
 *
 * Do not delete this file.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(ROOT, 'src/css/prompter.css'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
const jsDir = path.join(ROOT, 'src/js');
const js = fs.readdirSync(jsDir)
  .filter(f => f.endsWith('.js'))
  .map(f => fs.readFileSync(path.join(jsDir, f), 'utf8'))
  .join('\n');

let pass = 0, fail = 0;
const failures = [];

function check(name, fn) {
  try { fn(); pass++; }
  catch (e) { fail++; failures.push(`${name}\n    ${e.message}`); }
}

function ok(cond, what) { if (!cond) throw new Error(what || 'expected truthy'); }

// Comments have to go first, or a selector mentioned in the prose above a rule
// is what gets matched — including this file's own explanation of [hidden].
const cssCode = css.replace(/\/\*[\s\S]*?\*\//g, '');

/** The rule body for a selector, or null. */
function ruleFor(selector) {
  const i = cssCode.indexOf(selector);
  if (i < 0) return null;
  const open = cssCode.indexOf('{', i);
  const close = cssCode.indexOf('}', open);
  return (open < 0 || close < 0) ? null : cssCode.slice(open + 1, close);
}

const VOID_TAGS = new Set(['meta', 'link', 'br', 'hr', 'img', 'input', 'source', 'area']);

/**
 * Nesting depth of each id in the markup. Counting <div> in a slice is not
 * good enough — the opening tag of the element you are looking for lands
 * inside the slice and skews the count.
 */
function idDepths(markup) {
  const depths = {};
  let depth = 0;
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b([^>]*?)(\/?)>/g;
  let m;
  while ((m = re.exec(markup)) !== null) {
    const [, closing, tag, attrs, selfClose] = m;
    const name = tag.toLowerCase();
    if (closing) { depth--; continue; }
    const id = attrs.match(/\bid="([^"]+)"/);
    if (id) depths[id[1]] = depth;
    if (!selfClose && !VOID_TAGS.has(name)) depth++;
  }
  return depths;
}

const DEPTH = idDepths(html);

/* ── The [hidden] override ────────────────────────────────────────────────── */

check('[hidden] is forced to display:none with !important', () => {
  const body = ruleFor('[hidden]');
  ok(body, 'no [hidden] rule at all — hiding anything with a display of its own is a no-op');
  ok(/display\s*:\s*none/.test(body), 'the rule must set display:none');
  ok(/!important/.test(body), 'without !important the author cascade beats it');
});

check('every element carrying hidden in the markup has an id the JS knows', () => {
  const re = /<([a-z]+)\b([^>]*\bhidden\b[^>]*)>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const idMatch = m[2].match(/id="([^"]+)"/);
    ok(idMatch, `an element is hidden in the markup but has no id: ${m[0]}`);
    ok(js.includes(idMatch[1]), `#${idMatch[1]} is hidden but never referenced from JS`);
  }
});

/* ── Invariants the measure pass depends on ───────────────────────────────── */

check('#track is positioned, so overlays can be placed against it', () => {
  const body = ruleFor('#track');
  ok(body, 'no #track rule');
  ok(/position\s*:\s*relative/.test(body), 'expected position:relative');
});

check('the measure pass never uses offset* coordinates', () => {
  // .block declares `contain`, which makes it a containing block — so
  // offsetParent is the BLOCK, not #track, and offsetTop comes back
  // block-relative. Mixing those across blocks produces a position map that
  // runs backwards. It is also integer-rounded. This was a real bug; the fix
  // was to read word rects instead, and this guard is what stops it coming
  // back the next time someone reaches for the cheaper-looking API.
  const layout = fs.readFileSync(path.join(ROOT, 'src/js/layout.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  ok(!/\.offsetTop|\.offsetLeft|\.offsetWidth|\.offsetHeight/.test(layout),
     'layout.js reads an offset* property — use getBoundingClientRect in the batched pass');
  ok(/getBoundingClientRect/.test(layout), 'expected rect-based measurement');
});

check('blocks declare containment', () => {
  const body = ruleFor('.block');
  ok(body, 'no .block rule');
  ok(/contain\s*:/.test(body), '.block should declare containment to bound relayout cost');
});

check('#track is promoted to its own compositor layer', () => {
  const body = ruleFor('#track');
  ok(/will-change\s*:\s*transform/.test(body), 'will-change:transform');
  ok(/translate3d/.test(body), 'an initial 3d transform, so promotion happens before the first frame');
});

check('the viewport owns vertical panning', () => {
  const body = ruleFor('#viewport');
  ok(body, 'no #viewport rule');
  ok(/touch-action\s*:\s*none/.test(body),
     'without touch-action:none the browser steals vertical drags on a touchscreen');
  ok(/overflow\s*:\s*hidden/.test(body), 'the viewport must clip');
});

check('mirror mode is applied to the viewport, not the track', () => {
  ok(/#stage\.mirror-x\s+#viewport/.test(css),
     'mirroring the track itself would collide with the transform the renderer writes every frame');
  ok(!/#stage\.mirror-x\s+#track/.test(css), 'the track must not carry the mirror');
});

check('the HUD lives outside #stage so mirror mode never flips the controls', () => {
  ok(DEPTH.stage != null && DEPTH.hud != null, 'both elements exist');
  ok(DEPTH.hud <= DEPTH.stage,
     `#hud is nested inside #stage (depth ${DEPTH.hud} vs ${DEPTH.stage}) — mirror mode would flip the controls`);
});

check('#cue is a sibling of #track, not a child of it', () => {
  // A marker inside the track would scroll with the text instead of staying at
  // the eye line, and would dirty the track's compositor tiles.
  ok(DEPTH.cue != null && DEPTH.track != null, 'both elements exist');
  ok(DEPTH.cue === DEPTH.track, `#cue depth ${DEPTH.cue} should match #track depth ${DEPTH.track}`);
});

check('#track is inside #viewport', () => {
  ok(DEPTH.track === DEPTH.viewport + 1, 'the track must be the viewport\'s child');
});

/* ── Speakers must not change metrics ─────────────────────────────────────── */

check('speaker styling never touches font-weight', () => {
  const body = ruleFor('.b-speech');
  ok(body, 'no .b-speech rule');
  ok(!/font-weight/.test(body),
     'a font-weight change per speaker reflows the whole script every time the highlight moves');
  ok(/var\(--speaker/.test(body), 'speakers should differ by colour');
});

/* ── Markup and JS agree ──────────────────────────────────────────────────── */

check('every id the JS looks up exists in the markup', () => {
  const ids = new Set();
  const re = /getElementById\(['"]([^'"]+)['"]\)|\$\(['"]([^'"]+)['"]\)/g;
  let m;
  while ((m = re.exec(js)) !== null) ids.add(m[1] || m[2]);
  ok(ids.size > 5, 'expected the JS to look up a handful of ids');
  for (const id of ids) {
    ok(html.includes(`id="${id}"`), `#${id} is looked up in JS but is not in index.html`);
  }
});

check('every script tag in the markup is listed in build.py, in order', () => {
  const buildPy = fs.readFileSync(path.join(ROOT, 'build.py'), 'utf8');
  const inHtml = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map(m => m[1]);
  const inBuild = [...buildPy.matchAll(/^\s*'(js\/[^']+)',/gm)].map(m => m[1]);
  ok(inHtml.length > 0, 'no script tags found');
  ok(JSON.stringify(inHtml) === JSON.stringify(inBuild),
     `load order differs.\n      html:  ${inHtml.join(' ')}\n      build: ${inBuild.join(' ')}`);
});

check('every class the renderer emits has a rule', () => {
  for (const cls of ['.block', '.b-speech', '.b-heading', '.b-direction', '.who', '.cue', '.unspoken']) {
    ok(css.includes(cls), `${cls} is emitted by renderer.js but has no style`);
  }
});

check('reduced motion is honoured', () => {
  ok(/@media\s*\(prefers-reduced-motion:\s*reduce\)/.test(css), 'no reduced-motion block');
});

/* ── Report ───────────────────────────────────────────────────────────────── */

console.log(`\n  css`);
for (const f of failures) console.log(`    ✗ ${f}`);
console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
