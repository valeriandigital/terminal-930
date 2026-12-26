// The pencil's strokes (#100). A stroke is saved as [time, price] pairs; these pure functions thin the
// points the pointer reported, in pixels, before they are saved.

export const PENCIL = { step: 1.5, tolerance: 0.4, max: 800, minSize: 3 };

/** Averages each point with its neighbours: the pointer moves in whole pixels, which draws a staircase. */
export function smoothStroke(xy, passes = 2) {
  let out = xy;
  for (let n = 0; n < passes && out.length > 2; n++) {
    const a = out;
    out = a.map((p, i) => (i === 0 || i === a.length - 1 ? p
      : [(a[i - 1][0] + 2 * p[0] + a[i + 1][0]) / 4, (a[i - 1][1] + 2 * p[1] + a[i + 1][1]) / 4]));
  }
  return out;
}

const distance = (p, a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
};

/**
 * Indexes of the points to keep so that no dropped point is further than `tolerance` px from the line
 * through the kept ones (Ramer-Douglas-Peucker). The first and last points always stay.
 */
export function keepPoints(xy, tolerance = PENCIL.tolerance) {
  const n = xy.length;
  if (n < 3) return xy.map((_, i) => i);
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [from, to] = stack.pop();
    let far = -1, max = tolerance;
    for (let i = from + 1; i < to; i++) {
      const d = distance(xy[i], xy[from], xy[to]);
      if (d > max) { max = d; far = i; }
    }
    if (far > 0) { keep[far] = 1; stack.push([from, far], [far, to]); }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

/** keepPoints with a rising tolerance until at most `max` points are left. */
export function thinStroke(xy, max = PENCIL.max) {
  let tolerance = PENCIL.tolerance, kept = keepPoints(xy, tolerance);
  while (kept.length > max) kept = keepPoints(xy, (tolerance *= 1.6));
  return kept;
}

/** The size in px of the box around the points: a press without a real move draws nothing. */
export function strokeExtent(xy) {
  const xs = xy.map((p) => p[0]), ys = xy.map((p) => p[1]);
  const span = (a) => a.reduce((m, v) => Math.max(m, v), -Infinity) - a.reduce((m, v) => Math.min(m, v), Infinity);
  return Math.max(span(xs), span(ys));
}
