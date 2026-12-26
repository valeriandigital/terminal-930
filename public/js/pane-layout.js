// Heights and order of the indicator panes (issue #105) as plain values, unit-tested without the
// chart (test/pane-layout.test.mjs). A pane's size is saved as its height divided by the price
// pane's height, so it means the same in a small window and a large one.

/** The size of an indicator pane nobody has resized: 15% of the price pane's height. */
export const PANE_DEFAULT = 0.15;
/** The chart library's stretch factor for the price pane; indicator panes get size × this. */
export const MAIN_STRETCH = 2;
/** The stretch factor of a pane folded away while another one is maximized (0 for all would divide by zero). */
export const FOLDED = 0.0001;

/** A saved pane size, checked: a number from 0.02 to 20, else undefined (the default size). */
export const paneSize = (v) => (Number.isFinite(v) && v >= 0.02 && v <= 20 ? Math.round(v * 1000) / 1000 : undefined);

/**
 * The indicators with `id` moved one pane up (dir -1) or down (dir 1), or null when it can't move.
 * `paneIds` are the ids with a pane of their own, top to bottom; only those two swap places, so the
 * order of the lines on the price pane stays.
 */
export function movePane(indicators, paneIds, id, dir) {
  const k = paneIds.indexOf(id);
  const other = paneIds[k + dir];
  if (k < 0 || other === undefined) return null;
  const a = indicators.findIndex((i) => i.id === id), b = indicators.findIndex((i) => i.id === other);
  if (a < 0 || b < 0) return null;
  const out = [...indicators];
  [out[a], out[b]] = [out[b], out[a]];
  return out;
}

/**
 * What a drag of a pane separator changed. `before` and `after`: { main, panes: [{ id, factor }] },
 * stretch factors with the panes top to bottom. Null when nothing moved; else the new size of every
 * pane, and the id whose top edge was dragged (the lower of the two panes that changed): its size
 * becomes the size of the next indicator added.
 */
export function resizedPanes(before, after) {
  if (!before || !(after.main > 0)) return null;
  const was = new Map(before.panes.map((p) => [p.id, p.factor]));
  let dragged = null;
  for (const p of after.panes) if (was.has(p.id) && Math.abs(was.get(p.id) - p.factor) > 1e-6) dragged = p.id;
  if (!dragged) return null;
  return { dragged, sizes: new Map(after.panes.map((p) => [p.id, paneSize(p.factor / after.main)])) };
}
