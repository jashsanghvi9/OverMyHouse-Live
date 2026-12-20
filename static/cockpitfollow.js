'use strict';
/* Pure live-follow interpolation, bounded dead-reckoning, signal-loss freeze, and
 * smooth live-follow motion for the experimental Tail View (zero DOM / zero MapLibre).
 */
(function (root) {
  const CockpitMath = (typeof module !== 'undefined' && module.exports)
    ? require('./cockpitmath.js')
    : root.CockpitMath;

  const D2R = Math.PI / 180;
  const FT_TO_M = 0.3048;
  const KT_TO_MS = 0.514444;
  const FPM_TO_MS = 0.00508;
  const M_PER_DEG_LAT = 111320;

  // Smoothing & staleness constants
  // Default window when the feed poll interval is unknown (fast local / SDR feeds, ~1-2 s SSE).
  const MAX_DR_LINEAR_SEC = 3.5;      // linear dead-reckoning window (covers ~1-2 s SSE + ~1 s seen_pos)
  const MAX_DR_CAP_SEC = 6.0;         // asymptotic cap so motion never drifts away if updates stall
  const DR_DECAY_TAU_SEC = 2.0;       // smooth ease-out between linear window and cap
  // When the feed reports its poll interval (state.poll_s, e.g. 10 s for public feeds), the
  // window follows it: linear for poll_s + margin, then a short ease-out to the cap.
  const DR_POLL_MARGIN_SEC = 3.0;     // covers seen_pos + snapshot age + SSE jitter beyond one poll
  const DR_POLL_EASE_SEC = 3.0;       // eased window beyond the linear window
  const MAX_DR_LINEAR_LIMIT_SEC = 20; // never extrapolate linearly for longer than this
  const STALE_POLL_FACTOR = 1.5;      // signal-lost timeout = max(12 s, 1.5 x poll_s)
  const MAX_STALE_TIMEOUT_MS = 45000;
  const SLOW_FEED_POLL_SEC = 4;       // feeds at least this slow get turn-aware dead reckoning
  const MAX_TURN_RATE_DPS = 6;        // clamp estimated turn rate (deg/s)
  const MIN_TURN_RATE_DPS = 0.15;     // dead band so track noise does not curve straight flight
  const MAX_TURN_DR_DEG = 90;         // never extrapolate a turn by more than this
  // Velocity-continuous correction (critically damped spring on the error to the dead-reckoned target)
  const POS_OMEGA_FAST = 2.5;         // rad/s when updates are frequent (or poll_s is unknown)
  const POS_OMEGA_MIN = 0.35;         // rad/s floor for large corrections on slow feeds
  const POS_OMEGA_POLL_K = 10;        // base omega = clamp(10 / poll_s, 1.0, 2.5)
  const CORRECTION_SPEED_FRAC = 0.15; // peak correction speed <= ~15% of ground speed on slow feeds
  const MAX_POS_AGE_SEC = 25;         // matches glide() in app.js
  const STALE_TIMEOUT_MS = 12000;     // freeze & show "signal lost" if no update for 12 s
  const MAX_SEEN_POS_SEC = 15;        // freeze if ADS-B seen_pos indicates stale position
  const MISSING_GRACE_COUNT = 2;      // consecutive missing snapshots before "Signal lost"
  const MISSING_GRACE_MS = 3000;      // or missing for >= 3 s
  const TELEPORT_SNAP_M = 5000;       // snap instead of slewing across the map after huge jumps

  // Exponential smoothing time constants (seconds)
  const TAU_POS_SEC = 0.35;
  const TAU_ALT_SEC = 0.45;
  const TAU_HDG_SEC = 0.40;
  const TAU_PITCH_SEC = 0.50;
  const TAU_BANK_SEC = 0.60;
  function normCat(v) {
    return typeof v === 'string' ? v.trim().toUpperCase() : '';
  }
  function finiteNum(v) {
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function normalizeHex(hex) {
    return typeof hex === 'string' ? hex.trim().toUpperCase() : '';
  }

  function normHeading(deg) {
    return CockpitMath ? CockpitMath.normalizeHeading(deg) : (((Number(deg) || 0) % 360) + 360) % 360;
  }

  function angleDelta(fromDeg, toDeg) {
    if (CockpitMath) return CockpitMath.angleDeltaDeg(fromDeg, toDeg);
    let d = ((normHeading(toDeg) - normHeading(fromDeg) + 540) % 360) - 180;
    if (d === -180) d = 180;
    return d === 0 ? 0 : d;
  }

  function wrapLon(lon) {
    let l = ((lon + 180) % 360 + 360) % 360 - 180;
    if (l === -180 && lon > 0) l = 180;
    return l === 0 ? 0 : l;
  }

  function approxDistM(lat1, lon1, lat2, lon2) {
    const dLat = (lat2 - lat1) * M_PER_DEG_LAT;
    const midCos = Math.max(1e-6, Math.cos(((lat1 + lat2) * 0.5) * D2R));
    let dLonDeg = lon2 - lon1;
    if (dLonDeg > 180) dLonDeg -= 360;
    if (dLonDeg < -180) dLonDeg += 360;
    const dLon = dLonDeg * M_PER_DEG_LAT * midCos;
    return Math.hypot(dLat, dLon);
  }

  /** Normalize a feed poll interval (seconds) or return null when unknown. */
  function normPollSec(v) {
    const n = finiteNum(v);
    return (n !== null && n > 0) ? clamp(n, 0.5, 60) : null;
  }

  /**
   * Dead-reckoning window { linear, cap, tau } in seconds. Without a poll interval this is the
   * original 3.5 s linear / 6 s cap window; with poll_s it covers one full update interval plus margin.
   */
  function drWindow(pollSec) {
    const p = normPollSec(pollSec);
    if (p === null) return { linear: MAX_DR_LINEAR_SEC, cap: MAX_DR_CAP_SEC, tau: DR_DECAY_TAU_SEC };
    const linear = clamp(p + DR_POLL_MARGIN_SEC, MAX_DR_LINEAR_SEC, MAX_DR_LINEAR_LIMIT_SEC);
    return { linear, cap: linear + DR_POLL_EASE_SEC, tau: DR_DECAY_TAU_SEC };
  }

  /** Signal-lost timeout (ms) for a feed poll interval: max(12 s, 1.5 x poll_s), capped at 45 s. */
  function staleTimeoutMs(pollSec) {
    const p = normPollSec(pollSec);
    if (p === null) return STALE_TIMEOUT_MS;
    return clamp(STALE_POLL_FACTOR * p * 1000, STALE_TIMEOUT_MS, MAX_STALE_TIMEOUT_MS);
  }

  /**
   * Bounded dead-reckoning elapsed time: linear inside the window, then smoothly eases out
   * toward the cap so a stalled feed never produces runaway drift.
   */
  function boundedDrSec(elapsedSec, pollSec) {
    if (!(elapsedSec > 0)) return 0;
    const w = drWindow(pollSec);
    if (elapsedSec <= w.linear) return elapsedSec;
    const extra = elapsedSec - w.linear;
    return w.linear + (w.cap - w.linear) * (1 - Math.exp(-extra / w.tau));
  }

  /** d(boundedDrSec)/d(elapsed): 1 inside the linear window, decaying to 0 toward the cap. */
  function boundedDrRate(elapsedSec, pollSec) {
    if (!(elapsedSec > 0)) return 1;
    const w = drWindow(pollSec);
    if (elapsedSec <= w.linear) return 1;
    const extra = elapsedSec - w.linear;
    return ((w.cap - w.linear) / w.tau) * Math.exp(-extra / w.tau);
  }

  function extractAltM(ac) {
    if (!ac || typeof ac !== 'object') return null;
    if (ac.ground) return null;
    if (typeof ac.alt === 'string' && ac.alt.trim().toLowerCase() === 'ground') return null;
    if (typeof ac.alt_baro === 'string' && ac.alt_baro.trim().toLowerCase() === 'ground') return null;
    const altM = finiteNum(ac.altitudeM);
    if (altM !== null) return altM;
    const geom = finiteNum(ac.alt_geom);
    if (geom !== null) return geom * FT_TO_M;
    const baro = finiteNum(ac.alt_baro);
    if (baro !== null) return baro * FT_TO_M;
    const alt = finiteNum(ac.alt !== undefined ? ac.alt : ac.altitude);
    if (alt !== null) return alt * FT_TO_M;
    return null;
  }

  function isOnGround(ac) {
    if (!ac || typeof ac !== 'object') return false;
    if (ac.ground) return true;
    if (typeof ac.alt === 'string' && ac.alt.trim().toLowerCase() === 'ground') return true;
    if (typeof ac.alt_baro === 'string' && ac.alt_baro.trim().toLowerCase() === 'ground') return true;
    return false;
  }

  function extractTrack(ac, fallback) {
    const t = finiteNum(ac && ac.track);
    if (t !== null) return normHeading(t);
    const h = finiteNum(ac && ac.heading);
    if (h !== null) return normHeading(h);
    return normHeading(fallback || 0);
  }

  /** Offset lat/lon by local north/east metres. */
  function offsetLatLon(lat, lon, dNorth, dEast) {
    const cosLat = Math.max(1e-6, Math.cos(lat * D2R));
    return {
      lat: clamp(lat + dNorth / M_PER_DEG_LAT, -85.051129, 85.051129),
      lon: wrapLon(lon + dEast / (M_PER_DEG_LAT * cosLat)),
    };
  }

  /** Local north/east metres from (lat1, lon1) to (lat2, lon2). */
  function localDeltaM(lat1, lon1, lat2, lon2) {
    let dLonDeg = lon2 - lon1;
    if (dLonDeg > 180) dLonDeg -= 360;
    if (dLonDeg < -180) dLonDeg += 360;
    const cosLat = Math.max(1e-6, Math.cos(((lat1 + lat2) * 0.5) * D2R));
    return { n: (lat2 - lat1) * M_PER_DEG_LAT, e: dLonDeg * M_PER_DEG_LAT * cosLat };
  }

  /**
   * Dead-reckon an anchor fix forward by elapsedSec (bounded). Follows a constant-rate arc when the
   * anchor carries a turn rate (slow feeds only), otherwise a straight line. Returns position,
   * dead-reckoned track, and the target's velocity in m/s (vN, vE, vUp) for velocity-continuous smoothing.
   */
  function deadReckonAnchor(anchor, elapsedSec, pollSec) {
    const el = Math.max(0, elapsedSec || 0);
    const drSec = boundedDrSec(el, pollSec);
    const rate = boundedDrRate(el, pollSec);
    if (anchor.ground || !(drSec > 0) || !(anchor.gsKt > 1)) {
      return {
        lat: anchor.lat,
        lon: anchor.lon,
        altM: anchor.altM,
        track: anchor.track,
        vN: 0,
        vE: 0,
        vUp: 0,
      };
    }
    const v = anchor.gsKt * KT_TO_MS;
    const h0 = anchor.track * D2R;
    const turnDps = Number.isFinite(anchor.turnRateDps) ? anchor.turnRateDps : 0;
    let dNorth;
    let dEast;
    let hEnd = h0;
    if (Math.abs(turnDps) >= MIN_TURN_RATE_DPS) {
      const w = turnDps * D2R;
      const tTurn = Math.min(drSec, MAX_TURN_DR_DEG / Math.abs(turnDps));
      hEnd = h0 + w * tTurn;
      dNorth = (v / w) * (Math.sin(hEnd) - Math.sin(h0));
      dEast = (v / w) * (Math.cos(h0) - Math.cos(hEnd));
      const tStraight = drSec - tTurn;
      if (tStraight > 0) {
        dNorth += Math.cos(hEnd) * v * tStraight;
        dEast += Math.sin(hEnd) * v * tStraight;
      }
    } else {
      dNorth = Math.cos(h0) * v * drSec;
      dEast = Math.sin(h0) * v * drSec;
    }
    const p = offsetLatLon(anchor.lat, anchor.lon, dNorth, dEast);
    const vUpFull = (anchor.vrateFpm || 0) * FPM_TO_MS;
    const altM = anchor.altM !== null ? anchor.altM + vUpFull * drSec : null;
    return {
      lat: p.lat,
      lon: p.lon,
      altM,
      track: normHeading(hEnd / D2R),
      vN: Math.cos(hEnd) * v * rate,
      vE: Math.sin(hEnd) * v * rate,
      vUp: anchor.altM !== null ? vUpFull * rate : 0,
    };
  }

  /**
   * Critically damped spring step for an error e with rate de (exact solution of
   * e'' = -2 w e' - w^2 e over dt). Returns [e, de]. Never overshoots from rest, so a correction
   * blends in without a surge and display velocity stays continuous.
   */
  function springStep(e, de, omega, dt) {
    if (!(dt > 0)) return [e, de];
    const ex = Math.exp(-omega * dt);
    const c = de + omega * e;
    return [(e + c * dt) * ex, (de - omega * c * dt) * ex];
  }

  function zeroError() {
    return { n: 0, e: 0, u: 0, vn: 0, ve: 0, vu: 0 };
  }

  /** Base correction stiffness for a feed: 2.5 rad/s for fast feeds, ~1 rad/s at a 10 s poll. */
  function baseOmega(pollSec) {
    const p = normPollSec(pollSec);
    return p === null ? POS_OMEGA_FAST : clamp(POS_OMEGA_POLL_K / p, 1.0, POS_OMEGA_FAST);
  }

  /**
   * Compute backdated fix timestamp (matching glide() in app.js):
   *   fixAtMs = nowMs - clamp(seen_pos + snapshotAgeSec, 0, 25) * 1000
   */
  function resolveFixAtMs(ac, nowMs, snapshotAgeSec) {
    const seenPos = finiteNum(ac && ac.seen_pos);
    const snapAge = finiteNum(snapshotAgeSec);
    const totalAgeSec = clamp(Math.max(0, seenPos || 0) + Math.max(0, snapAge || 0), 0, MAX_POS_AGE_SEC);
    return nowMs - totalAgeSec * 1000;
  }

  /**
   * Create follow/interpolation state for a selected aircraft.
   * Optional opts.ageSec passes snapshot.age_s so the anchor matches glide() in app.js.
   */
  function createFollowState(aircraft, nowMs, opts) {
    const t = finiteNum(nowMs) !== null ? Number(nowMs) : Date.now();
    const o = opts || {};
    const ac = aircraft && typeof aircraft === 'object' ? aircraft : {};
    const lat = finiteNum(ac.lat);
    const lon = finiteNum(ac.lon);
    const ground = isOnGround(ac);
    const altM = extractAltM(ac);
    const rawTrack = finiteNum(ac.track) !== null ? finiteNum(ac.track) : finiteNum(ac.heading);
    const hasTrack = rawTrack !== null;
    const track = extractTrack(ac, 0);
    const rawGs = finiteNum(ac.gs);
    const hasGs = rawGs !== null && rawGs >= 0;
    const gsKt = hasGs ? rawGs : 0;
    const rawVrate = finiteNum(ac.vrate);
    const hasVrate = rawVrate !== null;
    const vrateFpm = hasVrate ? rawVrate : 0;
    const pitchDeg = CockpitMath
      ? CockpitMath.computePitchDeg({ vrate: vrateFpm, gs: gsKt, ground })
      : 0;
    const historical = Boolean(ac._historical);
    const seenPos = finiteNum(ac.seen_pos);
    const snapAge = finiteNum(o.ageSec);
    const totalRawAgeSec = Math.max(0, seenPos || 0) + Math.max(0, snapAge || 0);
    const initiallyStale = historical || (seenPos !== null && seenPos >= MAX_SEEN_POS_SEC) || lat === null || lon === null;
    const fixAtMs = resolveFixAtMs(ac, t, o.ageSec);
    const pollSec = normPollSec(o.pollSec);
    const lastTelemetryAtMs = (!historical && lat !== null && lon !== null)
      ? (t - totalRawAgeSec * 1000)
      : null;

    const anchor = (lat !== null && lon !== null) ? {
      lat,
      lon,
      altM,
      track,
      gsKt,
      vrateFpm,
      ground,
      pitchDeg,
      turnRateDps: 0,
      atMs: fixAtMs,
    } : null;

    // Project initial display position to `now` (t) using the backdated fix age so 3D aligns with 2D glide()
    const initProj = anchor ? deadReckonAnchor(anchor, Math.max(0, (t - anchor.atMs) / 1000), pollSec) : null;

    return {
      hex: normalizeHex(ac.hex),
      callsign: (ac.callsign || '').trim(),
      reg: (ac.reg || '').trim(),
      typecode: (ac.type || ac.typecode || '').trim().toUpperCase(),
      category: normCat(ac.category),
      kind: typeof ac.kind === 'string' ? ac.kind.trim().toLowerCase() : '',
      anchor,
      display: anchor ? {
        lat: initProj.lat,
        lon: initProj.lon,
        altM: initProj.altM,
        track: anchor.track,
        pitchDeg: anchor.pitchDeg,
        bankDeg: 0,
        ground: anchor.ground,
        gsKt: anchor.gsKt,
        vrateFpm: anchor.vrateFpm,
      } : null,
      lastKnownAltM: altM,
      hasLiveAlt: altM !== null,
      hasGs,
      hasTrack,
      hasVrate,
      lastTelemetryAtMs,
      targetBankDeg: 0,
      turnRateDps: 0,
      pollSec,
      err: zeroError(),
      omegaPos: baseOmega(pollSec),
      omegaAlt: baseOmega(pollSec),
      lastTrackSample: anchor ? { track: anchor.track, atMs: fixAtMs } : null,
      lastPacketAtMs: t,
      lastFrameAtMs: t,
      missingCount: 0,
      firstMissingAtMs: null,
      signalLost: initiallyStale,
      signalLostReason: historical ? 'historical' : (initiallyStale ? 'stale' : ''),
    };
  }

  /**
   * Display position/velocity at time t from the current anchor plus smoothing error.
   * Returns null when there is nothing live to blend from (snap instead). After a signal-lost
   * freeze the frozen pose is used with the new target's velocity so motion resumes without a stall.
   */
  function captureDisplayKinematics(state, t) {
    if (!state || !state.display || !state.anchor) return null;
    const d = state.display;
    if (state.signalLost) {
      return { lat: d.lat, lon: d.lon, altM: d.altM, vN: null, vE: null, vUp: null };
    }
    const tgt = deadReckonAnchor(state.anchor, Math.max(0, (t - state.anchor.atMs) / 1000), state.pollSec);
    const err = state.err || zeroError();
    const p = offsetLatLon(tgt.lat, tgt.lon, err.n, err.e);
    return {
      lat: p.lat,
      lon: p.lon,
      altM: (tgt.altM !== null) ? tgt.altM + err.u : d.altM,
      vN: tgt.vN + err.vn,
      vE: tgt.vE + err.ve,
      vUp: tgt.vUp + err.vu,
    };
  }

  /** Re-express the display kinematics as an error to the new dead-reckoned target and pick stiffness. */
  function retargetError(state, kin, tgt, gsKt) {
    const dm = localDeltaM(tgt.lat, tgt.lon, kin.lat, kin.lon);
    const hasAlt = kin.altM !== null && kin.altM !== undefined && tgt.altM !== null;
    const err = {
      n: dm.n,
      e: dm.e,
      u: hasAlt ? kin.altM - tgt.altM : 0,
      vn: kin.vN === null ? 0 : kin.vN - tgt.vN,
      ve: kin.vE === null ? 0 : kin.vE - tgt.vE,
      vu: (hasAlt && kin.vUp !== null) ? kin.vUp - tgt.vUp : 0,
    };
    state.err = err;
    const base = baseOmega(state.pollSec);
    let w = base;
    if (state.pollSec !== null && state.pollSec !== undefined) {
      // Slow feeds: soften big corrections so the blend never moves faster than ~15% of ground speed.
      const mag = Math.hypot(err.n, err.e);
      const v = Math.max(5, (gsKt || 0) * KT_TO_MS);
      if (mag > 1e-3) w = clamp(Math.min(base, (CORRECTION_SPEED_FRAC * Math.E * v) / mag), POS_OMEGA_MIN, base);
    }
    state.omegaPos = w;
    state.omegaAlt = base;
  }

  /** Update the feed poll interval; retargets smoothing so a changed window never jumps the plane. */
  function setPollSec(state, pollSec, nowMs) {
    const p = normPollSec(pollSec);
    if (!state || p === null || p === state.pollSec) return state;
    const kin = (!state.signalLost) ? captureDisplayKinematics(state, nowMs) : null;
    state.pollSec = p;
    if (kin && state.anchor) {
      const tgt = deadReckonAnchor(state.anchor, Math.max(0, (nowMs - state.anchor.atMs) / 1000), p);
      retargetError(state, kin, tgt, state.anchor.gsKt);
    }
    return state;
  }

  /**
   * Ingest a live aircraft update for the followed plane.
   * Optional opts.ageSec passes snapshot.age_s for accurate fix backdating.
   */
  function ingestUpdate(state, ac, nowMs, opts) {
    if (!state || !ac || typeof ac !== 'object') return state;
    const t = finiteNum(nowMs) !== null ? Number(nowMs) : Date.now();
    const o = opts || {};
    const lat = finiteNum(ac.lat);
    const lon = finiteNum(ac.lon);
    if (lat === null || lon === null) return state;

    if (ac.callsign) state.callsign = String(ac.callsign).trim();
    if (ac.reg) state.reg = String(ac.reg).trim();
    if (ac.type || ac.typecode) state.typecode = String(ac.type || ac.typecode).trim().toUpperCase();
    if (ac.category) state.category = normCat(ac.category);
    if (typeof ac.kind === 'string' && ac.kind.trim()) state.kind = ac.kind.trim().toLowerCase();

    state.missingCount = 0;
    state.firstMissingAtMs = null;

    const seenPos = finiteNum(ac.seen_pos);
    const snapAge = finiteNum(o.ageSec);
    const totalRawAgeSec = Math.max(0, seenPos || 0) + Math.max(0, snapAge || 0);
    const pktTelemetryAtMs = t - totalRawAgeSec * 1000;
    if (seenPos !== null && seenPos >= MAX_SEEN_POS_SEC) {
      if (state.lastTelemetryAtMs === null || pktTelemetryAtMs < state.lastTelemetryAtMs) {
        state.lastTelemetryAtMs = pktTelemetryAtMs;
      }
      state.signalLost = true;
      state.signalLostReason = 'stale';
      return state;
    }

    const fixAtMs = resolveFixAtMs(ac, t, o.ageSec);
    const ground = isOnGround(ac);
    const liveAltM = extractAltM(ac);
    state.hasLiveAlt = liveAltM !== null;
    if (liveAltM !== null) {
      state.lastKnownAltM = liveAltM;
    }
    const effectiveAltM = ground ? null : (liveAltM !== null ? liveAltM : state.lastKnownAltM);
    const prevTrack = state.anchor ? state.anchor.track : (state.display ? state.display.track : 0);
    const rawTrack = finiteNum(ac.track) !== null ? finiteNum(ac.track) : finiteNum(ac.heading);
    state.hasTrack = rawTrack !== null;
    const track = extractTrack(ac, prevTrack);
    const rawGs = finiteNum(ac.gs);
    state.hasGs = rawGs !== null && rawGs >= 0;
    const gsKt = state.hasGs ? rawGs : (state.anchor ? state.anchor.gsKt : 0);
    const rawVrate = finiteNum(ac.vrate);
    state.hasVrate = rawVrate !== null;
    const vrateFpm = state.hasVrate ? rawVrate : (state.anchor ? state.anchor.vrateFpm : 0);
    const pitchDeg = CockpitMath
      ? CockpitMath.computePitchDeg({ vrate: vrateFpm, gs: gsKt, ground })
      : 0;

    // Update target bank angle (and, on slow feeds, the turn rate used for arc dead reckoning)
    // from track rate when track changes or sufficient dt elapsed. The bank is held through a
    // turn until the next sample; it only levels when the track has been steady across samples.
    const slowFeed = state.pollSec !== null && state.pollSec !== undefined && state.pollSec >= SLOW_FEED_POLL_SEC;
    if (ground) {
      state.targetBankDeg = 0;
      state.turnRateDps = 0;
      state.lastTrackSample = { track, atMs: t };
    } else if (state.lastTrackSample) {
      const dtSec = (t - state.lastTrackSample.atMs) / 1000;
      const signedDTrack = angleDelta(state.lastTrackSample.track, track);
      const dTrack = Math.abs(signedDTrack);
      if (dtSec >= 0.25 && (dTrack >= 0.2 || dtSec >= 0.9)) {
        const rateDps = (dtSec >= 0.5 && dtSec <= 30 && dTrack >= 0.2) ? signedDTrack / dtSec : 0;
        state.turnRateDps = (slowFeed && Math.abs(rateDps) >= MIN_TURN_RATE_DPS)
          ? clamp(rateDps, -MAX_TURN_RATE_DPS, MAX_TURN_RATE_DPS)
          : 0;
        // Sparse samples (e.g. 10 s polls) carry a whole interval of turn; weight them fully.
        const baseAlpha = dTrack < 0.2 ? 0.45 : 0.30;
        const alpha = Math.max(baseAlpha, 1 - Math.exp(-dtSec / 3));
        state.targetBankDeg = CockpitMath
          ? CockpitMath.computeBankDeg({
            prevTrack: state.lastTrackSample.track,
            track,
            dtSec,
            gs: gsKt,
            prevBank: state.targetBankDeg,
            alpha,
            ground: false,
          })
          : 0;
        state.lastTrackSample = { track, atMs: t };
      }
    } else {
      state.lastTrackSample = { track, atMs: t };
    }

    // Detect repeated unchanged fixes; keep the true backdated fix timestamp (never push atMs forward on a repeat)
    const sameFix = Boolean(
      state.anchor
      && !state.signalLost
      && state.anchor.lat === lat
      && state.anchor.lon === lon
      && state.anchor.altM === effectiveAltM
      && state.anchor.track === track
      && state.anchor.ground === ground
    );

    // Display kinematics just before the anchor changes, so the new fix only retargets the
    // smoothing error instead of moving the plane (no surge, no backward jump).
    const kin = captureDisplayKinematics(state, t);

    if (!sameFix) {
      state.anchor = {
        lat,
        lon,
        altM: effectiveAltM,
        track,
        gsKt,
        vrateFpm,
        ground,
        pitchDeg,
        turnRateDps: ground ? 0 : (state.turnRateDps || 0),
        atMs: fixAtMs,
      };
      state.lastTelemetryAtMs = pktTelemetryAtMs;
    } else {
      state.anchor.atMs = Math.min(state.anchor.atMs, fixAtMs);
      state.anchor.gsKt = gsKt;
      state.anchor.vrateFpm = vrateFpm;
      state.anchor.pitchDeg = pitchDeg;
      if (seenPos !== null) {
        state.lastTelemetryAtMs = pktTelemetryAtMs;
      } else if (state.lastTelemetryAtMs === null) {
        state.lastTelemetryAtMs = pktTelemetryAtMs;
      }
    }

    const projNow = deadReckonAnchor(state.anchor, Math.max(0, (t - state.anchor.atMs) / 1000), state.pollSec);

    // Initialize or teleport-snap display pose if far away
    if (!state.display || !kin || approxDistM(kin.lat, kin.lon, projNow.lat, projNow.lon) > TELEPORT_SNAP_M) {
      state.display = {
        lat: projNow.lat,
        lon: projNow.lon,
        altM: projNow.altM,
        track: projNow.track,
        pitchDeg,
        bankDeg: ground ? 0 : state.targetBankDeg,
        ground,
        gsKt,
        vrateFpm,
      };
      state.err = zeroError();
      state.omegaPos = baseOmega(state.pollSec);
      state.omegaAlt = baseOmega(state.pollSec);
    } else {
      retargetError(state, kin, projNow, gsKt);
      state.display.ground = ground;
      state.display.gsKt = gsKt;
      state.display.vrateFpm = vrateFpm;
      if (state.display.altM === null && projNow.altM !== null) {
        state.display.altM = projNow.altM;
      }
    }

    state.lastPacketAtMs = t;
    state.signalLost = false;
    state.signalLostReason = '';
    return state;
  }

  /**
   * Process a full SSE feed state snapshot ({ aircraft, feed_ok, age_s }).
   * Finds the followed hex; applies a brief grace period (2 snapshots or 3 s) before freezing on signal loss.
   */
  function ingestFeedSnapshot(state, snapshot, nowMs) {
    if (!state || !snapshot || typeof snapshot !== 'object') return state;
    const t = finiteNum(nowMs) !== null ? Number(nowMs) : Date.now();
    if (snapshot.poll_s !== undefined) setPollSec(state, snapshot.poll_s, t);
    const list = Array.isArray(snapshot.aircraft) ? snapshot.aircraft : [];
    const hit = state.hex ? list.find((a) => normalizeHex(a && a.hex) === state.hex) : null;
    if (hit) {
      return ingestUpdate(state, hit, t, { ageSec: snapshot.age_s });
    }
    if (snapshot.feed_ok !== false) {
      state.missingCount = (state.missingCount || 0) + 1;
      if (state.firstMissingAtMs === null || state.firstMissingAtMs === undefined) {
        state.firstMissingAtMs = t;
      }
      if (state.missingCount >= MISSING_GRACE_COUNT || (t - state.firstMissingAtMs) >= MISSING_GRACE_MS) {
        state.signalLost = true;
        state.signalLostReason = 'missing';
      }
    } else if ((t - state.lastPacketAtMs) >= staleTimeoutMs(state.pollSec)) {
      state.signalLost = true;
      state.signalLostReason = 'feed';
    }
    return state;
  }

  function buildHudSnapshot(state, nowMs) {
    const d = state && state.display ? state.display : null;
    // Altitude shows the last reported value (not the dead-reckoned estimate), so the HUD never
    // presents an extrapolated number as live telemetry; DATA AGE shows how old it is.
    const repAltM = state ? state.lastKnownAltM : null;
    const altFt = (d && state.hasLiveAlt && !d.ground && repAltM !== null && Number.isFinite(repAltM))
      ? (repAltM / FT_TO_M)
      : null;
    const dataAgeSec = (state && state.lastTelemetryAtMs !== null && Number.isFinite(state.lastTelemetryAtMs))
      ? Math.max(0, (nowMs - state.lastTelemetryAtMs) / 1000)
      : null;
    return {
      callsign: (state && state.callsign) ? state.callsign : null,
      typecode: (state && state.typecode) ? state.typecode : null,
      altFt,
      ground: Boolean(d && d.ground),
      gsKt: (d && state.hasGs && Number.isFinite(d.gsKt)) ? d.gsKt : null,
      headingDeg: (d && state.hasTrack && Number.isFinite(d.track)) ? d.track : null,
      vrateFpm: (d && state.hasVrate && Number.isFinite(d.vrateFpm)) ? d.vrateFpm : null,
      dataAgeSec,
      signalLost: Boolean(!state || state.signalLost),
      signalLostReason: (state && state.signalLost) ? (state.signalLostReason || 'stale') : '',
    };
  }

  /**
   * Advance display interpolation to nowMs (call once per animation frame).
   * Freezes pose when signalLost or after STALE_TIMEOUT_MS without updates.
   */
  function stepFrame(state, nowMs) {
    const t = finiteNum(nowMs) !== null ? Number(nowMs) : Date.now();
    if (!state || !state.display || !state.anchor) {
      return {
        ready: false,
        signalLost: true,
        signalLostReason: (state && state.signalLostReason) || 'missing',
        pose: null,
        hud: buildHudSnapshot(state, t),
      };
    }

    const sincePacketMs = Math.max(0, t - state.lastPacketAtMs);

    if (!state.signalLost && sincePacketMs >= staleTimeoutMs(state.pollSec)) {
      state.signalLost = true;
      state.signalLostReason = 'timeout';
    }

    if (state.signalLost) {
      state.lastFrameAtMs = t;
      return {
        ready: true,
        signalLost: true,
        signalLostReason: state.signalLostReason || 'stale',
        pose: Object.assign({}, state.display, {
          lastKnownAltM: state.lastKnownAltM,
          typecode: state.typecode,
          category: state.category || '',
          kind: state.kind || '',
          callsign: state.callsign,
          reg: state.reg,
          hex: state.hex,
        }),
        hud: buildHudSnapshot(state, t),
      };
    }

    const dtFrameSec = clamp((t - state.lastFrameAtMs) / 1000, 0, 0.25);
    state.lastFrameAtMs = t;

    const anchorElapsedSec = Math.max(0, (t - state.anchor.atMs) / 1000);
    const target = deadReckonAnchor(state.anchor, anchorElapsedSec, state.pollSec);
    if (!state.err) state.err = zeroError();
    const err = state.err;

    const d = state.display;
    if (dtFrameSec > 0) {
      const kHdg = 1 - Math.exp(-dtFrameSec / TAU_HDG_SEC);
      const kPitch = 1 - Math.exp(-dtFrameSec / TAU_PITCH_SEC);
      const kBank = 1 - Math.exp(-dtFrameSec / TAU_BANK_SEC);
      const wPos = state.omegaPos || baseOmega(state.pollSec);
      const wAlt = state.omegaAlt || baseOmega(state.pollSec);

      // Velocity-continuous position/altitude: the display rides the dead-reckoned target plus an
      // error that decays with a critically damped spring (no surge, no backward jump on new fixes).
      let r = springStep(err.n, err.vn, wPos, dtFrameSec); err.n = r[0]; err.vn = r[1];
      r = springStep(err.e, err.ve, wPos, dtFrameSec); err.e = r[0]; err.ve = r[1];
      r = springStep(err.u, err.vu, wAlt, dtFrameSec); err.u = r[0]; err.vu = r[1];

      const hdgDiff = angleDelta(d.track, target.track);
      d.track = normHeading(d.track + hdgDiff * kHdg);

      const targetPitch = state.anchor.ground ? 0 : state.anchor.pitchDeg;
      d.pitchDeg = d.pitchDeg + (targetPitch - d.pitchDeg) * kPitch;

      // Hold the estimated bank through a turn until the next sample; level only on the ground or
      // once dead reckoning has run past its window (stale data).
      const pastWindow = anchorElapsedSec > drWindow(state.pollSec).linear;
      const desiredBank = (state.anchor.ground || pastWindow) ? 0 : state.targetBankDeg;
      d.bankDeg = d.bankDeg + (desiredBank - d.bankDeg) * kBank;
    }

    const pos = offsetLatLon(target.lat, target.lon, err.n, err.e);
    d.lat = pos.lat;
    d.lon = pos.lon;
    if (target.altM !== null) {
      d.altM = target.altM + err.u;
    } else if (state.anchor.ground) {
      d.altM = null;
    }

    return {
      ready: true,
      signalLost: false,
      signalLostReason: '',
      pose: Object.assign({}, d, {
        lastKnownAltM: state.lastKnownAltM,
        typecode: state.typecode,
        category: state.category || '',
        kind: state.kind || '',
        callsign: state.callsign,
        reg: state.reg,
        hex: state.hex,
      }),
      hud: buildHudSnapshot(state, t),
    };
  }

  const api = {
    MAX_DR_LINEAR_SEC,
    MAX_DR_CAP_SEC,
    MAX_POS_AGE_SEC,
    STALE_TIMEOUT_MS,
    MAX_SEEN_POS_SEC,
    MISSING_GRACE_COUNT,
    MISSING_GRACE_MS,
    TELEPORT_SNAP_M,
    DR_POLL_MARGIN_SEC,
    SLOW_FEED_POLL_SEC,
    boundedDrSec,
    drWindow,
    staleTimeoutMs,
    deadReckonAnchor,
    resolveFixAtMs,
    createFollowState,
    ingestUpdate,
    ingestFeedSnapshot,
    stepFrame,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.CockpitFollow = api;
})(typeof self !== 'undefined' ? self : this);
