// Run: node tests/airspace.test.js   (Airspace zones map layer helpers, static/airspacemath.js)
const assert = require('assert');
const A = require('../static/airspacemath.js');
const log = (...a) => console.log(...a);

const ft = (value, ref) => ({ value, unit: 'FT', ref, text: '' });
const ZONES = {
  class_b: { kind: 'class_b', name: 'NEW YORK CLASS B', floor: ft(500, 'MSL'), ceiling: ft(7000, 'MSL'), times: 'Continuous (24 hours)', agency: '', rules: 'Class B: ATC clearance required before entering.', drone_note: 'Drone note: in controlled airspace, drones need LAANC or FAA authorization (recreational flyers too).' },
  class_c: { kind: 'class_c', name: 'LONG ISLAND MACARTHUR AIRPORT CLASS C', floor: { value: 0, unit: 'FT', ref: 'SFC', text: 'Surface' }, ceiling: ft(4100, 'MSL'), times: 'Legal description references NOTAM', rules: 'Class C: two-way radio contact with ATC required before entering.' },
  class_d: { kind: 'class_d', name: 'TETERBORO CLASS D', floor: { value: 0, unit: 'FT', ref: 'SFC', text: 'Surface' }, ceiling: { value: 2500, unit: 'FT', ref: 'MSL', text: 'up to but not including 2,500 ft MSL' }, rules: 'Class D: two-way radio contact with the tower required.' },
  restricted: { kind: 'restricted', name: 'R-5001B', floor: ft(4000, 'MSL'), ceiling: ft(8000, 'MSL'), times: 'CONTINUOUS, SUNRISE FRI - SUNSET SUN; OTHER TIMES BY NOTAM 48 HOURS IN ADVANCE', agency: 'U.S. AIR FORCE, MCGUIRE RADAR APPROACH CONTROL', rules: 'Restricted area: entry only with permission of the controlling agency when active. Flying may be hazardous when active.' },
  prohibited: { kind: 'prohibited', name: 'P-75', floor: { value: 0, ref: 'SFC' }, ceiling: ft(1000, 'AGL'), times: 'CONTINUOUS', rules: 'Prohibited area: no aircraft, including drones.' },
  moa: { kind: 'moa', name: 'ABEL EAST MOA', floor: ft(5000, 'MSL'), ceiling: ft(13000, 'MSL'), times: 'INTERMITTENT BY NOTAM', rules: 'MOA: military training. VFR traffic may fly through with caution; check whether it is active.' },
  warning: { kind: 'warning', name: 'W-107C', floor: { value: 0, ref: 'SFC' }, ceiling: { value: 180, unit: 'FL', ref: 'STD', text: 'FL180' }, rules: 'Warning area: hazardous military activity possible, usually offshore. Use caution and check whether it is active.' },
  alert: { kind: 'alert', name: 'A-220', floor: { value: 0, ref: 'SFC' }, ceiling: ft(4500, 'MSL'), times: '0800 - 2200, DAILY', rules: 'Alert area: high volume of pilot training or unusual aerial activity. Use extra caution.' },
  danger: { kind: 'danger', name: '(MY)D3003B', floor: { value: 0, ref: 'SFC' }, ceiling: { value: null, unit: null, ref: 'UNLTD', text: 'Unlimited' }, rules: 'Danger area: activity dangerous to aircraft may take place.' },
  nda_tfr: { kind: 'nda_tfr', name: 'DALLAS NATIONAL DEFENSE AIRSPACE TFR', floor: { value: 0, ref: 'SFC' }, ceiling: { value: null, unit: null, ref: null, text: 'See NOTAM' }, times: 'BY NOTAM', rules: 'Long-term security TFR (national defense airspace): flight restrictions apply when activated by NOTAM, drones included. Check NOTAMs before flying.' },
};

// 1. altitude text: SFC, MSL, AGL, FL, unlimited, unknown
assert.strictEqual(A.altText({ value: 0, unit: 'FT', ref: 'SFC' }), 'Surface');
assert.strictEqual(A.altText(ft(7000, 'MSL')), '7,000 ft MSL');
assert.strictEqual(A.altText(ft(1000, 'AGL')), '1,000 ft AGL');
assert.strictEqual(A.altText({ value: 85, unit: 'FL', ref: 'STD' }), 'FL085');
assert.strictEqual(A.altText({ value: null, ref: 'UNLTD' }), 'Unlimited');
assert.strictEqual(A.altText(null), 'Unknown');
assert.strictEqual(A.altText({ value: null, ref: null, text: 'See NOTAM' }), 'See NOTAM');
assert.strictEqual(A.altBand(ZONES.class_b), '500 ft MSL to 7,000 ft MSL');
assert.strictEqual(A.altBand(ZONES.class_d), 'Surface to below 2,500 ft MSL');
assert.strictEqual(A.altBand(ZONES.warning), 'Surface to FL180');
assert.strictEqual(A.altBand(ZONES.danger), 'Surface to Unlimited');
assert.strictEqual(A.altBand(ZONES.nda_tfr), 'Surface to see NOTAM');
log('altitude text OK');

// 2. popup text per kind: type, altitude band, times, rules, disclaimer
for (const [kind, z] of Object.entries(ZONES)) {
  const html = A.popupHtml([z]);
  const label = A.KINDS[kind].label;
  assert(html.includes(A.esc(z.name)) || html.includes(label), kind + ' title');
  assert(html.includes(A.esc(A.altBand(z))), kind + ' altitude band');
  assert(html.includes(A.esc(z.rules)), kind + ' rules');
  if (z.times) assert(html.includes(A.esc(z.times)), kind + ' times');
  assert(html.includes('Informational only. Not for navigation.'), kind + ' disclaimer');
  assert(html.includes('Airspace: FAA'), kind + ' attribution');
}
assert(A.popupHtml([ZONES.class_b]).includes('LAANC'), 'drone note on Class B');
assert(A.popupHtml([ZONES.restricted]).includes('MCGUIRE'), 'agency shown');
assert.strictEqual(A.title(ZONES.restricted), 'Restricted: R-5001B');
assert.strictEqual(A.title(ZONES.class_b), 'NEW YORK CLASS B');
assert.strictEqual(A.title({ kind: 'moa' }), 'MOA');
log('popup text per kind OK');

// 3. several zones at one point: most restrictive first, count, cap with "+N more"
const multi = A.popupHtml([ZONES.class_b, ZONES.prohibited, ZONES.class_d]);
assert(multi.includes('3 zones here'));
assert(multi.indexOf('P-75') < multi.indexOf('NEW YORK CLASS B') && multi.indexOf('NEW YORK CLASS B') < multi.indexOf('TETERBORO'), 'sort by restrictiveness');
const many = A.popupHtml(Object.values(ZONES), 4);
assert(many.includes('+6 more'));
assert.strictEqual((many.match(/Informational only/g) || []).length, 1, 'one disclaimer per popup');
log('multi-zone popup OK');

// 4. escaping: all source text is escaped
const evil = { kind: 'restricted', name: '<img src=x onerror=alert(1)>', times: '"><script>x<\/script>', agency: "O'Hare & Co", rules: '<b>r</b>', remarks: '<i>m</i>', floor: { text: '<s>' }, ceiling: { text: '</div>' } };
const eh = A.popupHtml([evil]);
assert(!/<img|<script|<s>|<b>r|<i>m/.test(eh), 'no raw tags from source');
assert(eh.includes('&lt;img src=x onerror=alert(1)&gt;'));
assert(eh.includes('O&#39;Hare &amp; Co'));
assert(eh.includes('&lt;/div&gt;'));
assert.strictEqual(A.esc('<a href="x">&</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;');
assert.strictEqual(A.esc(null), '');
log('escaping OK');

// 5. colours, styles and legend entries
const seen = new Set();
for (const k of Object.keys(ZONES)) {
  const s = A.styleFor(k);
  assert(/^#[0-9a-f]{6}$/i.test(s.color), k + ' colour');
  assert(s.fillOpacity > 0 && s.fillOpacity <= 0.2, k + ' light fill keeps aircraft visible');
  seen.add(s.color);
}
assert.strictEqual(seen.size, Object.keys(ZONES).length, 'each kind has its own colour');
assert.strictEqual(A.styleFor('class_d').dashArray, '6 4');
assert.strictEqual(A.styleFor('nope').color, '#9aa7bb');
const allLeg = A.legendEntries();
assert.strictEqual(allLeg.length, 10);
assert.strictEqual(allLeg[0].kind, 'prohibited');
assert.deepStrictEqual(A.legendEntries(['moa', 'class_b']).map((e) => e.label), ['Class B', 'MOA']);
log('colours and legend OK');

// 6. coverage / status notes
assert.strictEqual(A.NO_COVERAGE, 'No airspace data for this area (FAA data covers the US only)');
assert.strictEqual(A.statusText({ coverage: 'none', features: [] }), A.NO_COVERAGE);
assert.strictEqual(A.statusText({ coverage: 'us', status: 'unavailable', features: [] }), 'Airspace data unavailable right now');
assert.strictEqual(A.statusText({ coverage: 'us', status: 'partial', partial: true, features: [{}] }), 'Loading more airspace…');
assert.strictEqual(A.statusText({ coverage: 'us', status: 'stale', stale: true, features: [{}] }), 'Airspace data may be out of date');
assert.strictEqual(A.statusText({ coverage: 'us', status: 'ok', features: [] }), 'No zones in this view');
assert.strictEqual(A.statusText({ coverage: 'us', status: 'ok', features: [{}] }), '');
assert.strictEqual(A.statusText(null), 'Airspace data unavailable right now');
log('coverage note OK');

// 7. viewport -> bbox param (4 deg cap, world wrap, antimeridian)
assert.strictEqual(A.bboxParam(-73.95, 40.55, -73.65, 40.75), '-73.95,40.55,-73.65,40.75');
assert.strictEqual(A.bboxParam(-97.5, 32.5, -93.5, 36.5), '-97.5,32.5,-93.5,36.5');
assert.strictEqual(A.bboxParam(-98, 30, -93.9, 34), null, 'over 4 deg wide -> zoom in');
assert.strictEqual(A.bboxParam(286.05, 40.55, 286.35, 40.75), '-73.95,40.55,-73.65,40.75', 'wrapped world copy');
assert.strictEqual(A.bboxParam(178, 51, 181, 52), '178,51,180,52', 'antimeridian keeps west part');
assert.strictEqual(A.bboxParam(1, 1, 1, 2), null);
assert.strictEqual(A.bboxParam(NaN, 1, 2, 3), null);
log('bbox param OK');

// 8. point in zone (polygon, hole, multipolygon) and zonesAt
const sq = { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]] };
assert(A.containsPoint(sq, 2, 2));
assert(!A.containsPoint(sq, 5, 5), 'hole');
assert(!A.containsPoint(sq, 11, 5));
const mp = { type: 'MultiPolygon', coordinates: [[[[20, 20], [21, 20], [21, 21], [20, 20]]], sq.coordinates] };
assert(A.containsPoint(mp, 2, 8));
assert(!A.containsPoint({ type: 'Point', coordinates: [0, 0] }, 0, 0));
assert.deepStrictEqual(A.zonesAt([{ geometry: sq, properties: { name: 'a' } }, { geometry: mp, properties: { name: 'b' } }, null], 2, 2).map((p) => p.name), ['a', 'b']);
log('point in zone OK');

// 9. partial-result polling: spacing grows, stops when done, stalled or too many polls
let n = A.nextPartialPoll(0, null, 21, 0);
assert.deepStrictEqual(n, { delay: 1500, stall: 0 });
assert.strictEqual(A.nextPartialPoll(1, 21, 17, 0).delay, 2250);
assert.strictEqual(A.nextPartialPoll(10, 5, 1, 0).delay, 8000, 'capped at 8 s');
assert.strictEqual(A.nextPartialPoll(3, 5, 0, 0), null, 'done');
assert.strictEqual(A.nextPartialPoll(A.PARTIAL_MAX_POLLS, 5, 4, 0), null, 'too many polls');
assert.strictEqual(A.nextPartialPoll(2, 4, 4, 1).stall, 2);
assert.strictEqual(A.nextPartialPoll(2, 4, 4, 2), null, 'stalled 3 times');
assert.strictEqual(A.nextPartialPoll(2, 5, 4, 2).stall, 0, 'progress resets stall');
// a cold 25-tile view (4 tiles per request) finishes well inside the poll limit
let pending = 21, prev = null, stall = 0, polls = 0, total = 0;
while (true) {
  const nx = A.nextPartialPoll(polls, prev, pending, stall);
  if (!nx) break;
  total += nx.delay; prev = pending; stall = nx.stall; polls++; pending = Math.max(0, pending - 4);
}
assert.strictEqual(pending, 0);
assert(polls <= 6 && total < 40000, 'cold 25-tile view completes: ' + polls + ' polls, ' + total + ' ms');
log('partial polling OK (%d polls, %d ms)', polls, total);

console.log('ALL AIRSPACE MAP CHECKS PASSED');

// Loading / partial / failure UX state transitions (AirspaceMath.nextUi / uiView)
{
  const idle = A.initialUi();
  assert.deepStrictEqual(A.uiView(idle), { loading: false, status: '', cls: '', notice: '', retry: false, tone: 'warn' });

  // start: spinner + "Loading airspace…" immediately
  let ui = A.nextUi(idle, 'start');
  let v = A.uiView(ui);
  assert.strictEqual(v.loading, true);
  assert.strictEqual(v.status, 'Loading airspace…');
  assert.strictEqual(v.cls, 'busy');
  assert.strictEqual(A.SLOW_MS, 3000);

  // > 3 s: "Fetching FAA airspace…"
  ui = A.nextUi(ui, 'slow');
  assert.strictEqual(A.uiView(ui).status, 'Fetching FAA airspace…');
  assert.strictEqual(A.uiView(ui).loading, true);

  // clean success clears everything
  ui = A.nextUi(ui, 'result', { ok: true, data: { coverage: 'us', status: 'ok', features: [{}] } });
  v = A.uiView(ui, '', '');
  assert.strictEqual(v.loading, false);
  assert.strictEqual(v.notice, '');
  assert.strictEqual(v.status, '');
  // slow after completion is ignored
  assert.strictEqual(A.nextUi(ui, 'slow'), ui);

  // partial while auto-retrying: notice, no Retry button; header still shows loading on the follow-up poll
  ui = A.nextUi(idle, 'result', { ok: true, data: { coverage: 'us', status: 'partial', partial: true, pending_tiles: 2 } });
  v = A.uiView(ui);
  assert.strictEqual(v.notice, 'Airspace partially loaded — some FAA layers timed out');
  assert.strictEqual(v.retry, false);
  assert.strictEqual(v.tone, 'busy');
  const polling = A.nextUi(ui, 'start');
  v = A.uiView(polling);
  assert.strictEqual(v.status, 'Loading airspace…');
  assert.strictEqual(v.notice, 'Airspace partially loaded — some FAA layers timed out', 'notice kept while refetching');

  // partial after polling gave up: Retry offered
  ui = A.nextUi(polling, 'result', { ok: true, data: { coverage: 'us', status: 'partial', partial: true }, gaveUp: true });
  v = A.uiView(ui);
  assert.strictEqual(v.notice, 'Airspace partially loaded — some FAA layers are still missing');
  assert.strictEqual(v.retry, true);

  // unavailable payload: notice + Retry
  ui = A.nextUi(idle, 'result', { ok: true, data: { coverage: 'us', status: 'unavailable', features: [] } });
  v = A.uiView(ui);
  assert.strictEqual(v.notice, 'FAA airspace temporarily unavailable');
  assert.strictEqual(v.retry, true);
  ui = A.nextUi(idle, 'result', { ok: true, data: { unavailable: true } });
  assert.strictEqual(A.uiView(ui).notice, 'FAA airspace temporarily unavailable');

  // network / HTTP error: notice + Retry; Retry hides while the retry is in flight
  ui = A.nextUi(idle, 'result', { ok: false });
  v = A.uiView(ui);
  assert.strictEqual(v.notice, 'Couldn’t load FAA airspace (network or server error)');
  assert.strictEqual(v.retry, true);
  const retrying = A.nextUi(ui, 'start');
  v = A.uiView(retrying);
  assert.strictEqual(v.loading, true);
  assert.strictEqual(v.retry, false);
  assert.ok(v.notice, 'error notice stays visible during retry');
  assert.strictEqual(A.uiView(A.nextUi(idle, 'result', { ok: true, data: null })).notice, 'Couldn’t load FAA airspace (network or server error)');

  // auto-clear on the next clean success (ok, stale, no coverage)
  for (const d of [{ coverage: 'us', status: 'ok', features: [{}] }, { coverage: 'us', status: 'stale', stale: true, features: [] }, { coverage: 'none', features: [] }]) {
    const cleared = A.nextUi(ui, 'result', { ok: true, data: d });
    assert.strictEqual(A.uiView(cleared).notice, '', 'notice cleared by ' + d.status);
    assert.strictEqual(A.uiView(cleared).retry, false);
  }
  // stale keeps its own header text
  assert.strictEqual(A.uiView(A.nextUi(ui, 'result', { ok: true, data: { coverage: 'us', status: 'stale', stale: true } }), 'Airspace data may be out of date', 'warn').status, 'Airspace data may be out of date');
  // turning the layer off resets
  assert.deepStrictEqual(A.nextUi(ui, 'end'), idle);

  // airspace.js wires the spinner, notice, Retry and slow timer, and uses textContent only for notices
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'static', 'airspace.js'), 'utf8');
  for (const needle of ["airspace-spinner", "airspace-notice", "airspace-retry", "AM.SLOW_MS", "uiEvent('start')"]) {
    assert.ok(src.includes(needle), 'airspace.js uses ' + needle);
  }
  assert.ok(!/notice[^\n]*innerHTML/.test(src), 'notice text never set via innerHTML');
  console.log('ALL AIRSPACE LOADING / PARTIAL / FAILURE UX CHECKS PASSED');
}

// ---- Hostile XSS payloads & non-US / error graceful degradation ----
{
  const xss = '<img src=x onerror="alert(1)"><script>evil()</script>';
  const html = A.popupHtml([{
    kind: 'class_b',
    name: xss,
    floor: { value: 0, ref: 'SFC', text: xss },
    ceiling: { text: xss },
    times: xss,
    agency: xss,
    rules: xss,
    remarks: xss,
    drone_note: xss,
  }]);
  assert.ok(!html.includes('<img'), 'raw <img> tag must be escaped');
  assert.ok(!html.includes('<script>'), 'raw <script> tag must be escaped');
  assert.ok(html.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'));

  // Non-US coverage=none and FAA errors stop spinner cleanly (never stuck)
  let ui = A.nextUi(A.initialUi(), 'start');
  assert.strictEqual(ui.loading, true);
  ui = A.nextUi(ui, 'result', { ok: true, data: { coverage: 'none', features: [] } });
  assert.strictEqual(ui.loading, false);
  assert.strictEqual(ui.phase, 'nocoverage');
  assert.strictEqual(ui.notice, null);

  const uiErr = A.nextUi(A.nextUi(A.initialUi(), 'start'), 'result', { ok: false });
  assert.strictEqual(uiErr.loading, false);
  assert.strictEqual(uiErr.notice, 'error');
  assert.strictEqual(A.uiView(uiErr).retry, true);

  const uiUnavail = A.nextUi(A.nextUi(A.initialUi(), 'start'), 'result', { ok: true, data: { status: 'unavailable', features: [] } });
  assert.strictEqual(uiUnavail.loading, false);
  assert.strictEqual(uiUnavail.notice, 'unavailable');
  assert.strictEqual(A.uiView(uiUnavail).retry, true);
  console.log('ALL AIRSPACE XSS & NON-US / ERROR RESILIENCE CHECKS PASSED');
}
