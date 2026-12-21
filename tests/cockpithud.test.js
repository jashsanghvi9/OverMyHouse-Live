// Run: node tests/cockpithud.test.js
'use strict';
const assert = require('assert');
const F = require('../static/cockpitfollow.js');
const H = require('../static/cockpithud.js');

// 1. Cockpit windshield overlays are gone (Tail View shows the aircraft, HUD, pointer & minimap only)
{
  const fs = require('fs');
  const path = require('path');
  for (const k of ['OVERLAY_VIEWBOX', 'OVERLAY_FAMILIES', 'OVERLAY_SPECS', 'resolveOverlayFamily', 'shouldShowOverlay', 'getOverlaySpec']) {
    assert.strictEqual(H[k], undefined, `H.${k} removed`);
  }
  const hudSrc = fs.readFileSync(path.join(__dirname, '..', 'static', 'cockpithud.js'), 'utf8');
  assert(!hudSrc.includes('<svg') && !hudSrc.includes('cockpit-frame'), 'cockpithud.js has no windshield SVG artwork');
  const css = fs.readFileSync(path.join(__dirname, '..', 'static', 'style.css'), 'utf8');
  assert(!css.includes('.cockpit-frame') && !css.includes('.cockpit-switch'), 'dead windshield / switcher CSS removed');
  assert(css.includes('.cockpit-hud-toggle kbd'), 'HUD toggle keyboard hint styling stays');
  console.log('ALL WINDSHIELD-OVERLAY REMOVAL CHECKS PASSED');
}

// 2. HUD value formatting (units, missing values, heading wrap, negative vertical speed, data age)
{
  // Callsign & type
  assert.strictEqual(H.formatCallsign('aal123 '), 'AAL123');
  assert.strictEqual(H.formatCallsign(''), '--');
  assert.strictEqual(H.formatCallsign('   '), '--');
  assert.strictEqual(H.formatCallsign(null), '--');
  assert.strictEqual(H.formatCallsign(undefined), '--');

  assert.strictEqual(H.formatType('b738'), 'B738');
  assert.strictEqual(H.formatType(''), '--');
  assert.strictEqual(H.formatType(null), '--');

  // Altitude (ft)
  assert.strictEqual(H.formatAltitude(35000, false), '35,000 ft');
  assert.strictEqual(H.formatAltitude(4250.6, false), '4,251 ft');
  assert.strictEqual(H.formatAltitude(0, false), '0 ft');
  assert.strictEqual(H.formatAltitude(-0, false), '0 ft');
  assert.strictEqual(H.formatAltitude(-120, false), '-120 ft');
  assert.strictEqual(H.formatAltitude(null, true), 'GND');
  assert.strictEqual(H.formatAltitude(null, false), '--');
  assert.strictEqual(H.formatAltitude(undefined, false), '--');
  assert.strictEqual(H.formatAltitude(NaN, false), '--');
  assert.strictEqual(H.formatAltitude('', false), '--');
  assert.strictEqual(H.formatAltitude(false, false), '--');

  // Ground speed (kt)
  assert.strictEqual(H.formatGroundSpeed(452.4), '452 kt');
  assert.strictEqual(H.formatGroundSpeed(0), '0 kt');
  assert.strictEqual(H.formatGroundSpeed(1025), '1,025 kt');
  assert.strictEqual(H.formatGroundSpeed(-10), '--');
  assert.strictEqual(H.formatGroundSpeed(null), '--');
  assert.strictEqual(H.formatGroundSpeed(undefined), '--');
  assert.strictEqual(H.formatGroundSpeed(NaN), '--');

  // Heading wraparound
  assert.strictEqual(H.formatHeading(0), '000°');
  assert.strictEqual(H.formatHeading(5), '005°');
  assert.strictEqual(H.formatHeading(90), '090°');
  assert.strictEqual(H.formatHeading(359), '359°');
  assert.strictEqual(H.formatHeading(359.6), '000°');
  assert.strictEqual(H.formatHeading(360), '000°');
  assert.strictEqual(H.formatHeading(-1), '359°');
  assert.strictEqual(H.formatHeading(-90), '270°');
  assert.strictEqual(H.formatHeading(725), '005°');
  assert.strictEqual(H.formatHeading(null), '--');
  assert.strictEqual(H.formatHeading(undefined), '--');
  assert.strictEqual(H.formatHeading(NaN), '--');

  // Vertical speed (fpm) including negative & zero
  assert.strictEqual(H.formatVerticalSpeed(1450), '+1,450 fpm');
  assert.strictEqual(H.formatVerticalSpeed(64.4), '+64 fpm');
  assert.strictEqual(H.formatVerticalSpeed(0), '0 fpm');
  assert.strictEqual(H.formatVerticalSpeed(-0), '0 fpm');
  assert.strictEqual(H.formatVerticalSpeed(-850), '-850 fpm');
  assert.strictEqual(H.formatVerticalSpeed(-2350.4), '-2,350 fpm');
  assert.strictEqual(H.formatVerticalSpeed(null), '--');
  assert.strictEqual(H.formatVerticalSpeed(undefined), '--');
  assert.strictEqual(H.formatVerticalSpeed(NaN), '--');

  // Data age formatting & boundary transitions
  assert.strictEqual(H.formatDataAge(0), '0.0s');
  assert.strictEqual(H.formatDataAge(1.24), '1.2s');
  assert.strictEqual(H.formatDataAge(9.94), '9.9s');
  assert.strictEqual(H.formatDataAge(9.96), '10s');
  assert.strictEqual(H.formatDataAge(45.8), '45s');
  assert.strictEqual(H.formatDataAge(60), '1m 00s');
  assert.strictEqual(H.formatDataAge(125.4), '2m 05s');
  assert.strictEqual(H.formatDataAge(-1), '--');
  assert.strictEqual(H.formatDataAge(null), '--');
  assert.strictEqual(H.formatDataAge(undefined), '--');
  assert.strictEqual(H.formatDataAge(NaN), '--');

  // Full formatHudData with all-missing object produces '--' everywhere (never fake numbers)
  const empty = H.formatHudData({});
  assert.deepStrictEqual(empty, {
    callsign: '--',
    type: '--',
    altitude: '--',
    groundSpeed: '--',
    heading: '--',
    verticalSpeed: '--',
    dataAge: '--',
    ageLevel: 'unknown',
    signalLost: false,
  });

  // Full formatHudData with complete descent telemetry
  const full = H.formatHudData({
    callsign: 'ual42 ',
    typecode: 'b77w',
    altFt: 12400,
    ground: false,
    gsKt: 318.2,
    headingDeg: 359.8,
    vrateFpm: -1650,
    dataAgeSec: 2.3,
    signalLost: false,
  });
  assert.deepStrictEqual(full, {
    callsign: 'UAL42',
    type: 'B77W',
    altitude: '12,400 ft',
    groundSpeed: '318 kt',
    heading: '000°',
    verticalSpeed: '-1,650 fpm',
    dataAge: '2.3s',
    ageLevel: 'fresh',
    signalLost: false,
  });

  assert.strictEqual(H.classifyAgeLevel(2, false), 'fresh');
  assert.strictEqual(H.classifyAgeLevel(6, false), 'aging');
  assert.strictEqual(H.classifyAgeLevel(14, false), 'stale');
  assert.strictEqual(H.classifyAgeLevel(1, true), 'stale');
  console.log('ALL HUD FORMATTING CHECKS PASSED');
}

// 3. H toggle state (on by default) & 10 Hz update throttle
{
  const hs = H.createHudState();
  assert.strictEqual(hs.isVisible(), true, 'HUD is ON by default');
  assert.strictEqual(hs.throttleMs, 100, 'HUD throttle defaults to 100 ms (10 Hz max)');

  // 'h' and 'H' toggle visibility
  assert.deepStrictEqual(hs.handleShortcutKey('h'), { handled: true, visible: false, changed: true });
  assert.strictEqual(hs.isVisible(), false);
  assert.deepStrictEqual(hs.handleShortcutKey('H'), { handled: true, visible: true, changed: true });
  assert.strictEqual(hs.isVisible(), true);

  // Modifier keys, editable targets, and other keys are ignored
  assert.strictEqual(hs.handleShortcutKey('h', { ctrlKey: true }).handled, false);
  assert.strictEqual(hs.handleShortcutKey('h', { metaKey: true }).handled, false);
  assert.strictEqual(hs.handleShortcutKey('h', { altKey: true }).handled, false);
  assert.strictEqual(hs.handleShortcutKey('h', { isEditable: true }).handled, false);
  assert.strictEqual(hs.handleShortcutKey('1').handled, false);
  assert.strictEqual(hs.handleShortcutKey('Escape').handled, false);
  assert.strictEqual(hs.isVisible(), true, 'ignored shortcuts preserve HUD state');

  // 10 Hz throttle caps DOM updates at <= 10/s
  let updates = 0;
  for (let ms = 1000; ms < 2000; ms += 16) {
    if (hs.shouldUpdate(ms, false)) updates++;
  }
  assert(updates >= 9 && updates <= 10, `expected <= 10 updates in 1 s at 60 fps (got ${updates})`);

  // Force flag overrides throttle; toggling off->on resets throttle for instant refresh
  assert.strictEqual(hs.shouldUpdate(3000, false), true, 'allows update once >= 100 ms elapsed');
  assert.strictEqual(hs.shouldUpdate(3050, false), false, 'throttled within 100 ms');
  assert.strictEqual(hs.shouldUpdate(3050, true), true, 'force update bypasses throttle');
  hs.toggle(); // off
  hs.toggle(); // on -> resets throttle
  assert.strictEqual(hs.shouldUpdate(3060, false), true, 'immediate update right after re-enabling HUD');
  console.log('ALL H TOGGLE & 10 HZ THROTTLE CHECKS PASSED');
}

// 4. Live-follow HUD integration: missing values stay '--', zero stays numeric,
//    and signal-lost freezes telemetry while data age keeps counting up.
{
  // Missing telemetry fields on airborne plane -> '--' (never fake 0s)
  const sparse = F.createFollowState({
    hex: 'abc001', lat: 32.9, lon: -97.0, ground: false, seen_pos: 1.0,
  }, 5000);
  const sparseFmt = H.formatHudData(F.stepFrame(sparse, 5000).hud);
  assert.strictEqual(sparseFmt.callsign, '--');
  assert.strictEqual(sparseFmt.type, '--');
  assert.strictEqual(sparseFmt.altitude, '--');
  assert.strictEqual(sparseFmt.groundSpeed, '--');
  assert.strictEqual(sparseFmt.heading, '--');
  assert.strictEqual(sparseFmt.verticalSpeed, '--');
  assert.strictEqual(sparseFmt.dataAge, '1.0s');

  // Genuine numeric zeros are displayed truthfully (not treated as missing)
  const zeros = F.createFollowState({
    hex: 'zer001', callsign: 'N12345', type: 'C172',
    lat: 32.9, lon: -97.0, alt: 0, gs: 0, track: 0, vrate: 0, ground: false, seen_pos: 0,
  }, 5000);
  const zeroFmt = H.formatHudData(F.stepFrame(zeros, 5000).hud);
  assert.strictEqual(zeroFmt.altitude, '0 ft');
  assert.strictEqual(zeroFmt.groundSpeed, '0 kt');
  assert.strictEqual(zeroFmt.heading, '000°');
  assert.strictEqual(zeroFmt.verticalSpeed, '0 fpm');
  assert.strictEqual(zeroFmt.dataAge, '0.0s');

  // Signal-lost freeze: telemetry values freeze while data age keeps counting up
  const live = F.createFollowState({
    hex: 'frz001', callsign: 'DAL77', type: 'A321',
    lat: 33.0, lon: -97.0, alt: 18000, gs: 380, track: 270, vrate: -900, ground: false, seen_pos: 1.0,
  }, 10000);
  // Advance to timeout freeze (12 s after last packet -> t = 22500 ms)
  for (let ms = 10500; ms <= 22000; ms += 500) F.stepFrame(live, ms);
  const atFreeze = F.stepFrame(live, 22500);
  assert.strictEqual(atFreeze.signalLost, true);
  const fmtFreeze1 = H.formatHudData(atFreeze.hud);

  const later = F.stepFrame(live, 42500); // 20 s later while still frozen
  assert.strictEqual(later.signalLost, true);
  const fmtFreeze2 = H.formatHudData(later.hud);

  assert.strictEqual(fmtFreeze2.callsign, fmtFreeze1.callsign, 'callsign frozen');
  assert.strictEqual(fmtFreeze2.type, fmtFreeze1.type, 'type frozen');
  assert.strictEqual(fmtFreeze2.altitude, fmtFreeze1.altitude, 'altitude frozen');
  assert.strictEqual(fmtFreeze2.groundSpeed, fmtFreeze1.groundSpeed, 'ground speed frozen');
  assert.strictEqual(fmtFreeze2.heading, fmtFreeze1.heading, 'heading frozen');
  assert.strictEqual(fmtFreeze2.verticalSpeed, fmtFreeze1.verticalSpeed, 'vertical speed frozen');
  assert(later.hud.dataAgeSec > atFreeze.hud.dataAgeSec + 19.5, 'data age keeps counting while frozen');
  assert.strictEqual(fmtFreeze1.dataAge, '13s');
  assert.strictEqual(fmtFreeze2.dataAge, '33s');
  assert.strictEqual(fmtFreeze2.ageLevel, 'stale');

  // Historical aircraft opens frozen with '--' data age (never fake 0.0s)
  const hist = F.createFollowState({
    hex: 'his002', callsign: 'SWA99', type: 'B738', lat: 33.0, lon: -97.0, alt: 6000, _historical: true,
  }, 10000);
  const histFmt = H.formatHudData(F.stepFrame(hist, 15000).hud);
  assert.strictEqual(histFmt.signalLost, true);
  assert.strictEqual(histFmt.dataAge, '--');
  console.log('ALL LIVE-FOLLOW HUD & SIGNAL-LOST AGING CHECKS PASSED');
}

// Feed health pill formatting (rate-limited / backing off / unavailable / reconnecting / healthy)
{
  const f = (info) => H.formatFeedHealth(info);
  assert.strictEqual(typeof H.formatFeedHealth, 'function');
  // healthy: hidden
  assert.deepStrictEqual(f({ state: { feed_ok: true, feed_backoff: false, feed_limited: false, poll_s: 10 } }), { show: false, text: '', kind: '' });
  assert.strictEqual(f(null).show, false);
  assert.strictEqual(f({ state: null }).show, false);
  // Tail View fast poll (2 s) is not a backoff
  assert.strictEqual(f({ state: { feed_ok: true, feed_backoff: false, poll_s: 2 } }).show, false);
  // 429 rate-limited
  assert.deepStrictEqual(f({ state: { feed_ok: true, feed_backoff: true, feed_limited: true, poll_s: 15 } }),
    { show: true, text: 'Rate-limited · backing off to 15s', kind: 'warn' });
  // non-429 error backoff
  assert.deepStrictEqual(f({ state: { feed_ok: true, feed_backoff: true, feed_limited: false, poll_s: 15 } }),
    { show: true, text: 'Feed backing off · 15s', kind: 'warn' });
  assert.strictEqual(f({ state: { feed_ok: true, feed_backoff: true, poll_s: 7.5 } }).text, 'Feed backing off · 7.5s');
  // feed unavailable wins over backoff
  assert.deepStrictEqual(f({ state: { feed_ok: false, feed_backoff: true, feed_limited: true, poll_s: 30 } }),
    { show: true, text: 'Feed unavailable · retrying…', kind: 'bad' });
  // server unreachable
  assert.deepStrictEqual(f({ state: { feed_ok: true }, unreachable: true }),
    { show: true, text: 'Server unreachable · retrying…', kind: 'bad' });
  // SSE reconnecting while feed healthy
  assert.deepStrictEqual(f({ state: { feed_ok: true, feed_backoff: false }, reconnecting: true }),
    { show: true, text: 'Reconnecting…', kind: 'info' });
  // clears when healthy and reconnected
  assert.strictEqual(f({ state: { feed_ok: true, feed_backoff: false }, reconnecting: false }).show, false);

  // cockpit.js renders the pill next to DATA AGE; app.js renders it beside the feed status
  const fs = require('fs');
  const path = require('path');
  const ck = fs.readFileSync(path.join(__dirname, '..', 'static', 'cockpit.js'), 'utf8');
  assert.ok(ck.includes("feedPill.className = 'cockpit-feed-health'"), 'Tail View HUD has feed health pill');
  assert.ok(ck.includes('rAge.row, feedPill'), 'pill placed right after DATA AGE');
  assert.ok(ck.includes('setFeedHealth'), 'CockpitView exposes setFeedHealth');
  const app = fs.readFileSync(path.join(__dirname, '..', 'static', 'app.js'), 'utf8');
  assert.ok(app.includes("'feed-health'") && app.includes('renderFeedHealth()'), '2D map feed health pill wired');
  assert.ok(app.includes("'Loading Tail View…'") && app.includes('tail-load-error'), 'Tail View lazy-load feedback wired');
  // The loading label must be painted before cached scripts resolve and the map init runs.
  const openFn = app.slice(app.indexOf('async function openCockpitForAircraft'));
  const iLoad = openFn.indexOf("setTailButtonLoading(button, true);");
  const iPaint = openFn.indexOf('await nextPaint();');
  const iAssets = openFn.indexOf('await loadCockpitAssets();');
  assert.ok(iLoad >= 0 && iPaint > iLoad && iAssets > iPaint, 'Tail View loading state is set, then painted, before assets load');
  assert.ok(/function nextPaint\(\)/.test(app) && app.includes('requestAnimationFrame(() => setTimeout(resolve, 0))'), 'nextPaint waits past the next frame');
  console.log('ALL FEED HEALTH PILL CHECKS PASSED');
}

// Tail View refresh-rate picker (2s Fast / 4s Balanced / 10s Gentle)
{
  assert.deepStrictEqual(H.TAIL_REFRESH_OPTIONS.map((o) => o.s), [2, 4, 10]);
  assert.deepStrictEqual(H.TAIL_REFRESH_OPTIONS.map((o) => o.name), ['Fast', 'Balanced', 'Gentle']);
  assert.strictEqual(H.TAIL_REFRESH_DEFAULT, 10, 'default is 10s (Gentle)');

  // Validation / clamping to the allowed options
  for (const v of [2, 4, 10, '2', '4', '10']) assert.ok([2, 4, 10].includes(H.normalizeTailRefresh(v)), String(v));
  assert.strictEqual(H.normalizeTailRefresh('4'), 4);
  assert.strictEqual(H.normalizeTailRefresh(10), 10);
  for (const v of [null, undefined, '', ' ', 'junk', 0, 1, 3, 5, 6, 30, -4, true, false, NaN, Infinity, {}, [], '4s']) {
    assert.strictEqual(H.normalizeTailRefresh(v), 10, `invalid ${JSON.stringify(v)} -> default 10`);
  }

  // localStorage persistence + fallback
  const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };
  let st = mem();
  assert.strictEqual(H.loadTailRefresh(st), 10, 'missing -> default 10');
  assert.strictEqual(H.saveTailRefresh(st, 4), 4);
  assert.strictEqual(st.getItem(H.TAIL_REFRESH_KEY), '4');
  assert.strictEqual(H.loadTailRefresh(st), 4, 'persisted choice restored');
  H.saveTailRefresh(st, 10);
  assert.strictEqual(H.loadTailRefresh(st), 10);
  assert.strictEqual(H.saveTailRefresh(st, 7), 10, 'invalid choice stored as default');
  st.setItem(H.TAIL_REFRESH_KEY, 'garbage');
  assert.strictEqual(H.loadTailRefresh(st), 10, 'corrupt stored value -> default 10');
  st.setItem(H.TAIL_REFRESH_KEY, '3');
  assert.strictEqual(H.loadTailRefresh(st), 10);
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.strictEqual(H.loadTailRefresh(broken), 10, 'storage error -> default 10');
  assert.strictEqual(H.saveTailRefresh(broken, 4), 4, 'storage error does not throw');

  // Lease payload wiring
  assert.deepStrictEqual(H.tailLeasePayload('client-abc123', 4, false), { id: 'client-abc123', interval_s: 4, release: false });
  assert.deepStrictEqual(H.tailLeasePayload('client-abc123', 10, true), { id: 'client-abc123', interval_s: 10, release: true });
  assert.deepStrictEqual(H.tailLeasePayload('client-abc123', 'junk', false), { id: 'client-abc123', interval_s: 10, release: false });
  assert.deepStrictEqual(H.tailLeasePayload('client-abc123', undefined), { id: 'client-abc123', interval_s: 10, release: false });

  // Fallback state polling cadence
  assert.strictEqual(H.tailStatePollDelayMs(2000, false, 10, 10), 2000, 'idle 2D map unchanged');
  assert.strictEqual(H.tailStatePollDelayMs(2000, true, 2, 2), 2000);
  assert.strictEqual(H.tailStatePollDelayMs(2000, true, 4, 4), 4000);
  assert.strictEqual(H.tailStatePollDelayMs(2000, true, 10, 10), 10000);
  assert.strictEqual(H.tailStatePollDelayMs(2000, true, 4, 2), 4000, 'another client faster: still this choice');
  assert.strictEqual(H.tailStatePollDelayMs(2000, true, 2, 15), 15000, 'server backoff wins');
  assert.strictEqual(H.tailStatePollDelayMs(2000, true, 'junk', null), 10000, 'invalid choice -> default 10s');
  assert.strictEqual(H.normalizeTailRefresh('2'), 2, 'saved 2s choice is kept');
  assert.strictEqual(H.loadTailRefresh((() => { const m = mem(); m.setItem(H.TAIL_REFRESH_KEY, '2'); return m; })()), 2, 'stored 2s choice is kept');

  // cockpit.js wiring: picker in the right HUD panel, lease sends interval_s, re-sends on change, stable per-tab id
  const fs = require('fs');
  const path = require('path');
  const ck = fs.readFileSync(path.join(__dirname, '..', 'static', 'cockpit.js'), 'utf8');
  assert.ok(ck.includes('hudRight.append(rAlt.row, rVs.row, rAge.row, feedPill, refreshPicker)'), 'picker placed under the feed pill');
  assert.ok(ck.includes('H.tailLeasePayload(leaseId, refreshSec, release)'), 'lease body carries interval_s');
  assert.ok(ck.includes("b.setAttribute('aria-pressed', String(on))"), 'active choice uses aria-pressed');
  assert.ok(/if \(changed && overlay && leaseHeld && !document\.hidden\) sendLease\(false, false\);/.test(ck), 'rate change re-sends the lease');
  assert.ok(ck.includes("sessionStorage.getItem(LEASE_ID_KEY)"), 'stable per-tab client id');
  assert.ok(ck.includes('releaseLease(true);'), 'lease released on close');
  const app = fs.readFileSync(path.join(__dirname, '..', 'static', 'app.js'), 'utf8');
  assert.ok(app.includes('setTimeout(poll, fallbackPollDelayMs())'), 'fallback polling follows Tail View refresh choice');
  const css = fs.readFileSync(path.join(__dirname, '..', 'static', 'style.css'), 'utf8');
  assert.ok(css.includes('.cockpit-refresh-btn.is-active'), 'active picker styling');
  console.log('ALL TAIL REFRESH PICKER CHECKS PASSED');
}

// ---- DEMO_MODE 10s lock & hostile telemetry payloads ----
{
  const store = new Map([['tailRefreshSec', '2']]);
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  for (const raw of [2, 4, 10, '2', '4', '0', '-1', 'junk', null, undefined, NaN, Infinity]) {
    assert.strictEqual(H.normalizeTailRefresh(raw, true), 10);
    assert.strictEqual(H.saveTailRefresh(storage, raw, true), 10);
  }
  assert.strictEqual(H.loadTailRefresh(storage, true), 10);
  assert.strictEqual(store.get('tailRefreshSec'), '2', 'DEMO_MODE does not mutate localStorage');
  assert.strictEqual(H.tailStatePollDelayMs(2000, true, 2, 2, true), 10000);
  assert.strictEqual(H.tailStatePollDelayMs(2000, true, 4, 4, true), 10000);
  assert.strictEqual(H.tailStatePollDelayMs(2000, true, 2, 15, true), 15000);

  const d = H.formatHudData({
    callsign: '<img src=x onerror=alert(1)>',
    type: '<script>alert(1)</script>',
    altFt: NaN,
    gsKt: Infinity,
    trackDeg: -Infinity,
    vrateFpm: 1e12,
    ageSec: -5,
  });
  assert.strictEqual(d.altitude, H.MISSING);
  assert.strictEqual(d.groundSpeed, H.MISSING);
  assert.strictEqual(d.heading, H.MISSING);
  assert.strictEqual(d.dataAge, H.MISSING);
  assert.ok(typeof d.callsign === 'string');

  const fs = require('fs');
  const path = require('path');
  const ck = fs.readFileSync(path.join(__dirname, '..', 'static', 'cockpit.js'), 'utf8');
  assert.ok(ck.includes('Demo locked to 10s'), 'cockpit.js renders Demo locked to 10s hint');
  assert.ok(ck.includes('b.disabled = lockedOut;'), 'cockpit.js disables 2s/4s buttons in DEMO_MODE');
  console.log('ALL DEMO_MODE 10S LOCK & HOSTILE HUD PAYLOAD CHECKS PASSED');
}
