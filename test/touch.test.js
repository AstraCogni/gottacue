/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* Headless tests for the touch-gesture classifier.  Run: node test/touch.test.js */

const { createGestures, TOUCH_SPEED_PX } = require('../src/js/touch.js');

let pass = 0, fail = 0;
const failures = [];
function check(name, fn) {
  try { fn(); pass++; } catch (e) { fail++; failures.push(`${name}\n    ${e.message}`); }
}
function eq(actual, expected, what) {
  const a = JSON.stringify(actual), b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${what || 'value'}: expected ${b}, got ${a}`);
}
function ok(c, what) { if (!c) throw new Error(what || 'expected truthy'); }

function rig() {
  const log = [];
  let drag = 0;
  const g = createGestures({
    onTap: () => log.push('tap'),
    onDragStart: () => log.push('dragstart'),
    onDrag: dy => { drag += dy; },
    onDragEnd: () => log.push('dragend'),
    onSpeed: s => log.push(s > 0 ? 'faster' : 'slower'),
    onPinch: s => log.push(s > 0 ? 'bigger' : 'smaller'),
  });
  return { g, log, drag: () => drag };
}
/** Move one finger from (x0,y0) to (x1,y1) in n steps. */
function slide(g, id, x0, y0, x1, y1, n = 10) {
  for (let k = 1; k <= n; k++) g.move(id, x0 + (x1 - x0) * k / n, y0 + (y1 - y0) * k / n);
}

check('a quick touch is a tap', () => {
  const { g, log } = rig();
  g.down(1, 100, 300, 0); g.up(1, 102, 303, 120);
  eq(log, ['tap']);
});

check('a long press is not a tap', () => {
  const { g, log } = rig();
  g.down(1, 100, 300, 0); g.up(1, 100, 300, 900);
  eq(log, []);
});

check('a vertical drag moves the script 1:1 and is not a tap', () => {
  const { g, log, drag } = rig();
  g.down(1, 100, 300, 0); slide(g, 1, 100, 300, 104, 180); g.up(1, 104, 180, 300);
  eq(log, ['dragstart', 'dragend']);
  ok(Math.abs(drag() - -120) < 1e-9, `dragged ${drag()}px, finger moved -120`);
});

check('a drag that wanders sideways stays a drag', () => {
  const { g, log } = rig();
  g.down(1, 100, 300, 0); slide(g, 1, 100, 300, 100, 330, 3); slide(g, 1, 100, 330, 260, 340);
  g.up(1, 260, 340, 400);
  eq(log, ['dragstart', 'dragend'], 'no speed change mid-drag');
});

check('swiping right steps the speed up, left steps it down, one step per threshold', () => {
  const { g, log } = rig();
  g.down(1, 100, 300, 0); slide(g, 1, 100, 300, 100 + TOUCH_SPEED_PX * 3 + 5, 305); g.up(1, 100 + TOUCH_SPEED_PX * 3 + 5, 305, 300);
  eq(log, ['faster', 'faster', 'faster']);
  const b = rig();
  b.g.down(1, 300, 300, 0); slide(b.g, 1, 300, 300, 300 - TOUCH_SPEED_PX * 2 - 5, 296); b.g.up(1, 300 - TOUCH_SPEED_PX * 2 - 5, 296, 300);
  eq(b.log, ['slower', 'slower']);
});

check('going back over a speed swipe takes the steps back', () => {
  const { g, log } = rig();
  g.down(1, 100, 300, 0); slide(g, 1, 100, 300, 100 + TOUCH_SPEED_PX * 2 + 5, 300); slide(g, 1, 100 + TOUCH_SPEED_PX * 2 + 5, 300, 110, 300);
  g.up(1, 110, 300, 500);
  eq(log, ['faster', 'faster', 'slower', 'slower']);
});

check('a diagonal smear is neither speed nor tap', () => {
  const { g, log } = rig();
  g.down(1, 100, 300, 0); slide(g, 1, 100, 300, 106, 305); g.up(1, 106, 305, 100);
  eq(log, ['tap'], 'under the slop it is still a tap');
  const b = rig();
  b.g.down(1, 100, 300, 0); slide(b.g, 1, 100, 300, 125, 290); b.g.up(1, 125, 290, 200);
  eq(b.log, [], 'sideways but not clearly: nothing');
});

check('pinching out makes text bigger, in makes it smaller', () => {
  const { g, log } = rig();
  g.down(1, 150, 300, 0); g.down(2, 250, 300, 10);           // spread 100
  slide(g, 2, 250, 300, 280, 300, 6);                          // spread 130 → 2 steps at 12%
  g.up(2, 280, 300, 300); g.up(1, 150, 300, 310);
  eq(log, ['bigger', 'bigger']);
  const b = rig();
  b.g.down(1, 100, 300, 0); b.g.down(2, 300, 300, 10);       // spread 200
  slide(b.g, 2, 300, 300, 250, 300, 5);                        // spread 150 → -2 steps
  b.g.up(2, 250, 300, 300); b.g.up(1, 100, 300, 310);
  eq(b.log, ['smaller', 'smaller']);
});

check('a second finger mid-drag ends the drag and becomes a pinch; no tap afterwards', () => {
  const { g, log } = rig();
  g.down(1, 100, 300, 0); slide(g, 1, 100, 300, 100, 260);
  g.down(2, 200, 260, 200); slide(g, 2, 200, 260, 240, 260, 4);
  g.up(1, 100, 260, 400); g.move(2, 200, 300); g.up(2, 200, 300, 450);
  eq(log, ['dragstart', 'dragend', 'bigger', 'bigger']);
});

check('a two-finger tap is not a tap', () => {
  const { g, log } = rig();
  g.down(1, 100, 300, 0); g.down(2, 200, 300, 20); g.up(1, 100, 300, 80); g.up(2, 200, 300, 90);
  eq(log, []);
});

check('a cancelled drag still ends cleanly, so the transport is released', () => {
  const { g, log } = rig();
  g.down(1, 100, 300, 0); slide(g, 1, 100, 300, 100, 200); g.cancel(1);
  eq(log, ['dragstart', 'dragend']);
  ok(!g.active(), 'still active');
});

check('moves for an unknown pointer are ignored', () => {
  const { g, log } = rig();
  g.move(9, 0, 0); g.up(9, 0, 0, 10);
  eq(log, []);
});

console.log(`\n  touch`);
for (const f of failures) console.log(`    \u2717 ${f}`);
console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
