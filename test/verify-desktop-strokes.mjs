import assert from 'node:assert/strict';
import { planStrokes } from '../src/main/desktop/desktop-strokes.mjs';

const bounds = { x: 0, y: 0, width: 800, height: 600 };
const stroke = path => planStrokes([path], bounds)[0];
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
function checkSteps(points) {
  for (const [i, p] of points.entries()) {
    assert.ok(Number.isInteger(p.x) && Number.isInteger(p.y));
    assert.ok(p.x >= 0 && p.y >= 0 && p.x < bounds.width && p.y < bounds.height);
    if (i) {
      const step = dist(p, points[i - 1]);
      assert.ok(step >= 1 && step < 7, 'no duplicate or widely separated mouse events');
    }
  }
}
function checkCurve(points, equation) {
  checkSteps(points);
  // Compare the planned mouse segments to a dense sample of the exact curve.
  for (let j = 0; j <= 800; j++) {
    const [x, y] = equation(j / 800);
    const matches = points.some((p, i) => {
      if (!i) return false;
      const a = points[i - 1], dx = p.x - a.x, dy = p.y - a.y;
      const s = ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy);
      const t = Math.max(0, Math.min(1, s));
      return Math.hypot(x - a.x - t * dx, y - a.y - t * dy) <= 1.3;
    });
    assert.ok(matches, 'curve deviation near ' + x + ',' + y);
  }
}

// Distinct entries retain pen lifts. Closing a subpath preserves each corner.
const [triangle, line] = planStrokes([' M0,0 10,0L10,10Z ', 'M.5 1.5L11.45,1.5'], { ...bounds, x: -950, y: -180 });
assert.deepEqual(triangle.slice(0, 5), [
  { x: -950, y: -180 }, { x: -945, y: -180 }, { x: -940, y: -180 },
  { x: -940, y: -175 }, { x: -940, y: -170 },
]);
assert.deepEqual(triangle[0], triangle.at(-1));
assert.deepEqual(line, [{ x: -949, y: -178 }, { x: -944, y: -178 }, { x: -939, y: -178 }]);
assert.deepEqual(stroke('M1 1 3 2 5 7 3 5 Z'), stroke('M1 1L3,2L5 7L3,5Z'));
assert.deepEqual(stroke('M0,0Q10,40,20,0,30,40,40,0'), stroke('M0 0 Q10 40 20 0Q30 40 40 0'));
assert.deepEqual(stroke('M0 0C5 4 7 8 8 0 12 30 14 10 20 0'), stroke('M0 0C5 4 7 8 8 0C12 30 14 10 20 0'));

const q = stroke('M20 300Q320 0 620 300');
checkCurve(q, t => [20 + 600 * t, 300 - 600 * t * (1 - t)]);
const lengths = q.slice(1).map((p, i) => dist(q[i], p));
assert.ok(lengths.filter(d => d >= 4 && d <= 6).length > lengths.length * 0.7);
const c = stroke('M0 0 C0 400 300 400 300 0');
checkCurve(c, t => [300 * t * t * (3 - 2 * t), 1200 * t * (1 - t)]);
assert.deepEqual(c.at(-1), { x: 300, y: 0 });
const turn = stroke('M0 40 Q600 40 0 40');
assert.ok(turn.some(p => p.x === 300), 'collinear reversal must reach the tip');
assert.deepEqual(turn[0], turn.at(-1));
checkCurve(stroke('M100 50 C700 300 50 400 100 50'), t => {
  const u = 1 - t;
  return [100 + 3 * t * u * (600 * u - 50 * t), 50 + 3 * t * u * (250 * u + 350 * t)];
});

// A narrow ellipse and non-integer center expose corner cutting and
// trigonometric rounding drift at 2π.
const ellipse = stroke('E230.5,120.5,200,14');
assert.deepEqual(ellipse[0], { x: 431, y: 121 });
assert.deepEqual(ellipse[0], ellipse.at(-1));
for (const [x, y] of [[231, 135], [31, 121], [231, 107]]) assert.ok(ellipse.some(p => p.x === x && p.y === y));
checkCurve(ellipse, t => [230.5 + 200 * Math.cos(t * 2 * Math.PI), 120.5 + 14 * Math.sin(t * 2 * Math.PI)]);
checkSteps(stroke('E5 5 5 5'));
checkSteps(stroke('M0 0L799 599'));

for (const path of [
  '', ' ', null, 42, {}, 'M1', 'M0 0', 'M1 2 Z', 'M0 0L0 0', 'M1 2L1.1 2.2', 'M1 1L3', 'M1 1L',
  'L1 2', 'm0 0 l5 5', 'M1 1H25', 'M0 0Q10 20 50', 'M1 1C0 0', 'M5 5 6 6M7 7',
  'M0 0 5 5ZL1 2', 'M0 0 1 1 ZZ', 'M1,,2L3 4', 'M,1 2L3 4', 'M1 1,L2 2', 'M1 1L2 2,',
  'M1.2.3 L4 5', 'M-1 0L1 1', 'M1 1L2 3!', 'M0 0L1e9 30', 'M1 1LNaN 0', 'M0 0 L2 3\0',
  'M0 0L800 1', 'M1 2L3 600', 'M0 0Q10 601 40 20', 'M0 0C-10 20 20 1 10 5',
  'E5 5 0 1', 'E2 2 1 -4', 'E10 10 11 10', 'E790 20 10 4', 'E3 3 2', 'E5 5 5 5Z',
]) assert.throws(() => stroke(path), Error, String(path));

for (const rect of [null, {}, { ...bounds, width: 0 }, { ...bounds, x: 0.5 }, { ...bounds, y: NaN },
  { ...bounds, x: 2147483647 }, { ...bounds, width: 32769, height: 2 }, { ...bounds, height: 32769, width: 2 },
  { ...bounds, width: 4097, height: 4096 }]) assert.throws(() => planStrokes(['M0 0 1 1'], rect), /范围/);
assert.throws(() => planStrokes(['M0 0C0 1 2147483647 1 2147483647 0'],
  { ...bounds, width: 2147483648, height: 2 }), /截图范围/);
for (const paths of [null, 'M0 0 1 1', [], new Array(2), ['M1 2 5 6', 'INVALID']]) {
  assert.throws(() => planStrokes(paths, bounds));
}

// Traverse all commands of one long stroke, including its very last endpoint.
const path = 'M0 0' + ' 6 0 0 0'.repeat(2200) + ' 0 5';
const zigzag = stroke(path);
checkSteps(zigzag);
assert.equal(zigzag.length, 8802);
assert.deepEqual(zigzag.at(-1), { x: 0, y: 5 });
const paths = Array.from({ length: 90 }, (_, i) => 'M0 ' + i + 'L799 ' + i);
const rows = planStrokes(paths, bounds);
assert.equal(rows.length, paths.length);
for (const [i, row] of rows.entries()) {
  checkSteps(row);
  assert.deepEqual(row.at(-1), { x: 799, y: i });
}
assert.throws(() => planStrokes([...paths, path + ' Q1 2 3'], bounds), /每笔/);
assert.throws(() => planStrokes([...paths, 'E799 5 2 1'], bounds), /超出/);

// A single segment on an unusually wide but valid capture can exceed 20,000px.
const wide = { ...bounds, width: 32768, height: 512 };
const [curve, oval] = planStrokes(['M0 0C0 511 32767 511 32767 0', 'E16000 250 16000 250'], wide);
assert.deepEqual(curve.at(-1), { x: 32767, y: 0 });
assert.ok(oval.some(p => p.x === 0 && p.y === 250));
assert.deepEqual(oval.at(-1), oval[0]);
console.log('PASS drawing syntax, physical bounds, Bézier and ellipse accuracy, long paths and complete stroke preflight');
