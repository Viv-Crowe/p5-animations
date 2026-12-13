// Geometry for the body silhouette.
//
// The body is a set of convex parts:
//   { type: "capsule", a, b, r }   limb or neck: a segment with rounded ends
//   { type: "circle",  c, r }      head
//   { type: "poly",    points, r } torso: convex polygon grown outward by r (rounded corners)
//
// Each part has a signed distance function (negative inside). Blending them with a
// smooth minimum gives one soft body; marching squares traces its outline as closed polygons.
// Each part also gives a convex vertex list for its Matter collider.

// ---- Collider vertices -------------------------------------------------------

export function circlePoints(c, r, sides = 24) {
  return Array.from({ length: sides }, (_, i) => {
    const t = (i / sides) * Math.PI * 2;
    return { x: c.x + Math.cos(t) * r, y: c.y + Math.sin(t) * r };
  });
}

export function capsulePoints(a, b, r, segsPerEnd = 8) {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < 1e-3) return circlePoints(a, r, segsPerEnd * 2);
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  const pts = [];
  // Half circle round b, then half circle round a
  for (let i = 0; i <= segsPerEnd; i++) {
    const t = angle - Math.PI / 2 + (i / segsPerEnd) * Math.PI;
    pts.push({ x: b.x + Math.cos(t) * r, y: b.y + Math.sin(t) * r });
  }
  for (let i = 0; i <= segsPerEnd; i++) {
    const t = angle + Math.PI / 2 + (i / segsPerEnd) * Math.PI;
    pts.push({ x: a.x + Math.cos(t) * r, y: a.y + Math.sin(t) * r });
  }
  return pts;
}

// Convex hull (Andrew's monotone chain). Returns points in order, no repeats.
export function convexHull(points) {
  const pts = [...points].sort((p, q) => p.x - q.x || p.y - q.y);
  if (pts.length < 3) return pts;
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower = [];
  for (const pt of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], pt) <= 0) lower.pop();
    lower.push(pt);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const pt = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], pt) <= 0) upper.pop();
    upper.push(pt);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

export function polygonArea(points) {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

// Convex polygon with corners rounded by radius r (Minkowski sum with a circle).
export function roundedPolyPoints(points, r, sidesPerCorner = 16) {
  return convexHull(points.flatMap((pt) => circlePoints(pt, r, sidesPerCorner)));
}

export function partColliderPoints(part) {
  if (part.type === "capsule") return capsulePoints(part.a, part.b, part.r);
  if (part.type === "circle") return circlePoints(part.c, part.r);
  return roundedPolyPoints(part.points, part.r);
}

// ---- Signed distance ---------------------------------------------------------

function distToSegment(x, y, a, b) {
  const abx = b.x - a.x, aby = b.y - a.y;
  const lenSq = abx * abx + aby * aby;
  const t = lenSq > 0 ? Math.max(0, Math.min(1, ((x - a.x) * abx + (y - a.y) * aby) / lenSq)) : 0;
  return Math.hypot(x - (a.x + abx * t), y - (a.y + aby * t));
}

function insidePolygon(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function partDistance(part, x, y) {
  if (part.type === "capsule") return distToSegment(x, y, part.a, part.b) - part.r;
  if (part.type === "circle") return Math.hypot(x - part.c.x, y - part.c.y) - part.r;
  const pts = part.points;
  let d = Infinity;
  for (let i = 0; i < pts.length; i++) d = Math.min(d, distToSegment(x, y, pts[i], pts[(i + 1) % pts.length]));
  return (insidePolygon(x, y, pts) ? -d : d) - part.r;
}

// Polynomial smooth minimum: like min(a, b) but blends within k of the seam.
function smoothMin(a, b, k) {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

// Signed distance to the whole body. blend = 0 gives the exact union of the parts.
export function bodyDistance(parts, x, y, blend = 0) {
  let d = Infinity;
  for (const part of parts) d = smoothMin(d, partDistance(part, x, y), blend);
  return d;
}

// Outward direction of the body surface at (x, y), from the distance field's gradient.
export function bodyNormal(parts, x, y, blend = 0) {
  const e = 0.5;
  const nx = bodyDistance(parts, x + e, y, blend) - bodyDistance(parts, x - e, y, blend);
  const ny = bodyDistance(parts, x, y + e, blend) - bodyDistance(parts, x, y - e, blend);
  const len = Math.hypot(nx, ny);
  return len > 1e-9 ? { x: nx / len, y: ny / len } : { x: 0, y: -1 };
}

// ---- Outline -----------------------------------------------------------------

function partBounds(part) {
  const pts = part.type === "capsule" ? [part.a, part.b] : part.type === "circle" ? [part.c] : part.points;
  const xs = pts.map((pt) => pt.x), ys = pts.map((pt) => pt.y);
  return {
    minX: Math.min(...xs) - part.r, maxX: Math.max(...xs) + part.r,
    minY: Math.min(...ys) - part.r, maxY: Math.max(...ys) + part.r,
  };
}

// Marching-squares segments for each case (bit 8 = top-left inside, 4 = top-right,
// 2 = bottom-right, 1 = bottom-left). Edges: T, R, B, L. Saddles 5 and 10 are resolved below.
const CASES = {
  1: [["L", "B"]], 2: [["B", "R"]], 3: [["L", "R"]], 4: [["T", "R"]],
  6: [["T", "B"]], 7: [["L", "T"]], 8: [["L", "T"]], 9: [["T", "B"]],
  11: [["T", "R"]], 12: [["L", "R"]], 13: [["B", "R"]], 14: [["L", "B"]],
};

// Trace the body outline as closed polygons, smoothed with Chaikin's corner cutting.
// cell: grid spacing in px (smaller = more accurate, slower).
export function traceOutline(parts, { cell = 6, blend = 0, smoothing = 2 } = {}) {
  if (parts.length === 0) return [];

  const b = parts.map(partBounds).reduce((acc, pb) => ({
    minX: Math.min(acc.minX, pb.minX), maxX: Math.max(acc.maxX, pb.maxX),
    minY: Math.min(acc.minY, pb.minY), maxY: Math.max(acc.maxY, pb.maxY),
  }));
  // Margin so the grid border is always outside the body and every loop closes
  const pad = blend + cell * 2;
  const x0 = b.minX - pad, y0 = b.minY - pad;
  const nx = Math.ceil((b.maxX + pad - x0) / cell) + 1;
  const ny = Math.ceil((b.maxY + pad - y0) / cell) + 1;

  const v = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) v[j * nx + i] = bodyDistance(parts, x0 + i * cell, y0 + j * cell, blend);
  }
  const val = (i, j) => v[j * nx + i];

  // Where the outline crosses each grid edge, keyed so neighbouring cells share points
  const points = new Map();
  function edgePoint(key, i0, j0, i1, j1) {
    if (!points.has(key)) {
      const a = val(i0, j0), c = val(i1, j1);
      const t = a / (a - c);
      points.set(key, { x: x0 + (i0 + (i1 - i0) * t) * cell, y: y0 + (j0 + (j1 - j0) * t) * cell });
    }
    return key;
  }

  const segments = [];
  for (let j = 0; j < ny - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const tl = val(i, j), tr = val(i + 1, j), br = val(i + 1, j + 1), bl = val(i, j + 1);
      const index = (tl < 0 ? 8 : 0) | (tr < 0 ? 4 : 0) | (br < 0 ? 2 : 0) | (bl < 0 ? 1 : 0);
      if (index === 0 || index === 15) continue;

      const edge = {
        T: () => edgePoint(`h${i},${j}`, i, j, i + 1, j),
        R: () => edgePoint(`v${i + 1},${j}`, i + 1, j, i + 1, j + 1),
        B: () => edgePoint(`h${i},${j + 1}`, i, j + 1, i + 1, j + 1),
        L: () => edgePoint(`v${i},${j}`, i, j, i, j + 1),
      };

      let pairs = CASES[index];
      if (index === 5 || index === 10) {
        const centreInside = (tl + tr + br + bl) / 4 < 0;
        const cutTlBr = (index === 5) === centreInside; // which diagonal's corners get cut off
        pairs = cutTlBr ? [["L", "T"], ["B", "R"]] : [["T", "R"], ["L", "B"]];
      }
      for (const [e1, e2] of pairs) segments.push([edge[e1](), edge[e2]()]);
    }
  }

  // Stitch segments into loops: every crossing point is shared by exactly two segments
  const byPoint = new Map();
  segments.forEach(([k1, k2], s) => {
    for (const k of [k1, k2]) {
      if (!byPoint.has(k)) byPoint.set(k, []);
      byPoint.get(k).push(s);
    }
  });
  const used = new Uint8Array(segments.length);
  const loops = [];
  for (let s = 0; s < segments.length; s++) {
    if (used[s]) continue;
    used[s] = 1;
    const [start, second] = segments[s];
    const loop = [points.get(start)];
    let cur = second;
    while (cur !== start) {
      loop.push(points.get(cur));
      const next = byPoint.get(cur).find((n) => !used[n]);
      if (next === undefined) break;
      used[next] = 1;
      const [k1, k2] = segments[next];
      cur = k1 === cur ? k2 : k1;
    }
    if (loop.length >= 3) loops.push(loop);
  }

  return loops.map((loop) => chaikin(loop, smoothing));
}

function chaikin(loop, iterations) {
  let pts = loop;
  for (let it = 0; it < iterations; it++) {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      out.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 });
      out.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
    }
    pts = out;
  }
  return pts;
}
