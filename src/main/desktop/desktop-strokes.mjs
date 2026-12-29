// Parse and bound the whole drawing before the first mouse-down. Each entry
// is exactly one stroke in screenshot pixels (no implicit pen lifts).
const invalid = () => Error('每笔须用 M 开头并仅含 L、Q、C 和末尾的 Z，或单独使用 E cx cy rx ry');
const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const interpolate = (a, b, t = 0.5) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

function tokenize(path) {
  const tokens = [];
  const next = /(\s*(?:,\s*)?)([MLQCZE]|\d+(?:\.\d*)?|\.\d+)/y;
  while (next.lastIndex < path.length) {
    const match = next.exec(path);
    if (!match) throw invalid();
    const [, separator, value] = match;
    const point = Number(value);
    const adjacentNumbers = typeof tokens.at(-1) === 'number' && !Number.isNaN(point);
    if (adjacentNumbers ? !separator : separator.includes(',')) throw invalid();
    tokens.push(Number.isNaN(point) ? value : point);
  }
  return tokens;
}

// Distance to the finite chord, not its infinite line. This detects a curve
// doubling back on itself even when all control points are collinear.
function deviation(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const length2 = dx * dx + dy * dy;
  if (!length2) return distance(p, a);
  const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2;
  return distance(p, interpolate(a, b, Math.min(1, Math.max(0, t))));
}

// Adaptive de Casteljau subdivision for quadratic and cubic Bézier segments.
function flatten(controls, line, depth = 0) {
  const a = controls[0], b = controls.at(-1);
  if (depth > 20) throw Error('绘制曲线无法收敛，请检查控制点');
  if (controls.slice(1, -1).every(p => deviation(p, a, b) <= 0.15)) {
    line.push(b);
    return;
  }
  const left = [a], right = [b];
  let row = controls;
  while (row.length > 1) {
    row = row.slice(1).map((p, i) => interpolate(row[i], p));
    left.push(row[0]);
    right.unshift(row.at(-1));
  }
  flatten(left, line, depth + 1);
  flatten(right, line, depth + 1);
}

function parseStroke(path, rect, emit, trace) {
  const tokens = tokenize(path.trim());
  let index = 0;
  const point = () => {
    const x = tokens[index++], y = tokens[index++];
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) throw invalid();
    if (x > rect.width - 1 || y > rect.height - 1) throw Error('绘制坐标超出窗口截图范围');
    return { x, y };
  };
  const first = tokens[index++];
  if (first === 'E') {
    const { x, y } = point(), { x: rx, y: ry } = point();
    if (index !== tokens.length || !rx || !ry) throw invalid();
    if (x - rx < 0 || y - ry < 0 || x + rx > rect.width - 1 || y + ry > rect.height - 1) {
      throw Error('椭圆超出窗口截图范围');
    }
    const radius = Math.max(rx, ry);
    // Bound chord error by 0.15 px on the larger circle before scaling.
    const steps = Math.ceil(Math.PI / (4 * Math.acos(1 - Math.min(1, 0.15 / radius))));
    const ends = [{ x: x + rx, y }, { x, y: y + ry }, { x: x - rx, y }, { x, y: y - ry }];
    emit(ends[0]);
    for (let quarter = 0; quarter < 4; quarter++) {
      const line = [ends[quarter]];
      for (let i = 1; i < steps; i++) {
        const angle = (quarter + i / steps) * Math.PI / 2;
        line.push({ x: x + rx * Math.cos(angle), y: y + ry * Math.sin(angle) });
      }
      line.push(ends[(quarter + 1) % 4]);
      trace(line);
    }
    return;
  }
  if (first !== 'M') throw invalid();
  const start = point();
  emit(start);
  let current = start, command = 'L';
  while (index < tokens.length) {
    const token = tokens[index];
    if (typeof token === 'string') { command = token; index++; }
    if (command === 'Z') {
      if (index !== tokens.length) throw invalid();
      trace([current, start]);
      return;
    }
    const line = [current];
    if (command === 'L') line.push(point());
    else if (command === 'Q') flatten([current, point(), point()], line);
    else if (command === 'C') flatten([current, point(), point(), point()], line);
    else throw invalid();
    trace(line);
    current = line.at(-1);
  }
}

/**
 * @param {string[]} strokes
 * @param {{x:number,y:number,width:number,height:number}} rect
 * @returns {{x:number,y:number}[][]} Physical, absolute, integer screen points.
 */
export function planStrokes(strokes, rect) {
  if (!Array.isArray(strokes) || !strokes.length) throw Error('绘制至少需要一笔');
  // Match desktop-capture's physical image bounds. Reject fabricated geometry
  // before subdivision or sampling, independently of the number of strokes.
  if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger) ||
      rect.width <= 0 || rect.height <= 0 || rect.width > 32768 || rect.height > 32768 ||
      rect.width * rect.height > 16_777_216 || rect.x < -2147483648 || rect.y < -2147483648 ||
      rect.x + rect.width > 2147483648 || rect.y + rect.height > 2147483648) throw Error('无效的窗口截图范围');
  const plan = [];
  for (const path of strokes) {
    if (typeof path !== 'string') throw invalid();
    const points = [];
    const emit = p => {
      const x = rect.x + Math.round(p.x), y = rect.y + Math.round(p.y);
      if (points.at(-1)?.x === x && points.at(-1).y === y) return;
      points.push({ x, y });
    };
    // Space mouse events by arc length. Always retain command endpoints and
    // reinsert fine geometry where a regular sample would cut across a bend.
    const trace = line => {
      const length = line.reduce((sum, p, i) => i ? sum + distance(line[i - 1], p) : 0, 0);
      if (!length) return;
      const steps = Math.ceil(length / 5.5);
      let index = 1, travelled = 0, last = line[0];
      for (let i = 1; i <= steps; i++) {
        const goal = length * i / steps;
        const begin = index;
        while (index < line.length - 1 && travelled + distance(line[index - 1], line[index]) < goal) {
          travelled += distance(line[index - 1], line[index]);
          index++;
        }
        const a = line[index - 1], b = line[index];
        const p = i === steps ? line.at(-1) : interpolate(a, b, (goal - travelled) / distance(a, b));
        const skipped = line.slice(begin, index);
        if (skipped.some(v => deviation(v, last, p) > 0.35)) skipped.forEach(emit);
        emit(p);
        last = p;
      }
    };
    parseStroke(path, rect, emit, trace);
    if (points.length < 2) throw Error('每笔至少需要两个不同的像素位置');
    plan.push(points);
  }
  return plan;
}
