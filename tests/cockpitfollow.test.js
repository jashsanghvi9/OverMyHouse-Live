// Run: node tests/cockpitfollow.test.js
'use strict';
const assert = require('assert');
const M = require('../static/cockpitmath.js');
const F = require('../static/cockpitfollow.js');
const P = require('../static/cockpitplane.js');

const near = (a, b, tol, msg) => assert(Math.abs(a - b) <= tol, `${msg}: got ${a}, expected ${b} (±${tol})`);

// 1. Bounded dead-reckoning & smooth interpolation between SSE updates
{
  assert.strictEqual(F.boundedDrSec(0), 0);
  near(F.boundedDrSec(2.0), 2.0, 1e-9, 'linear within 3.5 s');
  assert(F.boundedDrSec(10) < F.MAX_DR_CAP_SEC && F.boundedDrSec(10) > 5.0, 'asymptotes smoothly toward 6 s cap');
  assert(F.boundedDrSec(1000) <= F.MAX_DR_CAP_SEC + 1e-9, 'never exceeds MAX_DR_CAP_SEC');

  // Smooth eastbound flight at 360 kt (~185.2 m/s), 10,000 ft, climbing 600 fpm
  const st = F.createFollowState({
    hex: 'abc123', callsign: 'AAL100', type: 'B738',
    lat: 33.0, lon: -97.0, alt: 10000, gs: 360, track: 90, vrate: 600, ground: false, seen_pos: 0,
  }, 1000);
  assert.strictEqual(st.hex, 'ABC123');
  assert.strictEqual(st.signalLost, false);

  let prevLon = -97.0;
  let prevAlt = 10000 * M.FT_TO_M;
  for (let ms = 1100; ms <= 2000; ms += 100) {
    const step = F.stepFrame(st, ms);
    assert.strictEqual(step.ready, true);
    assert.strictEqual(step.signalLost, false);
    assert(step.pose.lon > prevLon, `monotonically moves east at ${ms}ms`);
    assert(step.pose.altM > prevAlt, `monotonically climbs at ${ms}ms`);
    prevLon = step.pose.lon;
    prevAlt = step.pose.altM;
  }

  // Feed update with slight lateral offset: next single 50 ms frame must blend smoothly (not jump)
  const beforeLat = st.display.lat;
  const shiftedLat = 33.001; // ~111 m north correction
  F.ingestUpdate(st, {
    hex: 'abc123', lat: shiftedLat, lon: prevLon, alt: 10050, gs: 360, track: 90, vrate: 600, seen_pos: 0,
  }, 2050);
  const stepSmooth = F.stepFrame(st, 2100);
  assert(stepSmooth.pose.lat > beforeLat && stepSmooth.pose.lat < shiftedLat - 0.0005,
    'blends smoothly toward new fix without snapping');

  // After ~1.5 s of frames, display converges near target
  for (let ms = 2150; ms <= 3600; ms += 50) F.stepFrame(st, ms);
  near(st.display.lat, shiftedLat, 0.00015, 'converges smoothly to updated latitude');

  // Huge teleport (> 5 km) snaps directly instead of flying across the city
  F.ingestUpdate(st, {
    hex: 'abc123', lat: 34.0, lon: -96.0, alt: 12000, gs: 360, track: 90, seen_pos: 0,
  }, 4000);
  near(st.display.lat, 34.0, 1e-6, 'teleport snaps lat');
  near(st.display.lon, -96.0, 1e-6, 'teleport snaps lon');
  // Backdated fix age (seen_pos + snapshot.age_s) aligns with glide() and avoids backward snap on repeated fixes (450 kt probe)
  {
    const gsKt = 450;
    const vMs = gsKt * M.KT_TO_MS; // ~231.5 m/s
    const startLat = 33.0;
    const probe = F.createFollowState({
      hex: 'prb450', lat: startLat, lon: -97.0, alt: 30000, gs: gsKt, track: 0, vrate: 0, seen_pos: 1.0,
    }, 10000, { ageSec: 0.5 });
    // Anchor backdated by 1.5 s (seen_pos 1.0 + age_s 0.5)
    near(probe.anchor.atMs, 8500, 1e-6, 'anchor backdated by seen_pos + age_s');
    near((probe.display.lat - startLat) * 111320, vMs * 1.5, 2, 'initial display projects forward by position age');

    // Repeat same fix at t=11s (seen_pos=2) and t=12s (seen_pos=3) while stepping smoothly
    let maxLat = probe.display.lat;
    for (let ms = 10100; ms <= 12900; ms += 100) {
      if (ms === 11000) {
        F.ingestFeedSnapshot(probe, {
          feed_ok: true, age_s: 0.5,
          aircraft: [{ hex: 'PRB450', lat: startLat, lon: -97.0, alt: 30000, gs: gsKt, track: 0, vrate: 0, seen_pos: 2.0 }],
        }, ms);
      } else if (ms === 12000) {
        F.ingestFeedSnapshot(probe, {
          feed_ok: true, age_s: 0.5,
          aircraft: [{ hex: 'PRB450', lat: startLat, lon: -97.0, alt: 30000, gs: gsKt, track: 0, vrate: 0, seen_pos: 3.0 }],
        }, ms);
      }
      const s = F.stepFrame(probe, ms);
      assert(s.pose.lat >= maxLat - 1e-7, `no backward jump during repeated fix at ${ms}ms`);
      maxLat = Math.max(maxLat, s.pose.lat);
    }
    // New real fix arrives at t=13s (measured at t=12.5s, 4.0s after original fix at t=8.5s)
    const newFixLat = startLat + (vMs * 4.0) / 111320;
    F.ingestFeedSnapshot(probe, {
      feed_ok: true, age_s: 0,
      aircraft: [{ hex: 'PRB450', lat: newFixLat, lon: -97.0, alt: 30000, gs: gsKt, track: 0, vrate: 0, seen_pos: 0.5 }],
    }, 13000);
    for (let ms = 13050; ms <= 13500; ms += 50) {
      const s = F.stepFrame(probe, ms);
      assert(s.pose.lat >= maxLat - 1e-6, `no backward snap after new fix arrives at ${ms}ms`);
      maxLat = Math.max(maxLat, s.pose.lat);
    }
  }
  console.log('ALL INTERPOLATION & BOUNDED-DR CHECKS PASSED');
}

// 2. Signal lost: timeout, disappearance, stale seen_pos, freeze, and recovery
{
  const st = F.createFollowState({
    hex: 'a1b2c3', callsign: 'DAL42', type: 'A321',
    lat: 32.9, lon: -97.0, alt: 5000, gs: 240, track: 0, vrate: 0, ground: false, seen_pos: 0,
  }, 0);

  // Advance with no new updates: stays bounded, then freezes at STALE_TIMEOUT_MS (12 s)
  for (let ms = 500; ms <= 11500; ms += 500) F.stepFrame(st, ms);
  const distBeforeFreezeM = (st.display.lat - 32.9) * 111320;
  // At 240 kt = 123.5 m/s, capped at 6 s -> max drift ~741 m (no runaway km drift!)
  assert(distBeforeFreezeM > 400 && distBeforeFreezeM < 800,
    `dead-reckoning bounded (${distBeforeFreezeM.toFixed(0)} m, expected < 800 m)`);

  const frozenStep = F.stepFrame(st, F.STALE_TIMEOUT_MS + 100);
  assert.strictEqual(frozenStep.signalLost, true, 'triggers signalLost after timeout');
  const frozenLat = frozenStep.pose.lat;
  const frozenLon = frozenStep.pose.lon;
  const frozenTrack = frozenStep.pose.track;

  // Further frames remain completely frozen
  const laterStep = F.stepFrame(st, F.STALE_TIMEOUT_MS + 10000);
  assert.strictEqual(laterStep.signalLost, true);
  assert.strictEqual(laterStep.pose.lat, frozenLat, 'frozen lat unchanged');
  assert.strictEqual(laterStep.pose.lon, frozenLon, 'frozen lon unchanged');
  assert.strictEqual(laterStep.pose.track, frozenTrack, 'frozen track unchanged');

  // Plane reappears on live SSE snapshot -> clears signalLost and resumes
  F.ingestFeedSnapshot(st, {
    feed_ok: true,
    aircraft: [{ hex: 'A1B2C3', lat: frozenLat + 0.002, lon: -97.0, alt: 5100, gs: 240, track: 5, seen_pos: 0 }],
  }, F.STALE_TIMEOUT_MS + 11000);
  assert.strictEqual(st.signalLost, false, 'resumes live follow on reappearance');

  // Single missing snapshot stays inside grace period (no flicker!)
  F.ingestFeedSnapshot(st, { feed_ok: true, aircraft: [{ hex: 'OTHER1', lat: 32.9, lon: -97.0 }] },
    F.STALE_TIMEOUT_MS + 12000);
  assert.strictEqual(st.signalLost, false, 'single missing snapshot does not flicker signalLost');

  // Second consecutive missing snapshot triggers signalLost with reason 'missing'
  F.ingestFeedSnapshot(st, { feed_ok: true, aircraft: [{ hex: 'OTHER1', lat: 32.9, lon: -97.0 }] },
    F.STALE_TIMEOUT_MS + 13000);
  assert.strictEqual(st.signalLost, true, 'two consecutive missing snapshots set signalLost');
  assert.strictEqual(st.signalLostReason, 'missing');

  // Stale seen_pos >= 15 s sets signalLost
  F.ingestFeedSnapshot(st, {
    feed_ok: true,
    aircraft: [{ hex: 'A1B2C3', lat: 32.91, lon: -97.0, alt: 5100, gs: 240, track: 5, seen_pos: 18 }],
  }, F.STALE_TIMEOUT_MS + 13000);
  assert.strictEqual(st.signalLost, true, 'stale seen_pos sets signalLost');

  // Stationary ground plane stays live while present with fresh seen_pos
  const gnd = F.createFollowState({
    hex: 'gnd001', lat: 32.8998, lon: -97.0403, alt: null, ground: true, gs: 0, track: 180, seen_pos: 1,
  }, 1000);
  F.ingestFeedSnapshot(gnd, {
    feed_ok: true,
    aircraft: [{ hex: 'GND001', lat: 32.8998, lon: -97.0403, alt: null, ground: true, gs: 0, track: 180, seen_pos: 2 }],
  }, 3000);
  const gndStep = F.stepFrame(gnd, 3500);
  assert.strictEqual(gndStep.signalLost, false, 'stationary ground aircraft stays live');
  assert.strictEqual(gndStep.pose.ground, true);
  assert.strictEqual(gndStep.pose.bankDeg, 0);
  assert.strictEqual(gndStep.pose.pitchDeg, 0);

  // Historical aircraft opens frozen
  const hist = F.createFollowState({
    hex: 'his001', lat: 32.9, lon: -97.0, alt: 4000, _historical: true,
  }, 1000);
  assert.strictEqual(hist.signalLost, true, 'historical aircraft opens frozen');
  console.log('ALL SIGNAL-LOST, FREEZE & RECOVERY CHECKS PASSED');
}

// 3. Heading 359 <-> 0 wraparound, bank angle sign, and lastKnownAltM hold
{
  const st = F.createFollowState({
    hex: 'trn001', type: 'B77W', lat: 33.0, lon: -97.0, alt: 35000, gs: 450, track: 358, seen_pos: 0,
  }, 0);

  // Right turn across North: 358 -> 4 (+6 deg in 1 s)
  F.ingestUpdate(st, {
    hex: 'trn001', lat: 33.002, lon: -97.0, alt: 35000, gs: 450, track: 4, seen_pos: 0,
  }, 1000);
  assert(st.targetBankDeg > 5, `right turn produces positive bank (${st.targetBankDeg})`);

  // Step across the wrap: interpolated track stays near 0/360 (never swings through 180!)
  for (let ms = 1050; ms <= 1500; ms += 50) {
    const s = F.stepFrame(st, ms);
    const distFromNorth = Math.min(s.pose.track, 360 - s.pose.track);
    assert(distFromNorth <= 6.1, `heading stays across North wrap (got ${s.pose.track})`);
  }
  assert(st.display.bankDeg > 2, 'smoothed display bank reflects right turn');

  // Airborne packet with dropped altitude (alt: null) holds lastKnownAltM instead of dropping to ground
  F.ingestUpdate(st, {
    hex: 'trn001', lat: 33.004, lon: -97.0, alt: null, ground: false, gs: 450, track: 4, seen_pos: 0,
  }, 2000);
  const held = F.stepFrame(st, 2100);
  near(held.pose.lastKnownAltM, 35000 * M.FT_TO_M, 1, 'lastKnownAltM preserved');
  near(held.pose.altM, 35000 * M.FT_TO_M, 10, 'airborne pose holds cruise altitude when alt drops');

  // Wings level back toward 0 after flying straight for > 2.5 s
  for (let ms = 2200; ms <= 7000; ms += 100) {
    if (ms % 1000 === 0) {
      F.ingestUpdate(st, {
        hex: 'trn001', lat: 33.004 + (ms - 2000) * 1e-6, lon: -97.0, alt: 35000, gs: 450, track: 4, seen_pos: 0,
      }, ms);
    }
    F.stepFrame(st, ms);
  }
  assert(Math.abs(st.display.bankDeg) < 2, `wings level back out (${st.display.bankDeg})`);
  console.log('ALL WRAPAROUND, BANK & ALT-HOLD CHECKS PASSED');
}

// 4. Tail View only: the Nose / Cockpit / Tail switcher and its 1/2/3 shortcuts are gone
{
  const fs = require('fs');
  const path = require('path');
  for (const k of ['createSwitcherState', 'SWITCHER_STORAGE_KEY', 'SHORTCUT_TO_MOUNT', 'MOUNT_ORDER']) {
    assert.strictEqual(F[k], undefined, `CockpitFollow.${k} removed`);
  }
  const view = fs.readFileSync(path.join(__dirname, '..', 'static', 'cockpit.js'), 'utf8');
  for (const gone of ['cockpit-switch', 'cockpit-frame', 'setMount', 'getSwitcher', 'createSwitcherState',
    'syncOverlayFrame', 'getOverlaySpec', 'groundLookAt', "'nose'", 'omh_cockpit_mount']) {
    assert(!view.includes(gone), `cockpit.js no longer contains ${gone}`);
  }
  assert(!/<kbd>[123]<\/kbd>/.test(view), 'cockpit.js has no 1/2/3 mount shortcut keys');
  assert(!view.includes('Camera view'), 'cockpit.js has no camera-view switcher group');
  assert(view.includes("getMount: () => 'tail'"), 'cockpit.js is locked to the tail mount');
  assert(view.includes("mount: 'tail'"), 'the 3D plane is always rendered for the tail mount');
  // HUD toggle (H), Close (button + Escape), destination pointer and minimap stay
  assert(view.includes('cockpit-hud-toggle') && view.includes("e.key === 'Escape'"), 'HUD toggle and Escape-to-close stay');
  assert(view.includes('CockpitNav'), 'destination pointer + minimap stay wired');

  // User-facing labels say "Tail View"
  const app = fs.readFileSync(path.join(__dirname, '..', 'static', 'app.js'), 'utf8');
  assert(view.includes("tag.textContent = 'TAIL VIEW';"), 'top-left pill badge reads TAIL VIEW');
  assert(view.includes("overlay.setAttribute('aria-label', 'Tail View');"), 'dialog aria-label is Tail View');
  assert(view.includes("'Close Tail View'"), 'Close button aria-label is Close Tail View');
  assert(view.includes('Tail View requires WebGL'), 'WebGL error text says Tail View');
  assert(app.includes('>Tail View</button>'), 'entry button reads Tail View');
  for (const [name, src] of [['cockpit.js', view], ['app.js', app]]) {
    assert(!/cockpit view/i.test(src), `${name} has no user-facing "Cockpit View" text`);
  }
  // ?tail=1 opts in, ?tail=0 hides Tail View for that page load
  assert(app.includes("qs.get('tail') === '1'"), 'app.js accepts ?tail=1');
  assert(app.includes("qs.get('tail') === '0'"), 'app.js accepts ?tail=0');
  assert(app.includes("document.body.classList.contains('demo-mode')"), 'demo-mode forced-off check stays');
  console.log('ALL TAIL-ONLY VIEW, SHORTCUT REMOVAL & TAIL VIEW LABEL CHECKS PASSED');
}

// Shared 10 s feed simulation used by tests and by the before/after numbers in the PR.
function simulate(F, opts) {
  const o = Object.assign({ gsKt: 450, turnDps: 0, turnStartSec: 0, pollSec: 10, seenPos: 0.5, ageSec: 0.3,
    durationSec: 120, fps: 60, warmupSec: 20, passPoll: true }, opts || {});
  const D2R = Math.PI / 180, KT = 0.514444, MPD = 111320;
  const v = o.gsKt * KT;
  const lat0 = 33.0, lon0 = -97.0, hdg0 = 60;
  // Truth: straight until turnStartSec, then constant-rate turn (analytic)
  function truth(tSec) {
    const ts = Math.min(tSec, o.turnStartSec);
    let n = Math.cos(hdg0 * D2R) * v * ts, e = Math.sin(hdg0 * D2R) * v * ts, h = hdg0;
    const tt = tSec - ts;
    if (tt > 0) {
      if (o.turnDps) {
        const w = o.turnDps * D2R, h0 = hdg0 * D2R, h1 = h0 + w * tt;
        n += (v / w) * (Math.sin(h1) - Math.sin(h0));
        e += (v / w) * (Math.cos(h0) - Math.cos(h1));
        h = hdg0 + o.turnDps * tt;
      } else { n += Math.cos(hdg0 * D2R) * v * tt; e += Math.sin(hdg0 * D2R) * v * tt; }
    }
    return { lat: lat0 + n / MPD, lon: lon0 + e / (MPD * Math.cos(lat0 * D2R)), track: ((h % 360) + 360) % 360, n, e };
  }
  function fixAt(tSec) {
    const fx = truth(tSec - o.seenPos - o.ageSec);
    return { hex: 'sim001', type: 'B738', lat: fx.lat, lon: fx.lon, alt: 35000, gs: o.gsKt, track: fx.track, vrate: 0, seen_pos: o.seenPos };
  }
  const snap = (tSec) => {
    const s = { feed_ok: true, age_s: o.ageSec, aircraft: [fixAt(tSec)] };
    if (o.passPoll) s.poll_s = o.pollSec;
    return s;
  };
  const st = F.createFollowState(fixAt(0), 0, o.passPoll ? { ageSec: o.ageSec, pollSec: o.pollSec } : { ageSec: o.ageSec });
  const frameMs = 1000 / o.fps;
  let nextSnap = o.pollSec * 1000;
  let prev = null;
  const out = { minRatio: Infinity, maxRatio: 0, maxFrameSpeed: 0, maxBehindM: 0, maxErrM: 0, backward: 0,
    hdgReversals: 0, bankMin: Infinity, bankMax: -Infinity, bankSignFlips: 0, lost: false };
  let prevHdgRate = null, prevBankSign = 0;
  for (let ms = frameMs; ms <= o.durationSec * 1000; ms += frameMs) {
    if (ms >= nextSnap) { F.ingestFeedSnapshot(st, snap(nextSnap / 1000), ms); nextSnap += o.pollSec * 1000; }
    const s = F.stepFrame(st, ms);
    if (s.signalLost) out.lost = true;
    const p = s.pose;
    if (prev) {
      const dn = (p.lat - prev.lat) * MPD, de = (p.lon - prev.lon) * MPD * Math.cos(p.lat * D2R);
      const sp = Math.hypot(dn, de) / (frameMs / 1000);
      const tr = truth(ms / 1000);
      const along = dn * Math.cos(tr.track * D2R) + de * Math.sin(tr.track * D2R);
      if (ms / 1000 >= o.warmupSec) {
        out.minRatio = Math.min(out.minRatio, sp / v);
        out.maxRatio = Math.max(out.maxRatio, sp / v);
        out.maxFrameSpeed = Math.max(out.maxFrameSpeed, sp);
        if (along < 0) out.backward++;
        const en = (p.lat - tr.lat) * MPD, ee = (p.lon - tr.lon) * MPD * Math.cos(p.lat * D2R);
        out.maxErrM = Math.max(out.maxErrM, Math.hypot(en, ee));
        const behind = -(en * Math.cos(tr.track * D2R) + ee * Math.sin(tr.track * D2R));
        out.maxBehindM = Math.max(out.maxBehindM, behind);
        let hr = ((p.track - prev.track + 540) % 360) - 180;
        if (prevHdgRate !== null && Math.abs(hr) > 1e-6 && Math.abs(prevHdgRate) > 1e-6 && Math.sign(hr) !== Math.sign(prevHdgRate)) out.hdgReversals++;
        if (Math.abs(hr) > 1e-6) prevHdgRate = hr;
        out.bankMin = Math.min(out.bankMin, p.bankDeg);
        out.bankMax = Math.max(out.bankMax, p.bankDeg);
        const bs = Math.abs(p.bankDeg) < 0.5 ? 0 : Math.sign(p.bankDeg);
        if (bs !== 0 && prevBankSign !== 0 && bs !== prevBankSign) out.bankSignFlips++;
        if (bs !== 0) prevBankSign = bs;
      }
    }
    prev = { lat: p.lat, lon: p.lon, track: p.track };
  }
  return out;
}

// 6. Slow public feeds (poll_s = 10): dead reckoning spans the whole update interval, motion stays
//    velocity-continuous across new fixes, and bank is held through a turn (no level/bank cycling).
{
  const pct = (r) => (r.minRatio * 100).toFixed(1) + '-' + (r.maxRatio * 100).toFixed(1) + '%';

  // Window follows poll_s: linear for poll_s + margin (13 s at a 10 s poll), then eases to the cap
  const w10 = F.drWindow(10);
  near(w10.linear, 10 + F.DR_POLL_MARGIN_SEC, 1e-9, 'linear DR window covers one 10 s poll + margin');
  assert(w10.cap > w10.linear, 'cap sits beyond the linear window');
  near(F.boundedDrSec(12.5, 10), 12.5, 1e-9, 'still linear at 12.5 s with a 10 s poll');
  assert(F.boundedDrSec(1000, 10) <= w10.cap + 1e-9, 'never exceeds the poll-scaled cap');
  assert.deepStrictEqual(F.drWindow(null), { linear: F.MAX_DR_LINEAR_SEC, cap: F.MAX_DR_CAP_SEC, tau: 2.0 },
    'unknown poll keeps the original fast-feed window');
  assert.strictEqual(F.staleTimeoutMs(10), 15000, 'signal-lost timeout = 1.5 x poll_s at a 10 s poll');
  assert.strictEqual(F.staleTimeoutMs(2), F.STALE_TIMEOUT_MS, 'fast feeds keep the 12 s timeout');
  assert.strictEqual(F.staleTimeoutMs(null), F.STALE_TIMEOUT_MS);

  // Cruise at 450 kt with a fix every 10 s: displayed speed stays within 10% of ground speed
  const cruise = simulate(F, { gsKt: 450, pollSec: 10 });
  assert.strictEqual(cruise.lost, false, 'never shows signal lost between 10 s updates');
  assert(cruise.minRatio > 0.9 && cruise.maxRatio < 1.1, 'cruise speed within 10% (' + pct(cruise) + ')');
  assert.strictEqual(cruise.backward, 0, 'never moves backward at a new fix');
  assert(cruise.maxBehindM < 50, 'stays with the true track (max ' + cruise.maxBehindM.toFixed(0) + ' m behind)');

  // Sustained 3 deg/s turn: speed within 10%, heading never reverses, bank held (no levelling between fixes)
  const turn = simulate(F, { gsKt: 450, pollSec: 10, turnDps: 3, warmupSec: 40 });
  assert.strictEqual(turn.lost, false);
  assert(turn.minRatio > 0.9 && turn.maxRatio < 1.1, 'turn speed within 10% (' + pct(turn) + ')');
  assert.strictEqual(turn.hdgReversals, 0, 'heading keeps turning one way (no oscillation)');
  assert.strictEqual(turn.bankSignFlips, 0, 'bank never flips side');
  assert(turn.bankMin > 20, 'bank held through the turn (min ' + turn.bankMin.toFixed(1) + ' deg)');
  assert(turn.maxErrM < 50, 'arc dead reckoning tracks the turn (max err ' + turn.maxErrM.toFixed(0) + ' m)');

  // Turn entry (first sample of a turn is unpredictable): correction stays gentle, never a surge
  const entry = simulate(F, { gsKt: 450, pollSec: 10, turnDps: 3, turnStartSec: 35 });
  assert(entry.maxRatio < 1.2 && entry.minRatio > 0.8, 'turn-entry correction stays within 20% (' + pct(entry) + ')');
  assert.strictEqual(entry.backward, 0);
  assert.strictEqual(entry.hdgReversals, 0);

  // Fast feed (1 s updates, poll_s unknown) still tracks smoothly
  const fast = simulate(F, { gsKt: 250, pollSec: 1, passPoll: false, seenPos: 0.3, ageSec: 0.1, warmupSec: 5, durationSec: 40 });
  assert.strictEqual(fast.lost, false);
  assert(fast.minRatio > 0.9 && fast.maxRatio < 1.1, 'fast feed speed within 10% (' + pct(fast) + ')');

  // 10 s feed: no signal-lost at 12.5 s after the last packet, but it does freeze after 15 s
  const st = F.createFollowState({ hex: 'slo001', lat: 33, lon: -97, alt: 30000, gs: 450, track: 90, vrate: 0, seen_pos: 0 }, 0, { pollSec: 10 });
  assert.strictEqual(F.stepFrame(st, 12500).signalLost, false, 'no false signal-lost between 10 s updates');
  assert.strictEqual(F.stepFrame(st, 15100).signalLost, true, 'freezes once 1.5 x poll_s passes with no update');

  // poll_s arriving on the feed snapshot is picked up without jumping the plane
  const ps = F.createFollowState({ hex: 'pol001', lat: 33, lon: -97, alt: 30000, gs: 450, track: 0, vrate: 0, seen_pos: 0 }, 0);
  for (let ms = 50; ms <= 5000; ms += 50) F.stepFrame(ps, ms);
  const latBefore = ps.display.lat;
  F.ingestFeedSnapshot(ps, { feed_ok: true, age_s: 0, poll_s: 10, aircraft: [{ hex: 'POL001', lat: 33 + (450 * M.KT_TO_MS * 5) / 111320, lon: -97, alt: 30000, gs: 450, track: 0, vrate: 0, seen_pos: 0 }] }, 5000);
  assert.strictEqual(ps.pollSec, 10, 'poll_s read from the feed snapshot');
  const after = F.stepFrame(ps, 5017);
  assert(Math.abs(after.pose.lat - latBefore) * 111320 < 10, 'changing the window does not jump the plane');

  // HUD shows the last reported altitude, not the dead-reckoned estimate
  const hud = F.createFollowState({ hex: 'hud001', lat: 33, lon: -97, alt: 10000, gs: 300, track: 0, vrate: 3000, seen_pos: 0 }, 0, { pollSec: 10 });
  const h5 = F.stepFrame(hud, 5000);
  near(h5.hud.altFt, 10000, 0.5, 'HUD altitude is the last reported value');
  assert(h5.pose.altM > 10000 * M.FT_TO_M + 50, 'camera altitude still dead-reckons smoothly');
  console.log('ALL 10 S FEED SMOOTHING, TURN & BANK-HOLD CHECKS PASSED');
}

// 5. Original low-poly airliner mesh geometry, size-class scaling, and normal symmetry
{
  const sizes = ['light', 'regional', 'narrow', 'wide', 'super'];
  let prevSpan = 0;
  let prevLen = 0;
  const counts = {};

  for (const sz of sizes) {
    const mesh = P.buildAirlinerMesh(sz);
    assert.strictEqual(mesh.sizeClass, sz);
    assert(mesh.vertexCount > 100 && mesh.vertexCount % 3 === 0, `${sz} triangle count valid`);
    assert.strictEqual(mesh.positions.length, mesh.vertexCount * 3);
    assert.strictEqual(mesh.normals.length, mesh.vertexCount * 3);
    assert.strictEqual(mesh.colors.length, mesh.vertexCount * 3);
    counts[sz] = mesh.vertexCount;

    for (let i = 0; i < mesh.positions.length; i += 3) {
      assert(Number.isFinite(mesh.positions[i]) && Number.isFinite(mesh.positions[i + 1]) && Number.isFinite(mesh.positions[i + 2]), 'finite pos');
      const nLen = Math.hypot(mesh.normals[i], mesh.normals[i + 1], mesh.normals[i + 2]);
      near(nLen, 1.0, 1e-4, `${sz} unit normal`);
      assert(mesh.colors[i] >= 0 && mesh.colors[i] <= 1, 'color r in [0,1]');
      assert(mesh.colors[i + 1] >= 0 && mesh.colors[i + 1] <= 1, 'color g in [0,1]');
      assert(mesh.colors[i + 2] >= 0 && mesh.colors[i + 2] <= 1, 'color b in [0,1]');
    }

    const span = mesh.bounds.maxX - mesh.bounds.minX;
    const len = mesh.bounds.maxY - mesh.bounds.minY;
    assert(span > prevSpan, `${sz} wingspan (${span.toFixed(1)} m) > prev (${prevSpan.toFixed(1)} m)`);
    assert(len > prevLen, `${sz} length (${len.toFixed(1)} m) > prev (${prevLen.toFixed(1)} m)`);
    prevSpan = span;
    prevLen = len;

    // Vertical stabilizer fin stays cleanly below Tail camera eye
    const tailOff = M.getMountOffset('tail', sz);
    assert(mesh.bounds.maxZ < tailOff.upM - 0.2,
      `${sz} fin top (${mesh.bounds.maxZ.toFixed(2)} m) sits below tail camera (${tailOff.upM} m)`);
  }

  // Super (4 engines) > wide (2 engines) > light (0 underwing pods)
  assert(counts.super > counts.wide, 'A380 super mesh has 4 engines (more vertices than wide twin)');
  assert(counts.narrow > counts.light, 'narrow twin has more vertices than light aircraft');

  // Verify symmetric upward (+Z) wing top normals on both left and right wings
  const narrow = P.buildAirlinerMesh('narrow');
  let leftUp = 0, rightUp = 0;
  for (let i = 0; i < narrow.positions.length; i += 9) {
    const cx = (narrow.positions[i] + narrow.positions[i + 3] + narrow.positions[i + 6]) / 3;
    const nz = narrow.normals[i + 2];
    if (cx < -6 && nz > 0.7) leftUp++;
    if (cx > 6 && nz > 0.7) rightUp++;
  }
  assert(leftUp > 0 && leftUp === rightUp, `symmetric upward wing normals (left=${leftUp}, right=${rightUp})`);

  // Sun direction transform returns a unit vector
  const sDir = P.sunDirInBodyFrame(210, 35, 90, 5, 15);
  near(Math.hypot(sDir[0], sDir[1], sDir[2]), 1.0, 1e-6, 'sun direction unit vector');
  console.log('ALL LOW-POLY AIRLINER MESH CHECKS PASSED');
}

// 7. Tail View fast poll: dynamic poll_s transitions (10 s <-> 2 s) never snap or jerk the plane,
//    and steady 2 s updates stay smooth. Also checks the Tail View lease wiring in cockpit.js.
{
  const D2R = Math.PI / 180, KT = 0.514444, MPD = 111320;
  function runSchedule(sched, turnDps, jitter) {
    const v = 450 * KT, hdg0 = 60, lat0 = 33, lon0 = -97;
    function truth(t) {
      let n = Math.cos(hdg0 * D2R) * v * t, e = Math.sin(hdg0 * D2R) * v * t, h = hdg0;
      if (turnDps) {
        const w = turnDps * D2R, h1 = hdg0 * D2R + w * t;
        n = (v / w) * (Math.sin(h1) - Math.sin(hdg0 * D2R));
        e = (v / w) * (Math.cos(hdg0 * D2R) - Math.cos(h1));
        h = hdg0 + turnDps * t;
      }
      return { lat: lat0 + n / MPD, lon: lon0 + e / (MPD * Math.cos(lat0 * D2R)), track: ((h % 360) + 360) % 360 };
    }
    const fix = (t) => {
      const seen = 0.5 + (jitter ? 0.8 * Math.abs(Math.sin(t * 1.7)) : 0);
      const f = truth(t - seen - 0.3);
      return { hex: 'SIM001', lat: f.lat, lon: f.lon, alt: 35000, gs: 450, track: f.track, vrate: 0, seen_pos: seen };
    };
    const st = F.createFollowState(fix(0), 0, { ageSec: 0.3, pollSec: sched(0) });
    let next = sched(0) * 1000, prev = null;
    const out = { minRatio: Infinity, maxRatio: 0, backward: 0, lost: false, maxErrM: 0, maxStepM: 0, polls: new Set() };
    const dt = 1000 / 60;
    for (let ms = dt; ms <= 150000; ms += dt) {
      if (ms >= next) {
        const t = next / 1000;
        const ps = sched(t);
        out.polls.add(ps);
        F.ingestFeedSnapshot(st, { feed_ok: true, age_s: 0.3, poll_s: ps, aircraft: [fix(t)] }, next);
        next += sched(t + 0.001) * 1000;
      }
      const s = F.stepFrame(st, ms);
      if (s.signalLost) out.lost = true;
      const p = s.pose;
      if (prev) {
        const dn = (p.lat - prev.lat) * MPD, de = (p.lon - prev.lon) * MPD * Math.cos(p.lat * D2R);
        const step = Math.hypot(dn, de);
        if (ms > 20000) {
          out.minRatio = Math.min(out.minRatio, step / (dt / 1000) / v);
          out.maxRatio = Math.max(out.maxRatio, step / (dt / 1000) / v);
          out.maxStepM = Math.max(out.maxStepM, step);
          const tr = truth(ms / 1000);
          if (dn * Math.cos(tr.track * D2R) + de * Math.sin(tr.track * D2R) < -1e-6) out.backward++;
          out.maxErrM = Math.max(out.maxErrM, Math.hypot((p.lat - tr.lat) * MPD, (p.lon - tr.lon) * MPD * Math.cos(p.lat * D2R)));
        }
      }
      prev = { lat: p.lat, lon: p.lon };
    }
    return out;
  }
  const pct = (r) => (r.minRatio * 100).toFixed(1) + '-' + (r.maxRatio * 100).toFixed(1) + '%';
  const perFrameAt450 = 450 * KT / 60;

  for (const turn of [0, 3]) {
    const tag = turn ? 'turn' : 'cruise';
    const two = runSchedule(() => 2, turn, false);
    assert.strictEqual(two.lost, false, '2 s ' + tag + ': never signal lost');
    assert(two.minRatio > 0.9 && two.maxRatio < 1.1, '2 s ' + tag + ' speed within 10% (' + pct(two) + ')');
    assert.strictEqual(two.backward, 0, '2 s ' + tag + ': never moves backward');
    assert(two.maxStepM < perFrameAt450 * 1.2, '2 s ' + tag + ': no per-frame jump');

    const down = runSchedule((t) => (t < 60 ? 10 : 2), turn, false);
    assert(down.polls.has(10) && down.polls.has(2), 'transition 10 -> 2 exercised');
    assert.strictEqual(down.lost, false);
    assert(down.minRatio > 0.85 && down.maxRatio < 1.15, '10 -> 2 ' + tag + ' stays smooth (' + pct(down) + ')');
    assert.strictEqual(down.backward, 0, '10 -> 2 ' + tag + ': no backward jump');

    const up = runSchedule((t) => (t < 60 ? 2 : 10), turn, false);
    assert(up.polls.has(10) && up.polls.has(2), 'transition 2 -> 10 exercised');
    assert.strictEqual(up.lost, false);
    assert(up.minRatio > 0.85 && up.maxRatio < 1.15, '2 -> 10 ' + tag + ' stays smooth (' + pct(up) + ')');
    assert.strictEqual(up.backward, 0, '2 -> 10 ' + tag + ': no backward jump');

    const flip = runSchedule((t) => (Math.floor(t / 20) % 2 ? 2 : 10), turn, false);
    assert(flip.minRatio > 0.85 && flip.maxRatio < 1.15, 'repeated 10 <-> 2 ' + tag + ' stays smooth (' + pct(flip) + ')');
    assert.strictEqual(flip.backward, 0);
  }
  const jit = runSchedule(() => 2, 0, true);
  assert(jit.minRatio > 0.9 && jit.maxRatio < 1.1, '2 s cruise with varying seen_pos stays smooth (' + pct(jit) + ')');

  // Lease wiring: acquire on open, heartbeat, release on close / pagehide / hidden tab, demo no-op
  const fs = require('fs');
  const path = require('path');
  const view = fs.readFileSync(require('path').join(__dirname, '..', 'static', 'cockpit.js'), 'utf8');
  assert(view.includes("'api/tail-lease'"), 'cockpit.js calls api/tail-lease');
  assert(view.includes('const LEASE_HEARTBEAT_MS = 9000;'), 'lease heartbeat every 9 s');
  assert(view.includes("window.addEventListener('pagehide', leasePageHideHandler);"), 'releases on pagehide');
  assert(view.includes('keepalive: Boolean(unload)'), 'release on unload uses keepalive');
  assert(/if \(document\.hidden\) \{\s*stopLoop\(\);\s*releaseLease\(true\);/.test(view), 'hidden tab releases the lease');
  assert(view.includes('startLoop();\n        acquireLease();'), 'visible tab re-acquires the lease');
  assert(view.includes('function leaseDisabled() {\n    return document.body.classList.contains(\'demo-mode\')'), 'demo mode never sends lease requests');
  assert(view.includes('    stopLease();\n    terrainApplied = false;'), 'close() releases the lease');
  console.log('ALL TAIL VIEW 2 S FAST POLL TRANSITION & LEASE WIRING CHECKS PASSED');
}

// ---- Hostile / extreme / non-finite aircraft payloads never crash follow loop or math ----
{
  const s = F.createFollowState({
    hex: 'dead01',
    callsign: '<img src=x onerror=alert(1)>',
    lat: 40.7128,
    lon: -74.0060,
    alt: 5000,
    gs: 220,
    track: 90,
    vrate: 0,
  }, 1000);
  F.ingestUpdate(s, {
    hex: 'dead01',
    callsign: '<script>alert(1)</script>',
    lat: NaN,
    lon: Infinity,
    alt: 1e9,
    gs: -99999,
    track: NaN,
    vrate: -1e9,
  }, 2000);
  const out = F.stepFrame(s, 2100);
  assert(out && out.pose, 'stepFrame must return a valid pose');
  assert(Number.isFinite(out.pose.lat), 'lat stays finite');
  assert(Number.isFinite(out.pose.lon), 'lon stays finite');
  assert(Number.isFinite(out.pose.altM), 'altM stays finite');
  assert(Number.isFinite(out.pose.track), 'track stays finite');
  assert(Number.isFinite(out.pose.pitchDeg), 'pitchDeg stays finite');
  assert(Number.isFinite(out.pose.bankDeg), 'bankDeg stays finite');

  // Extreme pitch / bank / alt inputs to CockpitMath never produce NaN
  const cam = M.computeCamera({
    lat: 40.7128, lon: -74.0060, alt: 1e9, track: NaN, vrate: 1e9, gs: -999,
  }, { mount: 'tail', fieldElevM: 0 });
  assert(cam && Number.isFinite(cam.pitch) && Number.isFinite(cam.bearing), 'computeCamera stays finite on hostile inputs');
  console.log('ALL HOSTILE COCKPITFOLLOW & COCKPITMATH PAYLOAD CHECKS PASSED');
}

// Regression (review #45): ?tail=1 must not bypass TAIL_VIEW_ENABLED=0 in DEMO_MODE.
{
  const vm = require('vm');
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'static', 'app.js'), 'utf8');
  const grab = (name) => {
    const start = src.indexOf('function ' + name + '(');
    assert(start >= 0, name + ' found in app.js');
    let depth = 0;
    for (let i = src.indexOf('{', start); i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
    }
    throw new Error('unbalanced ' + name);
  };
  const code = grab('isDemoMode') + '\n' + grab('cockpitEnabled');
  const run = ({ search, meta, demo }) => {
    const ctx = {
      qs: new URLSearchParams(search),
      metaCache: meta,
      lastState: null,
      document: { body: { classList: { contains: (c) => c === 'demo-mode' && demo } } },
      $: () => null,
    };
    vm.createContext(ctx);
    return vm.runInContext(code + '\ncockpitEnabled();', ctx);
  };
  const off = { tail_view_enabled: false, demo_mode: true };
  const on = { tail_view_enabled: true, demo_mode: true };
  assert.strictEqual(run({ search: '?tail=1', meta: off, demo: true }), false, 'DEMO_MODE + TAIL_VIEW_ENABLED=0 + ?tail=1 keeps Tail View disabled');
  assert.strictEqual(run({ search: '?tail=1', meta: { tail_view_enabled: false, demo_mode: false }, demo: true }), false, 'demo-mode body class alone also blocks ?tail=1');
  assert.strictEqual(run({ search: '', meta: off, demo: true }), false, 'DEMO_MODE + TAIL_VIEW_ENABLED=0 stays disabled');
  assert.strictEqual(run({ search: '?tail=1', meta: on, demo: true }), true, 'DEMO_MODE + TAIL_VIEW_ENABLED on keeps Tail View');
  assert.strictEqual(run({ search: '?tail=0', meta: on, demo: true }), false, '?tail=0 hides Tail View');
  assert.strictEqual(run({ search: '?tail=1', meta: { tail_view_enabled: false, demo_mode: false }, demo: false }), true, 'self-hosted TAIL_VIEW_ENABLED=0 still allows ?tail=1');
  assert.strictEqual(run({ search: '', meta: { tail_view_enabled: true, demo_mode: false }, demo: false }), true, 'default on');
  console.log('ALL DEMO ?tail=1 OPT-OUT REGRESSION CHECKS PASSED');
}
