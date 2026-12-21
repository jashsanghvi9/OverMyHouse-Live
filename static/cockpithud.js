'use strict';
/* Pure green-on-transparent HUD formatting/state for the experimental Tail View
 * (zero DOM / zero MapLibre calls; testable in Node).
 */
(function (root) {
  const CockpitMath = (typeof module !== 'undefined' && module.exports)
    ? require('./cockpitmath.js')
    : root.CockpitMath;

  const MISSING = '--';
  const HUD_THROTTLE_MS = 100; // <= 10 updates per second
  const STALE_WARN_SEC = 5;
  const STALE_LOST_SEC = 12;

  function finiteNum(v) {
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function formatIntWithCommas(n) {
    const abs = Math.abs(Math.round(n));
    const str = String(abs).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return n < 0 && abs > 0 ? `-${str}` : str;
  }

  // ---- Pure HUD telemetry formatting (never invents fake numbers; uses '--' when missing) ----

  function formatCallsign(callsign) {
    if (typeof callsign !== 'string') return MISSING;
    const s = callsign.trim().toUpperCase();
    return s || MISSING;
  }

  function formatType(typecode) {
    if (typeof typecode !== 'string') return MISSING;
    const s = typecode.trim().toUpperCase();
    return s || MISSING;
  }

  function formatAltitude(altFt, ground) {
    const n = finiteNum(altFt);
    if (n === null) {
      return ground === true ? 'GND' : MISSING;
    }
    const rounded = Math.round(n);
    return `${formatIntWithCommas(rounded === 0 ? 0 : rounded)} ft`;
  }

  function formatGroundSpeed(gsKt) {
    const n = finiteNum(gsKt);
    if (n === null || n < 0) return MISSING;
    const rounded = Math.round(n);
    return `${formatIntWithCommas(rounded === 0 ? 0 : rounded)} kt`;
  }

  function formatHeading(deg) {
    const n = finiteNum(deg);
    if (n === null) return MISSING;
    const norm = CockpitMath && typeof CockpitMath.normalizeHeading === 'function'
      ? CockpitMath.normalizeHeading(n)
      : (((n % 360) + 360) % 360);
    const rounded = Math.round(norm) % 360;
    return `${String(rounded).padStart(3, '0')}°`;
  }

  function formatVerticalSpeed(vrateFpm) {
    const n = finiteNum(vrateFpm);
    if (n === null) return MISSING;
    const rounded = Math.round(n);
    if (rounded === 0) return '0 fpm';
    if (rounded > 0) return `+${formatIntWithCommas(rounded)} fpm`;
    return `-${formatIntWithCommas(Math.abs(rounded))} fpm`;
  }

  function formatDataAge(ageSec) {
    const n = finiteNum(ageSec);
    if (n === null || n < 0) return MISSING;
    const tenths = Math.round(n * 10);
    if (tenths < 100) {
      return `${(tenths / 10).toFixed(1)}s`;
    }
    const whole = Math.floor(tenths / 10);
    if (whole < 60) {
      return `${whole}s`;
    }
    const mins = Math.floor(whole / 60);
    const secs = whole % 60;
    return `${mins}m ${String(secs).padStart(2, '0')}s`;
  }

  function classifyAgeLevel(ageSec, signalLost) {
    if (signalLost) return 'stale';
    const n = finiteNum(ageSec);
    if (n === null || n < 0) return 'unknown';
    if (n >= STALE_LOST_SEC) return 'stale';
    if (n >= STALE_WARN_SEC) return 'aging';
    return 'fresh';
  }

  /**
   * Format a live-follow HUD telemetry object into display-ready strings.
   */
  function formatHudData(telemetry) {
    const t = telemetry && typeof telemetry === 'object' ? telemetry : {};
    const signalLost = Boolean(t.signalLost);
    return {
      callsign: formatCallsign(t.callsign),
      type: formatType(t.typecode !== undefined ? t.typecode : t.type),
      altitude: formatAltitude(t.altFt, t.ground),
      groundSpeed: formatGroundSpeed(t.gsKt),
      heading: formatHeading(t.headingDeg !== undefined ? t.headingDeg : t.track),
      verticalSpeed: formatVerticalSpeed(t.vrateFpm !== undefined ? t.vrateFpm : t.vrate),
      dataAge: formatDataAge(t.dataAgeSec),
      ageLevel: classifyAgeLevel(t.dataAgeSec, signalLost),
      signalLost,
    };
  }

  /**
   * Feed health pill (shared by the 2D map status area and the Tail View HUD).
   * info: { state, reconnecting, unreachable }
   *   state: latest /api/state (feed_ok, feed_backoff, feed_limited, poll_s) or null
   *   reconnecting: the live stream dropped and is reconnecting (client-side)
   *   unreachable: the browser could not reach our own server (client-side)
   * Returns { show, text, kind } where kind is 'bad' | 'warn' | 'info'. Hidden when healthy.
   */
  function formatFeedHealth(info) {
    const i = info && typeof info === 'object' ? info : {};
    const s = i.state && typeof i.state === 'object' ? i.state : null;
    const hide = { show: false, text: '', kind: '' };
    if (i.unreachable) return { show: true, text: 'Server unreachable \u00b7 retrying\u2026', kind: 'bad' };
    if (s && s.feed_ok === false) return { show: true, text: 'Feed unavailable \u00b7 retrying\u2026', kind: 'bad' };
    if (s && (s.feed_limited || s.feed_backoff)) {
      const n = finiteNum(s.poll_s);
      const secs = n !== null && n > 0 ? (Math.round(n * 10) / 10) + 's' : '';
      if (s.feed_limited) {
        return { show: true, text: secs ? 'Rate-limited \u00b7 backing off to ' + secs : 'Rate-limited \u00b7 backing off', kind: 'warn' };
      }
      return { show: true, text: secs ? 'Feed backing off \u00b7 ' + secs : 'Feed backing off', kind: 'warn' };
    }
    if (i.reconnecting) return { show: true, text: 'Reconnecting\u2026', kind: 'info' };
    return hide;
  }

  /**
   * HUD visibility toggle (ON by default, toggled with H) and 10 Hz update throttler.
   */
  function createHudState(opts) {
    const o = opts || {};
    let visible = o.initialVisible !== undefined ? Boolean(o.initialVisible) : true;
    const throttleMs = (finiteNum(o.throttleMs) !== null && Number(o.throttleMs) > 0)
      ? Number(o.throttleMs)
      : HUD_THROTTLE_MS;
    let lastUpdateAtMs = -Infinity;

    function isVisible() {
      return visible;
    }

    function setVisible(next) {
      const v = Boolean(next);
      const changed = v !== visible;
      visible = v;
      if (changed && visible) {
        lastUpdateAtMs = -Infinity;
      }
      return { visible, changed };
    }

    function toggle() {
      return setVisible(!visible);
    }

    /**
     * Handle keyboard shortcut 'H' / 'h' to toggle the HUD.
     * Ignores modifier keys and editable input fields.
     */
    function handleShortcutKey(key, keyOpts) {
      const kOpts = keyOpts || {};
      if (kOpts.ctrlKey || kOpts.metaKey || kOpts.altKey || kOpts.isEditable) {
        return { handled: false, visible, changed: false };
      }
      const k = typeof key === 'string' ? key.trim().toLowerCase() : '';
      if (k !== 'h') {
        return { handled: false, visible, changed: false };
      }
      const res = toggle();
      return { handled: true, visible: res.visible, changed: res.changed };
    }

    /**
     * Gate DOM updates to at most once every throttleMs (default 100 ms = 10 Hz).
     */
    function shouldUpdate(nowMs, force) {
      const t = finiteNum(nowMs) !== null ? Number(nowMs) : 0;
      if (force || (t - lastUpdateAtMs) >= throttleMs) {
        lastUpdateAtMs = t;
        return true;
      }
      return false;
    }

    function resetThrottle() {
      lastUpdateAtMs = -Infinity;
    }

    return {
      isVisible,
      setVisible,
      toggle,
      handleShortcutKey,
      shouldUpdate,
      resetThrottle,
      throttleMs,
    };
  }

  // ---- Tail View refresh-rate picker (2 s Fast / 4 s Balanced / 10 s Gentle) ----
  const TAIL_REFRESH_OPTIONS = Object.freeze([
    Object.freeze({ s: 2, label: '2s', name: 'Fast' }),
    Object.freeze({ s: 4, label: '4s', name: 'Balanced' }),
    Object.freeze({ s: 10, label: '10s', name: 'Gentle' }),
  ]);
  const TAIL_REFRESH_DEFAULT = 10;  // Gentle by default; 2s / 4s stay selectable
  const TAIL_REFRESH_DEMO_SEC = 10;
  const TAIL_REFRESH_KEY = 'tailRefreshSec';

  /** Allowed refresh choice (2, 4 or 10); anything else -> 10 (default). In DEMO_MODE, always locked to 10s. */
  function normalizeTailRefresh(v, demoMode) {
    if (demoMode) return TAIL_REFRESH_DEMO_SEC;
    if (v === null || v === undefined || typeof v === 'boolean') return TAIL_REFRESH_DEFAULT;
    if (typeof v === 'string' && !v.trim()) return TAIL_REFRESH_DEFAULT;
    if (typeof v !== 'number' && typeof v !== 'string') return TAIL_REFRESH_DEFAULT;
    const n = Number(v);
    return TAIL_REFRESH_OPTIONS.some((o) => o.s === n) ? n : TAIL_REFRESH_DEFAULT;
  }

  /** Read the persisted choice; storage errors or invalid values fall back to 10 (always 10s in DEMO_MODE). */
  function loadTailRefresh(storage, demoMode) {
    if (demoMode) return TAIL_REFRESH_DEMO_SEC;
    try {
      const st = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
      if (!st) return TAIL_REFRESH_DEFAULT;
      return normalizeTailRefresh(st.getItem(TAIL_REFRESH_KEY), false);
    } catch (_) {
      return TAIL_REFRESH_DEFAULT;
    }
  }

  /** Persist a validated choice; returns the value actually stored (always 10s in DEMO_MODE, without writing). */
  function saveTailRefresh(storage, v, demoMode) {
    if (demoMode) return TAIL_REFRESH_DEMO_SEC;
    const n = normalizeTailRefresh(v, false);
    try {
      const st = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
      if (st) st.setItem(TAIL_REFRESH_KEY, String(n));
    } catch (_) {}
    return n;
  }

  /** POST /api/tail-lease body for this tab. */
  function tailLeasePayload(clientId, intervalSec, release) {
    return { id: clientId, interval_s: normalizeTailRefresh(intervalSec), release: Boolean(release) };
  }

  /**
   * Fallback (no SSE) /api/state poll delay in ms. Idle 2D map keeps baseMs. While Tail View is open,
   * use the selected interval, never faster than baseMs and never faster than the server's poll_s
   * (so server backoff always wins). In DEMO_MODE, locked to at least 10s.
   */
  function tailStatePollDelayMs(baseMs, tailOpen, intervalSec, serverPollSec, demoMode) {
    const base = Number.isFinite(Number(baseMs)) && Number(baseMs) > 0 ? Number(baseMs) : 2000;
    if (!tailOpen) return base;
    const want = normalizeTailRefresh(intervalSec, Boolean(demoMode)) * 1000;
    const srv = finiteNum(serverPollSec);
    return Math.max(base, want, srv !== null && srv > 0 ? srv * 1000 : 0);
  }

  const api = {
    MISSING,
    HUD_THROTTLE_MS,
    STALE_WARN_SEC,
    STALE_LOST_SEC,
    formatCallsign,
    formatType,
    formatAltitude,
    formatGroundSpeed,
    formatHeading,
    formatVerticalSpeed,
    formatDataAge,
    classifyAgeLevel,
    formatHudData,
    formatFeedHealth,
    createHudState,
    TAIL_REFRESH_OPTIONS,
    TAIL_REFRESH_DEFAULT,
    TAIL_REFRESH_DEMO_SEC,
    TAIL_REFRESH_KEY,
    normalizeTailRefresh,
    loadTailRefresh,
    saveTailRefresh,
    tailLeasePayload,
    tailStatePollDelayMs,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.CockpitHud = api;
})(typeof self !== 'undefined' ? self : this);
