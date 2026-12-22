// Volume profile indicators: which bars become one profile (daily, weekly, month, targeted,
// wide, the US/EU/Asia clock sessions, custom blocks), and how the layer paints a profile
// (fixed-range colours, level lines, box, row layout).
// Run: node test/volume-profile-indicators.test.mjs
import assert from 'node:assert/strict';
import { periodKey, periodSpans, VolumeProfileLayer } from '../public/js/volume-profile-layer.js';
import { INDICATORS, indicatorLabel } from '../public/js/indicators.js';
import { visibleParams, renderSettingsInputs } from '../public/js/script-settings.js';
import { coerceParams } from '../public/js/script-sanitize.js';

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`  ok ${name}`); };

const DAY = 86400;
const day0 = Date.UTC(2026, 11, 7) / 1000; // Mon 7 Dec 2026
const bar = (i, hours = 1) => ({ time: day0 + i * hours * 3600, open: 1, high: 2, low: 1, close: 1.5, volume: 10 });
// 4 bars a day over 3 days (Mon, Tue, Wed).
const bars = [];
for (let d = 0; d < 3; d++) for (let h = 0; h < 4; h++) bars.push(bar(d * 24 + h));

ok('a session is a chart day, a week starts on Monday', () => {
  assert.equal(periodKey(day0, 'daily'), periodKey(day0 + 20 * 3600, 'daily'));
  assert.notEqual(periodKey(day0, 'daily'), periodKey(day0 + DAY, 'daily'));
  const sunday = day0 + 6 * DAY;
  assert.equal(periodKey(sunday, 'weekly'), periodKey(day0, 'weekly'), 'Sunday is still the Monday week');
  assert.notEqual(periodKey(day0 + 7 * DAY, 'weekly'), periodKey(day0, 'weekly'));
});

ok('targeted is one hour of chart time, wide is four, custom is len × unit', () => {
  assert.equal(periodKey(day0, 'targeted'), periodKey(day0 + 1800, 'targeted'));
  assert.notEqual(periodKey(day0, 'targeted'), periodKey(day0 + 3600, 'targeted'));
  assert.equal(periodKey(day0, 'wide'), periodKey(day0 + 3 * 3600, 'wide'));
  assert.notEqual(periodKey(day0, 'wide'), periodKey(day0 + 4 * 3600, 'wide'));
  // Custom blocks align to the epoch grid, so anchor the checks at an aligned block start.
  const block4d = Math.floor(day0 / (4 * DAY)) * 4 * DAY;
  assert.equal(periodKey(block4d, 'custom', 4 * DAY), periodKey(block4d + 3 * DAY, 'custom', 4 * DAY));
  assert.notEqual(periodKey(block4d, 'custom', 4 * DAY), periodKey(block4d + 4 * DAY, 'custom', 4 * DAY));
  assert.equal(periodKey(day0, 'custom', 6 * 3600), periodKey(day0 + 5 * 3600, 'custom', 6 * 3600));
  assert.notEqual(periodKey(day0, 'custom', 6 * 3600), periodKey(day0 + 6 * 3600, 'custom', 6 * 3600));
});

ok('targeted and wide scale up with the timeframe instead of shrinking to one bar', () => {
  // On a 1H chart the layer passes 12h for targeted and 48h for wide; without a blockSec the
  // 5m lengths (1h/4h) remain the fallback.
  const wideBlock = Math.floor(day0 / (48 * 3600)) * 48 * 3600;
  assert.equal(periodKey(day0, 'targeted', 12 * 3600), periodKey(day0 + 9 * 3600, 'targeted', 12 * 3600));
  assert.notEqual(periodKey(day0, 'targeted', 12 * 3600), periodKey(day0 + 12 * 3600, 'targeted', 12 * 3600));
  assert.equal(periodKey(wideBlock, 'wide', 48 * 3600), periodKey(wideBlock + 47 * 3600, 'wide', 48 * 3600));
  assert.notEqual(periodKey(wideBlock, 'wide', 48 * 3600), periodKey(wideBlock + 48 * 3600, 'wide', 48 * 3600));
});

ok('session spans cover each day of the range', () => {
  assert.deepEqual(periodSpans(bars, 0, bars.length - 1, 'daily'), [
    { i0: 0, i1: 3 }, { i0: 4, i1: 7 }, { i0: 8, i1: 11 },
  ]);
});

ok('a partial range keeps its partial first and last spans', () => {
  assert.deepEqual(periodSpans(bars, 2, 9, 'daily'), [
    { i0: 2, i1: 3 }, { i0: 4, i1: 7 }, { i0: 8, i1: 9 },
  ]);
});

ok('weekly spans group whole runs', () => {
  assert.deepEqual(periodSpans(bars, 0, bars.length - 1, 'weekly'), [{ i0: 0, i1: 11 }], 'three days, one week');
});

ok('junk input gives no spans', () => {
  assert.deepEqual(periodSpans([], 0, 5), []);
  assert.deepEqual(periodSpans([{ time: NaN }], 0, 0), []);
});

// --- clock sessions: US 09:30–16:00 New York, EU 08:00–16:00 London, Asia 08:00–15:00 Tokyo ---
const utc = (...a) => Date.UTC(...a) / 1000;

ok('the US session is 09:30–16:00 New York time, daylight-saving aware', () => {
  // Mon 7 Dec 2026 is EST (UTC-5): 14:30Z = 09:30 in, 13:30Z = 08:30 out, 21:00Z = 16:00 out.
  assert.notEqual(periodKey(utc(2026, 11, 7, 14, 30), 'us'), null);
  assert.equal(periodKey(utc(2026, 11, 7, 13, 30), 'us'), null);
  assert.equal(periodKey(utc(2026, 11, 7, 21, 0), 'us'), null);
  assert.notEqual(periodKey(utc(2026, 11, 7, 14, 30), 'us'), periodKey(utc(2026, 11, 8, 14, 30), 'us'));
  // EDT starts Sun 8 Mar 2026: Mon 9 Mar 13:30Z is already 09:30 EDT, but Fri 6 Mar 13:30Z is 08:30 EST.
  assert.notEqual(periodKey(utc(2026, 2, 9, 13, 30), 'us'), null);
  assert.equal(periodKey(utc(2026, 2, 6, 13, 30), 'us'), null);
});

ok('the EU session is 08:00–16:00 London time, daylight-saving aware', () => {
  // BST starts Sun 29 Mar 2026: Mon 30 Mar 07:00Z is 08:00 BST; Fri 27 Mar 07:00Z is 07:00 GMT.
  assert.notEqual(periodKey(utc(2026, 2, 30, 7, 0), 'eu'), null);
  assert.equal(periodKey(utc(2026, 2, 27, 7, 0), 'eu'), null);
  assert.notEqual(periodKey(utc(2026, 2, 27, 8, 0), 'eu'), null);
  assert.equal(periodKey(utc(2026, 2, 30, 15, 0), 'eu'), null, '16:00 BST is out');
});

ok('the Asia session is 08:00–15:00 Tokyo time (UTC+9, no DST)', () => {
  assert.notEqual(periodKey(utc(2026, 11, 7, 23, 0), 'asia'), null, 'Dec 8 08:00 JST');
  assert.equal(periodKey(utc(2026, 11, 7, 22, 0), 'asia'), null, 'Dec 8 07:00 JST');
  assert.equal(periodKey(utc(2026, 11, 8, 6, 0), 'asia'), null, 'Dec 8 15:00 JST is out');
  assert.notEqual(periodKey(utc(2026, 11, 7, 23, 0), 'asia'), periodKey(utc(2026, 11, 8, 23, 0), 'asia'));
});

ok('spans skip bars outside a clock session and break the run there', () => {
  const seq = [utc(2026, 11, 7, 14, 30), utc(2026, 11, 7, 15, 0), utc(2026, 11, 7, 21, 30), utc(2026, 11, 8, 14, 30)]
    .map((time) => ({ time, open: 1, high: 2, low: 1, close: 1.5, volume: 10 }));
  assert.deepEqual(periodSpans(seq, 0, 3, 'us'), [{ i0: 0, i1: 1 }, { i0: 3, i1: 3 }]);
});

// --- painting: a fake canvas records what the layer actually draws -------
// The fake bars all span 1..2 with volume, so every price row gets some volume.
const BASE_CFG = {
  mode: 'visible', period: 'daily', placement: 'right', rowMode: 'rows', rows: 10, ticks: 1,
  width: 30, va: 70, volume: 'updown', distribution: 'uniform', labels: true, showBox: false,
  box: '#8E8A82', up: '#34B886', down: '#EC5246', vaUp: '#26A69A', vaDown: '#EF5350',
  poc: true, pocColor: '#4FA3F7', vah: true, vahColor: '#26A69A', val: true, valColor: '#EF5350',
};
const REGION = { x: 100, maxW: 100, dir: -1, paneH: 400, boxX0: 0, boxX1: 100 };
function paintWith(cfgPatch) {
  const view = { bars, meta: { precision: 2 }, formatPrice: (p) => p.toFixed(2) };
  const layers = new VolumeProfileLayer(view, { ...BASE_CFG, ...cfgPatch });
  const calls = { rects: [], strokes: [], texts: [] };
  const ctx = {
    fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '', textBaseline: '',
    fillRect: (x, y, w, h) => calls.rects.push({ x, y, w, h, style: ctx.fillStyle }),
    beginPath() {}, moveTo() {}, lineTo() {},
    stroke: () => calls.strokes.push(ctx.strokeStyle),
    setLineDash() {},
    fillText: (tx) => calls.texts.push({ tx, style: ctx.fillStyle }),
  };
  const series = { priceToCoordinate: (p) => Math.round(1000 - p * 100) };
  layers.paint(ctx, series, 0, bars.length - 1, REGION);
  return calls;
}

ok('value-area rows use the va colours, the rest the plain up/down colours', () => {
  const { rects } = paintWith({});
  const styles = new Set(rects.map((r) => r.style));
  // #26A69A = (38,166,154) at 0.8 in the value area; #34B886 = (52,184,134) at 0.55 outside.
  assert.ok(styles.has('rgba(38, 166, 154, 0.8)'), `va up colour missing: ${[...styles].join(' ')}`);
  assert.ok(styles.has('rgba(52, 184, 134, 0.55)'), 'outside up colour missing');
});

ok('total mode draws every row in the up colour (alpha still follows the value area)', () => {
  const { rects } = paintWith({ volume: 'total' });
  const styles = new Set(rects.map((r) => r.style));
  assert.deepEqual([...styles].sort(), ['rgba(52, 184, 134, 0.55)', 'rgba(52, 184, 134, 0.8)']);
});

ok('poc/vah/val dashed levels and labels follow their toggles', () => {
  const on = paintWith({});
  assert.deepEqual(on.strokes, ['#4FA3F7', '#26A69A', '#EF5350']);
  assert.equal(on.texts.length, 3);
  assert.match(on.texts[0].tx, /^POC /);
  const off = paintWith({ poc: false, vah: false, val: false, labels: false });
  assert.deepEqual(off.strokes, []);
  assert.deepEqual(off.texts, []);
  const noLabels = paintWith({ labels: false });
  assert.equal(noLabels.strokes.length, 3, 'lines stay when only labels are off');
  assert.deepEqual(noLabels.texts, []);
});

ok('the histogram box is drawn first, and only when asked', () => {
  const off = paintWith({});
  assert.notEqual(off.rects[0].style, 'rgba(142, 138, 130, 0.08)');
  const on = paintWith({ showBox: true });
  assert.equal(on.rects[0].style, 'rgba(142, 138, 130, 0.08)');
  assert.equal(on.rects[0].y, 0);
  assert.equal(on.rects[0].h, REGION.paneH);
});

ok('ticks-per-row sizes rows by ticks instead of a row count', () => {
  const byRows = paintWith({ rows: 10 });
  const byTicks = paintWith({ rowMode: 'ticks', ticks: 5 }); // 5 ticks × 0.01 = 0.05 over 1..2 → 20 rows
  const rowCount = (c) => new Set(c.rects.map((r) => r.y)).size;
  assert.equal(rowCount(byRows), 10);
  assert.equal(rowCount(byTicks), 20);
});

ok('the legend lists only the core settings, not colours and toggles', () => {
  assert.equal(indicatorLabel(INDICATORS.vpvr, { params: {} }), 'VPVR 24 30 70 updown');
  assert.equal(indicatorLabel(INDICATORS.vps, { params: {} }), 'VP daily 24 30 70 updown');
});

ok('level labels default on for the visible-range profile, off for the session one', () => {
  const labelsDef = (type) => INDICATORS[type].params.find((p) => p.key === 'labels').def;
  assert.equal(labelsDef('vpvr'), true);
  assert.equal(labelsDef('vps'), false, 'a profile per period would tile the chart with text');
});

ok('the VP settings are sectioned on one page: session, profile, levels, colors', () => {
  const groupsOf = (type) => [...new Set(INDICATORS[type].params.map((p) => p.group))];
  assert.equal(groupsOf('vps').length, 4, 'session profile: Session/Profile/Levels/Colors sections');
  assert.equal(groupsOf('vpvr').length, 3, 'visible-range profile has no Session section');
  const period = INDICATORS.vps.params.find((p) => p.key === 'period');
  const unit = INDICATORS.vps.params.find((p) => p.key === 'customUnit');
  assert.equal(unit.group, period.group, 'custom length/unit live in the Session section');
  assert.ok(INDICATORS.vps.params.every((p) => p.group), 'every VP setting belongs to a section');
  assert.ok(INDICATORS.vps.params.every((p) => !p.tab), 'no VP setting is tabbed');
});

ok('every select option in the VP dialogs carries a hint subtitle', () => {
  for (const type of ['vpvr', 'vps']) for (const p of INDICATORS[type].params) {
    if (p.type !== 'select') continue;
    for (const o of p.options) assert.ok(p.optionHints?.[o], `${type}.${p.key}.${o} has no hint`);
  }
});

ok('the custom session length/unit only show while Custom is selected', () => {
  const params = INDICATORS.vps.params;
  const keys = (vals) => visibleParams(params, vals).map((p) => p.key);
  assert.ok(!keys({ period: 'daily' }).includes('customLen'));
  assert.ok(!keys({ period: 'us' }).includes('customUnit'));
  assert.ok(!keys({}).includes('customLen'), 'the default session hides them');
  assert.ok(keys({ period: 'custom' }).includes('customLen'));
  assert.ok(keys({ period: 'custom' }).includes('customUnit'));
  assert.ok(!renderSettingsInputs(params, { period: 'daily' }).includes('data-param="customLen"'));
  const html = renderSettingsInputs(params, { period: 'custom' });
  assert.ok(html.includes('data-param="customLen"') && html.includes('data-param="customUnit"'));
});

ok('clock sessions read the true UTC instant of chart-time bars', () => {
  const wall = (h) => Date.UTC(2026, 11, 7, h, 30) / 1000;
  const stock = (h) => ({ time: wall(h), utcTime: wall(h) + 5 * 3600, open: 1, high: 2, low: 1, close: 1.5, volume: 10 });
  // Chart time is the exchange wall clock written as UTC; utcTime is the true instant.
  // 09:30 wall is the New York open (in), 15:30 in, 16:30 out. Treating wall time as UTC
  // would shift everything by the offset and profile the wrong bars.
  const bs = [stock(8), stock(9), stock(15), stock(16)];
  assert.deepEqual(periodSpans(bs, 0, 3, 'us'), [{ i0: 1, i1: 2 }]);
  const bare = bs.map((b) => ({ time: b.time, open: 1, high: 2, low: 1, close: 1.5, volume: 10 }));
  assert.deepEqual(periodSpans(bare, 0, 3, 'us', undefined, (b) => b.time + 5 * 3600), [{ i0: 1, i1: 2 }], 'view.utcAt conversion path');
});

ok('monthly spans split at calendar months', () => {
  const jan = Date.UTC(2027, 0, 15) / 1000;
  const one = (time) => ({ time, open: 1, high: 2, low: 1, close: 1.5, volume: 10 });
  assert.notEqual(periodKey(day0, 'month'), periodKey(jan, 'month'));
  assert.deepEqual(periodSpans([one(day0), one(jan)], 0, 1, 'month'), [{ i0: 0, i1: 0 }, { i0: 1, i1: 1 }]);
});

ok('saved period values migrate instead of silently resetting', () => {
  const ps = INDICATORS.vps.params;
  assert.equal(coerceParams({ period: 'week' }, ps).period, 'weekly');
  assert.equal(coerceParams({ period: 'session' }, ps).period, 'daily');
  assert.equal(coerceParams({ period: 'month' }, ps).period, 'month');
});

// --- draw(): fake chart harness over the layer's frame path -------------------
function drawProfile({ bars: bs, cfg, visible, tfSec = 3600, utcAt }) {
  const calls = { rects: [], strokes: [], texts: [] };
  const ctx = {
    fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '', textBaseline: '',
    fillRect: (x, y, w, h) => calls.rects.push({ x, y, w, h, style: ctx.fillStyle }),
    beginPath() {}, moveTo() {}, lineTo() {},
    stroke: () => calls.strokes.push(ctx.strokeStyle),
    setLineDash() {},
    fillText: (tx) => calls.texts.push({ tx, style: ctx.fillStyle }),
  };
  const coord = (p) => Math.round(1000 - p * 100);
  const view = { bars: bs, meta: { precision: 2 }, tf: { sec: tfSec }, formatPrice: (p) => p.toFixed(2), main: { priceToCoordinate: coord }, utcAt };
  const ts = { getVisibleLogicalRange: () => visible, logicalToCoordinate: (i) => (i - visible.from) * 10, width: () => 1000 };
  const chart = { timeScale: () => ts, panes: () => [{ getHeight: () => 400 }] };
  const layer = new VolumeProfileLayer(view, cfg);
  // The attached anchor carries no data (its priceToCoordinate is always null, like the real
  // anchor series): drawing must convert through view.main instead.
  layer.attached({ chart, series: { priceToCoordinate: () => null }, requestUpdate: () => {} });
  layer.draw({ useMediaCoordinateSpace: (fn) => fn({ context: ctx, mediaSize: { width: 1000, height: 400 } }) });
  return calls;
}
const spanBar = (time) => ({ time, open: 1, high: 2, low: 1, close: 1.5, volume: 10 });

ok('draw expands to the whole clock session containing the visible range', () => {
  const wall = (h) => Date.UTC(2026, 11, 7, h, 30) / 1000;
  const bs = [];
  for (let h = 8; h <= 17; h++) bs.push(spanBar(wall(h)));
  // Visible range is only the 09:30 wall bar (the New York open, EST): with the UTC conversion
  // it profiles the whole session; treating wall time as UTC it would draw nothing.
  const calls = drawProfile({
    bars: bs, visible: { from: 1, to: 1 }, utcAt: (t) => t + 5 * 3600,
    cfg: { ...BASE_CFG, mode: 'period', period: 'us', vah: false, val: false, labels: false },
  });
  assert.ok(calls.rects.length > 0, 'session profile drawn');
  assert.deepEqual(calls.strokes, ['#4FA3F7'], 'one whole-session profile (POC line only)');
});

ok('draw scales targeted blocks to the timeframe (12 bars on 1H)', () => {
  const bs = Array.from({ length: 30 }, (_, i) => spanBar(day0 + i * 3600));
  const calls = drawProfile({
    bars: bs, visible: { from: 5, to: 24 },
    cfg: { ...BASE_CFG, mode: 'period', period: 'targeted', vah: false, val: false, labels: false },
  });
  assert.equal(calls.strokes.length, 3, 'three 12-hour blocks over the expanded range');
});

ok('US, EU and Asia sessions give one profile per bar on daily charts', () => {
  const day = 86400, t0 = Date.UTC(2026, 2, 2, 5) / 1000; // Monday 2 Mar 2026, 00:00 New York
  for (const p of ['us', 'eu', 'asia']) {
    const keys = [0, 1, 2].map((i) => periodKey(t0 + i * day, p, undefined, day));
    assert.ok(keys.every((k) => k !== null), p + ' keeps every daily bar');
    assert.equal(new Set(keys).size, 3, p + ' gives each daily bar its own profile');
  }
});

console.log(`volume-profile-indicators: ${n} checks passed`);
