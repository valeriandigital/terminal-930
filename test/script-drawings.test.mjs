// Direct Node tests of the actual worker/result boundary/primitive/chart lifecycle. No packages installed.
import assert from 'node:assert/strict';
import { sanitizeResult, coerceParam } from '../public/js/script-sanitize.js';
import { createDrawingApi } from '../public/js/script-drawings-data.js';
import { ScriptDrawings } from '../public/js/script-drawings.js';
import { applyEntryVisibility } from '../public/js/entry-visibility.js';
import { cleanVersion, compareVersions, tooOld, WICKLINE_COMPAT_VERSION } from '../public/js/script-version.js';
let count = 0;
const ok = (name, fn) => { fn(); count++; console.log('  ok ' + name); };
let reply;
globalThis.self = { postMessage: (m) => { reply = m; } };
await import('../public/js/script-worker.js');
function run(code, inputs = {}, ctx = {}) {
  const data = Object.fromEntries(['time', 'open', 'high', 'low', 'close', 'volume'].map((k) => [k, Float64Array.from([0, 1, 2, 3].map((i) => k === 'time' ? 1700000000 + i * 300 : 100 + i))]));
  self.onmessage({ data: { id: 1, code, data, inputs, ctx: { tfSec: 300, ...ctx } } });
  if (reply.ok) reply.result = sanitizeResult(reply.result, { bars: 4 });
  return reply;
}
// Drawing scripts work with main's existing positional inputs; no separate settings API is needed.
const source = `indicator('Geometry', {overlay:true, shortName:'G'});
const color=input('Color','#abCDEF',{type:'color'});
const start=input('Start','09:30');
const rows=input('Rows','// comment\\n0930, blue, NY Open');
draw.box(0,104,1,99,{color,opacity:15});
draw.line(1,104,3,104,{color,width:2,style:'dashed'});
draw.text(3,104,{text:'ASIA.H',color,position:'below',fontSize:10});
draw.vline(2,{color,text:start,style:'dotted'});
draw.table([['Session','Range'],['ASIA','5.00']],{position:'bottomRight'});`;
let result;
ok('worker and page carry the complete bounded drawing API', () => {
  const r = run(source); assert.equal(r.ok, true, r.error); result = r.result;
  assert.deepEqual(result.drawings.map((d) => d.type), ['box','line','text','vline','table']);
  assert.equal(result.drawings[2].position, 'below'); assert.equal(result.plots.length, 0);
});
ok('drawing-only scripts retain existing positional color/text declarations', () => {
  assert.deepEqual(result.inputs.map((p) => p.key), ['in0','in1','in2']);
  assert.deepEqual(result.inputs.map((p) => p.type), ['color','text','text']);
});
ok('existing positional overrides drive drawings without losing newlines', () => {
  const r = run(source, { in0: '#FF0000', in1: '23:59', in2: 'x\ny' });
  assert.equal(r.result.drawings[0].color, '#ff0000'); assert.equal(r.result.drawings[3].text, '23:59');
  assert.equal(coerceParam('x\ny', r.result.inputs[2]), 'x\ny');
});
ok('invalid native color overrides keep safe declared drawing defaults', () => {
  const r = run(source, { in0: 'red;background:url(x)' });
  assert.equal(r.result.drawings[0].color, '#abcdef'); assert.equal(r.result.drawings[3].text, '09:30');
});
ok('legacy key names and boolean/text/number defaults remain backward compatible', () => {
  const r = run(`indicator('Old'); input('Length',14); input('On',true); input('Mode','EMA',{options:['EMA','SMA']}); input('Text','notes'); plot(close);`);
  assert.deepEqual(r.result.inputs.map((p) => p.key), ['in0','in1','in2','in3']);
  assert.deepEqual(r.result.drawings, []); assert.equal('requires' in r.result.meta, false);
});
ok('draw skips noninteger/out-of-range anchors and nonfinite prices', () => {
  const r = run(`draw.line(-1,1,2,1);draw.line(0,NaN,2,1);draw.text(4,1,{text:'X'});draw.text(1.5,2,{text:'X'});draw.box(3,2,1,1);`);
  assert.equal(r.ok, true); assert.equal(r.result.drawings.length, 0);
});
ok('all drawing objects share one 512 budget, no silent over-budget worker output', () => {
  assert.equal(run(`for(let i=0;i<512;i++)draw.line(0,1,3,1);`).result.drawings.length, 512);
  const r = run(`for(let i=0;i<513;i++)draw.line(0,1,3,1);`); assert.equal(r.ok, false); assert.match(r.error, /512/);
});
ok('table bounds and one-table limit enforced in worker and rechecked on page', () => {
  assert.equal(run(`draw.table(Array.from({length:25},()=>['x']));`).ok, false);
  assert.equal(run(`draw.table([Array(9).fill('x')]);`).ok, false);
  assert.equal(run(`draw.table([['x']]);draw.table([['y']]);`).ok, false);
  const r = sanitizeResult({drawings:[{type:'table',rows:[['x']]},{type:'table',rows:[['y']]},{type:'table',rows:[Array(9).fill('x')]}]}, {bars:4});
  assert.equal(r.drawings.length, 1);
});
ok('untrusted geometry is flat, colors/strokes/fonts/text/opacity independently sanitized', () => {
  const r = sanitizeResult({drawings:[{type:'text',i1:0,p1:1,text:'x'.repeat(100),fontSize:900,color:'url(x)',position:'<x>',align:'bad',extra:{}}, {type:'box',i1:0,i2:1,p1:2,p2:1,opacity:500,borderWidth:-5}]}, {bars:4});
  assert.equal(r.drawings[0].text.length, 40); assert.equal(r.drawings[0].fontSize, 24);
  assert.equal(r.drawings[0].color, '#4FA3F7'); assert.equal(r.drawings[0].position, 'right'); assert.ok(!('extra' in r.drawings[0]));
  assert.equal(r.drawings[1].opacity, 100); assert.equal(r.drawings[1].borderWidth, 0);
});
ok('drawing API is frozen and report-only calls skip even table validation/budgets', () => {
  const items = [], draw = createDrawingApi(4, items, () => '#000000', true);
  assert.equal(Object.isFrozen(draw), true);
  for (let i = 0; i < 1000; i++) { draw.table(Array(25).fill(Array(9).fill('x'))); draw.vline(0); }
  assert.deepEqual(items, []);
});
ok('main color, size-zero markers and UTC binding coexist with drawing output', () => {
  const r = run(`indicator('Mixed',{overlay:true}); const c=input('Color','#000000',{type:'color'});
    if(!Object.isFrozen(time_utc) || time_utc[0]!==time[0]-3600)throw Error('UTC binding changed');
    plot(close,{color:c}); marker(i=>i===0,{size:0,text:'Text only',color:c});
    draw.text(0,close[0],{text:String(time_utc[0]),color:c});`, {in0:'#ABCDEF'}, {tzOffset:3600});
  assert.equal(r.ok, true, r.error); assert.equal(r.result.plots[0].color, '#abcdef');
  assert.equal(r.result.markers[0].size, 0); assert.equal(r.result.markers[0].text, 'Text only');
  assert.equal(r.result.drawings[0].text, '1699996400'); assert.equal(r.result.drawings[0].color, '#abcdef');
});
ok('noPlots suppresses new drawings even when their normal budget would overflow', () => {
  const r = run(source+`for(let i=0;i<1000;i++)draw.line(0,1,3,1);`, {}, {noPlots:true});
  assert.equal(r.ok, true); assert.equal(r.result.drawings.length, 0);
});

// --- minimum app version -------------------------------------------------------------------------
// Terminal 930 product releases and Wickline script-API compatibility are independent versions.
ok('Terminal 930 keeps an explicit Wickline script API compatibility version', () => {
  assert.equal(WICKLINE_COMPAT_VERSION, '0.1.24');
});
ok('versions are plain x.y.z and compare numerically, an unknown app version never blocks', () => {
  assert.equal(cleanVersion(' 0.1.24 '), '0.1.24');
  for (const v of ['0.1', '0.1.24-beta', 'v0.1.24', '1.2.3.4', 124, null, '99999.0.0']) assert.equal(cleanVersion(v), null, String(v));
  assert.ok(compareVersions('0.1.10', '0.1.9') > 0); assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(tooOld('0.1.23', '0.1.24'), true); assert.equal(tooOld('0.1.24', '0.1.24'), false);
  assert.equal(tooOld(null, '0.1.24'), false); assert.equal(tooOld('dev', '0.1.24'), false);
});
ok('indicator/strategy requires: a new enough or unknown app runs, the page keeps the declaration', () => {
  for (const appVersion of [undefined, '0.1.24', '0.2.0']) {
    const r = run(`indicator('Needs',{overlay:true, requires:'0.1.24'}); draw.vline(0);`, {}, { appVersion });
    assert.equal(r.ok, true, r.error); assert.equal(r.result.meta.requires, '0.1.24'); assert.equal(r.result.drawings.length, 1);
  }
  const s = run(`strategy('Needs',{requires:'0.1.24'});`, {}, { appVersion: '0.1.24' });
  assert.equal(s.ok, true, s.error); assert.equal(s.result.meta.requires, '0.1.24');
  assert.equal(sanitizeResult({meta:{requires:'<b>1</b>'}}, {bars:4}).meta.requires, undefined);
});
ok('an older app stops before running the script, naming both versions', () => {
  const r = run(`indicator('Needs',{overlay:true, requires:'9.0.0'}); throw Error('script body must not run');`, {}, { appVersion: '0.1.24' });
  assert.equal(r.ok, false); assert.equal(r.requires, '9.0.0'); assert.equal(r.current, '0.1.24'); assert.equal(r.line, null);
  assert.match(r.error, /needs Wickline 9\.0\.0 or newer \(this is 0\.1\.24\)/);
  const s = run(`strategy('Needs',{requires:'9.0.0'});`, {}, { appVersion: '0.1.24' });
  assert.equal(s.requires, '9.0.0');
});
ok('a missing API after a newer declaration reports the version, other errors stay unchanged', () => {
  const missing = run(`indicator('Future',{requires:'0.1.24'}); futureApi.call();`, {}, { appVersion: '0.1.24' });
  assert.equal(missing.ok, false); assert.equal(missing.requires, undefined); assert.match(missing.error, /^ReferenceError: futureApi/);
  // Declared and caught in a script's own try/catch, then hitting a missing name: still the version message.
  const caught = run(`try { indicator('Future',{requires:'9.0.0'}); } catch {} futureApi.call();`, {}, { appVersion: '0.1.24' });
  assert.equal(caught.requires, '9.0.0'); assert.match(caught.error, /needs Wickline 9\.0\.0/);
  const plain = run(`indicator('Bug'); undefinedName;`, {}, { appVersion: '0.1.24' });
  assert.match(plain.error, /^ReferenceError: undefinedName/); assert.equal(plain.requires, undefined);
});
ok('an invalid requires is a script error, not a silently ignored declaration', () => {
  for (const v of ['latest', 24, '0.1']) {
    const r = run(`indicator('Bad',{requires:${JSON.stringify(v)}});`);
    assert.equal(r.ok, false); assert.match(r.error, /requires: use a Wickline version/);
  }
});

const calls = [], stack = [];
const ctx = { save(){ stack.push({font:this.font,textBaseline:this.textBaseline,textAlign:this.textAlign}); }, restore(){Object.assign(this, stack.pop());},
  beginPath(){}, rect(...args){calls.push(['rect',...args]);}, clip(){}, moveTo(...a){calls.push(['move',...a]);},lineTo(...a){calls.push(['line',...a]);},stroke(){},setLineDash(){},
  fillRect(...a){calls.push(['box',...a]);},strokeRect(){},measureText(t){return {width:t.length*6};},
  fillText(t,x,y){calls.push(['text',t,x,y,this.font,this.textBaseline,this.textAlign]);} };
const target = {useMediaCoordinateSpace(fn){fn({context:ctx,mediaSize:{width:600,height:400}});}};
let dx=0,dy=0, requests=0;
const chart = { timeScale: () => ({timeToCoordinate:(t)=>t+dx,options:()=>({barSpacing:10})}) };
const series = {priceToCoordinate:(p)=>400-p+dy};
let data = [
 {type:'box',t1:10,t2:20,p1:300,p2:250,color:'#f00',opacity:15,borderWidth:1},
 {type:'line',t1:10,t2:20,p1:300,p2:300,color:'#f00',width:1,style:'solid'},
 {type:'text',t1:20,p1:300,text:'Broken.H',color:'#f00',fontSize:10,position:'below',align:'left'},
 {type:'text',t1:20,p1:250,text:'Live.L',color:'#f00',fontSize:10,position:'above',align:'right'},
];
const prim = new ScriptDrawings(()=>data);
prim.attached({chart,series,requestUpdate:()=>requests++});
ok('two real pane views split boxes below candles and lines/text above', () => {
  assert.deepEqual(prim.paneViews().map(v=>v.zOrder()), ['bottom','top']);
  prim.paneViews()[0].renderer().draw(target); assert.equal(calls.filter(c=>c[0]==='box').length,1); assert.equal(calls.filter(c=>c[0]==='text').length,0);
  assert.deepEqual(calls.find(c=>c[0]==='box').slice(1), [5,100,20,50]);
});
ok('broken endpoint text has TOP baseline exactly price-coordinate +4px and tiny10 font', () => {
  calls.length=0; prim.paneViews()[1].renderer().draw(target);
  assert.deepEqual(calls.find(c=>c[1]==='Broken.H'), ['text','Broken.H',26,104,'10px sans-serif','top','left']);
  assert.deepEqual(calls.find(c=>c[1]==='Live.L'), ['text','Live.L',14,146,'10px sans-serif','bottom','right']);
});
ok('pan/price-scale movement reprojects anchors rather than caching pixels', () => {
  dx=30;dy=20;calls.length=0;prim.draw(target,'top');
  assert.deepEqual(calls.find(c=>c[1]==='Broken.H').slice(2,4),[56,124]);
});
ok('off-screen time/price text is skipped, never pinned to top/right/bottom edges', () => {
  dx=600;calls.length=0;prim.draw(target,'top');assert.equal(calls.filter(c=>c[0]==='text').length,0);
  dx=0;dy=900;calls.length=0;prim.draw(target,'top');assert.equal(calls.filter(c=>c[0]==='text').length,0);dy=0;
});
ok('vline captions paint at the time line footer; tables reserve each column for its widest ink', () => {
  const saved = data;
  data = [{type:'vline',t1:50,color:'#0f0',width:1,style:'solid',text:'09:30'},
    {type:'table',rows:[['A','BBBB'],['CCC','D']],position:'topLeft',fontSize:10,color:null,background:null}];
  calls.length=0; prim.draw(target,'top');
  assert.deepEqual(calls.find(c=>c[1]==='09:30').slice(2,7), [54,395,'10px sans-serif','bottom','left']);
  const a = calls.find(c=>c[1]==='A'), b = calls.find(c=>c[1]==='BBBB'), c3 = calls.find(c=>c[1]==='CCC');
  assert.equal(a[2], c3[2]); assert.ok(b[2] >= c3[2] + 3 * 6 + 14, 'second column starts after the widest first-column cell');
  data = saved;
});
ok('hidden primitive requests an update and draws nothing, detach severs chart references', () => {
  prim.setHidden(true);calls.length=0;prim.draw(target,'top');assert.equal(calls.length,0);assert.ok(requests>0);
  prim.setHidden(false);prim.detached();assert.equal(prim.chart,null);assert.equal(prim.series,null);
});
ok('table and geometry provide no autoscale/axis/series interfaces or synthetic OHLC', () => {
  assert.equal(typeof prim.autoscaleInfo, 'undefined');assert.equal(typeof prim.priceAxisViews,'undefined');
  assert.equal(typeof prim.timeAxisViews,'undefined');
});

globalThis.window = new EventTarget();
const { ChartView } = await import('../public/js/chart-view.js');
const view = Object.create(ChartView.prototype);
let attached=0,detached=0;
view.main={attachPrimitive(p){attached++;p.attached({chart,series,requestUpdate:()=>{}});},detachPrimitive(p){detached++;p.detached();}};
const entry={def:{overlay:true},inst:{},series:[]};
ok('chart binds index geometry to actual run times and only to main series, reuses one primitive', () => {
  view.applyScriptDrawings(entry,result.drawings,[10,20,30,40]);
  assert.equal(attached,1);assert.equal(entry.drawData[1].t1,20);assert.equal(entry.drawData[1].t2,40);
  view.applyScriptDrawings(entry,result.drawings,[100,200,300,400]);assert.equal(attached,1);assert.equal(entry.drawData[1].t2,400);
});
ok('eye/focus visibility includes drawing-only entries with no plots', () => {
  entry.inst.hidden=true;applyEntryVisibility(entry);assert.equal(entry.drawPrim.hidden,true);
  delete entry.inst.hidden;applyEntryVisibility(entry);assert.equal(entry.drawPrim.hidden,false);
  entry.offChart=true;applyEntryVisibility(entry);assert.equal(entry.drawPrim.hidden,true);entry.offChart=false;
});
ok('empty worker result detaches all old geometry; missing subplot never attaches to wrong pane', () => {
  view.applyScriptDrawings(entry,[],[1,2,3,4]);assert.equal(detached,1);assert.equal(entry.drawPrim,null);assert.deepEqual(entry.drawData,[]);
  entry.def.overlay=false;view.applyScriptDrawings(entry,result.drawings,[1,2,3,4]);assert.equal(attached,1);
});
ok('removal/rebuild clears drawing primitives without touching main series', () => {
  entry.def.overlay=true;view.applyScriptDrawings(entry,result.drawings,[1,2,3,4]);
  view.removeEntrySeries(entry);assert.equal(entry.drawPrim,null);assert.equal(detached,2);
});
ok('actual result application exposes only declared old inputs and no generated plot settings', () => {
  const v = Object.create(ChartView.prototype), applied = {inst:{id:'draw',params:{in0:'#ABCDEF'}},series:[]};
  v.chart = {panes:()=>[]}; v.main = view.main; v.state = {}; v.hooks = {};
  v.buildLegend = () => {}; v.updateLegend = () => {};
  v.applyScriptResult(applied, result, [10,20,30,40]);
  assert.deepEqual(applied.def.plots, []); // No synthetic plot means no generated plot-color controls.
  assert.deepEqual(applied.def.params.map((p)=>[p.key,p.type]), [['in0','color'],['in1','text'],['in2','text']]);
  assert.equal(applied.inst.params.in0, '#abcdef');
  assert.equal(applied.drawTarget, v.main); assert.equal(applied.drawData.length, 5);
  v.applyScriptResult(applied, sanitizeResult({meta:{name:'Now empty',overlay:true}}, {bars:4}), [10,20,30,40]);
  assert.equal(applied.drawPrim, null); assert.deepEqual(applied.drawData, []);
});
ok('real reset rendering clears geometry before scheduling new worker output', () => {
  const v = Object.create(ChartView.prototype), e = {script:true,def:{overlay:true},inst:{},series:[]};
  v.main = view.main; v.applyScriptDrawings(e, result.drawings, [10,20,30,40]);
  v.live = new Map([['draw',e]]);
  v.dataGen = 1; v.state = {chartType:'candles',tf:'1h'}; v.bars = [];
  v.main = {...view.main, setData:()=>{}}; v.compareEntries = new Map();
  v.computeAndSet = (entry) => {assert.equal(entry.drawPrim, null);};
  v.drawings = {setBars:()=>{}}; v.chart = {applyOptions:()=>{}};
  for (const method of ['updateLegend','applyPaperMarkers','updateQuickTrade','updateToLatest']) v[method] = () => {};
  v.renderAll(true); assert.equal(v.dataGen, 2); assert.deepEqual(e.drawData, []);
});
// Import the real method and result application, rather than extracting source into a new env.
// Only the engine reply/store and chart/legend collaborators are stand-ins; no saved profile is read.
const { engine, scriptStore } = await import('../public/js/scripts.js');
const runner = engine(), previousRun = runner.run, previousGet = scriptStore.get;
try {
  const v = Object.create(ChartView.prototype);
  const e = {inst:{id:'legacy',scriptId:'local',params:{}},series:[]};
  v.live = new Map([['legacy',e]]); v.state = {symbol:'SAMPLE',tf:'1h'}; v.meta = {tzOffset:0};
  v.bars = [{time:1700000000,open:1,high:2,low:0,close:1,volume:1}];
  v.chart = {panes:()=>[]}; v.main = view.main; v.hooks = {};
  v.buildLegend = () => {}; v.updateLegend = () => {};
  const {drawings,...legacy} = sanitizeResult({meta:{name:'Legacy',overlay:true}}, {bars:1});
  let output = legacy;
  runner.run = () => Promise.resolve(output);
  scriptStore.get = () => ({code:"indicator('Legacy',{overlay:true});",name:'Legacy'});
  const rerun = async () => {
    v.runScript(e, true);
    await new Promise((resolve)=>setImmediate(resolve)); // Drain then/catch/finally, not a timing sleep.
    assert.equal(e.running, false); assert.equal(e.error, null);
  };
  await rerun(); assert.equal(e.drawPrim, null); assert.deepEqual(e.drawData, []);
  output = {...legacy, drawings}; await rerun(); assert.equal(e.drawPrim, null);
  output = sanitizeResult({meta:{name:'Now drawing',overlay:true},drawings:[{type:'vline',i1:0}]}, {bars:1});
  await rerun(); assert.equal(e.drawData.length, 1); assert.equal(e.drawData[0].t1, 1700000000);
  // A failed run removes the last run's drawings with its other output.
  runner.run = () => Promise.reject(Object.assign(new Error('Script error'), {line:null}));
  v.runScript(e, true); await new Promise((resolve)=>setImmediate(resolve));
  assert.equal(e.error, 'Script error'); assert.equal(e.drawPrim, null);
  count++; console.log('  ok real ChartView.runScript accepts legacy results without drawings and clears them on errors');
} finally {
  runner.run = previousRun; scriptStore.get = previousGet;
}
ok('replay newBars clears series and drawings without resetting the view', () => {
  const v = Object.create(ChartView.prototype), cleared = [];
  const e = {script:true,def:{overlay:true},inst:{},series:[{api:{setData:(data)=>cleared.push(data)}}]};
  v.main = {...view.main, setData:()=>{}};
  v.applyScriptDrawings(e, result.drawings, [10,20,30,40]);
  const oldPrimitive = e.drawPrim;
  v.live = new Map([['draw',e]]); v.dataGen = 7;
  v.state = {chartType:'candles',tf:'1h'}; v.bars = [{time:10}];
  v.mainPoint = () => ({time:10,value:1}); v.compareEntries = new Map();
  v.drawings = {setBars:()=>{}}; v.chart = {applyOptions:()=>{}};
  for (const method of ['updateLegend','applyPaperMarkers','updateQuickTrade','updateToLatest']) v[method] = () => {};
  v.resetView = () => assert.fail('replay must retain the current view');
  let computed = 0;
  v.computeAndSet = (entry) => {
    computed++;
    assert.equal(v.dataGen, 8); assert.deepEqual(cleared, [[]]);
    assert.equal(entry.drawPrim, null); assert.deepEqual(entry.drawData, []); assert.equal(oldPrimitive.chart, null);
  };
  v.renderAll(false, true); assert.equal(computed, 1);
});

// A pending pre-replay worker reply must not repopulate the cleared geometry.
try {
  const v = Object.create(ChartView.prototype), pending = [];
  const e = {script:true,inst:{id:'replay',scriptId:'local',params:{}},series:[]};
  v.live = new Map([['replay',e]]); v.state = {symbol:'SAMPLE',tf:'1h',chartType:'candles'};
  v.meta = {tzOffset:0}; v.dataGen = 1;
  v.bars = [10,20].map((time)=>({time,open:1,high:2,low:0,close:1,volume:1}));
  v.chart = {panes:()=>[],applyOptions:()=>{}}; v.main = {...view.main,setData:()=>{}};
  v.compareEntries = new Map(); v.drawings = {setBars:()=>{}}; v.hooks = {};
  for (const method of ['buildLegend','updateLegend','applyPaperMarkers','updateQuickTrade','updateToLatest']) v[method] = () => {};
  v.resetView = () => assert.fail('replay must retain the current view');
  runner.run = () => new Promise((resolve)=>pending.push(resolve));
  scriptStore.get = () => ({code:"indicator('Replay',{overlay:true});",name:'Replay'});
  const output = (label) => sanitizeResult({meta:{name:'Replay',overlay:true},
    drawings:[{type:'text',i1:0,p1:1,text:label}]}, {bars:1});
  v.applyScriptResult(e, output('initial'), [10,20]);
  v.runScript(e, true); assert.equal(pending.length, 1);
  v.replay = {idx:0}; v.bars = v.bars.slice(0,1);
  v.renderAll(false, true);
  assert.equal(v.dataGen, 2); assert.equal(e.drawPrim, null);
  e.lastRun = -Infinity; // Allow the coalesced rerun immediately, without a timing sleep.
  pending[0](output('stale'));
  await new Promise((resolve)=>setImmediate(resolve));
  assert.equal(pending.length, 2); assert.equal(e.drawPrim, null);
  pending[1](output('current'));
  await new Promise((resolve)=>setImmediate(resolve));
  assert.equal(e.running, false); assert.equal(e.error, null);
  assert.equal(e.drawData.length, 1); assert.equal(e.drawData[0].text, 'current');
  assert.equal(e.drawData[0].t1, 10);
  count++; console.log('  ok real replay generation rejects pending old drawings and accepts the current result');
} finally {
  runner.run = previousRun; scriptStore.get = previousGet;
}

// The engine passes this app's version to every run and turns the worker's answer into UI text.
{
  const { ScriptError } = await import('../public/js/scripts.js');
  const err = new ScriptError('x', { requires: '0.1.24' });
  assert.equal(err.requires, '0.1.24');
  const { default: en } = await import('../public/js/lang/en.js');
  assert.match(en['scr.needsVersion'], /\{version\}.*\{current\}/);
  const previousDispatch = runner.dispatch; let job = null;
  try {
    runner.dispatch = (_, j) => { job = j; };
    previousRun.call(runner, "indicator('x');", [], {}, { tfSec: 60 });
    assert.deepEqual(job.ctx, { tfSec: 60, appVersion: null }); // no server answered in this test: never blocks
  } finally { runner.dispatch = previousDispatch; }
  count++; console.log('  ok engine errors carry the needed version with a translated message');
}
console.log(`\n${count} script drawing checks passed`);
