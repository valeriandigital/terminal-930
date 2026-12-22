// Real declared settings: grouping/HTML, native values, keyboard behavior, and chart save/reset path.
// Run directly: node test/script-settings.test.mjs (no DOM, package installation or chart required).
import assert from 'node:assert/strict';
import { positionSettingsPanel, readSettingsInput, renderSettingsInputs, settingsKeydown, settingsLayout, visibleParams } from '../public/js/script-settings.js';
import { normalizeColorInput } from '../public/js/script-sanitize.js';

let count = 0;
const ok = (name, test) => { test(); count++; console.log(`  ok ${name}`); };
const occurrences = (html, text) => html.split(text).length - 1;
const params = [
  { key: 'showBoxes', label: 'Show Boxes', type: 'bool', def: true, group: 'KILLZONES' },
  { key: 'asiaOn', label: 'ASIA', type: 'bool', def: true, group: 'KILLZONES', inline: 'asia' },
  { key: 'asiaColor', label: 'ASIA Color', type: 'color', def: '#000000', group: 'KILLZONES', inline: 'asia', hideLabel: true, tooltip: 'Independent ASIA color' },
  { key: 'asiaStart', label: 'ASIA Start', type: 'time', def: '20:00', group: 'KILLZONES', inline: 'asia', hideLabel: true },
  { key: 'asiaEnd', label: 'ASIA End', type: 'time', def: '00:00', group: 'KILLZONES', inline: 'asia', hideLabel: true },
  { key: 'openingRows', label: 'Opening prices', type: 'textarea', def: '0930, blue, NY Open\n// 0000, yellow, Midnight', group: 'OPENING PRICES', tooltip: 'HHMM, color, name; // comments are ignored' },
  { key: 'timezone', label: 'Time zone', type: 'select', def: 'America/New_York', options: ['America/New_York', 'Asia/Shanghai'], group: 'GLOBAL' },
];

ok('legacy params stay flat and retain declaration order', () => {
  const plain = params.map(({ group, inline, ...p }) => p);
  const layout = settingsLayout(plain);
  assert.equal(layout.grouped, false);
  assert.deepEqual(layout.sections[0].rows.map((r) => r.params[0].key), plain.map((p) => p.key));
  const html = renderSettingsInputs(plain);
  assert.equal(occurrences(html, '<fieldset'), 0);
  assert.equal(occurrences(html, 'data-param='), plain.length);
});

ok('group headings and inline controls use first-declaration order', () => {
  const layout = settingsLayout(params);
  assert.equal(layout.grouped, true);
  assert.deepEqual(layout.sections.map((g) => g.group), ['KILLZONES', 'OPENING PRICES', 'GLOBAL']);
  assert.deepEqual(layout.sections[0].rows.map((r) => r.params.map((p) => p.key)), [['showBoxes'], ['asiaOn', 'asiaColor', 'asiaStart', 'asiaEnd']]);
  const html = renderSettingsInputs(params);
  assert.equal(occurrences(html, '<fieldset'), 3);
  assert.equal(occurrences(html, '<legend>'), 3);
  assert.equal(occurrences(html, 'ss-row ss-inline'), 1);
});

ok('reused inline ids never join controls across groups', () => {
  const input = [params[1], { ...params[2], group: 'PIVOTS' }, params[3]];
  const layout = settingsLayout(input);
  assert.deepEqual(layout.sections.map((s) => s.rows[0].params.length), [2, 1]);
  assert.equal(input[0], params[1]); // no mutation/replacement of the declared params
  assert.equal(input[0].inline, 'asia');
});

ok('an inline-only script opts into wrapping rows without an empty heading', () => {
  const input = params.slice(1, 5).map(({ group, ...p }) => p);
  assert.equal(settingsLayout(input).grouped, true);
  const html = renderSettingsInputs(input);
  assert.ok(html.includes('ss-ungrouped'));
  assert.equal(occurrences(html, '<legend>'), 0);
});

ok('hidden inline labels retain unique accessible names and tooltip descriptions', () => {
  const html = renderSettingsInputs(params);
  for (const label of ['ASIA Color', 'ASIA Start', 'ASIA End']) {
    assert.ok(html.includes(`aria-label="${label}"`));
    assert.ok(/class="ss-label ss-sr-only" id="study-setting-\d+-lbl">/.test(html) && html.includes(`-lbl">${label}</span>`));
  }
  assert.ok(html.includes('aria-describedby="study-setting-2-hint"'));
  assert.ok(html.includes('id="study-setting-2-hint">Independent ASIA color</span>'));
  assert.ok(html.includes('title="Independent ASIA color"'));
});

ok('all metadata, saved values and option labels are escaped, including textarea closers', () => {
  const evil = '\"><img src=x onerror=alert(1)>';
  const html = renderSettingsInputs([
    { key: evil, label: evil, def: evil, type: 'text', group: evil, tooltip: evil },
    { key: 'rows', label: evil, def: '</textarea><script>bad()</script>', type: 'textarea', group: evil },
    { key: 'mode', label: evil, def: evil, type: 'select', options: [evil], group: evil },
  ], {}, { optionLabel: () => evil });
  for (const forbidden of ['<img', '<script>', '<legend>\">']) assert.ok(!html.includes(forbidden));
  assert.ok(html.includes('&lt;/textarea&gt;&lt;script&gt;bad()&lt;/script&gt;'));
  assert.ok(html.includes('data-param="&quot;&gt;&lt;img'));
  assert.equal(occurrences(html, '</textarea>'), 1);
});

ok('built-in option translations retain the original saved option values', () => {
  const html = renderSettingsInputs([{ key: 'source', label: 'Source', type: 'select', def: 'close', options: ['open', 'close'] }], {}, { optionLabel: (_p, value) => ({ open: 'Open translated', close: 'Close translated' })[value] });
  // The custom dropdown carries the saved value in its hidden input and the translated label
  // on the button and on the selected option (which wears the check mark class).
  assert.ok(html.includes('<input type="hidden" data-param="source" value="close">'));
  assert.ok(/<span class="ss-select-value" id="[^"]+">Close translated<\/span>/.test(html));
  assert.ok(html.includes('data-value="close" aria-selected="true"'));
  assert.ok(html.includes('>Close translated</span>'));
});

ok('conditional fields and hints ignore prototype-chain keys', () => {
  const ps = [
    { key: 'toString', label: 'Mode', type: 'select', def: 'x', options: ['x', 'y'] },
    { key: 'dep', label: 'Dep', def: 1, when: { key: 'toString', value: 'x' } },
  ];
  assert.deepEqual(visibleParams(ps, {}).map((p) => p.key), ['toString', 'dep'], 'inherited toString must not hide the conditional field');
  assert.deepEqual(visibleParams(ps, { toString: 'y' }).map((p) => p.key), ['toString']);
  const html = renderSettingsInputs([{ key: 's', label: 'S', type: 'select', def: 'toString', options: ['toString', 'constructor'] }], {});
  assert.ok(!html.includes('<small>'), 'inherited optionHints must not render as hints');
});

ok('select option hints render as descriptions under the option names', () => {
  const html = renderSettingsInputs([{ key: 's', label: 'S', type: 'select', def: 'a', options: ['a', 'b'], optionHints: { a: 'First hint' } }], {});
  assert.ok(html.includes('<small>First hint</small>'));
  assert.equal(occurrences(html, '<small>'), 1, 'options without a hint get no subtitle');
});

ok('native swatches retain main hex normalization and fall back to the normalized declared default', () => {
  const p = [{ key: 'c', label: 'Color', type: 'color', def: '#AaBBcC' }];
  assert.ok(renderSettingsInputs(p, { c: ' #Ab12Ef ' }, { normalizeColorInput }).includes('value="#ab12ef"'));
  assert.ok(renderSettingsInputs(p, { c: 'green' }, { normalizeColorInput }).includes('value="#aabbcc"'));
  assert.ok(renderSettingsInputs([{ ...p[0], def: '#000000' }]).includes('value="#000000"'));
  assert.ok(renderSettingsInputs([{ ...p[0], def: 'bad' }]).includes('value="#000000"'));
});

ok('native HH:MM controls have minute precision, not a datetime or timezone conversion', () => {
  const html = renderSettingsInputs(params);
  assert.equal(occurrences(html, 'type="time"'), 2);
  assert.equal(occurrences(html, 'step="60" required'), 2);
  assert.ok(html.includes('value="20:00"'));
  assert.ok(html.includes('value="00:00"'));
  assert.ok(!html.includes('datetime'));
});

ok('textarea preserves real multiline values and text is bounded to 1000 characters', () => {
  const html = renderSettingsInputs(params);
  assert.ok(html.includes('rows="4" spellcheck="false">0930, blue, NY Open\n// 0000, yellow, Midnight</textarea>'));
  const long = renderSettingsInputs([{ key: 't', type: 'textarea', def: 'x'.repeat(1100) }, { key: 's', type: 'text', def: 'y'.repeat(1100) }]);
  assert.ok(long.includes('x'.repeat(1000)) && !long.includes('x'.repeat(1001)));
  assert.ok(long.includes('y'.repeat(1000)) && !long.includes('y'.repeat(1001)));
  assert.equal(occurrences(long, 'maxlength="1000"'), 2);
});

ok('false and zero values survive rendering instead of falling back to defaults', () => {
  const html = renderSettingsInputs([{ key: 'on', label: 'On', type: 'bool', def: true }, { key: 'n', label: 'N', def: 5, min: 0, max: 10, step: 1 }], { on: false, n: 0 });
  assert.ok(!html.includes(' checked'));
  assert.ok(html.includes('value="0" min="0" max="10" step="1"'));
});

ok('checkbox and select edits use booleans and declared options', () => {
  assert.equal(readSettingsInput(params[0], { checked: false }), false);
  assert.equal(readSettingsInput(params[6], { value: 'Asia/Shanghai' }), 'Asia/Shanghai');
  assert.equal(readSettingsInput(params[6], { value: 'not an option' }), undefined);
});

ok('time edits accept exactly HH:MM with valid hour/minute limits', () => {
  for (const value of ['00:00', '09:30', '23:59']) assert.equal(readSettingsInput(params[3], { value }), value);
  for (const value of ['', '9:30', '24:00', '12:60', '09:30:00', '2026-11-29T09:30', ' 09:30', 'NaN']) assert.equal(readSettingsInput(params[3], { value }), undefined);
});

ok('color edits are normalized without replacing invalid edits with a fallback', () => {
  assert.equal(readSettingsInput(params[2], { value: '#c0ffee' }, { normalizeColorInput }), '#c0ffee');
  assert.equal(readSettingsInput(params[2], { value: 'bogus' }, { normalizeColorInput }), undefined);
  assert.equal(readSettingsInput(params[2], { value: '#abc' }), undefined);
});

ok('numeric incomplete/nonfinite/out-of-bounds edits never become saved settings', () => {
  const p = { def: 3, min: 1, max: 5, step: 1 };
  for (const value of ['', ' ', 'NaN', 'Infinity', '1e309', '0', '6', 'oops']) assert.equal(readSettingsInput(p, { value }), undefined);
  assert.equal(readSettingsInput(p, { value: '2.6' }), 3);
  assert.equal(readSettingsInput({ ...p, step: 0.1 }, { value: '2.6' }), 2.6);
  assert.equal(readSettingsInput({ min: 0.5, max: 0.6, step: 1 }, { value: '0.55' }), undefined);
});

ok('textarea edits retain newlines/comments and obey the host text cap', () => {
  const text = '0930, blue, NY Open\n// comment\n1200, orange, Midday';
  assert.equal(readSettingsInput(params[5], { value: text }), text);
  assert.equal(readSettingsInput(params[5], { value: 'x'.repeat(2000) }).length, 1000);
  assert.equal(readSettingsInput(params[5], { value: 'x'.repeat(2000) }, { textLimit: 300 }).length, 300);
  assert.equal(readSettingsInput(params[5], { value: null }), undefined);
});

function keyEvent(key, target, shiftKey = false) {
  return { key, target, shiftKey, stopped: false, prevented: false, stopPropagation() { this.stopped = true; }, preventDefault() { this.prevented = true; } };
}

ok('Escape closes; typing, textarea Enter and native picker keys do not reach chart shortcuts', () => {
  const panel = { querySelectorAll: () => [] };
  let closes = 0;
  for (const key of ['Enter', 'Delete', 'Backspace', 'ArrowDown', ' ']) {
    const event = keyEvent(key, { tagName: 'TEXTAREA' });
    settingsKeydown(event, panel, () => closes++);
    assert.equal(event.stopped, true);
    assert.equal(event.prevented, false);
  }
  const event = keyEvent('Escape', {});
  settingsKeydown(event, panel, () => closes++);
  assert.equal(event.prevented, true);
  assert.equal(closes, 1);
});

ok('Tab and Shift+Tab wrap at the first/last enabled controls only', () => {
  let focused;
  const first = { focus() { focused = 'first'; } }, middle = {}, last = { focus() { focused = 'last'; } };
  const panel = { querySelectorAll: () => [first, middle, last, { disabled: true }, { hidden: true }, { type: 'hidden', focus() { focused = 'hidden-type'; } }, { closest: () => ({}), focus() { focused = 'in-hidden-menu'; } }] };
  const forward = keyEvent('Tab', last);
  settingsKeydown(forward, panel, () => {});
  assert.equal(focused, 'first');
  assert.equal(forward.prevented, true);
  const backward = keyEvent('Tab', first, true);
  settingsKeydown(backward, panel, () => {});
  assert.equal(focused, 'last');
  assert.equal(backward.prevented, true);
  const internal = keyEvent('Tab', middle);
  settingsKeydown(internal, panel, () => {});
  assert.equal(internal.prevented, false);
});

ok('panel position clamps at a narrow/resized viewport and near its lower edge', () => {
  const panel = { style: {}, offsetWidth: 296, offsetHeight: 300 };
  const anchor = { getBoundingClientRect: () => ({ left: 900, bottom: 800 }) };
  positionSettingsPanel(panel, anchor, { width: 320, height: 480 });
  assert.deepEqual(panel.style, { left: '12px', top: '168px' });
  panel.offsetWidth = 620;
  positionSettingsPanel(panel, anchor, { width: 1000, height: 900 });
  assert.deepEqual(panel.style, { left: '368px', top: '588px' });
});

// These tests deliberately use the real sanitizer, scriptDef mapping and chart handler, rather
// than a mock settings page. The only stubs are charts/DOM nodes/persistence outside this unit.
globalThis.window = new EventTarget();
const { ChartView, normalizeChartState, scriptDef, settingsOpen } = await import('../public/js/chart-view.js');
const { sanitizeResult } = await import('../public/js/script-sanitize.js');
const { INDICATORS, defaultParams, indicatorLabel } = await import('../public/js/indicators.js');
const { store } = await import('../public/js/util.js');
const result = sanitizeResult({
  meta: { name: 'ICT Kill Zones & Levels', short: 'KZP', overlay: true, inputsInLegend: false },
  inputs: params.map(({ label, ...p }) => ({ ...p, title: label })), plots: [],
}, { bars: 0 });
const def = scriptDef(result);

function chartView(definition = def, script = true) {
  const entry = { script, def: definition, inst: { id: 'study', type: script ? 'script' : 'ema', scriptId: 'local', params: {}, colors: {} }, series: [] };
  const name = { textContent: '' };
  entry.row = { querySelector: () => name };
  const v = Object.create(ChartView.prototype);
  v.live = new Map([['study', entry]]);
  v.bars = [{}];
  v.computes = 0; v.changes = 0; v.legends = 0; v.rebuilds = 0;
  v.computeAndSet = (e) => { assert.equal(e, entry); v.computes++; };
  v.updateLegend = () => v.legends++;
  v.rebuildSeries = () => v.rebuilds++;
  v.hooks = { onChange: (view) => { assert.equal(view, v); v.changes++; } };
  return { v, entry, name };
}
const control = (key, value, checked) => ({ dataset: { param: key }, value, checked, attributes: {}, setAttribute(key, value) { this.attributes[key] = value; } });

ok('sanitized worker metadata reaches actual script definitions and the grouped renderer', () => {
  assert.equal(def.inputsInLegend, false);
  assert.equal(def.params[2].key, 'asiaColor');
  for (const key of ['group', 'inline', 'hideLabel', 'tooltip']) assert.equal(def.params[2][key], params[2][key]);
  assert.equal(def.params[3].type, 'time');
  assert.equal(def.params[5].type, 'textarea');
  const html = renderSettingsInputs(def.params, {});
  assert.equal(occurrences(html, '<fieldset'), 3);
  assert.equal(occurrences(html, 'data-param='), params.length);
  assert.equal(def.plots.length, 0); // settings with no plots create no generated plot color options
});

ok('inputsInLegend false is opt-in; built-ins and legacy scripts retain their labels', () => {
  const { v, entry } = chartView();
  assert.equal(v.entryLabel(entry), 'KZP');
  const legacy = scriptDef(sanitizeResult({ meta: { name: 'Legacy', short: 'LEG' }, inputs: [{ title: 'Length', def: 5, type: 'number' }] }, { bars: 0 }));
  assert.equal(legacy.inputsInLegend, true);
  assert.equal(v.entryLabel({ def: legacy, inst: { params: { in0: 8 } } }), 'LEG 8');
  const builtin = { def: INDICATORS.ema, inst: { params: defaultParams('ema') } };
  assert.equal(v.entryLabel(builtin), indicatorLabel(builtin.def, builtin.inst));
});

ok('actual chart param events save native color/time/textarea/bool/select and request live reruns', () => {
  const { v, entry, name } = chartView();
  const edits = [control('asiaColor', '#c0ffee'), control('asiaStart', '21:15'), control('openingRows', '1000, #c0ffee, Custom\n// disabled'), control('asiaOn', '', false), control('timezone', 'Asia/Shanghai')];
  for (const input of edits) {
    v.onSettingsInput('study', input);
    assert.equal(input.attributes['aria-invalid'], 'false');
  }
  assert.deepEqual(entry.inst.params, { asiaColor: '#c0ffee', asiaStart: '21:15', openingRows: '1000, #c0ffee, Custom\n// disabled', asiaOn: false, timezone: 'Asia/Shanghai' });
  assert.equal(v.computes, edits.length);
  assert.equal(v.changes, edits.length);
  assert.equal(v.legends, edits.length);
  assert.equal(name.textContent, 'KZP');
});

ok('duplicate input/change events and incomplete times do not cause reruns or overwrite saved settings', () => {
  const { v, entry } = chartView();
  const input = control('asiaStart', '21:15');
  v.onSettingsInput('study', input);
  v.onSettingsInput('study', input);
  input.value = '24:00';
  v.onSettingsInput('study', input);
  assert.equal(entry.inst.params.asiaStart, '21:15');
  assert.equal(input.attributes['aria-invalid'], 'true');
  assert.equal(v.computes, 1);
  assert.equal(v.changes, 1);
  v.onSettingsInput('study', control('unknown', 'bad'));
  assert.equal(v.changes, 1);
});

ok('actual chart edit deduplication ignores inherited saved properties for valid keys', () => {
  const definition = scriptDef(sanitizeResult({ inputs: [{ key: 'toString', title: 'Text', type: 'text', def: 'default' }] }, { bars: 0 }));
  const { v, entry } = chartView(definition);
  entry.inst.params = Object.create({ toString: 'inherited' });
  v.onSettingsInput('study', control('toString', 'default'));
  assert.equal(v.changes, 0);
  assert.equal(Object.hasOwn(entry.inst.params, 'toString'), false);
  v.onSettingsInput('study', control('toString', 'saved'));
  v.onSettingsInput('study', control('toString', 'saved'));
  assert.equal(entry.inst.params.toString, 'saved');
  assert.equal(v.changes, 1);
});

ok('saved key normalization bounds values and excludes unsafe keys/nonfinite numbers', () => {
  const params = JSON.parse('{"__proto__":1,"constructor":2,"prototype":3,"bad.key":4}');
  Object.assign(params, { valid_key: 'x'.repeat(1001), toString: false, valueOf: 0, badNumber: Infinity });
  const result = normalizeChartState({ indicators: [{ type: 'script', scriptId: 'local', params }] });
  assert.deepEqual(result.indicators[0].params, { valid_key: 'x'.repeat(1000), toString: false, valueOf: 0 });
  const many = Object.fromEntries(Array.from({ length: 120 }, (_, i) => ['key' + i, i]));
  const bounded = normalizeChartState({ indicators: [{ type: 'script', scriptId: 'local', params: many }] });
  assert.equal(Object.keys(bounded.indicators[0].params).length, 100);
});

ok('real persisted keyed settings survive workspace storage/normalization and reset clears overrides', () => {
  const { v, entry } = chartView();
  v.onSettingsInput('study', control('asiaColor', '#c0ffee'));
  v.onSettingsInput('study', control('asiaStart', '21:15'));
  v.onSettingsInput('study', control('openingRows', '1000, blue, Test\n// comment'));
  const data = new Map();
  globalThis.localStorage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
  store.set('workspace', { charts: [{ indicators: [entry.inst] }] });
  const restored = normalizeChartState(store.get('workspace').charts[0]);
  assert.deepEqual(restored.indicators[0].params, entry.inst.params);
  entry.inst.colors.p0 = '#000000';
  v.resetIndicator('study');
  assert.deepEqual(entry.inst.params, {});
  assert.deepEqual(entry.inst.colors, {});
  assert.equal(v.rebuilds, 1);
  assert.equal(v.changes, 4);
  delete globalThis.localStorage;
});

ok('built-in numeric edits and reset keep the existing default-param/persistence path', () => {
  const { v, entry } = chartView(INDICATORS.ema, false);
  v.onSettingsInput('study', control('length', '34'));
  assert.equal(entry.inst.params.length, 34);
  v.resetIndicator('study');
  assert.deepEqual(entry.inst.params, defaultParams('ema'));
  assert.equal(v.rebuilds, 1);
});

ok('editable false is mapped and rejected by the actual plot color event path', () => {
  const plotDef = scriptDef(sanitizeResult({ meta: { name: 'Plots' }, plots: [{ title: 'Fixed', values: [], color: '#000000', editable: false }, { title: 'Editable', values: [], color: '#000000' }] }, { bars: 0 }));
  assert.equal(plotDef.plots[0].editable, false);
  assert.equal(plotDef.plots[1].editable, true);
  const { v, entry } = chartView(plotDef);
  const applied = [];
  entry.series = plotDef.plots.map((plot) => ({ plot, api: { applyOptions: (opts) => applied.push(opts) } }));
  v.onSettingsInput('study', { dataset: { color: 'p0' }, value: '#c0ffee' });
  assert.deepEqual(entry.inst.colors, {});
  assert.equal(v.changes, 0);
  v.onSettingsInput('study', { dataset: { color: 'p1' }, value: '#c0ffee' });
  assert.deepEqual(entry.inst.colors, { p1: '#c0ffee' });
  assert.deepEqual(applied, [{ color: '#c0ffee' }]);
  assert.equal(v.changes, 1);
});

ok('11 legacy Bar Count-style input keys/order and in7 native color remain unchanged', () => {
  const titles = ['Counting mode', 'Display at every X bars', 'Session preset', 'Custom reset hour', 'Custom reset minute', 'Start time (in the session time zone)', 'Label position', 'Label color', 'Label only the most recent N bars', 'Maximum number of labels', 'Custom IANA time zone (blank = Beijing)'];
  const defaults = ['Reset daily', 2, 'Auto (Beijing / US open)', 8, 0, '2026-01-01 09:30', 'Below', '#000000', 300, 150, ''];
  const legacy = scriptDef(sanitizeResult({ meta: { name: 'Bar Count', short: 'Bar Count' }, inputs: titles.map((title, i) => ({ title, def: defaults[i], type: i === 7 ? 'color' : typeof defaults[i] === 'number' ? 'number' : 'text' })) }, { bars: 0 }));
  assert.deepEqual(legacy.params.map((p) => p.key), Array.from({ length: 11 }, (_, i) => `in${i}`));
  assert.deepEqual(legacy.params.map((p) => p.label), titles);
  assert.equal(settingsLayout(legacy.params).grouped, false);
  const html = renderSettingsInputs(legacy.params);
  assert.equal(occurrences(html, 'data-param='), 11);
  assert.equal(occurrences(html, 'type="color"'), 1);
  assert.ok(html.includes('data-param="in7" aria-label="Label color" title="Label color" value="#000000"'));
  assert.ok(!html.includes('<fieldset'));
});

// Exercise openSettings itself with the real shared panel contract. These nodes capture HTML,
// focus and events only; real Chromium layout/native picker verification belongs to the E2E run.
const classes = new Set();
let initialFocuses = 0, restoredFocuses = 0;
const panel = {
  hidden: true, offsetWidth: 296, offsetHeight: 350, style: {}, attributes: {}, listeners: {}, innerHTML: '',
  classList: { toggle(name, on) { if (on) classes.add(name); else classes.delete(name); }, add(name) { classes.add(name); }, remove(name) { classes.delete(name); } },
  setAttribute(key, value) { this.attributes[key] = value; },
  addEventListener(key, fn) { this.listeners[key] = fn; },
  querySelector: () => ({ focus(opts) { assert.deepEqual(opts, { preventScroll: true }); initialFocuses++; } }),
  contains: () => false,
  getBoundingClientRect: () => ({ left: 12, top: 118 }),
  setPointerCapture() {},
};
const documentListeners = {};
globalThis.document = { getElementById: (id) => { assert.equal(id, 'ind-settings'); return panel; }, addEventListener: (key, fn) => { documentListeners[key] = fn; } };
window.innerWidth = 320; window.innerHeight = 480;
const anchor = { isConnected: true, focus() { restoredFocuses++; }, getBoundingClientRect: () => ({ left: 900, bottom: 800 }) };

ok('real openSettings renders metadata groups, native session row and textarea without any plot color controls', () => {
  const { v } = chartView();
  v.openSettings('study', anchor);
  assert.equal(settingsOpen(), true);
  assert.equal(panel.hidden, false);
  assert.equal(classes.has('script-settings-grouped'), true);
  assert.equal(panel.attributes.role, 'dialog');
  assert.equal(panel.attributes['aria-labelledby'], 'study-settings-title');
  assert.ok(panel.innerHTML.includes('id="study-settings-title">ICT Kill Zones &amp; Levels</div>'));
  assert.equal(occurrences(panel.innerHTML, 'data-param='), params.length);
  assert.equal(occurrences(panel.innerHTML, 'data-color='), 0);
  assert.equal(occurrences(panel.innerHTML, '<legend>'), 3);
  assert.equal(occurrences(panel.innerHTML, 'type="time"'), 2);
  assert.equal(occurrences(panel.innerHTML, '<textarea'), 1);
  assert.deepEqual(panel.style, { left: '12px', top: '118px' });
  assert.equal(initialFocuses, 1);
});

ok('actual resize handler repositions an open panel when the viewport narrows', () => {
  panel.style.left = '600px'; panel.style.top = '600px';
  window.dispatchEvent(new Event('resize'));
  assert.deepEqual(panel.style, { left: '12px', top: '118px' });
});

ok('actual panel Escape listener closes, stops shortcuts and returns focus to the trigger', () => {
  const event = keyEvent('Escape', {});
  panel.listeners.keydown(event);
  assert.equal(settingsOpen(), false);
  assert.equal(panel.hidden, true);
  assert.equal(event.stopped, true);
  assert.equal(event.prevented, true);
  assert.equal(restoredFocuses, 1);
});

ok('actual flat settings omit editable false/generated colors and reset grouped width on reuse', () => {
  const plotDef = scriptDef(sanitizeResult({ meta: { name: 'Plots' }, plots: [{ title: 'Fixed', values: [], color: '#000000', editable: false }, { title: 'Editable', values: [], color: '#000000' }] }, { bars: 0 }));
  plotDef.plots.push({ key: 'functionColor', title: 'Function color', colorFn: () => '#000000' }, { key: 'perBarColor', title: 'Per bar color', colorsArr: ['#000000'] });
  const { v } = chartView(plotDef);
  v.openSettings('study', anchor);
  assert.equal(classes.has('script-settings-grouped'), false);
  assert.equal(occurrences(panel.innerHTML, 'data-color='), 1);
  assert.ok(panel.innerHTML.includes('data-color="p1"'));
  assert.ok(!panel.innerHTML.includes('data-color="p0"'));
  panel.listeners.click({ target: { closest: () => ({ dataset: { act: 'close' } }) } });
  assert.equal(settingsOpen(), false);
  assert.equal(restoredFocuses, 2);
});

ok('outside clicks close without stealing focus from the clicked destination', () => {
  const { v } = chartView();
  v.openSettings('study', anchor);
  documentListeners.mousedown({ target: { closest: () => null } });
  assert.equal(settingsOpen(), false);
  assert.equal(restoredFocuses, 2);
});

ok('dragging the panel body moves it and a resize keeps the moved position in view', () => {
  const { v } = chartView();
  v.openSettings('study', anchor);
  panel.style.left = '12px'; panel.style.top = '118px';
  panel.listeners.pointerdown({ button: 0, pointerId: 1, clientX: 100, clientY: 100, target: { closest: () => null } });
  assert.equal(classes.has('dragging'), true);
  const x = Math.max(8, Math.min(12 + 140 - 100, window.innerWidth - panel.offsetWidth - 12));
  const y = Math.max(8, Math.min(118 + 130 - 100, window.innerHeight - panel.offsetHeight - 12));
  panel.listeners.pointermove({ pointerId: 1, clientX: 140, clientY: 130 });
  assert.deepEqual(panel.style, { left: `${x}px`, top: `${y}px` });
  panel.listeners.pointerup({ pointerId: 1 });
  assert.equal(classes.has('dragging'), false);
  window.innerWidth = 320; window.innerHeight = 480;
  panel.listeners.click({ target: { closest: () => ({ dataset: { act: 'close' } }) } });
  assert.equal(settingsOpen(), false);
});

ok('a select button is named by its field label plus the chosen value', () => {
  const html = renderSettingsInputs([{ key: 'mode', type: 'select', label: 'Mode', options: ['a', 'b'], def: 'b' }]);
  const id = /class="ss-select-btn" id="([^"]+)"/.exec(html)[1];
  assert.ok(html.includes(`aria-labelledby="${id}-lbl ${id}-val"`));
  assert.ok(html.includes(`id="${id}-lbl">Mode</span>`));
  assert.ok(html.includes(`<span class="ss-select-value" id="${id}-val">b</span>`));
});

delete globalThis.document;
console.log(`script settings: ${count} checks passed`);
