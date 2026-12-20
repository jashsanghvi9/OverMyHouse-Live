'use strict';
// Off-corridor (uncertain) routes (PR #61): never show the stale city pair anywhere; the detail
// modal shows an honest ROUTE NOTE: "Live route not available in free database".
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'static', f), 'utf8');
const src = read('app.js');
const grab = (marker) => {
  const start = src.indexOf(marker);
  assert(start >= 0, marker + ' found in app.js');
  return src.slice(start, src.indexOf('\n', start));
};
const ctx = {};
vm.createContext(ctx);
vm.runInContext([grab('const esc = '), grab('const routeShort = '), grab('const ROUTE_UNAVAILABLE_NOTE')].join('\n')
  + '\nthis.routeShort = routeShort; this.esc = esc; this.ROUTE_UNAVAILABLE_NOTE = ROUTE_UNAVAILABLE_NOTE;', ctx);

// AAL2295 over Texas with a stale PHL -> MCO route.
const stale = { from: 'PHL', to: 'MCO', short: 'PHL→MCO', long: 'Philadelphia (PHL) to Orlando (MCO)', uncertain: true };
const sure = { from: 'PHL', to: 'MCO', short: 'PHL→MCO', long: 'Philadelphia (PHL) to Orlando (MCO)', uncertain: false };
assert.strictEqual(ctx.routeShort(stale), '', 'uncertain route short label is hidden');
assert.strictEqual(ctx.routeShort(sure), 'PHL→MCO');
assert.strictEqual(ctx.routeShort({ ...stale, short: '' }), '');
assert.strictEqual(ctx.ROUTE_UNAVAILABLE_NOTE, 'Live route not available in free database');
assert(!/PHL|MCO|Philadelphia|Orlando|guessing/.test(ctx.ROUTE_UNAVAILABLE_NOTE), 'route note names no guessed airports');

// Detail modal: banner only for certain routes; note is the fixed text, escaped.
assert(src.includes('const routeBanner = (rte && rte.from && rte.to && !rte.uncertain)'), 'detail route banner hidden for uncertain routes');
assert(src.includes("row('Route note', esc(ROUTE_UNAVAILABLE_NOTE), 'uncertain')"), 'ROUTE NOTE shows the fixed unavailable text');
assert(!src.includes('guessing'), 'no "guessing <airports>" copy remains');
assert(!src.includes("${rte.uncertain ? '?' : ''}") && !src.includes("${w.route.uncertain ? '?' : ''}"), 'no ? guessed-route badges remain');

// Map labels, recent list, track pill.
assert(src.includes('const routeShort = (r) => (r && r.short && !r.uncertain ? r.short : \'\');'), 'map/recent route labels hide uncertain routes');
assert(src.includes('const sub = rte && rte.short && !rte.uncertain'), 'track pill hides uncertain route');
for (const f of ['sky.js', 'fpv.js']) {
  const s = read(f);
  assert(s.includes('a.route && a.route.short && !a.route.uncertain ? a.route.short'), f + ' hides uncertain routes');
  assert(!s.includes("a.route.uncertain ? `${a.route.short}?`"), f + ' no longer shows guessed route with ?');
}

// Pickup cards: no strip or city line for uncertain routes.
assert(src.includes('const rteStrip = (w.route && w.route.from && w.route.to && !w.route.uncertain)'), 'card route strip hidden for uncertain routes');
assert(src.includes('const cities = (w.route && !w.route.uncertain && (w.route.from_city || w.route.to_city))'), 'card cities hidden for uncertain routes');

// TO <DEST> and Full path stay gated on a known route.
assert(src.includes('const knownRoute = (rte) => Boolean(rte && !rte.uncertain && rte.from && rte.to);'), 'knownRoute excludes uncertain routes');

// Tail View destination pointer: no destination from an uncertain route.
const N = require('../static/cockpitnav.js');
const pts = [{ code: 'PHL', lat: 39.87, lon: -75.24 }, { code: 'MCO', lat: 28.43, lon: -81.31 }];
assert.strictEqual(N.pickDestination({ route: stale, route_pts: pts }), null, 'Tail View shows no destination for an uncertain route');
const d = N.pickDestination({ route: sure, route_pts: pts });
assert(d && d.code === 'MCO', 'Tail View still shows a certain destination');
console.log('ALL OFF-CORRIDOR ROUTE HIDING CHECKS PASSED');
