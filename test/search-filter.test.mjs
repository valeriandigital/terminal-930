// Symbol search filters: asset chips and the venue menu. Run: node test/search-filter.test.mjs
import assert from 'node:assert/strict';
import { ASSET_FILTERS, assetOf, filterRows, venueOf } from '../public/js/search-filter.js';

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`  ok ${name}`); };

const rows = [
  { full: 'BINANCE:BTCUSDT', category: 'crypto' },
  { full: 'COINBASE:ETH-USD', category: 'crypto' },
  { full: 'YAHOO:AAPL', category: 'stocks' },
  { full: 'YAHOO:SPY', category: 'funds' },
  { full: 'YAHOO:^GSPC', category: 'indices' },
  { full: 'YAHOO:EURUSD=X', category: 'forex' },
  { full: 'YAHOO:ES=F', category: 'futures' },
  { full: 'VCI:HPG', category: 'Vietnam' },
  { full: 'CRYPTOCAP:TOTAL', category: 'cryptocap' },
];

ok('the chips cover every asset class once', () => {
  assert.deepEqual(ASSET_FILTERS, ['all', 'stocks', 'indices', 'crypto', 'forex', 'futures', 'watchlists']);
});

ok('a row is classified from its category, or its type text when it has none', () => {
  assert.equal(assetOf({ category: 'stocks' }), 'stocks');
  assert.equal(assetOf({ category: 'funds' }), 'stocks', 'ETFs sit with stocks');
  assert.equal(assetOf({ category: 'Vietnam' }), 'stocks');
  assert.equal(assetOf({ category: 'cryptocap' }), 'crypto');
  assert.equal(assetOf({ category: 'other' }), 'stocks');
  assert.equal(assetOf({ type: 'Index' }), 'indices');
  assert.equal(assetOf({ type: 'Forex' }), 'forex');
  assert.equal(assetOf({ type: 'Future' }), 'futures');
  assert.equal(assetOf({ type: 'Cryptocurrency' }), 'crypto');
  assert.equal(assetOf({}), 'stocks');
});

ok('the venue comes from the symbol prefix', () => {
  assert.equal(venueOf({ full: 'BINANCE:BTCUSDT' }), 'BINANCE');
  assert.equal(venueOf({ full: 'VCI:HNXIndex' }), 'VCI');
  assert.equal(venueOf({ full: 'AAPL' }), 'YAHOO', 'a bare ticker is Yahoo');
  assert.equal(venueOf({}), 'YAHOO');
});

ok('an asset chip keeps only its class; all keeps everything', () => {
  assert.equal(filterRows(rows, { asset: 'crypto' }).length, 3, 'crypto rows and crypto market cap');
  assert.equal(filterRows(rows, { asset: 'stocks' }).length, 3, 'stocks, ETFs, Vietnam');
  assert.deepEqual(filterRows(rows, { asset: 'indices' }).map((r) => r.full), ['YAHOO:^GSPC']);
  assert.deepEqual(filterRows(rows, { asset: 'forex' }).map((r) => r.full), ['YAHOO:EURUSD=X']);
  assert.deepEqual(filterRows(rows, { asset: 'futures' }).map((r) => r.full), ['YAHOO:ES=F']);
  assert.equal(filterRows(rows, { asset: 'all' }).length, rows.length);
});

ok('the venue menu narrows by source, alone or with a chip', () => {
  assert.deepEqual(filterRows(rows, { venue: 'BINANCE' }).map((r) => r.full), ['BINANCE:BTCUSDT']);
  assert.deepEqual(filterRows(rows, { venue: 'VCI' }).map((r) => r.full), ['VCI:HPG']);
  assert.equal(filterRows(rows, { asset: 'crypto', venue: 'COINBASE' }).length, 1);
  assert.equal(filterRows(rows, { asset: 'stocks', venue: 'COINBASE' }).length, 0);
});

ok('the watchlists chip matches the saved symbols', () => {
  const watchlist = new Set(['YAHOO:AAPL', 'BINANCE:BTCUSDT']);
  assert.deepEqual(filterRows(rows, { asset: 'watchlists', watchlist }).map((r) => r.full), ['BINANCE:BTCUSDT', 'YAHOO:AAPL']);
  assert.deepEqual(filterRows(rows, { asset: 'watchlists' }), [], 'an empty watchlist matches nothing');
  assert.equal(filterRows(rows, { asset: 'watchlists', venue: 'YAHOO', watchlist }).length, 1);
});

ok('junk input is treated as empty', () => {
  assert.deepEqual(filterRows(null), []);
  assert.deepEqual(filterRows([]), []);
});

console.log(`search-filter: ${n} checks passed`);
