'use strict';
/* Airspace zones (experimental): pure helpers for the map layer in airspace.js.
   No DOM, no network. Popup/legend text, altitude bands, colours, point-in-zone and
   partial-result polling decisions. All source text is HTML-escaped here.
   Informational only. Not for navigation. */
(function (root) {
  const NOTE = 'Informational only. Not for navigation.';
  const ATTRIBUTION = 'Airspace: FAA';
  const NO_COVERAGE = 'No airspace data for this area (FAA data covers the US only)';
  const ZOOM_IN = 'Zoom in to see airspace zones';
  const MAX_SPAN_DEG = 4;

  // Original palette, tuned for the dark basemap. Fills stay light so aircraft remain visible.
  const KINDS = {
    class_b: { label: 'Class B', color: '#4f9dff', fill: 0.07, weight: 1.6, dash: null, rank: 3 },
    class_c: { label: 'Class C', color: '#d77bff', fill: 0.07, weight: 1.5, dash: null, rank: 4 },
    class_d: { label: 'Class D', color: '#5fd3f0', fill: 0.05, weight: 1.3, dash: '6 4', rank: 5 },
    prohibited: { label: 'Prohibited', color: '#ff3b5c', fill: 0.16, weight: 2, dash: null, rank: 0 },
    restricted: { label: 'Restricted', color: '#ff6b5b', fill: 0.1, weight: 1.5, dash: '3 3', rank: 1 },
    nda_tfr: { label: 'Security TFR area', color: '#ff9f43', fill: 0.06, weight: 1.6, dash: '8 4', rank: 2 },
    moa: { label: 'MOA', color: '#e8c547', fill: 0.05, weight: 1.2, dash: '2 4', rank: 6 },
    warning: { label: 'Warning area', color: '#f7e463', fill: 0.04, weight: 1.1, dash: '2 4', rank: 7 },
    alert: { label: 'Alert area', color: '#8fe388', fill: 0.05, weight: 1.1, dash: '2 4', rank: 8 },
    danger: { label: 'Danger area', color: '#ff8fb1', fill: 0.06, weight: 1.2, dash: '3 3', rank: 9 },
  };
  const KIND_ORDER = Object.keys(KINDS).sort((a, b) => KINDS[a].rank - KINDS[b].rank);
  const FALLBACK = { label: 'Airspace', color: '#9aa7bb', fill: 0.04, weight: 1, dash: '2 4', rank: 99 };

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function kindInfo(kind) { return KINDS[kind] || FALLBACK; }

  function styleFor(kind) {
    const k = kindInfo(kind);
    return { color: k.color, weight: k.weight, opacity: 0.85, fillColor: k.color, fillOpacity: k.fill, dashArray: k.dash };
  }

  // Legend entries, only for kinds present (or all kinds when none given), in display order.
  function legendEntries(kindsPresent) {
    const want = kindsPresent && kindsPresent.length ? new Set(kindsPresent) : null;
    return KIND_ORDER.filter((k) => !want || want.has(k)).map((k) => ({ kind: k, label: KINDS[k].label, color: KINDS[k].color, dash: KINDS[k].dash }));
  }

  function fmtNum(n) { return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ','); }

  // Altitude text from the API's {value, unit, ref, text}; recomputed when possible so units are consistent.
  function altText(a) {
    if (!a || typeof a !== 'object') return 'Unknown';
    const v = typeof a.value === 'number' && isFinite(a.value) ? a.value : null;
    if (a.ref === 'UNLTD') return 'Unlimited';
    if (a.ref === 'SFC') return 'Surface';
    if (v != null && (a.unit === 'FL' || a.ref === 'STD')) return 'FL' + String(Math.round(v)).padStart(3, '0');
    if (v != null && a.ref === 'AGL') return fmtNum(v) + ' ft AGL';
    if (v != null && a.ref === 'MSL') return fmtNum(v) + ' ft MSL';
    if (typeof a.text === 'string' && a.text) return a.text;
    return v != null ? fmtNum(v) + ' ft' : 'Unknown';
  }

  function altBand(props) {
    const p = props || {};
    const lo = altText(p.floor);
    let hi = altText(p.ceiling);
    if (p.ceiling && typeof p.ceiling.text === 'string' && /^up to but not including /i.test(p.ceiling.text)) hi = 'below ' + hi;
    if (p.ceiling && p.ceiling.text === 'See NOTAM') hi = 'see NOTAM';
    return lo + ' to ' + hi;
  }

  function title(props) {
    const p = props || {};
    const k = kindInfo(p.kind);
    const name = p.name ? String(p.name) : '';
    return name && name.toUpperCase().indexOf(k.label.toUpperCase()) === -1 ? k.label + ': ' + name : (name || k.label);
  }

  // HTML for one zone (escaped). Used inside a popup.
  function zoneHtml(props) {
    const p = props || {};
    const k = kindInfo(p.kind);
    const rows = [];
    rows.push('<div class="as-zone">');
    rows.push('<div class="as-zone-h"><span class="as-sw" style="background:' + k.color + '"></span><b>' + esc(title(p)) + '</b></div>');
    rows.push('<div class="as-row"><span>Altitude</span><span>' + esc(altBand(p)) + '</span></div>');
    if (p.times) rows.push('<div class="as-row"><span>Active</span><span>' + esc(p.times) + '</span></div>');
    if (p.agency) rows.push('<div class="as-row"><span>Agency</span><span>' + esc(p.agency) + '</span></div>');
    if (p.rules) rows.push('<p class="as-rules">' + esc(p.rules) + '</p>');
    if (p.remarks) rows.push('<p class="as-rem">' + esc(p.remarks) + '</p>');
    if (p.drone_note) rows.push('<p class="as-drone">' + esc(p.drone_note) + '</p>');
    rows.push('</div>');
    return rows.join('');
  }

  // Popup for all zones at a point: most restrictive first, then by floor. Always ends with the disclaimer.
  function popupHtml(propsList, max) {
    const list = (propsList || []).slice().sort((a, b) => {
      const r = kindInfo(a.kind).rank - kindInfo(b.kind).rank;
      if (r) return r;
      const fa = a.floor && typeof a.floor.value === 'number' ? a.floor.value : 0;
      const fb = b.floor && typeof b.floor.value === 'number' ? b.floor.value : 0;
      return fa - fb;
    });
    const lim = max || 5;
    const shown = list.slice(0, lim);
    let html = '<div class="as-pop">';
    if (list.length > 1) html += '<div class="as-count">' + list.length + ' zones here</div>';
    html += shown.map(zoneHtml).join('');
    if (list.length > lim) html += '<div class="as-more">+' + (list.length - lim) + ' more; zoom in for detail</div>';
    html += '<p class="as-note">' + esc(NOTE) + ' ' + esc(ATTRIBUTION) + '</p></div>';
    return html;
  }

  // Ray-casting point-in-polygon for GeoJSON Polygon / MultiPolygon (with holes).
  function inRing(lon, lat, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if (((yi > lat) !== (yj > lat)) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function inPolygon(lon, lat, rings) {
    if (!rings || !rings.length || !inRing(lon, lat, rings[0])) return false;
    for (let h = 1; h < rings.length; h++) if (inRing(lon, lat, rings[h])) return false;
    return true;
  }
  function containsPoint(geometry, lon, lat) {
    if (!geometry) return false;
    if (geometry.type === 'Polygon') return inPolygon(lon, lat, geometry.coordinates);
    if (geometry.type === 'MultiPolygon') return (geometry.coordinates || []).some((poly) => inPolygon(lon, lat, poly));
    return false;
  }
  function zonesAt(features, lon, lat) {
    return (features || []).filter((f) => f && containsPoint(f.geometry, lon, lat)).map((f) => f.properties || {});
  }

  // Map bounds -> "w,s,e,n" for /api/airspace, or null when the view is too large (ask the user to zoom in).
  function bboxParam(west, south, east, north) {
    let w = Number(west), e = Number(east);
    const s = Math.max(-90, Number(south)), n = Math.min(90, Number(north));
    if (![w, e, s, n].every(isFinite) || e <= w || n <= s) return null;
    if (e - w > MAX_SPAN_DEG || n - s > MAX_SPAN_DEG) return null;
    const shift = Math.floor((w + 180) / 360) * 360;  // wrapped world copies
    w -= shift; e -= shift;
    if (e > 180) e = 180;  // antimeridian: keep the western part
    const r = (x) => (Math.round(x * 1e4) / 1e4).toString();
    return [r(w), r(s), r(e), r(n)].join(',');
  }

  // Status line for the legend from an API payload (null payload = request failed).
  function statusText(d) {
    if (!d) return 'Airspace data unavailable right now';
    if (d.coverage === 'none') return NO_COVERAGE;
    if (d.status === 'unavailable') return 'Airspace data unavailable right now';
    if (d.partial) return 'Loading more airspace…';
    if (d.stale) return 'Airspace data may be out of date';
    if (!d.features || !d.features.length) return 'No zones in this view';
    return '';
  }

  // ---- Loading / partial / failure UX (pure state transitions, no DOM) ----
  // ui = { loading, slow, notice, phase }
  //   notice: null | 'partial' | 'partial-stalled' | 'unavailable' | 'error'
  // Events: start (fetch began), slow (still running after SLOW_MS), result, end (turned off).
  const SLOW_MS = 3000;
  const LOADING_TEXT = 'Loading airspace\u2026';
  const SLOW_TEXT = 'Fetching FAA airspace\u2026';
  const PARTIAL_TEXT = 'Airspace partially loaded \u2014 some FAA layers timed out';
  const PARTIAL_STALLED_TEXT = 'Airspace partially loaded \u2014 some FAA layers are still missing';
  const UNAVAILABLE_TEXT = 'FAA airspace temporarily unavailable';
  const ERROR_TEXT = 'Couldn\u2019t load FAA airspace (network or server error)';

  function initialUi() { return { loading: false, slow: false, notice: null, phase: 'idle' }; }

  /**
   * Next UX state.
   *  - start: spinner + "Loading airspace..." right away; a previous notice stays until the answer arrives.
   *  - slow: after ~3 s still waiting -> "Fetching FAA airspace...".
   *  - result: { ok, data, gaveUp } classifies the answer:
   *      network / HTTP failure -> 'error' (Retry); status unavailable -> 'unavailable' (Retry);
   *      partial -> 'partial' while auto-retrying, 'partial-stalled' (+ Retry) once polling gave up;
   *      clean success (ok / stale / no coverage) -> notice cleared.
   */
  function nextUi(ui, event, info) {
    const u = ui || initialUi();
    if (event === 'start') return { loading: true, slow: false, notice: u.notice, phase: 'loading' };
    if (event === 'slow') return u.loading ? { loading: true, slow: true, notice: u.notice, phase: 'loading' } : u;
    if (event === 'end') return initialUi();
    if (event !== 'result') return u;
    const i = info || {};
    const d = i.data;
    const done = (notice, phase) => ({ loading: false, slow: false, notice, phase });
    if (!i.ok || !d || typeof d !== 'object') return done('error', 'error');
    if (d.coverage === 'none') return done(null, 'nocoverage');
    if (d.unavailable === true || d.status === 'unavailable') return done('unavailable', 'unavailable');
    if (d.partial) return i.gaveUp ? done('partial-stalled', 'partial') : done('partial', 'partial');
    if (d.stale) return done(null, 'stale');
    return done(null, 'ok');
  }

  /** Display model for the legend header + notice banner. */
  function uiView(ui, idleText, idleCls) {
    const u = ui || initialUi();
    let status = idleText || '';
    let cls = idleCls || '';
    if (u.loading) {
      status = u.slow ? SLOW_TEXT : LOADING_TEXT;
      cls = 'busy';
    }
    let notice = '';
    let retry = false;
    let tone = 'warn';
    if (u.notice === 'partial') { notice = PARTIAL_TEXT; tone = 'busy'; }
    else if (u.notice === 'partial-stalled') { notice = PARTIAL_STALLED_TEXT; retry = true; }
    else if (u.notice === 'unavailable') { notice = UNAVAILABLE_TEXT; retry = true; }
    else if (u.notice === 'error') { notice = ERROR_TEXT; retry = true; }
    // While a retry is in flight, keep the notice but hide Retry until the answer is back.
    if (u.loading) retry = false;
    return { loading: Boolean(u.loading), status, cls, notice, retry, tone };
  }

  // Polling while the API says partial: returns {delay, stall} or null to stop.
  // Delay grows from 1.5 s by 1.5x to 8 s; stop after 12 polls or 3 polls with no progress.
  const PARTIAL_MAX_POLLS = 12, PARTIAL_MAX_STALLS = 3;
  function nextPartialPoll(attempt, prevPending, pending, stall) {
    if (!(pending > 0)) return null;
    const st = prevPending != null && pending >= prevPending ? (stall || 0) + 1 : 0;
    if (attempt >= PARTIAL_MAX_POLLS || st >= PARTIAL_MAX_STALLS) return null;
    return { delay: Math.min(8000, Math.round(1500 * Math.pow(1.5, attempt))), stall: st };
  }

  const api = {
    NOTE, ATTRIBUTION, NO_COVERAGE, ZOOM_IN, MAX_SPAN_DEG, KINDS, KIND_ORDER, PARTIAL_MAX_POLLS, PARTIAL_MAX_STALLS,
    esc, kindInfo, styleFor, legendEntries, altText, altBand, title, zoneHtml, popupHtml,
    containsPoint, zonesAt, bboxParam, statusText, nextPartialPoll,
    SLOW_MS, LOADING_TEXT, SLOW_TEXT, PARTIAL_TEXT, PARTIAL_STALLED_TEXT, UNAVAILABLE_TEXT, ERROR_TEXT,
    initialUi, nextUi, uiView,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.AirspaceMath = api;
})(typeof self !== 'undefined' ? self : this);
