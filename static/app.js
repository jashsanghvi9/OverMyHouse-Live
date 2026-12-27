'use strict';
const qs = new URLSearchParams(location.search);
const kiosk = qs.get('kiosk') === '1';
const flip = (qs.get('flip') || '').toLowerCase();
document.body.classList.toggle('kiosk', kiosk);

if (flip.includes('x')) document.body.classList.add('flip-x');
if (flip.includes('y')) document.body.classList.add('flip-y');
if (kiosk || flip) document.body.classList.add('big');
const flipped = flip.includes('x') || flip.includes('y');
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const POLL_MS = 2000;
const FRAME_MS = 33;
let view = ['map', 'sky', 'fpv'].includes(qs.get('view')) ? qs.get('view') : (kiosk ? 'sky' : 'map');
let rotOverride = qs.has('rot') ? Number(qs.get('rot')) || 0 : null;
let rotServer = 0, lastState = null, recvAt = performance.now();
let detailHex = null, detailAirport = null, detailMode = null, selectedHex = null, selectedTrack = null, selectedTrackAt = 0, routeFitted = false;
let weatherData = null, airportWaitData = null;
let activeFilter = 'all';
let radarLayer = null, radarOn = localStorage.getItem('radarOn') === '1', radarRefreshTimer = 0, radarReqId = 0;
let radarProvider = localStorage.getItem('radarProvider') === 'rainviewer' ? 'rainviewer'
  : localStorage.getItem('radarProvider') === 'nexrad' ? 'nexrad' : 'nexrad';
let radarProviderFromUser = Boolean(localStorage.getItem('radarProvider'));

const $ = (id) => document.getElementById(id);
const MI_M = 1609.344;
let units = SkyMath.normUnits(qs.get('units') || localStorage.getItem('units') || 'imperial');
let unitsFromUser = Boolean(qs.get('units') || localStorage.getItem('units'));
let radiusMi = Number(qs.get('r')) || Number(localStorage.getItem('radius')) || 25;
$('radius').value = String(radiusMi);

// collapsible controls & recent-overhead drawers (mutually exclusive)
function setControlsCollapsed(collapsed, save) {
  document.body.classList.toggle('controls-collapsed', collapsed);
  $('toggle-controls').setAttribute('aria-expanded', String(!collapsed));
  if (!collapsed) setRecentOpen(false);
  if (save) localStorage.setItem('controlsCollapsed', collapsed ? '1' : '0');
}
function setRecentOpen(open) {
  $('recent').hidden = !open;
  $('toggle-recent').setAttribute('aria-expanded', String(open));
  if (open) {
    document.body.classList.add('controls-collapsed');
    $('toggle-controls').setAttribute('aria-expanded', 'false');
    if (lastState) renderRecent(lastState.overhead || [], lastState.overhead_radius_mi);
  }
}
{
  const saved = localStorage.getItem('controlsCollapsed');
  const startCollapsed = saved != null ? saved === '1' : innerWidth <= 960;
  setControlsCollapsed(startCollapsed, false);
}

const map = L.map('map', {
  zoomControl: false, attributionControl: true, zoomSnap: 0.25,
  dragging: !kiosk && !flipped, scrollWheelZoom: !kiosk && !flipped, touchZoom: !kiosk && !flipped,
  doubleClickZoom: false, boxZoom: false, keyboard: false,
});
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 14, referrerPolicy: 'origin', className: 'dark-tiles',
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OSM</a> · <a href="https://www.adsb.lol" target="_blank" rel="noopener">adsb.lol</a> (<a href="https://opendatacommons.org/licenses/odbl/" target="_blank" rel="noopener">ODbL</a>) · adsbdb · aviationweather.gov',
}).addTo(map);

let home = null, ringLayer = null, fullPathLayer = null, dfwFlowLayer = null, dfwFlowSig = '', satLayer = null, satCatalog = [], metaCache = null, built = false;
const markers = new Map(), trails = new Map(), vectors = new Map();
const hubInfo = () => (lastState && lastState.hub) || (metaCache && metaCache.hub) || null;

function isDemoMode() {
  return Boolean((lastState && lastState.demo_mode) || (metaCache && metaCache.demo_mode)
    || document.body.classList.contains('demo-mode') || $('demo-modal'));
}

// Tail View flag & lazy asset loader (graduated ON by default, including DEMO_MODE where refresh is locked to 10s)
function cockpitEnabled() {
  if (qs.get('tail') === '0') return false;
  if (metaCache && metaCache.tail_view_enabled) return true;
  // In DEMO_MODE only TAIL_VIEW_ENABLED decides: ?tail=1 cannot re-enable an opted-out demo
  // (server.py active_csp() keeps CSP_BASE there, so MapLibre would be blocked anyway).
  return !isDemoMode() && qs.get('tail') === '1';
}

let cockpitLoadPromise = null;
function loadCockpitAssets() {
  if (cockpitLoadPromise) return cockpitLoadPromise;
  cockpitLoadPromise = new Promise((resolve, reject) => {
    if (!document.querySelector('link[data-cockpit-css]')) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = 'vendor/maplibre-gl.css';
      link.dataset.cockpitCss = '1';
      document.head.appendChild(link);
    }
    const loadScript = (src) => new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = res;
      s.onerror = () => rej(new Error(`Failed to load ${src}`));
      document.head.appendChild(s);
    });
    const mlReady = window.maplibregl ? Promise.resolve() : loadScript('vendor/maplibre-gl.js');
    mlReady
      .then(() => (window.CockpitMath ? Promise.resolve() : loadScript('cockpitmath.js')))
      .then(() => (window.CockpitFollow ? Promise.resolve() : loadScript('cockpitfollow.js')))
      .then(() => (window.CockpitPlane ? Promise.resolve() : loadScript('cockpitplane.js')))
      .then(() => (window.CockpitHud ? Promise.resolve() : loadScript('cockpithud.js')))
      .then(() => (window.CockpitNav ? Promise.resolve() : loadScript('cockpitnav.js')))
      .then(() => (window.CockpitView ? Promise.resolve() : loadScript('cockpit.js')))
      .then(resolve)
      .catch((err) => { cockpitLoadPromise = null; reject(err); });
  });
  return cockpitLoadPromise;
}

// Loading / failure feedback on the Tail View button in the flight detail panel.
let tailOpening = false;
let tailLoadingHex = '';
function tailButtonFor(hex) {
  const want = String(hex || '');
  return Array.from(document.querySelectorAll('[data-act="cockpit"]')).find((b) => String(b.dataset.hex || '') === want) || null;
}
function setTailButtonLoading(btn, on) {
  if (!btn) return;
  if (on) {
    if (btn.dataset.tailLabel == null) btn.dataset.tailLabel = btn.textContent;
    btn.textContent = 'Loading Tail View…';
    btn.disabled = true;
    btn.classList.add('is-loading');
    btn.setAttribute('aria-busy', 'true');
  } else {
    if (btn.dataset.tailLabel != null) { btn.textContent = btn.dataset.tailLabel; delete btn.dataset.tailLabel; }
    btn.disabled = false;
    btn.classList.remove('is-loading');
    btn.removeAttribute('aria-busy');
  }
}
function showTailError(btn, msg) {
  const host = (btn && btn.parentNode) || $('detail-actions');
  if (!host || !host.parentNode) return;
  let box = host.parentNode.querySelector('.tail-load-error');
  if (!msg) { if (box) box.remove(); return; }
  if (!box) {
    box = document.createElement('p');
    box.className = 'tail-load-error';
    box.setAttribute('role', 'alert');
    host.parentNode.insertBefore(box, host.nextSibling);
  }
  box.textContent = msg;
}

// Resolves after the next frame has been painted (rAF runs before paint, so defer one task past it).
function nextPaint() {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(resolve, 0));
    else setTimeout(resolve, 0);
  });
}

async function openCockpitForAircraft(a, btn) {
  if (!cockpitEnabled() || tailOpening) return;
  tailOpening = true;
  const hex = a && a.hex;
  tailLoadingHex = String(hex || '');
  const button = btn || tailButtonFor(hex);
  setTailButtonLoading(button, true);
  showTailError(button, '');
  // Let the browser paint the loading state first: when the Tail View scripts are already
  // cached, loadCockpitAssets() resolves in a microtask and the map init would otherwise
  // run (and close the detail panel) before "Loading Tail View…" is ever drawn.
  await nextPaint();
  try {
    await loadCockpitAssets();
    if (!window.CockpitView) throw new Error('Tail View scripts did not load');
    if (window.CockpitView) {
      window.CockpitView.open(a, {
        homeElevM: home && home.elev_m != null ? home.elev_m : 0,
        ageSec: lastState && lastState.age_s != null ? lastState.age_s : 0,
        pollSec: lastState && lastState.poll_s != null ? lastState.poll_s : null,
        units,
        home: home ? { lat: home.lat, lon: home.lon } : null,
        // Reuse the detail view's api/track copy when it is for this aircraft (no extra call).
        track: selectedTrack && selectedTrack.hex === String(a.hex || '').toUpperCase().replace(/^~/, '') ? selectedTrack : null,
      });
    }
    closeDetail();
    renderFeedHealth();
  } catch (err) {
    console.error('Tail View failed to load:', err);
    // Keep the detail panel open so the inline error is visible and the button can be retried.
    const again = tailButtonFor(hex) || button;
    setTailButtonLoading(again, false);
    const msg = err && /webgl/i.test(String(err.message || err))
      ? 'Tail View couldn’t start: WebGL is unavailable in this browser.'
      : 'Tail View couldn’t load. Check your connection and tap Tail View to try again.';
    showTailError(again, msg);
  } finally {
    tailOpening = false;
    tailLoadingHex = '';
    const b = tailButtonFor(hex) || button;
    if (b && b.classList.contains('is-loading')) setTailButtonLoading(b, false);
  }
}
const hubCode = () => (hubInfo() && hubInfo().code) || '';
const hubsList = () => {
  const hs = (lastState && Array.isArray(lastState.hubs) && lastState.hubs.length)
    ? lastState.hubs
    : (metaCache && Array.isArray(metaCache.hubs) && metaCache.hubs.length ? metaCache.hubs : null);
  if (hs) return hs;
  const h = hubInfo();
  return h ? [h] : [];
};

function drawRangeRings() {
  if (!home) return;
  if (ringLayer) { map.removeLayer(ringLayer); ringLayer = null; }
  ringLayer = L.layerGroup().addTo(map);
  const rings = SkyMath.rangeRingSteps(radiusMi, units);
  for (const r of rings.inner) {
    L.circle([home.lat, home.lon], {
      radius: r.meters, color: '#7fb2ff', weight: 1, opacity: 0.2,
      fill: false, dashArray: '3 7', interactive: false,
    }).addTo(ringLayer);
    const north = SkyMath.advance(home.lat, home.lon, 0, r.meters);
    L.marker([north.lat, north.lon], {
      icon: L.divIcon({ className: '', html: `<div class="ring-lbl">${r.label}</div>`, iconAnchor: [16, 14] }),
      interactive: false, keyboard: false,
    }).addTo(ringLayer);
  }
  L.circle([home.lat, home.lon], {
    radius: rings.outer.meters, color: '#4dffb0', weight: 1.2, opacity: 0.52,
    fill: false, dashArray: '6 8', interactive: false,
  }).addTo(ringLayer);
  const outer = SkyMath.advance(home.lat, home.lon, 0, rings.outer.meters);
  L.marker([outer.lat, outer.lon], {
    icon: L.divIcon({ className: '', html: `<div class="ring-lbl" style="color:rgba(77,255,176,.7)">${rings.outer.label}</div>`, iconAnchor: [18, 14] }),
    interactive: false, keyboard: false,
  }).addTo(ringLayer);
}

function fitRadius() {
  if (!home) return;
  map.fitBounds(L.latLng(home.lat, home.lon).toBounds(radiusMi * MI_M * 2 * 1.08), { animate: false });
  drawRangeRings();
}

function buildStatic(d) {
  home = d.home;
  const hc = d.hub && d.hub.code ? d.hub.code : '';
  const hubCodes = new Set((Array.isArray(d.hubs) && d.hubs.length ? d.hubs : (d.hub ? [d.hub] : [])).map((h) => h && h.code).filter(Boolean));
  L.marker([home.lat, home.lon], { icon: L.divIcon({ className: '', html: '<div class="home-pin"></div>', iconSize: [18, 18] }), interactive: false, keyboard: false }).addTo(map);
  L.marker([home.lat, home.lon], { icon: L.divIcon({ className: '', html: '<div class="home-lbl">HOME</div>', iconAnchor: [-16, 8] }), interactive: false, keyboard: false }).addTo(map);
  for (const [code, a] of Object.entries(d.airports || {})) {
    L.marker([a.lat, a.lon], { icon: L.divIcon({ className: '', html: '<div class="apt-pin"></div>', iconSize: [12, 12] }), interactive: false, keyboard: false }).addTo(map);
    if (!hubCodes.has(code)) {
      L.marker([a.lat, a.lon], { icon: L.divIcon({ className: '', html: `<div class="apt-lbl">${esc(code)}</div>`, iconAnchor: [-12, 10] }), interactive: false, keyboard: false }).addTo(map);
    }
  }
  const legTxt = hubCodes.size > 1 ? 'Hub approach' : (hc ? `${hc} approach` : 'Approach');
  const legApp = $('leg-approach');
  if (legApp) legApp.textContent = legTxt;
  document.querySelectorAll('.leg-approach-copy').forEach((el) => { el.textContent = legTxt; });
  fitRadius();
  built = true;
  syncSkyGuide();
}

function drawDfwFlow(flow, airports, hub, hubs, hubFlows) {
  const hubList = Array.isArray(hubs) && hubs.length ? hubs : (hub ? [hub] : []);
  if (!hubList.length) return;
  const primary = hub || hubList[0];
  if (!primary || primary.lat == null || primary.lon == null) return;
  const f = flow || {};
  const flowsMap = (hubFlows && typeof hubFlows === 'object') ? hubFlows : {};
  const flowFor = (h) => flowsMap[h.code] || (h.code === primary.code ? f : null) || {};
  const sig = hubList.map((h) => {
    const hf = flowFor(h);
    return `${h.code}:${hf.flow || ''}:${hf.label || ''}:${hf.source || ''}`;
  }).join('|');
  if (sig === dfwFlowSig) return;
  dfwFlowSig = sig;
  if (dfwFlowLayer) { map.removeLayer(dfwFlowLayer); dfwFlowLayer = null; }
  dfwFlowLayer = L.layerGroup().addTo(map);
  const cosLat = home ? Math.cos(home.lat * Math.PI / 180) : 1;
  for (const h of hubList) {
    if (!h || h.lat == null || h.lon == null) continue;
    const hf = flowFor(h);
    const approxMi = home ? Math.hypot((h.lat - home.lat) * 69, (h.lon - home.lon) * 69 * cosLat) : 0;
    if (approxMi <= 60) {
      for (const rw of (hf.runway_geom || [])) {
        L.polyline([rw.n, rw.s], { color: '#d8e3f2', weight: 3, opacity: 0.72, interactive: false }).addTo(dfwFlowLayer);
      }
      for (const c of (hf.corridors || [])) {
        L.polyline([c.from, c.to], { color: '#ffb347', weight: 1.3, opacity: 0.3, dashArray: '5 8', interactive: false }).addTo(dfwFlowLayer);
      }
    }
    const flowSub = hf.label ? `<span class="dfw-flow-tag">${esc(hf.label)}</span>` : '';
    L.marker([h.lat, h.lon], {
      icon: L.divIcon({ className: '', html: `<div class="apt-lbl">${esc(h.code || 'HUB')}${flowSub}</div>`, iconAnchor: [-14, 12] }),
      interactive: false, keyboard: false, zIndexOffset: h.code === primary.code ? 20 : 18,
    }).addTo(dfwFlowLayer);
  }
}

// Greedy screen-space Map label collision avoidance (4 anchor slots + compact fallback)
function declutterMapLabels() {
  if (view !== 'map') return;
  const items = [];
  for (const [, mk] of markers) {
    const el = mk.getElement && mk.getElement();
    const ac = el && el.querySelector('.ac');
    const a = mk._a;
    if (!ac || !a) continue;
    const pt = map.latLngToContainerPoint(mk.getLatLng());
    items.push({ ac, a, pt });
  }
  items.sort((A, B) => (B.a.emergency ? 1 : 0) - (A.a.emergency ? 1 : 0)
    || (B.a.watched ? 1 : 0) - (A.a.watched ? 1 : 0)
    || (selectedHex && B.a.hex === selectedHex ? 1 : 0) - (selectedHex && A.a.hex === selectedHex ? 1 : 0)
    || (B.a.landing_dfw ? 1 : 0) - (A.a.landing_dfw ? 1 : 0)
    || (A.a.d_home || 99) - (B.a.d_home || 99));

  const placed = [];
  const hits = (r) => placed.some((p) => !(r.x2 < p.x1 || r.x1 > p.x2 || r.y2 < p.y1 || r.y1 > p.y2));
  for (const { ac, a, pt } of items) {
    ac.classList.remove('lbl-l', 'lbl-t', 'lbl-b', 'compact');
    const hiPri = Boolean(a.watched || a.emergency || (selectedHex && a.hex === selectedHex));
    const w = hiPri ? 185 : 148;
    const h = hiPri ? 46 : 36;
    const slots = [
      { cls: '', x1: pt.x + 18, y1: pt.y - 14, x2: pt.x + 18 + w, y2: pt.y - 14 + h },
      { cls: 'lbl-l', x1: pt.x - 18 - w, y1: pt.y - 14, x2: pt.x - 18, y2: pt.y - 14 + h },
      { cls: 'lbl-t', x1: pt.x - w / 2, y1: pt.y - 20 - h, x2: pt.x + w / 2, y2: pt.y - 20 },
      { cls: 'lbl-b', x1: pt.x - w / 2, y1: pt.y + 20, x2: pt.x + w / 2, y2: pt.y + 20 + h },
    ];
    let chosen = null;
    for (const s of slots) {
      if (!hits(s)) { chosen = s; break; }
    }
    if (chosen) {
      if (chosen.cls) ac.classList.add(chosen.cls);
      placed.push(chosen);
    } else if (!hiPri) {
      ac.classList.add('compact');
      placed.push({ x1: pt.x + 16, y1: pt.y - 10, x2: pt.x + 92, y2: pt.y + 10 });
    } else {
      placed.push(slots[0]);
    }
  }
}
map.on('zoomend moveend', declutterMapLabels);

const fmt = (n) => (n == null ? '—' : n.toLocaleString('en-US'));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const finiteDeg = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : 0);
// Off-corridor (uncertain) routes are stale guesses: never show their city pair anywhere.
const routeShort = (r) => (r && r.short && !r.uncertain ? r.short : '');
const ROUTE_UNAVAILABLE_NOTE = 'Live route not available in free database';
const hintText = (h) => (h && h.hint ? `${h.hint} (guess)` : '');
const knownRoute = (rte) => Boolean(rte && !rte.uncertain && rte.from && rte.to);
const coordOk = (lat, lon) => lat != null && lon != null && lat !== '' && lon !== '' && Number.isFinite(Number(lat)) && Number.isFinite(Number(lon))
  && Math.abs(Number(lat)) <= 90 && Math.abs(Number(lon)) <= 180;
function distMiBetween(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180, R_MI = 3958.7613;
  const p1 = Number(lat1) * rad, p2 = Number(lat2) * rad;
  const dp = p2 - p1, dl = (Number(lon2) - Number(lon1)) * rad;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R_MI * Math.asin(Math.min(1, Math.sqrt(h)));
}
function hubExtras(a) {
  const phaseLbl = a.dfw_phase && a.dfw_phase !== 'inbound' ? ` · ${a.dfw_phase}` : '';
  return `${a.eta_min != null ? ` · ~${a.eta_min} min ETA` : (a.toward_dfw ? ' · inbound' : '')}${phaseLbl}`;
}
// Flight detail "To ..." row: only when we actually know where the aircraft is heading.
// 1) known, certain destination with coordinates -> TO <DEST> + distance from the aircraft to it
// 2) otherwise (no route, VFR GA/heli, uncertain/guessed route, missing coordinates) -> no row
// Multi-leg (A→B→C) and round-trip (A→B→A) routes: the destination that matters is the end of the
// leg being flown now, not the last airport of the route (round trips end where they started).
// Route stops come from route.stops (/api/state) or the selected aircraft's /api/track route_pts.
function routeStopsFor(a, rte) {
  if (rte && Array.isArray(rte.stops) && rte.stops.length >= 3) return rte.stops;
  const tr = typeof selectedTrack !== 'undefined' ? selectedTrack : null;
  if (tr && a && a.hex && tr.hex === a.hex && Array.isArray(tr.route_pts) && tr.route_pts.length >= 3
      && !(tr.route && tr.route.uncertain)) return tr.route_pts;
  return null;
}
function activeLegFor(a, rte) {
  if (!rte || rte.uncertain || !a || !coordOk(a.lat, a.lon)) return null;
  const stops = routeStopsFor(a, rte);
  if (!stops) return null;
  const leg = SkyMath.activeLeg(stops, a);
  return leg && stops.length >= 3 ? leg : null;
}
function destRowInfo(a, rte, hub, units) {
  const hubU = hub && hub.code ? String(hub.code).toUpperCase() : '';
  if (rte && rte.to && !rte.uncertain && coordOk(a && a.lat, a && a.lon)) {
    let to = String(rte.to).toUpperCase();
    let d = null;
    const leg = activeLegFor(a, rte);
    if (leg && leg.to && leg.to.code) {
      to = String(leg.to.code).toUpperCase();
      if (coordOk(leg.to.lat, leg.to.lon)) d = distMiBetween(a.lat, a.lon, leg.to.lat, leg.to.lon);
    } else if (coordOk(rte.to_lat, rte.to_lon)) d = distMiBetween(a.lat, a.lon, rte.to_lat, rte.to_lon);
    else if (hubU && to === hubU && a.d_dfw != null) d = Number(a.d_dfw);
    if (d != null && Number.isFinite(d)) {
      let val = SkyMath.fmtDist(d, units);
      if (hubU && to === hubU) val += hubExtras(a);
      return { label: `To ${to}`, value: val };
    }
  }
  // No geometry-only fallback (toward_dfw / landing_dfw): a VFR aircraft heading near the hub would
  // otherwise flip "TO <HUB>" on and off as it banks.
  return null;
}
const ownerShort = (a) => (a && a.owner && (a.owner.short || a.owner.name) ? (a.owner.short || a.owner.name) : '');
const vArrow = (a) => (a.vrate != null && a.vrate >= 250 ? '▲ ' : a.vrate != null && a.vrate <= -250 ? '▼ ' : '');

function iconFor(a, label) {
  const kind = AircraftIcons.kindOf(a);
  const cls = ['ac', kind, a.watched ? 'watched' : '', a.landing_dfw ? 'landing' : '', a.emergency ? 'emergency' : ''].filter(Boolean).join(' ');
  const name = a.watched && label ? `${esc(label)} · ${esc(a.callsign || a.reg || a.hex)}` : esc(a.callsign || a.reg || a.hex);
  const sqBadge = a.emergency ? `<span class="sq-badge">${esc(a.squawk || 'EMERG')}</span>` : '';
  const milBadge = a.mil ? '<span class="mil-badge">MIL</span>' : '';
  const bizBadge = a.biz ? '<span class="biz-badge">PVT</span>' : '';
  const rteStr = routeShort(a.route);
  const ownStr = (a.biz || a.mil || a.ga || kind === 'ga' || kind === 'heli' || !rteStr) ? ownerShort(a) : '';
  const bits = [rteStr, !ownStr && a.ga ? [a.reg, a.type].filter(Boolean).join(' · ') : '', hintText(a.hint)].filter(Boolean);
  const hc = a.app_hub || hubCode();
  const sub = a.ground ? 'ground' : `${vArrow(a)}${SkyMath.fmtAlt(a.alt, units)} · ${SkyMath.fmtSpeed(a.gs, units)}${a.watched && Number.isFinite(Number(a.eta_min)) ? ` · ~${Math.round(Number(a.eta_min))} min${hc ? ` to ${esc(hc)}` : ''}` : ''}`;
  const ownLine = ownStr ? `<small class="own-lbl">${esc(ownStr)}</small>` : '';
  const mid = bits.length ? `<small class="rte">${esc(bits.join(' · '))}</small>` : '';
  const ring = (a.watched || a.emergency) ? '<div class="ring"></div>' : '';
  const html = `<div class="${cls}">${ring}<div style="transform:rotate(${finiteDeg(a.track)}deg)">${AircraftIcons.svg(a)}</div><div class="lbl">${name}${milBadge}${bizBadge}${sqBadge}${ownLine}${mid}<small>${sub}</small></div></div>`;
  return L.divIcon({ className: '', html, iconSize: [30, 30], iconAnchor: [15, 15] });
}

function trailColor(a, altFt) {
  if (a.emergency) return '#ff5c5c';
  if (a.watched) return '#ff4fd8';
  return SkyMath.altColor(altFt != null ? Math.round(altFt / 2500) * 2500 : null);
}

function buildAltTrailGroup(pts, a, weight, opacity) {
  const grp = L.layerGroup();
  if (!pts || pts.length < 2) return grp;
  let seg = [[pts[0][0], pts[0][1]]];
  let curCol = trailColor(a, pts[0][2] ?? a.alt);
  for (let i = 1; i < pts.length; i++) {
    const col = trailColor(a, pts[i][2] ?? a.alt);
    seg.push([pts[i][0], pts[i][1]]);
    if (col !== curCol && seg.length >= 2) {
      L.polyline(seg, { color: curCol, weight, opacity, interactive: false }).addTo(grp);
      seg = [[pts[i][0], pts[i][1]]];
      curCol = col;
    }
  }
  if (seg.length >= 2) L.polyline(seg, { color: curCol, weight, opacity, interactive: false }).addTo(grp);
  return grp;
}

function vectorPts(a, now, sec) {
  if (a.ground || !a.gs || a.gs < 40 || a.track == null) return null;
  const p0 = glide(a, now);
  const elapsed = Math.min(25, (a.seen_pos || 0) + ((lastState && lastState.age_s) || 0) + (now - recvAt) / 1000);
  const e = SkyMath.extrapolate(a, elapsed + sec);
  return [p0, [e.lat, e.lon]];
}

function matchesHubCode(a, code) {
  return Boolean(((a.landing_dfw || a.toward_dfw) && a.app_hub === code) || (a.route && a.route.to === code));
}

function matchesFilter(a) {
  if (activeFilter === 'all') return true;
  if (activeFilter === 'dfw') return Boolean(a.landing_dfw || a.toward_dfw);
  if (activeFilter.startsWith('hub:')) return matchesHubCode(a, activeFilter.slice(4));
  if (activeFilter === 'heavy') return a.kind === 'heavy';
  if (activeFilter === 'private') return Boolean(a.biz);
  if (activeFilter === 'ga') return a.kind === 'ga' || a.kind === 'heli' || Boolean(a.ga);
  if (activeFilter === 'mil') return Boolean(a.mil);
  return true;
}

function renderFilterBar(aircraft) {
  const bar = $('filter-bar');
  if (!bar || kiosk) return;
  const inRange = (aircraft || []).filter((a) => !a.ground && a.d_home <= radiusMi);
  const hs = hubsList();
  const counts = {
    all: inRange.length,
    dfw: inRange.filter((a) => a.landing_dfw || a.toward_dfw).length,
    heavy: inRange.filter((a) => a.kind === 'heavy').length,
    private: inRange.filter((a) => a.biz).length,
    ga: inRange.filter((a) => a.kind === 'ga' || a.kind === 'heli' || a.ga).length,
    mil: inRange.filter((a) => a.mil).length,
  };
  let hubDefs = [];
  if (hs.length === 1) {
    hubDefs = [['dfw', hs[0].code, 'dfw']];
  } else if (hs.length >= 2 && hs.length <= 3) {
    hubDefs = hs.map((h) => {
      const id = `hub:${h.code}`;
      counts[id] = inRange.filter((a) => matchesHubCode(a, h.code)).length;
      return [id, h.code, 'dfw'];
    });
  } else if (hs.length >= 4) {
    hubDefs = [['dfw', 'Hubs', 'dfw']];
  }
  const defs = [
    ['all', 'All', ''],
    ...hubDefs,
    ['heavy', 'Heavy', ''],
    ['private', 'Private', ''],
    ['ga', 'GA & Heli', ''],
    ['mil', 'Military', 'mil'],
  ];
  const html = defs
    .filter(([id]) => id === 'all' || id === 'dfw' || id.startsWith('hub:') || counts[id] > 0 || activeFilter === id)
    .map(([id, lbl, cls]) => `<button type="button" class="flt-chip${cls ? ' ' + cls : ''}" data-flt="${esc(id)}" aria-pressed="${activeFilter === id}">${esc(lbl)} <b>${counts[id]}</b></button>`)
    .join('');
  if (bar._html !== html) { bar.innerHTML = html; bar._html = html; }
}

$('filter-bar').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-flt]');
  if (!b) return;
  activeFilter = b.dataset.flt;
  const fn = activeFilter === 'all' ? null : matchesFilter;
  Sky.setFilter(fn);
  Fpv.setFilter(fn);
  if (lastState) render(lastState);
});

function nexradUrl() {
  const bucket = Math.floor(Date.now() / 300000);
  return `https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/nexrad-n0q-900913/{z}/{x}/{y}.png?t=${bucket}`;
}

function updateRadarLegend(activeProvider, frameTime) {
  const bar = $('wx-bar');
  const src = $('wx-src');
  const key = $('wx-key');
  const isRv = activeProvider === 'rainviewer';
  if (bar) bar.classList.toggle('rv', isRv);
  if (src) src.textContent = isRv ? 'Global' : 'Rain';
  if (key) {
    const ago = frameTime ? ` · ${relAgo(frameTime)}` : '';
    key.title = isRv
      ? `Global precipitation radar (RainViewer${ago})`
      : 'Live NWS NEXRAD precipitation intensity (US)';
  }
}

function mountRadarLayer(url, opts) {
  if (radarLayer) { map.removeLayer(radarLayer); radarLayer = null; }
  if (!radarOn) return;
  radarLayer = L.tileLayer(url, opts).addTo(map);
}

async function refreshRadarLayer() {
  if (!radarOn) return;
  const reqId = ++radarReqId;
  if (radarProvider === 'rainviewer') {
    try {
      const r = await fetch('api/radar', { cache: 'no-store' });
      const d = r.ok ? await r.json() : null;
      if (reqId !== radarReqId || !radarOn) return;
      if (d && d.ok && d.tile_url) {
        const opts = {
          tileSize: 256, maxNativeZoom: d.max_native_zoom || 7, maxZoom: 14,
          opacity: 0.56, zIndex: 250, className: 'wx-tiles wx-rv',
          attribution: 'Radar: <a href="https://www.rainviewer.com" target="_blank" rel="noopener">RainViewer</a>',
        };
        if (radarLayer && radarLayer._provider === 'rainviewer') {
          radarLayer.setUrl(d.tile_url);
        } else {
          mountRadarLayer(d.tile_url, opts);
          if (radarLayer) radarLayer._provider = 'rainviewer';
        }
        updateRadarLegend('rainviewer', d.time);
        return;
      }
    } catch (_) {}
    if (reqId !== radarReqId || !radarOn) return;
  }
  // Default / US NEXRAD (also used as fallback if RainViewer index is temporarily unreachable)
  const url = nexradUrl();
  if (radarLayer && radarLayer._provider === 'nexrad') {
    radarLayer.setUrl(url);
  } else {
    mountRadarLayer(url, {
      maxZoom: 14, opacity: 0.54, zIndex: 250, className: 'wx-tiles',
      attribution: 'NEXRAD: NWS / IEM',
    });
    if (radarLayer) radarLayer._provider = 'nexrad';
  }
  updateRadarLegend('nexrad', null);
}

function setRadarProvider(p, save) {
  radarProvider = p === 'rainviewer' ? 'rainviewer' : 'nexrad';
  if (save) {
    radarProviderFromUser = true;
    localStorage.setItem('radarProvider', radarProvider);
  }
  $('rx-rv').setAttribute('aria-pressed', String(radarProvider === 'rainviewer'));
  $('rx-nx').setAttribute('aria-pressed', String(radarProvider === 'nexrad'));
  updateRadarLegend(radarProvider, null);
  if (radarOn) refreshRadarLayer();
}

function setRadar(on, save) {
  radarOn = Boolean(on);
  radarReqId++;
  clearInterval(radarRefreshTimer);
  radarRefreshTimer = 0;
  if (radarLayer) { map.removeLayer(radarLayer); radarLayer = null; }
  if (radarOn) {
    refreshRadarLayer();
    radarRefreshTimer = setInterval(refreshRadarLayer, 300000);
  }
  $('toggle-radar').setAttribute('aria-pressed', String(radarOn));
  $('wx-key').hidden = !radarOn || view !== 'map';
  if (save) localStorage.setItem('radarOn', radarOn ? '1' : '0');
}
$('toggle-radar').addEventListener('click', () => setRadar(!radarOn, true));

function render(d) {
  syncHomeTz(d);
  const labelByHex = new Map(d.watched.filter((w) => w.hex).map((w) => [w.hex, w.label || w.query]));
  const seen = new Set();
  const now = performance.now();
  let shown = 0, landing = 0;
  for (const a of d.aircraft) {
    const inRadius = a.d_home <= radiusMi;
    const isSel = Boolean(selectedHex && a.hex === selectedHex);
    const keepAlways = Boolean(a.watched || a.emergency || isSel);
    if (!inRadius && !keepAlways) continue;
    if (a.ground && !a.watched && !isSel) continue;
    if (inRadius) { shown++; if (a.landing_dfw) landing++; }
    if (!keepAlways && !matchesFilter(a)) continue;
    seen.add(a.hex);
    const ll = glide(a, now);
    let m = markers.get(a.hex);
    const key = `${a.track}|${a.alt}|${a.gs}|${a.vrate != null ? Math.sign(Math.abs(a.vrate) >= 250 ? a.vrate : 0) : 0}|${a.landing_dfw}|${a.app_hub || ''}|${a.watched}|${a.emergency}|${a.squawk}|${a.kind}|${a.mil}|${a.biz}|${a.eta_min}|${labelByHex.get(a.hex)}|${routeShort(a.route)}|${ownerShort(a)}|${hintText(a.hint)}|${a.reg}|${a.type}|${units}`;
    const z = a.emergency ? 1500 : isSel ? 1200 : a.watched ? 1000 : a.landing_dfw ? 500 : 0;
    if (!m) {
      m = L.marker(ll, { icon: iconFor(a, labelByHex.get(a.hex)), interactive: true, keyboard: false, zIndexOffset: z }).addTo(map);
      m.on('click', (ev) => { L.DomEvent.stopPropagation(ev); openDetail(m._a || a); });
      m._key = key;
      markers.set(a.hex, m);
    } else {
      m.setLatLng(ll);
      if (m._key !== key) { m.setIcon(iconFor(a, labelByHex.get(a.hex))); m._key = key; }
      m.setZIndexOffset(z);
    }
    // altitude-colored trail (memoized by length + last point + style flags)
    const lastPt = a.trail && a.trail.length ? a.trail[a.trail.length - 1] : null;
    const tSig = `${a.trail ? a.trail.length : 0}|${lastPt ? lastPt.join(',') : ''}|${a.watched}|${a.emergency}|${isSel}`;
    let t = trails.get(a.hex);
    if (!t || t._sig !== tSig) {
      if (t) map.removeLayer(t);
      t = buildAltTrailGroup(a.trail, a, a.watched || a.emergency ? 3 : 2.1, a.watched || a.emergency ? .72 : .64);
      t._sig = tSig;
      if (!isSel) t.addTo(map);
      trails.set(a.hex, t);
    }
    // 60-second predicted forward vector (default view; hidden for selected plane since fullPathLayer draws full path)
    const vPts = isSel ? null : vectorPts(a, now, 60);
    let v = vectors.get(a.hex);
    if (vPts) {
      const vCol = trailColor(a, a.alt);
      const vStyle = { color: vCol, weight: a.watched || a.emergency ? 2 : 1.4, opacity: a.watched || a.emergency ? .75 : a.landing_dfw ? .58 : .38, dashArray: '4 6', interactive: false };
      if (!v) { v = L.polyline(vPts, vStyle).addTo(map); vectors.set(a.hex, v); }
      else { v.setLatLngs(vPts); v.setStyle(vStyle); }
    } else if (v) {
      map.removeLayer(v); vectors.delete(a.hex);
    }
  }
  for (const [hx, m] of markers) {
    if (!seen.has(hx)) {
      map.removeLayer(m); markers.delete(hx);
      if (trails.has(hx)) { map.removeLayer(trails.get(hx)); trails.delete(hx); }
      if (vectors.has(hx)) { map.removeLayer(vectors.get(hx)); vectors.delete(hx); }
    }
  }
  const acByHex = new Map(d.aircraft.map((x) => [x.hex, x]));
  for (const [hx, mk] of markers) mk._a = acByHex.get(hx);
  followWatched(d);
  const hc = hubCode();
  let sdrPill = '';
  if (d.sdr && d.sdr.active) {
    const bits = [];
    if (d.sdr.msg_rate != null) bits.push(`${Math.round(d.sdr.msg_rate)} msg/s`);
    if (d.sdr.max_range_mi != null) bits.push(`max ${SkyMath.fmtDist(d.sdr.max_range_mi, units, { round: true })}`);
    const tipBits = ['Local RTL-SDR receiver'];
    if (d.sdr.peak_range_mi != null) tipBits.push(`session peak ${SkyMath.fmtDist(d.sdr.peak_range_mi, units)}`);
    if (d.sdr.rssi_avg != null) tipBits.push(`avg RSSI ${d.sdr.rssi_avg} dBFS`);
    if (d.sdr.ac_total) tipBits.push(`${d.sdr.ac_total} heard (${d.sdr.ac_pos} with pos)`);
    sdrPill = `<span class="hud-pill sdr" title="${esc(tipBits.join(' · '))}"><b>Local SDR</b>${bits.length ? ` · ${esc(bits.join(' · '))}` : ''}</span>`;
  }
  let wxPill = '';
  if (weatherData && weatherData.weather) {
    const wx = weatherData.weather;
    const sg = weatherData.stargazing;
    const tTxt = fmtWxTemp(wx);
    const cond = wx.condition || '';
    const wxCls = sg ? (sg.rating === 'excellent' || sg.rating === 'good' ? ' wx-good' : sg.rating === 'poor' ? ' wx-poor' : '') : '';
    const tipBits = [cond, wx.cloud_cover_pct != null ? `${wx.cloud_cover_pct}% clouds` : '', sg ? `${sg.label} (${sg.score}/100)` : '', 'Click for weather & stargazing details'].filter(Boolean);
    wxPill = `<button type="button" class="hud-pill wx-pill${wxCls}" data-act="weather" title="${esc(tipBits.join(' · '))}"><b>${esc(tTxt)}</b>${cond ? ` · ${esc(cond)}` : ''}</button>`;
  }
  const hs = hubsList();
  let appPill = '';
  if (landing && hs.length) {
    if (hs.length === 1) {
      appPill = `<span class="hud-pill amber"><b>${landing}</b> ${esc(hs[0].code)} approach</span>`;
    } else {
      const byHub = {};
      for (const a of d.aircraft) {
        if (a.ground || a.d_home > radiusMi || !a.landing_dfw) continue;
        const k = a.app_hub || hs[0].code;
        byHub[k] = (byHub[k] || 0) + 1;
      }
      const tip = hs.filter((h) => byHub[h.code]).map((h) => `${h.code}: ${byHub[h.code]}`).join(' · ');
      appPill = `<span class="hud-pill amber"${tip ? ` title="${esc(tip)}"` : ''}><b>${landing}</b> hub approach</span>`;
    }
  }
  const sumHtml = `<span class="hud-pill"><b>${shown}</b> airborne</span>${appPill}<span class="hud-pill">${SkyMath.fmtDist(radiusMi, units, { round: true })}</span>${wxPill}${sdrPill}`;
  const sumEl = $('summary');
  if (sumEl._html !== sumHtml) { sumEl.innerHTML = sumHtml; sumEl._html = sumHtml; }
  const f = $('feed');
  const srcLbl = d.source === 'adsb.lol' ? 'adsb.lol (ODbL)' : (d.source === 'local-adsb' ? 'Local SDR' : d.source);
  f.textContent = d.feed_ok ? `Live · ${srcLbl}` : `Feed problem, showing last data (${d.feed_error || 'unknown'})`;
  f.classList.toggle('bad', !d.feed_ok);
  feedLink.unreachable = false;
  feedLink.state = d;
  renderFeedHealth();
  renderCards(d.watched, d.drive, acByHex);
  renderFilterBar(d.aircraft);
  renderFpvBar(d.watched);
  renderRecent(d.overhead || [], d.overhead_radius_mi);
  renderDrive(d.drive);
  drawNearby(d);
  drawDfwFlow(d.dfw_flow, d.airports, d.hub, d.hubs, d.hub_flows);
  renderSatellitesOnMap();
  declutterMapLabels();
  Sky.setRadius(radiusMi);
  Fpv.setRadius(radiusMi);
  if (selectedHex) {
    if (now - selectedTrackAt > 6000) fetchSelectedTrack(selectedHex);
    else drawFullPath();
    renderTrackPill();
  }
  if (detailHex && $('detail').open) {
    const live = acByHex.get(detailHex);
    if (live) renderFlightDetail(live);
  }
  if (window.CockpitView && window.CockpitView.isOpen()) {
    window.CockpitView.onState(d);
  }
}

let zoomedOut = false;
function followWatched(d) {
  if (qs.get('follow') === '0' || !home || routeFitted) return;
  const far = d.aircraft.filter((a) => a.watched && a.d_home > radiusMi && a.d_home <= 160 && !a.ground);
  if (far.length) {
    const pts = [[home.lat, home.lon], ...far.map((a) => [a.lat, a.lon])];
    if (d.hub && d.hub.lat != null && d.hub.lon != null) pts.push([d.hub.lat, d.hub.lon]);
    map.fitBounds(L.latLngBounds(pts).pad(0.25), { animate: false, maxZoom: 11 });
    zoomedOut = true;
  } else if (zoomedOut) { zoomedOut = false; fitRadius(); }
}

let aptLayer = null, nearbySig = '';
function drawNearby(d) {
  const sig = JSON.stringify(d.nearby || []);
  if (sig === nearbySig) return;
  nearbySig = sig;
  if (aptLayer) { map.removeLayer(aptLayer); aptLayer = null; }
  aptLayer = L.layerGroup().addTo(map);
  for (const a of (d.nearby || [])) {
    for (const rw of (a.runways || [])) {
      if (rw.le && rw.he) L.polyline([rw.le, rw.he], { color: '#d5deea', weight: 4, opacity: .8, interactive: false }).addTo(aptLayer);
    }
    const wx = a.weather && a.weather.brief ? `<span class="wx">${esc(a.weather.brief)}</span>` : '';
    const html = `<div class="apt-mark"><div class="apt-pin"></div><div class="apt-lbl">${esc(a.code)}<small>${esc(a.city || a.name)}</small>${wx}</div></div>`;
    const m = L.marker([a.lat, a.lon], { icon: L.divIcon({ className: '', html, iconSize: [12, 12], iconAnchor: [6, 6] }), interactive: true, keyboard: false, zIndexOffset: -50 });
    m.on('click', () => openAirport(a));
    m.addTo(aptLayer);
  }
}

function row(dt, dd, cls) {
  if (!dd) return '';
  return `<dt>${esc(dt)}</dt><dd${cls ? ` class="${cls}"` : ''}>${dd}</dd>`;
}

function findWatchedEntry(a) {
  if (!lastState || !a) return null;
  return (lastState.watched || []).find((w) => w.hex && w.hex === a.hex) || null;
}

function relAgo(epoch) {
  if (!epoch) return '';
  const s = Math.max(0, Math.round(Date.now() / 1000 - epoch));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}

function renderRecent(list, radMi) {
  const badge = $('recent-count');
  badge.textContent = String(list.length);
  badge.hidden = list.length === 0;
  if (radMi) $('recent-sub').textContent = `Within ${SkyMath.fmtDist(radMi, units)} · last 30 min`;
  if ($('recent').hidden) return;
  const root = $('recent-list');
  if (!list.length) {
    const empty = `<p class="rec-empty">No aircraft within ${SkyMath.fmtDist(radMi || 3.5, units)} in the last 30 min.</p>`;
    if (root._html !== empty) { root.innerHTML = empty; root._html = empty; }
    return;
  }
  const html = list.map((p, idx) => {
    const cls = ['rec-item', p.emergency ? 'emergency' : '', p.watched ? 'watched' : '', p.landing_dfw ? 'landing' : ''].filter(Boolean).join(' ');
    const call = esc(p.callsign || p.reg || p.hex);
    const desc = AircraftNames.describe(p);
    const meta = [desc.airline || ownerShort(p), routeShort(p.route), desc.model || p.type || (p.ga ? p.reg : '')].filter(Boolean).join(' · ');
    const pill = p.active ? '<span class="rec-pill">Now</span>' : (p.live ? '<span class="rec-pill live">In area</span>' : '');
    const sub = `${SkyMath.fmtDist(p.min_d_mi, units)} · ${esc(p.max_el_deg ?? '—')}° up · ${vArrow(p)}${SkyMath.fmtAlt(p.alt, units)}${p.gs != null ? ` · ${SkyMath.fmtSpeed(p.gs, units)}` : ''}`;
    const age = p.active ? 'now' : relAgo(p.closest_at);
    return `<button type="button" class="${cls}" role="listitem" data-rec-idx="${idx}"><span class="rec-ic" style="transform:rotate(${finiteDeg(p.track)}deg)">${AircraftIcons.svg(p)}</span><span class="rec-main"><span class="rec-top"><span class="rec-call">${call}</span>${pill}${meta ? `<span class="rec-meta">${esc(meta)}</span>` : ''}</span><span class="rec-sub">${sub}</span></span><span class="rec-age">${age}</span></button>`;
  }).join('');
  if (root._html !== html) { root.innerHTML = html; root._html = html; }
}

$('recent-list').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-rec-idx]');
  if (!btn || !lastState) return;
  const p = (lastState.overhead || [])[Number(btn.dataset.recIdx)];
  if (!p) return;
  const live = (lastState.aircraft || []).find((a) => a.hex === p.hex);
  if (live) { openDetail(live); return; }
  // passed out of range: show captured closest-approach snapshot in detail modal
  openDetail({ ...p, _historical: true });
});

function renderRssiSignal(rssi, msgs) {
  if (rssi == null) return '';
  const lvl = rssi >= -6 ? 5 : rssi >= -12 ? 4 : rssi >= -18 ? 3 : rssi >= -25 ? 2 : 1;
  const qual = lvl >= 4 ? 'Strong' : lvl === 3 ? 'Good' : lvl === 2 ? 'Fair' : 'Weak';
  const bars = [1, 2, 3, 4, 5].map((i) => `<i${i <= lvl ? ' class="on"' : ''}></i>`).join('');
  const msgTxt = msgs != null ? ` <span class="rssi-meta">· ${fmt(msgs)} msgs</span>` : '';
  return `<span class="rssi-row"><span class="rssi-bars lvl-${lvl}" aria-hidden="true">${bars}</span><b>${esc(rssi)} dBFS</b> <span class="rssi-qual lvl-${lvl}">${qual}</span>${msgTxt}</span>`;
}

function renderFlightDetail(a) {
  if (!a) return;
  const w = findWatchedEntry(a);
  const title = [w && w.label, a.callsign || a.reg || a.hex].filter(Boolean).join(' · ') || 'Flight';
  $('detail-title').textContent = title;
  const desc = AircraftNames.describe(a);
  const own = a.owner || (selectedTrack && selectedTrack.hex === a.hex ? selectedTrack.owner : null);
  let regModel = '';
  if (!desc.model && own && (own.manufacturer || own.model)) {
    const mfr = own.manufacturer || '', mdl = own.model || '';
    regModel = (mfr && mdl && !mdl.toLowerCase().startsWith(mfr.toLowerCase())) ? `${mfr} ${mdl}` : (mdl || mfr);
  }
  const modelDisplay = desc.model || regModel;
  const ownSub = own ? ((own.name && own.name.length <= 38) ? own.name : (own.short || own.name)) : '';
  const subParts = [desc.airline || ownSub, modelDisplay || AircraftIcons.label(a), a.reg].filter(Boolean);
  if (a._historical && a.closest_at) subParts.push(`Passed ${relAgo(a.closest_at)} · ${a.max_el_deg}° up`);
  const subEl = $('detail-sub');
  subEl.textContent = subParts.join(' · ');
  subEl.hidden = subParts.length === 0;

  const rte = a.route;
  const vr = a.vrate;
  let vrSub = '', vrCls = '';
  if (a.ground) {
    vrSub = 'on ground';
  } else if (vr != null && Math.abs(vr) >= 150) {
    vrSub = SkyMath.fmtVRate(vr, units);
    vrCls = vr > 0 ? 'climb' : 'descend';
  } else if (vr != null) {
    vrSub = 'level';
  }
  const compassOct = (deg) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round((((deg % 360) + 360) % 360) / 45) % 8];

  // Multi-leg / round-trip: the banner shows the active leg (e.g. DFW → BMI while outbound on
  // DFW→BMI→DFW) and keeps the whole route as context underneath.
  const leg = rte && !rte.uncertain ? activeLegFor(a, rte) : null;
  const legFrom = leg && leg.from ? leg.from : null;
  const legTo = leg && leg.to ? leg.to : null;
  const bFrom = legFrom && legFrom.code ? legFrom.code : (rte && rte.from);
  const bTo = legTo && legTo.code ? legTo.code : (rte && rte.to);
  const bFromSub = legFrom ? (legFrom.city || legFrom.name || 'Origin') : (rte && (rte.from_city || rte.from_name || 'Origin'));
  const bToSub = legTo ? (legTo.city || legTo.name || 'Destination') : (rte && (rte.to_city || rte.to_name || 'Destination'));
  const wholeRoute = leg && rte.short ? `<div class="dlg-route-legs">${esc(rte.short)}</div>` : '';
  const routeBanner = (rte && rte.from && rte.to && !rte.uncertain)
    ? `<div class="dlg-route${rte.uncertain ? ' uncertain' : ''}"><div class="dlg-ep"><b>${esc(bFrom)}</b><span>${esc(bFromSub)}</span></div><div class="dlg-mid" aria-hidden="true">✈</div><div class="dlg-ep right"><b>${esc(bTo)}</b><span>${esc(bToSub)}</span></div>${wholeRoute}</div>`
    : '';

  const tiles = `<div class="dlg-tiles">
    <div class="dlg-tile"><span>Altitude</span><b>${a.ground ? 'GND' : SkyMath.fmtAlt(a.alt, units)}</b><small class="${vrCls}">${vrSub || '&nbsp;'}</small></div>
    <div class="dlg-tile"><span>Speed</span><b>${SkyMath.fmtSpeed(a.gs, units)}</b><small>${a.gs != null ? SkyMath.fmtSpeedSecondary(a.gs, units) : '&nbsp;'}</small></div>
    <div class="dlg-tile"><span>Heading</span><b>${a.track != null && Number.isFinite(Number(a.track)) ? `${Math.round(Number(a.track))}°<span class="hdg-arrow" style="transform:rotate(${finiteDeg(a.track)}deg)">▲</span>` : '—'}</b><small>${a.track != null && Number.isFinite(Number(a.track)) ? compassOct(Number(a.track)) : '&nbsp;'}</small></div>
    <div class="dlg-tile"><span>Home</span><b>${SkyMath.fmtDist(a.d_home, units)}</b><small>${a.max_el_deg != null && Number.isFinite(Number(a.max_el_deg)) ? `${Math.round(Number(a.max_el_deg))}° peak` : 'distance'}</small></div>
  </div>`;

  const targetHub = (a.app_hub && hubsList().find((h) => h.code === a.app_hub)) || hubInfo();
  const destRow = destRowInfo(a, rte, targetHub, units);
  const sqVal = a.squawk
    ? `${esc(a.squawk)}${a.emergency ? ` (${esc(a.emergency.toUpperCase())})` : ''}`
    : '';

  const typeCode = a.type || a.ac_type || '';
  const typeBits = [typeCode, a.category ? `cat ${a.category}` : ''].filter(Boolean).join(' · ');
  const aircraftVal = modelDisplay
    ? `${esc(modelDisplay)}${typeBits ? ` <span style="color:var(--dim)">(${esc(typeBits)})</span>` : ''}`
    : esc(typeBits);

  const tags = [a.mil ? 'Military / Govt' : '', a.biz ? 'Private / Business jet' : ''].filter(Boolean).join(' · ');
  let ownerVal = '';
  if (own && own.name) {
    const trust = own.trustee ? ' <span class="trust-badge" title="Registered through an aircraft ownership trust or holding company">Trust</span>' : '';
    const ctry = own.country ? ` <span style="color:var(--dim)">· ${esc(own.country)}</span>` : '';
    ownerVal = `<span class="own-name">${esc(own.name)}</span>${trust}${ctry}`;
  }

  $('detail-body').innerHTML = `${routeBanner}${tiles}<dl>
    ${desc.airline ? row('Airline', esc(desc.airline)) : ''}
    ${ownerVal ? row('Owner', ownerVal) : ''}
    ${tags ? row('Category', esc(tags)) : ''}
    ${rte && rte.uncertain ? row('Route note', esc(ROUTE_UNAVAILABLE_NOTE), 'uncertain') : ''}
    ${destRow ? row(esc(destRow.label), esc(destRow.value)) : ''}
    ${aircraftVal ? row('Aircraft', aircraftVal) : ''}
    ${row('Tail / Hex', esc([a.reg, a.hex].filter(Boolean).join(' · ')))}
    ${a.rssi != null ? row('Signal', renderRssiSignal(a.rssi, a.msgs)) : ''}
    ${sqVal ? row('Squawk', sqVal, a.emergency ? 'alert' : '') : ''}
    ${a.hint && a.hint.hint ? row('Near a field', `${esc(hintText(a.hint))}. ${esc(a.hint.note || '')}`, 'guess') : ''}
  </dl>`;

  const actions = $('detail-actions');
  if (!kiosk) {
    const watchQuery = a.callsign || a.reg || a.hex;
    const watchBtn = w
      ? `<button type="button" class="dlg-btn danger" data-act="unwatch" data-id="${esc(w.id)}">Stop watching</button>`
      : `<button type="button" class="dlg-btn primary" data-act="watch" data-q="${esc(watchQuery)}">Watch flight</button>`;
    const focusBtns = [];
    if (a.hex && knownRoute(rte)) focusBtns.push(`<button type="button" class="dlg-btn" data-act="fullpath" data-hex="${esc(a.hex)}">Full path</button>`);
    if (!a._historical && !a.ground && a.lat != null) {
      if (view !== 'map') focusBtns.push(`<button type="button" class="dlg-btn" data-act="map" data-hex="${esc(a.hex)}">Show on map</button>`);
      else focusBtns.push(`<button type="button" class="dlg-btn" data-act="map" data-hex="${esc(a.hex)}">Center on map</button>`);
      focusBtns.push(`<button type="button" class="dlg-btn" data-act="fpv" data-hex="${esc(a.hex)}">Aim 3D view</button>`);
    }
    if (cockpitEnabled()) {
      focusBtns.push(`<button type="button" class="dlg-btn" data-act="cockpit" data-hex="${esc(a.hex || '')}">Tail View</button>`);
    }
    actions.innerHTML = watchBtn + focusBtns.join('');
    actions.hidden = false;
    // A live refresh re-renders the buttons; keep the Tail View loading state while its scripts load.
    if (tailOpening && tailLoadingHex && String(a.hex || '') === tailLoadingHex) {
      setTailButtonLoading(actions.querySelector('[data-act="cockpit"]'), true);
    }
  } else {
    actions.hidden = true;
  }
}

function getSelectedAircraft() {
  if (!lastState || !selectedHex) return null;
  return (lastState.aircraft || []).find((x) => x.hex === selectedHex)
    || (lastState.overhead || []).find((x) => x.hex === selectedHex)
    || null;
}

function renderTrackPill() {
  const pill = $('track-pill');
  if (!selectedHex || kiosk) { pill.hidden = true; return; }
  const a = getSelectedAircraft();
  const tr = selectedTrack && selectedTrack.hex === selectedHex ? selectedTrack : null;
  const call = (a && (a.callsign || a.reg || a.hex)) || selectedHex;
  const rte = (tr && tr.route) || (a && a.route);
  const sub = rte && rte.short && !rte.uncertain
    ? routeShort(rte)
    : (tr && tr.trail && tr.trail.length > 1 ? `${tr.trail.length} track pts` : (knownRoute(rte) ? 'Full path' : 'Selected flight'));
  $('track-pill-lbl').innerHTML = `${esc(call)}<small>${esc(sub)}</small>`;
  $('track-fit').hidden = view !== 'map';
  pill.hidden = false;
}

function drawFullPath() {
  if (fullPathLayer) { map.removeLayer(fullPathLayer); fullPathLayer = null; }
  if (!selectedHex) return;
  const tr = selectedTrack && selectedTrack.hex === selectedHex ? selectedTrack : null;
  const a = getSelectedAircraft();
  if (!tr && !a) return;
  fullPathLayer = L.layerGroup().addTo(map);

  const isWatched = Boolean(a && a.watched);
  const curPos = a && a.lat != null ? (a._historical ? [a.lat, a.lon] : glide(a, performance.now())) : null;
  const rpts = (tr && tr.route_pts && tr.route_pts.length >= 2) ? tr.route_pts : [];

  // 1. Route path. Multi-leg / round-trip routes follow the active leg (SkyMath.fullPathPlan):
  //    - round trip A→B→A: only the active leg (leg origin → plane solid, plane → leg destination dashed)
  //    - linear multi-leg A→B→C: flown legs solid, active leg split at the plane, later legs dashed
  //    - simple A→B: origin → plane solid, plane → destination dashed (unchanged)
  if (rpts.length >= 2) {
    const flownCol = isWatched ? '#ff4fd8' : '#5ec8ff';
    const remCol = isWatched ? '#ff4fd8' : '#ffb347';
    const simple = rpts.length === 2;
    const state = a ? { lat: a.lat, lon: a.lon, track: a.track, vrate: a.vrate } : null;
    const plan = SkyMath.fullPathPlan(rpts, curPos, state);
    for (const ln of plan.lines) {
      const arc = SkyMath.greatCircle(ln.a[0], ln.a[1], ln.b[0], ln.b[1], 44);
      if (ln.kind === 'flown') {
        L.polyline(arc, { color: flownCol, weight: 2.5, opacity: 0.62, interactive: false }).addTo(fullPathLayer);
      } else if (ln.kind === 'remaining') {
        L.polyline(arc, { color: remCol, weight: 2.4, opacity: 0.82, dashArray: '8 8', interactive: false }).addTo(fullPathLayer);
      } else if (simple) {
        L.polyline(arc, { color: flownCol, weight: 2.4, opacity: 0.72, dashArray: '8 6', interactive: false }).addTo(fullPathLayer);
      } else {
        L.polyline(arc, { color: remCol, weight: 2.4, opacity: 0.72, dashArray: '8 6', interactive: false }).addTo(fullPathLayer);
      }
    }
    const destCode = plan.destCode ? String(plan.destCode).toUpperCase() : null;
    for (const m of plan.markers) {
      const isDest = destCode ? String(m.code || '').toUpperCase() === destCode : Boolean(m.dest);
      L.circleMarker([m.lat, m.lon], {
        radius: 5, color: isWatched ? '#ff4fd8' : (isDest ? '#ffb347' : '#5ec8ff'),
        fillColor: '#04060a', fillOpacity: 1, weight: 2, interactive: false,
      }).addTo(fullPathLayer);
      const cls = ['route-ep', isDest ? 'dest' : '', isWatched ? 'watched' : ''].filter(Boolean).join(' ');
      L.marker([m.lat, m.lon], {
        icon: L.divIcon({ className: '', html: `<div class="${cls}">${esc(m.code)}</div>`, iconAnchor: [-10, 10] }),
        interactive: false, keyboard: false, zIndexOffset: 900,
      }).addTo(fullPathLayer);
    }
  }

  // 2. Full recorded local ADS-B track (up to 360 points, altitude-colored)
  const pts = (tr && tr.trail && tr.trail.length >= 2) ? tr.trail : (a && a.trail ? a.trail : []);
  if (pts.length >= 2) {
    buildAltTrailGroup(pts, a || {}, 3.6, 0.94).addTo(fullPathLayer);
    L.circleMarker([pts[0][0], pts[0][1]], {
      radius: 3.5, color: trailColor(a || {}, pts[0][2]), fillColor: '#04060a', fillOpacity: 1, weight: 2, interactive: false,
    }).addTo(fullPathLayer);
  }

  // 3. Extended 5-min forward vector when selected & no known origin/destination route (e.g. local GA/heli)
  if (rpts.length < 2 && a && !a._historical && !a.ground && a.gs >= 40 && a.track != null) {
    const ext = vectorPts(a, performance.now(), 300);
    if (ext) {
      const col = trailColor(a, a.alt);
      L.polyline(ext, { color: col, weight: 2.2, opacity: 0.82, dashArray: '7 7', interactive: false }).addTo(fullPathLayer);
      L.circleMarker(ext[1], { radius: 3.5, color: col, fillColor: col, fillOpacity: 0.9, weight: 1, interactive: false }).addTo(fullPathLayer);
    }
  }
}

async function fetchSelectedTrack(hex) {
  if (!hex) return;
  selectedTrackAt = performance.now();
  try {
    const r = await fetch(`api/track/${encodeURIComponent(hex)}`, { cache: 'no-store' });
    if (!r.ok) return;
    const tr = await r.json();
    if (selectedHex !== hex) return;
    selectedTrack = tr;
    Sky.setFullTrack(tr);
    Fpv.setFullTrack(tr);
    drawFullPath();
    renderTrackPill();
    if (detailHex === hex && $('detail').open) {
      const a = getSelectedAircraft();
      if (a) renderFlightDetail(a);
    }
  } catch (_) {}
}

function selectFlight(hex) {
  if (!hex) return;
  const changed = selectedHex !== hex;
  selectedHex = hex;
  if (changed) { selectedTrack = null; selectedTrackAt = 0; routeFitted = false; }
  Sky.setSelected(selectedHex);
  Fpv.setSelected(selectedHex);
  renderTrackPill();
  drawFullPath();
  fetchSelectedTrack(selectedHex);
  if (lastState) render(lastState);
}

function clearSelection() {
  const wasFitted = routeFitted;
  selectedHex = null;
  selectedTrack = null;
  selectedTrackAt = 0;
  routeFitted = false;
  Sky.setSelected(null);
  Fpv.setSelected(null);
  if (fullPathLayer) { map.removeLayer(fullPathLayer); fullPathLayer = null; }
  $('track-pill').hidden = true;
  if (wasFitted && view === 'map') fitRadius();
  if (lastState) render(lastState);
}

function fitFullPath() {
  if (!selectedHex) return;
  if (view !== 'map') setView('map', true);
  const pts = [];
  const tr = selectedTrack && selectedTrack.hex === selectedHex ? selectedTrack : null;
  if (tr && tr.route_pts) for (const ep of tr.route_pts) pts.push([ep.lat, ep.lon]);
  if (tr && tr.trail) for (const p of tr.trail) pts.push([p[0], p[1]]);
  const a = getSelectedAircraft();
  if (a && a.lat != null) pts.push([a.lat, a.lon]);
  if (pts.length >= 2) {
    routeFitted = true;
    const cardsEl = $('cards');
    const stackEl = $('console-stack');
    const hasCards = cardsEl && cardsEl.children.length > 0 && innerWidth > 900;
    const padR = hasCards ? Math.min(Math.round(cardsEl.getBoundingClientRect().width) + 40, Math.round(innerWidth * 0.4)) : 60;
    const padL = stackEl && innerWidth > 900 && !document.body.classList.contains('controls-collapsed')
      ? Math.min(Math.round(stackEl.getBoundingClientRect().width * 0.55) + 30, Math.round(innerWidth * 0.3))
      : 60;
    const padB = stackEl ? Math.min(Math.round(stackEl.getBoundingClientRect().height) + 48, Math.round(innerHeight * 0.38)) : 80;
    map.fitBounds(L.latLngBounds(pts), {
      animate: !reduced, maxZoom: 12,
      paddingTopLeft: [padL, 90],
      paddingBottomRight: [padR, padB],
    });
  } else if (pts.length === 1) {
    map.setView(pts[0], Math.max(map.getZoom(), 10.5), { animate: !reduced });
  }
}

$('track-fit').addEventListener('click', fitFullPath);
$('track-details').addEventListener('click', () => {
  const a = getSelectedAircraft();
  if (a) openDetail(a);
});
$('track-clear').addEventListener('click', clearSelection);
map.on('click', () => { if (selectedHex && !$('detail').open) clearSelection(); });

function openDetail(a) {
  if (!a) return;
  detailHex = a._historical ? null : (a.hex || null);
  detailAirport = null;
  detailMode = null;
  if (a.hex) selectFlight(a.hex);
  renderFlightDetail(a);
  if (!$('detail').open) $('detail').showModal();
}

function safeHttpsUrl(u) {
  return typeof u === 'string' && /^https:\/\//i.test(u) ? u : '';
}

function fmtWxTemp(wx, fieldF, fieldC) {
  if (!wx) return '';
  const f = wx[fieldF || 'temp_f'], c = wx[fieldC || 'temp_c'];
  if (units === 'metric') return c != null ? `${Math.round(c)}°C` : '';
  return f != null ? `${Math.round(f)}°F` : '';
}

function fmtWxWind(wx) {
  if (!wx || wx.wind_mph == null) return '';
  if (units === 'metric') {
    const g = wx.gusts_kmh != null && wx.gusts_kmh >= (wx.wind_kmh || 0) + 6 ? ` (gusts ${Math.round(wx.gusts_kmh)} km/h)` : '';
    return `${Math.round(wx.wind_kmh)} km/h${g}`;
  }
  const g = wx.gusts_mph != null && wx.gusts_mph >= (wx.wind_mph || 0) + 4 ? ` (gusts ${Math.round(wx.gusts_mph)} mph)` : '';
  return `${Math.round(wx.wind_mph)} mph${g}`;
}

function fmtWxVis(wx) {
  if (!wx) return '';
  if (units === 'metric') return wx.visibility_km != null ? `${wx.visibility_km} km` : '';
  return wx.visibility_mi != null ? `${wx.visibility_mi} mi` : '';
}

function renderAlertsHtml(alerts) {
  if (!alerts || !alerts.length) return '';
  return alerts.map((a) => {
    const sev = String(a.severity || 'Moderate');
    const sevCls = `sev-${sev.toLowerCase()}`;
    const src = a.source === 'faa' ? 'FAA NAS' : 'NOAA/NWS';
    const metaBits = [src, a.area, a.expires ? `Expires ${a.expires.replace('T', ' ').slice(0, 16)}` : (a.end_time ? `Until ${a.end_time}` : '')].filter(Boolean);
    const link = safeHttpsUrl(a.url);
    return `<article class="alert-card ${esc(sevCls)}">
      <h3><span class="alert-sev">${esc(sev)}</span><span>${esc(a.event || a.headline || 'Alert')}</span></h3>
      ${a.headline && a.headline !== a.event ? `<p><b>${esc(a.headline)}</b></p>` : ''}
      ${metaBits.length ? `<p class="alert-meta">${esc(metaBits.join(' · '))}</p>` : ''}
      ${a.description ? `<p>${esc(a.description)}</p>` : ''}
      ${a.instruction ? `<p><em>${esc(a.instruction)}</em></p>` : ''}
      ${link ? `<p class="alert-meta"><a href="${esc(link)}" target="_blank" rel="noopener noreferrer" style="color:var(--cyan)">Official details ↗</a></p>` : ''}
    </article>`;
  }).join('');
}

function renderSecurityWaitSection(waitData) {
  if (!waitData) return '';
  const faa = waitData.faa_alerts || [];
  const offUrl = safeHttpsUrl(waitData.official_url);
  let html = '';
  if (faa.length) {
    html += `<div class="tsa-section"><h3><span>FAA Airport Status (${esc(waitData.airport)})</span></h3>${renderAlertsHtml(faa)}</div>`;
  }
  if (!waitData.supported && !offUrl) return html;
  const linkHtml = offUrl ? `<a href="${esc(offUrl)}" target="_blank" rel="noopener noreferrer">Official security page ↗</a>` : '';
  if (!waitData.supported) {
    return `${html}<div class="tsa-section"><h3><span>Security Wait Times</span>${linkHtml}</h3><p class="wx-sg-sum">Live checkpoint wait times aren’t published via an open feed for ${esc(waitData.airport)}. Use the official page above before drop-off.</p></div>`;
  }
  if (!waitData.ok || !waitData.terminals || !waitData.terminals.length) {
    return `${html}<div class="tsa-section"><h3><span>Security Wait Times (${esc(waitData.airport)})</span>${linkHtml}</h3><p class="wx-sg-sum">Live security wait times are temporarily unavailable.</p></div>`;
  }
  const sumTxt = waitData.summary && waitData.summary.display ? `<p class="wx-sg-sum"><b>${esc(waitData.summary.display)}</b> · ${waitData.summary.open_checkpoints}/${waitData.summary.total_checkpoints} checkpoints open (${esc(waitData.source || 'Live')})</p>` : '';
  const termsHtml = waitData.terminals.map((t) => {
    const bits = [];
    if (t.general_min != null) bits.push(t.general_min === t.general_max ? `${t.general_min}m gen` : `${t.general_min}–${t.general_max}m gen`);
    if (t.precheck_min != null) bits.push(t.precheck_min === t.precheck_max ? `${t.precheck_min}m Pre` : `${t.precheck_min}–${t.precheck_max}m Pre`);
    const cpsHtml = (t.checkpoints || []).map((c) => {
      const cls = ['tsa-cp', c.lane_kind === 'precheck' ? 'pre' : '', !c.open ? 'closed' : (c.wait_min >= 30 ? 'very-busy' : c.wait_min >= 15 ? 'busy' : '')].filter(Boolean).join(' ');
      const laneTag = c.lane_kind === 'precheck' ? ' Pre' : (c.lane_kind === 'priority' ? ' Pri' : '');
      const titleAttr = c.hours ? ` title="Hours: ${esc(c.hours)}"` : '';
      return `<span class="${cls}"${titleAttr}>${esc(c.name)}${laneTag}: <b>${esc(c.status)}</b></span>`;
    }).join('');
    return `<div class="tsa-term"><div class="tsa-term-head"><b>${esc(t.terminal)}</b><span>${esc(bits.join(' · ') || `${t.open_count} open`)}</span></div><div class="tsa-cps">${cpsHtml}</div></div>`;
  }).join('');
  return `${html}<div class="tsa-section"><h3><span>Security Wait Times (${esc(waitData.airport)})</span>${linkHtml}</h3>${sumTxt}${termsHtml}</div>`;
}

function openWeatherDetail() {
  if (!weatherData || !weatherData.weather) return;
  detailHex = null;
  detailAirport = null;
  detailMode = 'weather';
  const wx = weatherData.weather;
  const sg = weatherData.stargazing;
  $('detail-title').textContent = `${fmtWxTemp(wx)} · ${wx.condition || 'Local Weather'}`;
  const subEl = $('detail-sub');
  const subParts = ['Hyperlocal Open-Meteo'];
  if (sg) subParts.push(`${sg.label} (${sg.score}/100)`);
  if (weatherData.weather_stale) subParts.push('Cached');
  subEl.textContent = subParts.join(' · ');
  subEl.hidden = false;

  const tiles = `<div class="dlg-tiles">
    <div class="dlg-tile"><span class="t-k">Feels Like</span><span class="t-v">${esc(fmtWxTemp(wx, 'feels_like_f', 'feels_like_c') || '—')}</span><span class="t-s">Humidity ${wx.humidity_pct != null ? `${wx.humidity_pct}%` : '—'}</span></div>
    <div class="dlg-tile"><span class="t-k">Cloud Cover</span><span class="t-v">${wx.cloud_cover_pct != null ? `${wx.cloud_cover_pct}%` : '—'}</span><span class="t-s">${wx.cloud_low_pct != null ? `L ${wx.cloud_low_pct}% · M ${wx.cloud_mid_pct}% · H ${wx.cloud_high_pct}%` : ''}</span></div>
    <div class="dlg-tile"><span class="t-k">Dew Point</span><span class="t-v">${esc(fmtWxTemp(wx, 'dew_point_f', 'dew_point_c') || '—')}</span><span class="t-s">${sg && sg.dew_risk ? 'Dew risk on optics' : 'Dry enough for optics'}</span></div>
    <div class="dlg-tile"><span class="t-k">Wind &amp; Vis</span><span class="t-v">${esc(fmtWxWind(wx) || '—')}</span><span class="t-s">Vis ${esc(fmtWxVis(wx) || '—')}</span></div>
  </div>`;

  let sgHtml = '';
  if (sg) {
    const gearLi = (sg.gear || []).map((g) => `<li>${esc(g)}</li>`).join('');
    sgHtml = `<div class="wx-stargaze-box rating-${esc(sg.rating)}">
      <div class="wx-sg-head"><span class="wx-sg-lbl">${esc(sg.label)}</span><span class="wx-sg-score">${sg.score}/100</span></div>
      ${sg.summary ? `<p class="wx-sg-sum">${esc(sg.summary)}</p>` : ''}
      ${gearLi ? `<ul class="wx-gear">${gearLi}</ul>` : ''}
    </div>`;
  }

  let hrHtml = '';
  if (Array.isArray(wx.hourly) && wx.hourly.length) {
    const cells = wx.hourly.slice(0, 6).map((h) => {
      const hrLbl = h.hours_ahead === 0 ? 'Now' : `+${h.hours_ahead}h`;
      const t = units === 'metric' ? (h.temp_c != null ? `${Math.round(h.temp_c)}°C` : '—') : (h.temp_f != null ? `${Math.round(h.temp_f)}°F` : '—');
      const cld = h.cloud_cover_pct != null ? `${h.cloud_cover_pct}% cld` : '';
      const pp = h.precip_prob_pct ? ` · ${h.precip_prob_pct}%` : '';
      return `<div class="wx-hr"><span>${esc(hrLbl)}</span><b>${esc(t)}</b><span>${esc(cld + pp)}</span></div>`;
    }).join('');
    hrHtml = `<div class="wx-hourly" aria-label="Next 6 hours forecast">${cells}</div>`;
  }

  const alertsHtml = (weatherData.alerts && weatherData.alerts.length)
    ? `<div class="tsa-section"><h3><span>Active Alerts (${weatherData.alerts.length})</span></h3>${renderAlertsHtml(weatherData.alerts)}</div>`
    : '';

  $('detail-body').innerHTML = `${tiles}${sgHtml}${hrHtml}${alertsHtml}`;
  $('detail-actions').hidden = true;
  if (!$('detail').open) $('detail').showModal();
}

function openAlertsDetail() {
  const alerts = (weatherData && weatherData.alerts) || [];
  if (!alerts.length) return;
  detailHex = null;
  detailAirport = null;
  detailMode = 'alerts';
  $('detail-title').textContent = `Active Alerts (${alerts.length})`;
  const subEl = $('detail-sub');
  subEl.textContent = 'Live NOAA/NWS weather & FAA airport advisories';
  subEl.hidden = false;
  $('detail-body').innerHTML = renderAlertsHtml(alerts);
  $('detail-actions').hidden = true;
  if (!$('detail').open) $('detail').showModal();
}

let activeWaitAirport = '';

function airportWaitEntries() {
  if (!airportWaitData) return [];
  if (Array.isArray(airportWaitData.airports) && airportWaitData.airports.length) return airportWaitData.airports;
  return airportWaitData.airport ? [airportWaitData] : [];
}

function openAirportWaitDetail(code) {
  const entries = airportWaitEntries();
  if (!entries.length) return;
  const want = String(code || activeWaitAirport || '').toUpperCase();
  const cur = entries.find((e) => e.airport === want) || entries[0];
  activeWaitAirport = cur.airport;
  detailHex = null;
  detailAirport = null;
  detailMode = 'wait';
  const hMatch = hubsList().find((h) => h.code === cur.airport);
  $('detail-title').textContent = `${cur.airport} · Security & Status`;
  const subEl = $('detail-sub');
  subEl.textContent = (hMatch && hMatch.name) ? hMatch.name : 'Live TSA checkpoints & FAA status';
  subEl.hidden = false;
  let tabsHtml = '';
  if (entries.length > 1) {
    tabsHtml = `<div class="tsa-tabs" role="tablist" aria-label="Home airports">${entries.map((e) => {
      const hasAlert = (e.faa_alerts || []).some((a) => !a.ga_ppr_only);
      return `<button type="button" class="tsa-tab" role="tab" data-wait-tab="${esc(e.airport)}" aria-selected="${e.airport === cur.airport}">${esc(e.airport)}${hasAlert ? ' ⚠' : ''}</button>`;
    }).join('')}</div>`;
  }
  $('detail-body').innerHTML = `${tabsHtml}${renderSecurityWaitSection(cur)}`;
  $('detail-actions').hidden = true;
  if (!$('detail').open) $('detail').showModal();
}

function openAirport(a) {
  detailHex = null;
  detailAirport = a;
  detailMode = null;
  $('detail-title').textContent = `${a.code} · ${a.name}`;
  const subEl = $('detail-sub');
  subEl.textContent = a.city || '';
  subEl.hidden = !a.city;
  const w = a.weather || {};
  const apCodeU = String(a.code || '').toUpperCase();
  const matchedWait = airportWaitEntries().find((e) => e.airport === apCodeU);
  const waitHtml = matchedWait ? renderSecurityWaitSection(matchedWait) : '';
  $('detail-body').innerHTML = `<dl>
    ${row('Location', esc([a.city, a.d_home != null ? `${SkyMath.fmtDist(a.d_home, units)} from home` : ''].filter(Boolean).join(' · ')))}
    ${row('Elevation', a.elev_ft != null ? SkyMath.fmtAlt(a.elev_ft, units) : '')}
    ${row('Weather', esc(w.brief || w.note || 'No live report'))}
    ${row('Wind', w.wind ? esc(w.wind) : '')}
    ${row('Visibility', w.vis ? esc(w.vis) : '')}
    ${row('Temperature', w.temp_f != null ? SkyMath.fmtTemp(w.temp_f, units) : '')}
    ${w.raw ? row('METAR', esc(w.raw)) : ''}
    ${w.note ? row('Note', esc(w.note)) : ''}
  </dl>${waitHtml}`;
  $('detail-actions').hidden = true;
  if (!$('detail').open) $('detail').showModal();
}

function closeDetail() {
  detailHex = null;
  detailAirport = null;
  detailMode = null;
  if ($('detail').open) $('detail').close();
}
$('detail-close').addEventListener('click', closeDetail);
$('detail').addEventListener('click', (e) => { if (e.target === $('detail')) closeDetail(); });
$('detail').addEventListener('close', () => { detailHex = null; });
window.openFlightDetail = openDetail;

function focusAircraftByHex(hex, targetView) {
  if (!lastState || !hex) return;
  const a = lastState.aircraft.find((x) => x.hex === hex);
  if (!a) return;
  selectFlight(hex);
  const v = targetView || view;
  if (v !== view) setView(v, true);
  if (v === 'fpv') {
    Fpv.aimAtAircraft(a);
  } else if (v === 'map' && a.lat != null && a.lon != null) {
    map.setView([a.lat, a.lon], Math.max(map.getZoom(), 10.5), { animate: !reduced });
  } else if (v === 'sky') {
    openDetail(a);
  }
}

$('detail-actions').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const act = btn.dataset.act;
  if (act === 'watch' && btn.dataset.q) {
    btn.disabled = true;
    try {
      await api('POST', 'api/watch', { query: btn.dataset.q, label: '' });
      const d = await (await fetch('api/state', { cache: 'no-store' })).json();
      recvAt = performance.now(); lastState = d;
      render(d); Sky.update(d, recvAt); Fpv.update(d, recvAt);
    } catch (_) { btn.disabled = false; }
  } else if (act === 'unwatch' && btn.dataset.id) {
    btn.disabled = true;
    try {
      await api('DELETE', `api/watch/${btn.dataset.id}`);
      const d = await (await fetch('api/state', { cache: 'no-store' })).json();
      recvAt = performance.now(); lastState = d;
      render(d); Sky.update(d, recvAt); Fpv.update(d, recvAt);
    } catch (_) { btn.disabled = false; }
  } else if (act === 'fullpath') {
    closeDetail();
    if (btn.dataset.hex) selectFlight(btn.dataset.hex);
    if (view === 'map') fitFullPath();
  } else if (act === 'map') {
    closeDetail();
    focusAircraftByHex(btn.dataset.hex, 'map');
  } else if (act === 'fpv') {
    closeDetail();
    focusAircraftByHex(btn.dataset.hex, 'fpv');
  } else if (act === 'cockpit') {
    const hex = btn.dataset.hex;
    const ac = (lastState && lastState.aircraft && lastState.aircraft.find((x) => x.hex === hex))
      || (lastState && lastState.overhead && lastState.overhead.find((x) => x.hex === hex))
      || null;
    openCockpitForAircraft(ac, btn);
  }
});

function renderAlertsBar() {
  const bar = $('alerts-bar');
  if (!bar) return;
  const alerts = (weatherData && Array.isArray(weatherData.alerts)) ? weatherData.alerts : [];
  if (!alerts.length) {
    bar.hidden = true;
    if (bar._html !== '') { bar.innerHTML = ''; bar._html = ''; }
    return;
  }
  bar.hidden = false;
  const shown = alerts.slice(0, 2);
  const extra = alerts.length > 2 ? `<button type="button" class="alert-chip sev-moderate" data-act="alerts"><span class="alert-chip-txt">+${alerts.length - 2} more</span></button>` : '';
  const html = shown.map((a) => {
    const sevCls = `sev-${String(a.severity || 'moderate').toLowerCase()}`;
    const lbl = a.source === 'faa' ? (a.headline || a.event) : (a.event || a.headline);
    return `<button type="button" class="alert-chip ${esc(sevCls)}" data-act="alerts" title="${esc(a.headline || lbl)}"><span class="alert-chip-txt">${esc(lbl)}</span></button>`;
  }).join('') + extra;
  if (bar._html !== html) { bar.innerHTML = html; bar._html = html; }
}

function renderDrive(dr) {
  const el = $('drive');
  const hc = hubCode();
  const pieces = [];
  if (dr && dr.use_min != null) {
    const prefix = hc ? `${esc(hc)} drive` : 'Airport drive';
    const b = (n) => `<b>${n} min</b>`;
    const otherTips = (dr.by_hub && typeof dr.by_hub === 'object')
      ? Object.entries(dr.by_hub).filter(([c, v]) => c !== hc && v && v.use_min != null).map(([c, v]) => `${c}: ~${v.use_min} min`)
      : [];
    const tipAttr = otherTips.length ? ` title="${esc(`Other home airports: ${otherTips.join(' · ')}`)}"` : '';
    if (dr.traffic) {
      const parts = [];
      if (dr.tolls_min != null) parts.push(`${b(dr.tolls_min)} tolls`);
      if (dr.no_tolls_min != null) parts.push(`${b(dr.no_tolls_min)} free`);
      pieces.push(`<span${tipAttr}>${prefix}: ${parts.join(' · ')}<span class="drv-tag">Live</span></span>`);
    } else {
      pieces.push(`<span${tipAttr}>${prefix}: ~${b(dr.plain_min ?? dr.use_min)} (no traffic data)</span>`);
    }
    $('t-tolls').setAttribute('aria-pressed', String(dr.pref === 'tolls'));
    $('t-no').setAttribute('aria-pressed', String(dr.pref === 'no_tolls'));
  }
  const waitEntries = airportWaitEntries();
  const liveWaits = waitEntries.filter((w) => w.airport && w.supported && w.ok && w.summary);
  if (liveWaits.length > 3) {
    const anyFaa = waitEntries.some((w) => (w.faa_alerts || []).some((a) => !a.ga_ppr_only));
    const worstLvl = liveWaits.some((w) => w.summary.level === 'high') ? 'high' : (liveWaits.some((w) => w.summary.level === 'moderate') ? 'moderate' : 'low');
    const tip = liveWaits.map((w) => `${w.airport}: ${w.summary.display || 'Live'}`).join(' · ');
    pieces.push(`<button type="button" class="tsa-chip level-${esc(worstLvl)}" data-act="wait" title="${esc(tip)}">TSA · <b>${liveWaits.length} airports</b>${anyFaa ? ' · FAA Alert' : ''}</button>`);
  } else {
    for (const w of liveWaits) {
      const sm = w.summary;
      const rangeTxt = sm.general_min != null
        ? (sm.general_min === sm.general_max ? `${sm.general_min}m` : `${sm.general_min}–${sm.general_max}m`)
        : (sm.precheck_min != null ? `${sm.precheck_min}m Pre` : 'Live');
      const faaFlag = (w.faa_alerts || []).some((a) => !a.ga_ppr_only) ? ' · FAA Alert' : '';
      pieces.push(`<button type="button" class="tsa-chip level-${esc(sm.level || 'unknown')}" data-act="wait" data-ap="${esc(w.airport)}" title="${esc(`${w.airport} security wait times: ${sm.display || ''}`)}">${esc(w.airport)} TSA · <b>${esc(rangeTxt)}</b>${esc(faaFlag)}</button>`);
    }
  }
  const html = pieces.join('');
  if (el._html !== html) { el.innerHTML = html; el._html = html; }
}

const clock = (epoch) => SkyMath.formatClockTime(epoch * 1000, homeTz, { hour: 'numeric', minute: '2-digit' });
function leaveLine(w, dr) {
  if (w.leave_by == null) {
    return w.drive_note ? `<p class="card-meta">${esc(w.drive_note)}</p>` : '';
  }
  const who = esc(w.label || w.query);
  const apPrefix = (hubsList().length > 1 && w.airport) ? `${esc(w.airport)} ` : '';
  const where = w.terminal ? `${apPrefix}Terminal ${esc(w.terminal)} arrivals` : `${apPrefix}arrivals`;
  const urgent = w.leave_in_min <= 0;
  const head = urgent ? `Leave now for ${who} · ${where}` : `Leave by ${clock(w.leave_by)} · ${where}`;
  const hubDr = (dr && dr.by_hub && w.airport && dr.by_hub[w.airport]) || dr;
  const route = hubDr && hubDr.traffic ? (hubDr.pref === 'tolls' ? 'tolls' : 'no tolls') : 'no traffic';
  return `<p class="leave${urgent ? ' urgent' : ''}">${head}<small>~${w.drive_min}m drive (${route}) + ${w.buffer_min}m ${w.intl ? 'customs & bags' : 'deplane & bags'}</small></p>`;
}

function renderCards(list, dr, acByHex) {
  const root = $('cards');
  const mapByHex = acByHex || (lastState ? new Map((lastState.aircraft || []).map((x) => [x.hex, x])) : new Map());
  const html = list.map((w) => {
    const trackable = Boolean(w.hex && w.status !== 'not_found');
    const live = w.hex ? mapByHex.get(w.hex) : null;
    const airborne = trackable && w.status !== 'ground';
    const desc = AircraftNames.describe(w);
    const ownFallback = !desc.airline && w.owner && (w.owner.short || w.owner.name) ? (w.owner.short || w.owner.name) : '';
    const metaText = desc.line
      ? `${desc.line}${w.ga && w.reg ? ` · ${w.reg}` : ''}`
      : [ownFallback, w.ga ? w.reg : '', w.ac_type].filter(Boolean).join(' · ');
    const metaLine = metaText ? `<p class="card-meta">${esc(metaText)}</p>` : '';
    const hc = w.airport || (live && live.app_hub) || hubCode();
    const etaBox = (w.status === 'landing' || w.status === 'inbound') && w.eta_min != null
      ? `<div class="eta-box"><div class="eta">~${w.eta_min}m</div><span class="eta-unit">${hc ? `to ${esc(hc)}` : 'ETA'}</span></div>`
      : '';
    const rteStrip = (w.route && w.route.from && w.route.to && !w.route.uncertain)
      ? `<div class="card-rte-strip${w.route.uncertain ? ' uncertain' : ''}"><span class="rte-code">${esc(w.route.from)}</span><span class="rte-arrow" aria-hidden="true">✈</span><span class="rte-code">${esc(w.route.to)}</span></div>`
      : '';
    const hero = (etaBox || rteStrip) ? `<div class="card-hero">${etaBox}${rteStrip}</div>` : '';
    const cities = (w.route && !w.route.uncertain && (w.route.from_city || w.route.to_city))
      ? `<p class="rte-cities">${esc([w.route.from_city || w.route.from_name, w.route.to_city || w.route.to_name].filter(Boolean).join(' → '))}</p>`
      : '';
    let telemetry = '';
    let prog = '';
    if (airborne) {
      const vr = w.vrate;
      const altCls = vr != null && vr >= 200 ? 'climb' : vr != null && vr <= -200 ? 'descend' : '';
      const altTxt = w.alt != null ? `${vArrow(w)}${SkyMath.fmtAlt(w.alt, units)}` : '—';
      const spdTxt = SkyMath.fmtSpeed(w.gs, units);
      const distTxt = SkyMath.fmtDist(w.d_home, units);
      const fourthK = hc && (w.status === 'landing' || w.status === 'inbound') && live && live.d_dfw != null ? hc : 'HDG';
      const fourthV = fourthK === hc && hc ? SkyMath.fmtDist(live.d_dfw, units) : (live && live.track != null ? `${live.track}°` : '—');
      telemetry = `<div class="card-grid"><div class="cg-cell"><span class="cg-k">Alt</span><span class="cg-v ${altCls}">${altTxt}</span></div><div class="cg-cell"><span class="cg-k">Speed</span><span class="cg-v">${spdTxt}</span></div><div class="cg-cell"><span class="cg-k">Home</span><span class="cg-v">${distTxt}</span></div><div class="cg-cell"><span class="cg-k">${esc(fourthK)}</span><span class="cg-v">${esc(fourthV)}</span></div></div>`;
      if ((w.status === 'landing' || w.status === 'inbound') && live && live.d_dfw != null) {
        const pct = Math.max(8, Math.min(98, Math.round((1 - Math.min(live.d_dfw, 60) / 60) * 100)));
        prog = `<div class="card-prog" aria-hidden="true"><span style="width:${pct}%"></span></div>`;
      }
    }
    const hint = w.hint && w.hint.hint ? `<p class="ga-hint">${esc(hintText(w.hint))}</p>` : '';
    const msgLine = airborne ? '' : `<p class="card-msg">${esc(w.message)}</p>`;
    const phaseBadge = airborne && w.dfw_phase && w.dfw_phase !== 'inbound' ? `<span class="card-badge phase">${esc(w.dfw_phase)}</span>` : '';
    const landedBadge = w.landed_min != null ? `<span class="card-badge landed">Landed${w.landed_min > 0 ? ` ${w.landed_min}m ago` : ''}</span>` : '';
    const locateBtn = trackable ? `<button type="button" class="btn-locate" data-locate="${esc(w.hex)}" aria-label="Locate ${esc(w.label || w.query)}">${view === 'fpv' ? 'Aim' : 'Locate'}</button>` : '';
    const rmCls = (w.landed_min != null || w.stale) ? ' class="btn-dismiss"' : '';
    const rmTxt = (w.landed_min != null || w.stale) ? 'Dismiss' : 'Remove';
    const titleTag = w.label ? `<span class="card-tag">${esc(w.query)}</span>` : '';
    return `<article class="card ${esc(w.status)}${trackable ? ' trackable' : ''}"${trackable ? ` data-hex="${esc(w.hex)}"` : ''}><h2><span class="card-title-wrap"><span>${esc(w.label || w.query)}</span>${titleTag}${phaseBadge}${landedBadge}</span><span class="card-btns">${locateBtn}<button type="button"${rmCls} data-id="${esc(w.id)}" aria-label="Stop watching ${esc(w.label || w.query)}">${rmTxt}</button></span></h2>${metaLine}${hero}${cities}${telemetry}${prog}${hint}${msgLine}${leaveLine(w, dr)}</article>`;
  }).join('');
  if (root._html !== html) { root.innerHTML = html; root._html = html; }
}

let compassNote = '', compassNoteTimer = 0;
function renderFpvBar(watched) {
  const bar = $('fpv-bar');
  const hc = hubCode();
  const chips = [
    ...(hc ? [`<button type="button" class="aim-chip dfw" data-aim="dfw">${esc(hc)}</button>`] : []),
    '<button type="button" class="aim-chip" data-aim="zenith">Zenith</button>',
  ];
  if (Fpv.canCompass()) {
    const on = Fpv.isCompassOn();
    const lbl = compassNote || (on ? 'Compass ON' : 'Compass');
    chips.push(`<button type="button" class="aim-chip compass${on ? ' on' : ''}${compassNote ? ' warn' : ''}" data-aim="compass" aria-pressed="${on}">${esc(lbl)}</button>`);
  }
  for (const w of watched) {
    if (w.hex && w.status !== 'not_found' && w.status !== 'ground') {
      chips.push(`<button type="button" class="aim-chip watched" data-aim-hex="${esc(w.hex)}">${esc(w.label || w.query)}</button>`);
    }
  }
  const html = chips.join('');
  if (bar._html !== html) { bar.innerHTML = html; bar._html = html; }
  bar.hidden = view !== 'fpv' || kiosk;
}

// <= 720px 3D Yard: publish the HUD's bottom edge so #fpv-bar can sit below it (style.css).
(function syncFpvHudBottom() {
  const hud = $('hud');
  if (!hud) return;
  const set = () => document.documentElement.style.setProperty('--fpv-hud-bottom', hud.getBoundingClientRect().bottom.toFixed(1) + 'px');
  set();
  if (window.ResizeObserver) new ResizeObserver(set).observe(hud);
  addEventListener('resize', set);
  addEventListener('orientationchange', set);
})();

Fpv.setOnCompassChange((on, note) => {
  clearTimeout(compassNoteTimer);
  compassNote = note || '';
  if (compassNote) {
    compassNoteTimer = setTimeout(() => { compassNote = ''; if (lastState) renderFpvBar(lastState.watched); }, 3200);
  }
  if (lastState) renderFpvBar(lastState.watched);
});

$('fpv-bar').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.aim === 'dfw') Fpv.aimAtDFW();
  else if (b.dataset.aim === 'zenith') Fpv.aimAtZenith();
  else if (b.dataset.aim === 'compass') Fpv.toggleCompass();
  else if (b.dataset.aimHex) focusAircraftByHex(b.dataset.aimHex, 'fpv');
});

function glide(a, now) {
  const sec = Math.min(25, (a.seen_pos || 0) + ((lastState && lastState.age_s) || 0) + (now - recvAt) / 1000);
  const e = SkyMath.extrapolate(a, sec);
  return [e.lat, e.lon];
}

function applyRot() {
  const r = rotOverride != null ? rotOverride : rotServer;
  Sky.setRot(r);
  $('rot').value = String(Math.round(r / 5) * 5 % 360);
  $('rot-out').textContent = `${Math.round(r)}°`;
}

function setView(v, push) {
  view = v;
  document.body.classList.toggle('view-sky', v === 'sky');
  document.body.classList.toggle('view-fpv', v === 'fpv');
  $('v-sky').setAttribute('aria-pressed', String(v === 'sky'));
  $('v-map').setAttribute('aria-pressed', String(v === 'map'));
  $('v-fpv').setAttribute('aria-pressed', String(v === 'fpv'));
  $('compass').toggleAttribute('hidden', v !== 'map');
  $('fpv-bar').hidden = v !== 'fpv' || kiosk;
  $('wx-key').hidden = !radarOn || v !== 'map';
  if (window.AirspaceLayer) window.AirspaceLayer.setView(v);
  syncSkyGuide();
  syncDemoBadgeVisibility();
  Sky.setActive(v === 'sky');
  Fpv.setActive(v === 'fpv');
  if (v === 'map') { map.invalidateSize(); if (!zoomedOut && !routeFitted) fitRadius(); }
  if (lastState) renderCards(lastState.watched, lastState.drive);
  if (selectedHex) renderTrackPill();
  if (push) {
    const u = new URL(location.href);
    u.searchParams.set('view', v);
    history.replaceState(null, '', u);
    updateKioskLink();
  }
}

function updateKioskLink() {
  const p = new URLSearchParams({ kiosk: '1', view });
  if (flip) p.set('flip', flip);
  if (rotOverride != null) p.set('rot', rotOverride);
  if (units === 'metric') p.set('units', 'metric');
  p.set('r', radiusMi);
  $('kiosk-link').href = '?' + p;
}

function setUnits(u, save) {
  units = SkyMath.normUnits(u);
  if (save) {
    unitsFromUser = true;
    localStorage.setItem('units', units);
  }
  const metric = units === 'metric';
  $('u-imp').setAttribute('aria-pressed', String(!metric));
  $('u-met').setAttribute('aria-pressed', String(metric));
  $('radius-unit').textContent = metric ? 'km' : 'mi';
  for (const opt of $('radius').options) {
    const mi = Number(opt.value);
    opt.textContent = metric ? String(Math.round(mi * SkyMath.MI_TO_KM)) : String(mi);
  }
  $('alt-key-max').textContent = metric ? '12 km' : '40k ft';
  $('alt-key').title = metric ? 'Trail altitude scale: surface to 12,000 m' : 'Trail altitude scale: surface to 40,000 ft';
  Sky.setUnits(units);
  Fpv.setUnits(units);
  if (window.CockpitView && window.CockpitView.setUnits) window.CockpitView.setUnits(units);
  drawRangeRings();
  updateKioskLink();
  if (lastState) {
    render(lastState);
    if (skyGuideOpen && !kiosk && (view === 'sky' || view === 'fpv')) renderSkyGuide(true);
    if (detailAirport && $('detail').open) openAirport(detailAirport);
    else if (detailMode === 'weather' && $('detail').open) openWeatherDetail();
  }
}

// glide planes between server updates (dead-reckoning), ~30 fps
let lastFrame = 0;
function frame(ts) {
  requestAnimationFrame(frame);
  if (reduced || ts - lastFrame < FRAME_MS || !lastState) return;
  lastFrame = ts;
  if (view === 'sky') { Sky.draw(ts); return; }
  if (view === 'fpv') { Fpv.draw(ts); return; }
  for (const [hx, mk] of markers) {
    if (!mk._a) continue;
    mk.setLatLng(glide(mk._a, ts));
    const v = vectors.get(hx);
    if (v) {
      const pts = vectorPts(mk._a, ts, 60);
      if (pts) v.setLatLngs(pts);
    }
  }
}

function applyState(raw) {
  const d = metaCache ? { ...metaCache, ...raw, airports: raw.airports || metaCache.airports, nearby: raw.nearby || metaCache.nearby, dfw_flow: raw.dfw_flow !== undefined ? raw.dfw_flow : metaCache.dfw_flow, hub_flows: raw.hub_flows !== undefined ? raw.hub_flows : metaCache.hub_flows } : raw;
  const isRo = Boolean(d.read_only);
  const isDemo = Boolean(d.demo_mode || demoModal);
  document.body.classList.toggle('read-only', isRo);
  document.body.classList.toggle('demo-mode', isDemo);
  syncDemoControls(isDemo, isRo);
  if (!built && d.home && d.airports) {
    buildStatic(d);
    if (!unitsFromUser && d.units) setUnits(d.units, false);
    if (!radarProviderFromUser && d.radar_default) setRadarProvider(d.radar_default, false);
    if (!qs.get('r') && !localStorage.getItem('radius')) {
      radiusMi = d.default_radius_mi;
      $('radius').value = String(radiusMi);
      fitRadius();
    }
  }
  recvAt = performance.now(); lastState = d;
  rotServer = (d.settings && d.settings.rot) || 0;
  applyRot();
  render(d);
  Sky.update(d, recvAt);
  Fpv.update(d, recvAt);
}

async function fetchMeta() {
  try {
    const r = await fetch('api/meta', { cache: 'no-store' });
    if (!r.ok) return;
    metaCache = await r.json();
    syncHomeTz(metaCache);
    const isRo = Boolean(metaCache.read_only);
    const isDemo = Boolean(metaCache.demo_mode || demoModal);
    document.body.classList.toggle('read-only', isRo);
    document.body.classList.toggle('demo-mode', isDemo);
    syncDemoControls(isDemo, isRo);
    if (lastState) applyState(lastState);
    syncAirspace();
    syncMcpButton();
  } catch (_) {}
}

// Airspace zones layer (graduated ON by default, including DEMO_MODE with server-side cached FAA data).
// Its scripts are only downloaded when enabled, so an opted-out install loads nothing.
let airspaceState = 'off';  // off | loading | ready | failed
function airspaceEnabled() {
  return Boolean(metaCache && metaCache.airspace_enabled);
}
function loadScriptOnce(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.async = false;
    s.onload = resolve; s.onerror = () => reject(new Error(src));
    document.body.appendChild(s);
  });
}
async function syncAirspace() {
  if (!airspaceEnabled()) {
    if (window.AirspaceLayer) window.AirspaceLayer.destroy();
    if (airspaceState === 'ready') airspaceState = 'off';
    return;
  }
  if (airspaceState === 'loading' || airspaceState === 'failed') return;
  if (airspaceState === 'ready' && window.AirspaceLayer) return;
  airspaceState = 'loading';
  try {
    if (!window.AirspaceMath) await loadScriptOnce('airspacemath.js');
    if (!window.AirspaceLayer) await loadScriptOnce('airspace.js');
    if (!airspaceEnabled()) { airspaceState = 'off'; return; }
    window.AirspaceLayer.init({ map, L, view });
    airspaceState = 'ready';
  } catch (_) {
    airspaceState = 'failed';
  }
}

let pollTimer = 0, sse = null, sseFailures = 0;
// Feed health pill: rate-limit / backoff / unavailable / reconnecting (never fails silently).
const feedLink = { state: null, reconnecting: false, unreachable: false };
let feedHealthEl = null;
function fallbackFeedHealth(info) {
  const s = info.state;
  if (info.unreachable) return { show: true, text: 'Server unreachable · retrying…', kind: 'bad' };
  if (s && s.feed_ok === false) return { show: true, text: 'Feed unavailable · retrying…', kind: 'bad' };
  if (s && (s.feed_limited || s.feed_backoff)) {
    const n = Number(s.poll_s);
    const secs = Number.isFinite(n) && n > 0 ? `${Math.round(n * 10) / 10}s` : '';
    if (s.feed_limited) return { show: true, text: secs ? `Rate-limited · backing off to ${secs}` : 'Rate-limited · backing off', kind: 'warn' };
    return { show: true, text: secs ? `Feed backing off · ${secs}` : 'Feed backing off', kind: 'warn' };
  }
  if (info.reconnecting) return { show: true, text: 'Reconnecting…', kind: 'info' };
  return { show: false, text: '', kind: '' };
}
function renderFeedHealth() {
  const feed = $('feed');
  if (!feed || !feed.parentNode) return;
  if (!feedHealthEl) {
    feedHealthEl = document.createElement('span');
    feedHealthEl.id = 'feed-health';
    feedHealthEl.className = 'feed-health';
    feedHealthEl.setAttribute('role', 'status');
    feedHealthEl.setAttribute('aria-live', 'polite');
    feedHealthEl.hidden = true;
    feed.parentNode.insertBefore(feedHealthEl, feed.nextSibling);
  }
  const fmt = window.CockpitHud && typeof window.CockpitHud.formatFeedHealth === 'function'
    ? window.CockpitHud.formatFeedHealth : fallbackFeedHealth;
  const v = fmt(feedLink);
  feedHealthEl.hidden = !v.show;
  feedHealthEl.textContent = v.show ? v.text : '';
  feedHealthEl.className = 'feed-health' + (v.kind ? ' ' + v.kind : '');
  if (window.CockpitView && typeof window.CockpitView.setFeedHealth === 'function') {
    window.CockpitView.setFeedHealth(feedLink);
  }
}
// Fallback polling (only when SSE is unavailable). Idle 2D map keeps POLL_MS. While Tail View is open,
// follow the Tail View refresh choice, never faster than the server's poll_s (backoff always wins).
function fallbackPollDelayMs() {
  const cv = window.CockpitView;
  const H = window.CockpitHud;
  if (!cv || typeof cv.isOpen !== 'function' || !cv.isOpen() || !H || typeof H.tailStatePollDelayMs !== 'function') return POLL_MS;
  const demo = isDemoMode();
  const choice = demo ? 10 : (typeof cv.getRefreshSec === 'function' ? cv.getRefreshSec() : 10);
  return H.tailStatePollDelayMs(POLL_MS, true, choice, lastState && lastState.poll_s, demo);
}

async function poll() {
  clearTimeout(pollTimer);
  try {
    const url = metaCache ? 'api/state?compact=1' : 'api/state';
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    applyState(await r.json());
  } catch (e) {
    const f = $('feed'); f.textContent = 'Can’t reach the server, retrying…'; f.classList.add('bad');
    feedLink.unreachable = true;
    renderFeedHealth();
  } finally {
    if (!sse) pollTimer = setTimeout(poll, fallbackPollDelayMs());
  }
}

function startStream() {
  if (typeof EventSource === 'undefined') { poll(); return; }
  if (sse) { try { sse.close(); } catch (_) {} sse = null; }
  const es = new EventSource('api/events');
  sse = es;
  es.addEventListener('state', (ev) => {
    sseFailures = 0;
    if (feedLink.reconnecting) { feedLink.reconnecting = false; renderFeedHealth(); }
    clearTimeout(pollTimer);
    try { applyState(JSON.parse(ev.data)); } catch (_) {}
  });
  es.onerror = () => {
    sseFailures++;
    if (!feedLink.reconnecting) { feedLink.reconnecting = true; renderFeedHealth(); }
    if (sseFailures >= 2) {
      try { es.close(); } catch (_) {}
      sse = null;
      poll();
      setTimeout(startStream, 30000);
    }
  };
}

// Screen Wake Lock (keeps kiosk / fullscreen tablets & projectors awake)
let wakeLock = null;
async function syncWakeLock() {
  if (!('wakeLock' in navigator)) return;
  const want = kiosk || Boolean(document.fullscreenElement);
  if (want && !wakeLock && document.visibilityState === 'visible') {
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch (_) {}
  } else if (!want && wakeLock) {
    try { await wakeLock.release(); } catch (_) {}
    wakeLock = null;
  }
}
document.addEventListener('visibilitychange', syncWakeLock);

// Gentle ±3px anti-burn-in shift every 3 minutes in kiosk mode
if (kiosk && !reduced) {
  let step = 0;
  const offsets = [[0, 0], [3, 1], [2, 3], [-2, 2], [-3, -1], [-1, -3], [2, -2]];
  setInterval(() => {
    step = (step + 1) % offsets.length;
    document.documentElement.style.setProperty('--shift-x', `${offsets[step][0]}px`);
    document.documentElement.style.setProperty('--shift-y', `${offsets[step][1]}px`);
  }, 180000);
}

$('radius').addEventListener('change', (e) => {
  radiusMi = Number(e.target.value);
  localStorage.setItem('radius', radiusMi);
  fitRadius();
  updateKioskLink();
});

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen?.();
  else document.documentElement.requestFullscreen?.();
}
function syncFsLabel() {
  const lbl = $('fs-lbl');
  if (lbl) lbl.textContent = document.fullscreenElement ? 'Exit' : 'Full';
  syncWakeLock();
}
$('fs').addEventListener('click', toggleFullscreen);
document.addEventListener('fullscreenchange', syncFsLabel);

$('toggle-controls').addEventListener('click', () => {
  setControlsCollapsed(!document.body.classList.contains('controls-collapsed'), true);
});
$('toggle-recent').addEventListener('click', () => {
  setRecentOpen($('recent').hidden);
});

updateKioskLink();
$('v-sky').addEventListener('click', () => setView('sky', true));
$('v-fpv').addEventListener('click', () => setView('fpv', true));
$('v-map').addEventListener('click', () => setView('map', true));

for (const [id, v] of [['u-imp', 'imperial'], ['u-met', 'metric']]) {
  $(id).addEventListener('click', () => setUnits(v, true));
}
setUnits(units, false);

for (const [id, v] of [['rx-rv', 'rainviewer'], ['rx-nx', 'nexrad']]) {
  $(id).addEventListener('click', () => setRadarProvider(v, true));
}
setRadarProvider(radarProvider, false);

for (const [id, v] of [['t-tolls', 'tolls'], ['t-no', 'no_tolls']]) {
  $(id).addEventListener('click', () => {
    if (document.body.classList.contains('demo-mode') && document.body.classList.contains('read-only')) return;
    api('POST', 'api/settings', { toll_pref: v }).then(() => {
      $('t-tolls').setAttribute('aria-pressed', String(v === 'tolls'));
      $('t-no').setAttribute('aria-pressed', String(v === 'no_tolls'));
    }).catch(() => {});
  });
}

let rotTimer = 0;
$('rot').addEventListener('input', (e) => {
  if (document.body.classList.contains('demo-mode') && document.body.classList.contains('read-only')) return;
  rotOverride = Number(e.target.value); rotServer = rotOverride; applyRot(); updateKioskLink(); clearTimeout(rotTimer);
  rotTimer = setTimeout(() => { api('POST', 'api/settings', { rot: rotOverride }).then(() => { rotOverride = null; updateKioskLink(); }).catch(() => {}); }, 400);
});

// keyboard shortcuts (ignored while typing or in kiosk mode)
document.addEventListener('keydown', (e) => {
  if (kiosk || e.metaKey || e.ctrlKey || e.altKey) return;
  const tag = (document.activeElement && document.activeElement.tagName) || '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if ($('detail').open || (demoModal && demoModal.open) || document.body.classList.contains('cockpit-open')) return;
  const k = e.key.toLowerCase();
  if (k === '1') setView('sky', true);
  else if (k === '2') setView('fpv', true);
  else if (k === '3') setView('map', true);
  else if (k === 'w' && view === 'map') setRadar(!radarOn, true);
  else if (k === 's' && (view === 'sky' || view === 'fpv')) setSkyGuideOpen(!skyGuideOpen, true);
  else if (k === 'h') setControlsCollapsed(!document.body.classList.contains('controls-collapsed'), true);
  else if (k === 'o') setRecentOpen($('recent').hidden);
  else if (k === 'f') toggleFullscreen();
  else if (k === 'escape' && selectedHex) clearSelection();
  else if (k === 'r') {
    if (view === 'fpv') Fpv.resetView();
    else if (view === 'map') { zoomedOut = false; routeFitted = false; fitRadius(); }
  }
});

// live HUD clock + "updated Ns ago" (renders in the configured home timezone when known)
let homeTz = null;
function syncHomeTz(d) {
  const tz = d && (d.home_tz || (d.home && d.home.tz));
  if (tz && tz !== homeTz) {
    homeTz = tz;
    tickClock();
  }
}
function tickClock() {
  const clk = $('hud-clock');
  if (clk) {
    clk.textContent = SkyMath.formatClockTime(new Date(), homeTz, {
      hour: '2-digit', minute: '2-digit', second: '2-digit', showZoneIfDifferent: true,
    });
  }
  if (!lastState) return;
  const s = Math.max(0, Math.round((lastState.age_s || 0) + (performance.now() - recvAt) / 1000));
  $('ago').textContent = `updated ${s}s ago`;
}
tickClock();
setInterval(tickClock, 1000);

async function api(method, url, body) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'overhead' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || 'Something went wrong');
  return j;
}
$('watch-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('form-error'); err.hidden = true;
  try {
    await api('POST', 'api/watch', { query: $('q').value, label: $('label').value });
    $('q').value = ''; $('label').value = '';
    const d = await (await fetch('api/state', { cache: 'no-store' })).json();
    recvAt = performance.now(); lastState = d;
    render(d); Sky.update(d, recvAt); Fpv.update(d, recvAt);
  } catch (ex) { err.textContent = ex.message; err.hidden = false; }
});
$('cards').addEventListener('click', async (e) => {
  const del = e.target.closest('button[data-id]');
  if (del) {
    await api('DELETE', `api/watch/${del.dataset.id}`);
    const d = await (await fetch('api/state', { cache: 'no-store' })).json();
    recvAt = performance.now(); lastState = d;
    render(d); Sky.update(d, recvAt); Fpv.update(d, recvAt);
    return;
  }
  const loc = e.target.closest('button[data-locate]');
  if (loc) { focusAircraftByHex(loc.dataset.locate); return; }
  const card = e.target.closest('article.card[data-hex]');
  if (card) focusAircraftByHex(card.dataset.hex);
});

// ---- drive time source (saved once on the server; secrets are write-only) ----
const driveDlg = $('drive-dlg');
const driveSrcName = { tomtom: 'TomTom', home_assistant: 'Home Assistant', osrm: 'OSRM', file: 'legacy drive.json' };
function driveGroups() {
  const p = $('dp').value;
  for (const g of driveDlg.querySelectorAll('.dgroup')) g.hidden = !g.dataset.for.split(' ').includes(p);
  $('dint-wrap').hidden = p === 'none';
}
function driveStatusText(c) {
  const s = c.status || {};
  if (c.provider === 'none') return s.source === 'file' ? 'Off. Still showing times from legacy drive.json until it stops.' : 'Off. The drive time is hidden.';
  const bits = [];
  if (s.last_success) bits.push(`Last update ${clock(s.last_success)} from ${driveSrcName[s.source] || s.source}.`);
  else bits.push('No update yet.');
  if (s.last_error) bits.push(`Last error: ${s.last_error}`);
  return bits.join(' ');
}
function fillDrive(c) {
  $('dp').value = c.provider;
  $('ha-url').value = c.ha.url || '';
  $('ha-tolls').value = c.ha.tolls_entity || '';
  $('ha-no').value = c.ha.no_tolls_entity || '';
  $('ha-token').value = ''; $('tt-key').value = '';
  $('ha-token').placeholder = c.ha.token_set ? `Saved${c.ha.token_last4 ? ' (…' + c.ha.token_last4 + ')' : ''}; blank keeps it` : 'Not set';
  $('tt-key').placeholder = c.tomtom.key_set ? `Saved${c.tomtom.key_last4 ? ' (…' + c.tomtom.key_last4 + ')' : ''}; blank keeps it` : 'Not set';
  $('o-lat').value = c.origin.lat; $('o-lon').value = c.origin.lon;
  $('d-lat').value = c.dest.lat; $('d-lon').value = c.dest.lon;
  $('d-int').value = c.interval_min;
  $('drive-status').textContent = driveStatusText(c);
  driveGroups();
}
async function loadDrive() {
  const r = await fetch('api/drive-config', { cache: 'no-store' });
  if (!r.ok) throw new Error('Could not load the drive settings');
  return r.json();
}
$('drive-open').addEventListener('click', async () => {
  if (document.body.classList.contains('demo-mode') && document.body.classList.contains('read-only')) return;
  try { fillDrive(await loadDrive()); } catch (ex) { $('drive-status').textContent = ex.message; }
  driveDlg.showModal();
});
$('drive-close').addEventListener('click', () => driveDlg.close());
driveDlg.addEventListener('click', (e) => { if (e.target === driveDlg) driveDlg.close(); });

// ---- Connect AI (MCP) setup modal (only shown when MCP_ENABLED=1) ----
const mcpDlg = $('mcp-dlg');
let mcpTab = 'cursor';
function mcpEndpointUrl() {
  const basePath = location.pathname.endsWith('/') ? location.pathname : location.pathname.replace(/\/[^/]*$/, '/');
  return `${location.origin}${basePath}mcp`;
}
function syncMcpButton() {
  const btn = $('mcp-open');
  if (!btn) return;
  btn.hidden = !(metaCache && metaCache.mcp_enabled && !metaCache.demo_mode);
}
function buildMcpSnippet(tab) {
  const url = mcpEndpointUrl();
  const hasTok = Boolean(metaCache && metaCache.mcp_token_set);
  if (tab === 'claude-code') {
    return hasTok
      ? `claude mcp add --transport http overmyhouse ${url} \\\n  --header "Authorization: Bearer YOUR_MCP_TOKEN"`
      : `claude mcp add --transport http overmyhouse ${url}`;
  }
  if (tab === 'hermes') {
    const cfg = {
      name: 'overmyhouse',
      transport: 'streamable_http',
      url,
      ...(hasTok ? { headers: { Authorization: 'Bearer YOUR_MCP_TOKEN' } } : {}),
    };
    return JSON.stringify(cfg, null, 2);
  }
  const server = {
    url,
    ...(hasTok ? { headers: { Authorization: 'Bearer YOUR_MCP_TOKEN' } } : {}),
  };
  return JSON.stringify({ mcpServers: { overmyhouse: server } }, null, 2);
}
function renderMcpDialog() {
  if (!mcpDlg) return;
  const ro = Boolean(metaCache && metaCache.read_only);
  const hasTok = Boolean(metaCache && metaCache.mcp_token_set);
  const url = mcpEndpointUrl();
  $('mcp-url').value = url;
  $('mcp-badges').innerHTML = [
    '<span class="mcp-badge ok">MCP Active</span>',
    `<span class="mcp-badge">${ro ? 'Read-Only (14 tools)' : 'Read + Watch (16 tools)'}</span>`,
    `<span class="mcp-badge ${hasTok ? 'ok' : 'warn'}">${hasTok ? 'Bearer Token Required' : 'Open (LAN / Tailnet)'}</span>`,
    '<span class="mcp-badge">Resources · Prompts · MCP App</span>',
  ].join('');
  for (const b of mcpDlg.querySelectorAll('button[data-mcp-tab]')) {
    b.setAttribute('aria-pressed', String(b.dataset.mcpTab === mcpTab));
  }
  $('mcp-snippet').textContent = buildMcpSnippet(mcpTab);
  $('mcp-copy-status').textContent = '';
}
async function copyText(txt, msg) {
  try {
    await navigator.clipboard.writeText(txt);
    $('mcp-copy-status').textContent = msg;
  } catch (_) {
    $('mcp-copy-status').textContent = 'Select and copy the text above.';
  }
}
if ($('mcp-open') && mcpDlg) {
  $('mcp-open').addEventListener('click', () => { renderMcpDialog(); mcpDlg.showModal(); });
  $('mcp-close').addEventListener('click', () => mcpDlg.close());
  mcpDlg.addEventListener('click', (e) => { if (e.target === mcpDlg) mcpDlg.close(); });
  mcpDlg.addEventListener('click', (e) => {
    const t = e.target.closest('button[data-mcp-tab]');
    if (!t) return;
    mcpTab = t.dataset.mcpTab;
    renderMcpDialog();
  });
  $('mcp-copy-url').addEventListener('click', () => copyText($('mcp-url').value, 'Endpoint URL copied!'));
  $('mcp-copy-snippet').addEventListener('click', () => copyText($('mcp-snippet').textContent, 'Config snippet copied!'));
  mcpDlg.addEventListener('click', (e) => {
    const b = e.target.closest('button.mcp-copy-prompt');
    if (!b) return;
    copyText(b.dataset.prompt || '', 'Prompt copied!');
  });
}
$('dp').addEventListener('change', driveGroups);
$('drive-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const st = $('drive-status');
  const visible = [...driveDlg.querySelectorAll('input')].filter((i) => !i.closest('[hidden]'));
  const bad = visible.find((i) => !i.checkValidity());
  if (bad) { bad.reportValidity(); return; }
  const body = {
    provider: $('dp').value, interval_min: Number($('d-int').value) || 3,
    origin: { lat: Number($('o-lat').value), lon: Number($('o-lon').value) },
    dest: { lat: Number($('d-lat').value), lon: Number($('d-lon').value) },
    ha: { url: $('ha-url').value.trim(), tolls_entity: $('ha-tolls').value.trim(), no_tolls_entity: $('ha-no').value.trim() },
    tomtom: {},
  };
  if ($('ha-token').value.trim()) body.ha.token = $('ha-token').value.trim();
  if ($('tt-key').value.trim()) body.tomtom.key = $('tt-key').value.trim();
  st.textContent = 'Saving…';
  try {
    let c = await api('POST', 'api/drive-config', body);
    fillDrive(c);
    if (c.provider !== 'none') {
      st.textContent = 'Saved. Checking the source…';
      for (let i = 0; i < 6; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        c = await loadDrive();
        if (c.status.provider === c.provider && c.status.last_attempt) break;
      }
      fillDrive(c);
    }
  } catch (ex) { st.textContent = ex.message; }
});

// ---- Sky Tonight news-style observatory briefing ----
const skyTimeParam = qs.get('skytime');
const skyNowDate = () => (skyTimeParam && !Number.isNaN(Date.parse(skyTimeParam)) ? new Date(skyTimeParam) : new Date());
const savedSkyGuide = localStorage.getItem('skyGuideOpen');
let skyGuideOpen = savedSkyGuide != null ? savedSkyGuide === '1' : innerWidth > 900;
let lastSkyGuideRender = 0;

const satGlyphSvg = (col) => `<svg viewBox="0 0 24 24" aria-hidden="true"><g transform="rotate(-24 12 12)" stroke="${col}" fill="${col}"><line x1="2" y1="12" x2="22" y2="12" stroke-width="1.8"/><rect x="2.5" y="7.5" width="4" height="9" rx="1"/><rect x="17.5" y="7.5" width="4" height="9" rx="1"/><circle cx="12" cy="12" r="2.7"/></g></svg>`;

function renderSatellitesOnMap() {
  if (!home || typeof SkySats === 'undefined' || qs.get('stars') === '0') return;
  if (satLayer) { map.removeLayer(satLayer); satLayer = null; }
  if (!satCatalog.length) return;
  const nowMs = skyNowDate().getTime();
  const obsE = SkySats.observerECEF(home.lat, home.lon, home.elev_m || 200);
  const metric = units === 'metric';
  let group = null;
  for (const sat of satCatalog) {
    const p = SkySats.propagateAt(sat, nowMs, obsE);
    if (!p || !p.aboveHorizon) continue;
    if (!group) group = L.layerGroup().addTo(map);
    const track = SkySats.groundTrack(sat, nowMs, home.lat, home.lon, home.elev_m || 200);
    if (track.length >= 2) {
      L.polyline(track, {
        color: p.color, weight: 2, opacity: p.sunlit ? 0.65 : 0.35,
        dashArray: '6 7', interactive: false,
      }).addTo(group);
    }
    const altTxt = metric ? `${Math.round(p.altKm)} km` : `${Math.round(p.altKm / 1.609344)} mi`;
    const spdTxt = metric ? `${Math.round(p.speedKms * 3600).toLocaleString('en-US')} km/h` : `${Math.round(p.speedKms * 2236.936).toLocaleString('en-US')} mph`;
    const html = `<div class="sat-mk">${satGlyphSvg(p.color)}<div class="sat-lbl">${esc(p.name)} · ${Math.round(p.el)}° up<small>${altTxt} · ${spdTxt}</small></div></div>`;
    L.marker([p.lat, p.lon], {
      icon: L.divIcon({ className: '', html, iconSize: [22, 22], iconAnchor: [11, 11] }),
      interactive: false, keyboard: false, zIndexOffset: 900,
    }).addTo(group);
  }
  satLayer = group;
}

async function fetchSatellites() {
  if (qs.get('stars') === '0' || typeof SkySats === 'undefined') return;
  try {
    const r = await fetch('api/satellites', { cache: 'no-store' });
    if (!r.ok) return;
    const d = await r.json();
    if (d && Array.isArray(d.satellites)) {
      satCatalog = d.satellites;
      Sky.setSatellites(satCatalog);
      Fpv.setSatellites(satCatalog);
      renderSatellitesOnMap();
      if (skyGuideOpen && !kiosk && (view === 'sky' || view === 'fpv')) renderSkyGuide(true);
    }
  } catch (_) {}
}

async function fetchWeather() {
  try {
    const r = await fetch('api/weather', { cache: 'no-store' });
    if (!r.ok) return;
    const d = await r.json();
    if (d) {
      weatherData = d;
      renderAlertsBar();
      if (lastState) render(lastState);
      if (skyGuideOpen && !kiosk && (view === 'sky' || view === 'fpv')) renderSkyGuide(true);
      if ($('detail').open) {
        if (detailMode === 'weather') openWeatherDetail();
        else if (detailMode === 'alerts') openAlertsDetail();
      }
    }
  } catch (_) {}
}

async function fetchAirportWait() {
  try {
    const r = await fetch('api/airport-wait', { cache: 'no-store' });
    if (!r.ok) return;
    const d = await r.json();
    if (d) {
      airportWaitData = d;
      renderDrive(lastState && lastState.drive);
      if ($('detail').open) {
        if (detailMode === 'wait') openAirportWaitDetail(activeWaitAirport);
        else if (detailAirport && airportWaitEntries().some((e) => e.airport === String(detailAirport.code || '').toUpperCase())) openAirport(detailAirport);
      }
    }
  } catch (_) {}
}

$('summary').addEventListener('click', (e) => {
  if (e.target.closest('button[data-act="weather"]')) openWeatherDetail();
});
$('alerts-bar').addEventListener('click', (e) => {
  if (e.target.closest('button[data-act="alerts"]')) openAlertsDetail();
});
$('drive').addEventListener('click', (e) => {
  const wb = e.target.closest('button[data-act="wait"]');
  if (wb) openAirportWaitDetail(wb.dataset.ap || '');
});
$('detail-body').addEventListener('click', (e) => {
  const tb = e.target.closest('button[data-wait-tab]');
  if (tb) openAirportWaitDetail(tb.dataset.waitTab);
});

function renderSkyGuide(force) {
  if (typeof SkyAstro === 'undefined' || !home) return;
  const now = performance.now();
  if (!force && now - lastSkyGuideRender < 30000) return;
  lastSkyGuideRender = now;
  const dNow = skyNowDate();
  const snap = SkyAstro.skySnapshot(home.lat, home.lon, dNow);
  const bull = SkyAstro.buildBulletin(snap);
  const satItems = (typeof SkySats !== 'undefined' && satCatalog.length && qs.get('stars') !== '0')
    ? SkySats.buildPassItems(satCatalog, home.lat, home.lon, home.elev_m || 200, dNow, units)
    : [];
  const wxItems = [];
  if (weatherData && weatherData.weather && weatherData.stargazing) {
    const wx = weatherData.weather;
    const sg = weatherData.stargazing;
    const tone = (sg.rating === 'excellent' || sg.rating === 'good') ? 'wx-good' : (sg.rating === 'fair' ? 'wx-fair' : 'wx-poor');
    const titleBits = [fmtWxTemp(wx), wx.condition, wx.cloud_cover_pct != null ? `${wx.cloud_cover_pct}% clouds` : ''].filter(Boolean);
    const bodyBits = [sg.summary, sg.gear && sg.gear.length ? `Gear: ${sg.gear.slice(0, 2).join(' · ')}` : ''].filter(Boolean);
    wxItems.push({
      badge: sg.label,
      tone,
      title: titleBits.join(' · '),
      body: bodyBits.join(' · '),
      weatherCard: true,
    });
  }
  const allItems = [...wxItems, ...satItems, ...bull.items];
  $('sky-guide-sub').textContent = bull.headline;
  const root = $('sky-guide-list');
  const html = allItems.map((it) => {
    if (it.weatherCard) {
      return `<button type="button" class="sg-item tone-${esc(it.tone)} aimable" role="listitem" data-act="weather"><span class="sg-top"><span class="sg-badge">${esc(it.badge)}</span><span class="sg-aim">Details ↗</span></span><span class="sg-title">${esc(it.title)}</span><span class="sg-body">${esc(it.body)}</span></button>`;
    }
    const aimTag = it.aimable ? `<span class="sg-aim">${view === 'fpv' ? 'Aim ↗' : 'Spot ↗'}</span>` : '';
    const attrs = it.aimable ? ` data-az="${it.az.toFixed(2)}" data-el="${it.el.toFixed(2)}" data-title="${esc(it.title)}"` : '';
    const tag = it.aimable ? 'button' : 'div';
    const typeAttr = it.aimable ? ' type="button"' : '';
    return `<${tag}${typeAttr} class="sg-item tone-${esc(it.tone)}${it.aimable ? ' aimable' : ''}" role="listitem"${attrs}><span class="sg-top"><span class="sg-badge">${esc(it.badge)}</span>${aimTag}</span><span class="sg-title">${esc(it.title)}</span><span class="sg-body">${esc(it.body)}</span></${tag}>`;
  }).join('');
  if (root._html !== html) { root.innerHTML = html; root._html = html; }
}

function syncSkyGuide() {
  const show = skyGuideOpen && !kiosk && (view === 'sky' || view === 'fpv');
  $('sky-guide').hidden = !show;
  $('toggle-sky-guide').setAttribute('aria-expanded', String(show));
  if (show) renderSkyGuide(true);
}

function setSkyGuideOpen(open, save) {
  skyGuideOpen = Boolean(open);
  if (save) localStorage.setItem('skyGuideOpen', skyGuideOpen ? '1' : '0');
  syncSkyGuide();
}

$('toggle-sky-guide').addEventListener('click', () => setSkyGuideOpen(!skyGuideOpen, true));
$('sky-guide-close').addEventListener('click', () => setSkyGuideOpen(false, true));
$('sky-guide-list').addEventListener('click', (e) => {
  if (e.target.closest('button[data-act="weather"]')) { openWeatherDetail(); return; }
  const btn = e.target.closest('button.sg-item[data-az]');
  if (!btn) return;
  const az = Number(btn.dataset.az), el = Number(btn.dataset.el), title = btn.dataset.title || '';
  if (view === 'fpv') {
    Fpv.aimAt(az, Math.max(8, el), 72);
    Fpv.setHighlight(az, el, title);
  } else if (view === 'sky') {
    Sky.setHighlight(az, el, title);
  }
});
setInterval(() => {
  if (skyGuideOpen && !kiosk && (view === 'sky' || view === 'fpv')) renderSkyGuide(false);
}, 30000);

// ---- public demo welcome modal & persistent corner badge (only present when DEMO_MODE=1) ----
const demoModal = $('demo-modal');
const demoBadge = $('demo-badge');
const demoAccept = $('demo-accept');
let demoBadgeTimer = 0;

function isDemoAcked() {
  if (!demoModal) return true;
  const ver = demoModal.dataset.ackVersion || '1';
  try { return localStorage.getItem('omh_demo_ack') === ver; } catch (_) { return false; }
}

function saveDemoAck() {
  if (!demoModal) return;
  const ver = demoModal.dataset.ackVersion || '1';
  try { localStorage.setItem('omh_demo_ack', ver); } catch (_) {}
}

function syncDemoControls(isDemo, isReadOnly) {
  const lockDemo = Boolean(isDemo && isReadOnly);
  for (const id of ['q', 'label', 't-tolls', 't-no', 'rot', 'drive-open']) {
    const el = $(id);
    if (!el) continue;
    el.disabled = lockDemo;
    if (lockDemo) {
      el.setAttribute('aria-disabled', 'true');
      el.title = 'Disabled in demo';
    } else {
      el.removeAttribute('aria-disabled');
      if (el.title === 'Disabled in demo') el.removeAttribute('title');
    }
  }
  const watchBtn = document.querySelector('#watch-form button[type="submit"]');
  if (watchBtn) {
    watchBtn.disabled = lockDemo;
    if (lockDemo) watchBtn.title = 'Disabled in demo';
    else if (watchBtn.title === 'Disabled in demo') watchBtn.removeAttribute('title');
  }
  for (const h of document.querySelectorAll('.demo-disabled-hint')) {
    h.hidden = !lockDemo;
  }
}

function syncDemoBadgeVisibility() {
  if (!demoBadge) return;
  clearTimeout(demoBadgeTimer);
  demoBadge.classList.remove('autohide');
  if ((view === 'sky' || kiosk || flipped) && !(demoModal && demoModal.open)) {
    demoBadgeTimer = setTimeout(() => {
      if (demoBadge && (view === 'sky' || kiosk || flipped) && !(demoModal && demoModal.open)) {
        demoBadge.classList.add('autohide');
      }
    }, 5000);
  }
}

if (demoModal) {
  document.body.classList.add('demo-mode');
  if (demoAccept) {
    demoAccept.addEventListener('click', () => {
      saveDemoAck();
      if (demoModal.open) demoModal.close();
      syncDemoBadgeVisibility();
    });
  }
  demoModal.addEventListener('cancel', (e) => {
    if (!isDemoAcked()) e.preventDefault();
  });
  demoModal.addEventListener('click', (e) => {
    if (e.target === demoModal && isDemoAcked()) demoModal.close();
  });
  demoModal.addEventListener('close', syncDemoBadgeVisibility);
  if (demoBadge) {
    demoBadge.addEventListener('click', () => {
      if (!demoModal.open) demoModal.showModal();
      clearTimeout(demoBadgeTimer);
      demoBadge.classList.remove('autohide');
    });
    for (const evName of ['pointermove', 'touchstart']) {
      document.addEventListener(evName, () => {
        if (view === 'sky' || kiosk || flipped) syncDemoBadgeVisibility();
      }, { passive: true });
    }
    demoBadge.addEventListener('focus', () => {
      clearTimeout(demoBadgeTimer);
      demoBadge.classList.remove('autohide');
    });
    demoBadge.addEventListener('blur', syncDemoBadgeVisibility);
  }
  if (!isDemoAcked()) {
    try { demoModal.showModal(); } catch (_) {}
  }
}

setView(view, false);
setRadar(radarOn, false);
Sky.setOnPick(openDetail);
Fpv.setOnPick(openDetail);
Sky.setRadius(radiusMi);
Fpv.setRadius(radiusMi);
requestAnimationFrame(frame);
syncWakeLock();
fetchMeta().then(() => { poll(); startStream(); fetchSatellites(); fetchWeather(); fetchAirportWait(); });
setInterval(fetchMeta, 180000);
setInterval(fetchSatellites, 21600000);
setInterval(fetchWeather, 300000);
setInterval(fetchAirportWait, 180000);
