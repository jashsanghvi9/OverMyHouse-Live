'use strict';
/* Airspace zones: optional Leaflet overlay of FAA airspace, graduated into main and ON by default
   (including DEMO_MODE). Loaded by app.js only when /api/meta says airspace_enabled is on.
   Data comes only from our own /api/airspace (CSP connect-src 'self'); the browser never calls the FAA.
   Informational only. Not for navigation. */
(function (root) {
  const AM = root.AirspaceMath;
  const DEBOUNCE_MS = 400;
  const STORE_KEY = 'airspaceOn';
  let st = null;

  function lsGet(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (_) {} }

  function el(tag, attrs, text) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
    if (text != null) e.textContent = text;
    return e;
  }

  function buildButton() {
    const b = el('button', { type: 'button', id: 'toggle-airspace', class: 'dock-btn', 'aria-pressed': 'false',
      title: 'Toggle airspace zones (informational only, not for navigation)' });
    b.innerHTML = '<svg class="ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 12.5 5 4l3 5 3-6 2.5 9.5z" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/><path d="M1.5 13.5h13" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg><span>Airspace</span>';
    return b;
  }

  function buildPanel() {
    const d = el('details', { id: 'airspace-panel', class: 'as-panel' });
    if (innerWidth > 720) d.open = true;
    const sum = el('summary', {});
    sum.appendChild(el('span', { class: 'as-title' }, 'Airspace'));
    const spin = el('span', { id: 'airspace-spinner', class: 'as-spinner', 'aria-hidden': 'true' });
    spin.hidden = true;
    sum.appendChild(spin);
    sum.appendChild(el('span', { id: 'airspace-status', class: 'as-status', role: 'status', 'aria-live': 'polite' }, ''));
    d.appendChild(sum);
    const notice = el('div', { id: 'airspace-notice', class: 'as-notice', role: 'status', 'aria-live': 'polite' });
    notice.appendChild(el('span', { id: 'airspace-notice-text', class: 'as-notice-text' }, ''));
    notice.appendChild(el('button', { type: 'button', id: 'airspace-retry', class: 'as-retry' }, 'Retry'));
    notice.hidden = true;
    d.appendChild(notice);
    d.appendChild(el('ul', { id: 'airspace-legend', class: 'as-legend' }));
    d.appendChild(el('p', { class: 'as-disclaimer' }, AM.NOTE));
    d.appendChild(el('p', { id: 'airspace-meta', class: 'as-meta' }, AM.ATTRIBUTION));
    d.hidden = true;
    return d;
  }

  function renderLegend(kinds) {
    const ul = document.getElementById('airspace-legend');
    if (!ul) return;
    ul.textContent = '';
    for (const e of AM.legendEntries(kinds)) {
      const li = el('li', { class: 'as-leg' });
      const sw = el('span', { class: 'as-sw' + (e.dash ? ' dashed' : '') });
      sw.style.borderColor = e.color;
      sw.style.background = e.dash ? 'transparent' : e.color;
      li.appendChild(sw);
      li.appendChild(el('span', {}, e.label));
      ul.appendChild(li);
    }
  }

  function setStatus(text, cls) {
    if (st) { st.idleText = text || ''; st.idleCls = cls || ''; }
    renderUi();
  }

  // Loading spinner + header text, and the partial / unavailable / error notice with Retry.
  function renderUi() {
    if (!st) return;
    const v = AM.uiView(st.ui, st.idleText, st.idleCls);
    const s = document.getElementById('airspace-status');
    if (s) {
      s.textContent = v.status;
      s.className = 'as-status' + (v.cls ? ' ' + v.cls : '');
    }
    const panel = document.getElementById('airspace-panel');
    if (panel) panel.classList.toggle('as-nodata', !v.loading && st.idleCls === 'nodata');
    const spin = document.getElementById('airspace-spinner');
    if (spin) spin.hidden = !v.loading;
    if (st.btn) {
      st.btn.classList.toggle('as-loading', v.loading);
      st.btn.setAttribute('aria-busy', String(v.loading));
    }
    const box = document.getElementById('airspace-notice');
    if (box) {
      box.hidden = !v.notice;
      box.className = 'as-notice' + (v.tone === 'busy' ? ' busy' : '');
      const t = document.getElementById('airspace-notice-text');
      if (t) t.textContent = v.notice;
      const rb = document.getElementById('airspace-retry');
      if (rb) rb.hidden = !v.retry;
    }
  }

  function uiEvent(event, info) {
    if (!st) return;
    st.ui = AM.nextUi(st.ui, event, info);
    clearTimeout(st.slowTimer); st.slowTimer = 0;
    if (event === 'start') {
      st.slowTimer = setTimeout(() => {
        if (!st) return;
        st.slowTimer = 0;
        st.ui = AM.nextUi(st.ui, 'slow');
        renderUi();
      }, AM.SLOW_MS);
    }
    renderUi();
  }

  function setMeta(d) {
    const m = document.getElementById('airspace-meta');
    if (!m) return;
    let t = AM.ATTRIBUTION;
    if (d && d.fetched_at) {
      const dt = new Date(d.fetched_at * 1000);
      t += ' · updated ' + dt.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    }
    m.textContent = t;
  }

  function clearLayer() {
    if (st && st.layer) { st.map.removeLayer(st.layer); st.layer = null; }
    if (st) st.features = [];
  }

  function draw(d) {
    clearLayer();
    const feats = (d.features || []).slice().sort((a, b) =>
      AM.kindInfo(b.properties && b.properties.kind).rank - AM.kindInfo(a.properties && a.properties.kind).rank);
    st.features = feats;
    st.layer = st.L.geoJSON({ type: 'FeatureCollection', features: feats }, {
      pane: 'airspace', renderer: st.renderer, interactive: false,
      style: (f) => AM.styleFor(f.properties && f.properties.kind),
    }).addTo(st.map);
    const kinds = Array.from(new Set(feats.map((f) => f.properties && f.properties.kind).filter(Boolean)));
    renderLegend(kinds);
  }

  function cancelPending() {
    clearTimeout(st.debounce); st.debounce = 0;
    clearTimeout(st.pollTimer); st.pollTimer = 0;
    if (st.ctrl) { try { st.ctrl.abort(); } catch (_) {} st.ctrl = null; }
  }

  async function load(isPoll) {
    if (!st || !st.on) return;
    clearTimeout(st.pollTimer); st.pollTimer = 0;
    if (!isPoll) st.poll = { attempt: 0, prev: null, stall: 0 };
    const b = st.map.getBounds();
    const bbox = AM.bboxParam(b.getWest(), b.getSouth(), b.getEast(), b.getNorth());
    if (!bbox) {
      clearTimeout(st.slowTimer); st.slowTimer = 0;
      st.ui = AM.initialUi();
      clearLayer(); renderLegend([]); setStatus(AM.ZOOM_IN, 'hint'); return;
    }
    if (st.ctrl) { try { st.ctrl.abort(); } catch (_) {} }
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    st.ctrl = ctrl;
    const id = ++st.reqId;
    if (!isPoll) { st.idleText = ''; st.idleCls = ''; }
    uiEvent('start');
    let d = null, code = 0, ok = false;
    try {
      const r = await fetch('api/airspace?bbox=' + encodeURIComponent(bbox), { cache: 'no-store', signal: ctrl ? ctrl.signal : undefined });
      code = r.status;
      ok = r.ok;
      if (r.ok) d = await r.json();
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
    if (!st || id !== st.reqId || !st.on) return;
    st.ctrl = null;
    if (code === 404) { destroy(); return; }  // feature switched off on the server
    if (code === 400) {
      uiEvent('result', { ok: true, data: { features: [] } });
      setStatus(AM.ZOOM_IN, 'hint');
      return;
    }
    if (!ok || !d) {
      uiEvent('result', { ok: false });
      if (!st.features.length) setStatus('', '');
      return;
    }
    if (d.coverage === 'none') {
      uiEvent('result', { ok: true, data: d });
      clearLayer(); renderLegend([]); setMeta(null); setStatus(AM.NO_COVERAGE, 'nodata'); return;
    }
    if (d.status !== 'unavailable' || !st.features.length) draw(d);
    setMeta(d);
    const txt = AM.statusText(d);
    let gaveUp = false;
    if (d.partial) {
      const next = AM.nextPartialPoll(st.poll.attempt, st.poll.prev, d.pending_tiles, st.poll.stall);
      if (next) {
        st.poll = { attempt: st.poll.attempt + 1, prev: d.pending_tiles, stall: next.stall };
        st.pollTimer = setTimeout(() => load(true), next.delay);
      } else {
        gaveUp = true;
      }
    }
    uiEvent('result', { ok: true, data: d, gaveUp });
    if (d.status === 'unavailable') setStatus(st.features.length ? 'Showing the last airspace data' : '', 'warn');
    else setStatus(d.partial ? '' : txt, d.stale ? 'warn' : '');
  }

  function schedule() {
    if (!st || !st.on) return;
    clearTimeout(st.debounce);
    st.debounce = setTimeout(() => load(false), DEBOUNCE_MS);
  }

  function onClick(e) {
    if (!st || !st.on || !st.mapView || !st.features.length) return;
    const ll = e.latlng.wrap();
    const zones = AM.zonesAt(st.features, ll.lng, ll.lat);
    if (!zones.length) return;
    st.L.popup({ className: 'as-popup', maxWidth: 320, autoPanPadding: [16, 16] })
      .setLatLng(e.latlng).setContent(AM.popupHtml(zones)).openOn(st.map);
  }

  function syncPanel() {
    const p = document.getElementById('airspace-panel');
    if (p) p.hidden = !(st && st.on && st.mapView);
  }

  function setOn(on, save) {
    if (!st) return;
    st.on = Boolean(on);
    st.btn.setAttribute('aria-pressed', String(st.on));
    if (save) lsSet(STORE_KEY, st.on ? '1' : '0');
    cancelPending();
    clearTimeout(st.slowTimer); st.slowTimer = 0;
    st.ui = AM.initialUi();
    st.idleText = ''; st.idleCls = '';
    if (st.on) {
      st.map.on('moveend', schedule);
      load(false);
    } else {
      st.map.off('moveend', schedule);
      st.reqId++;
      clearLayer();
      st.map.closePopup();
      setStatus('', '');
    }
    renderUi();
    syncPanel();
  }

  function init(opts) {
    if (st || !AM || !opts || !opts.map || !opts.L) return false;
    const map = opts.map, L = opts.L;
    if (!map.getPane('airspace')) {
      const pane = map.createPane('airspace');
      pane.style.zIndex = '350';  // above tiles/radar (200-250), below trails (400) and aircraft (600)
      pane.style.pointerEvents = 'none';
    }
    st = {
      map, L, on: false, mapView: opts.view ? opts.view === 'map' : true,
      renderer: L.svg({ pane: 'airspace', padding: 0.4 }),
      layer: null, features: [], reqId: 0, ctrl: null, debounce: 0, pollTimer: 0,
      poll: { attempt: 0, prev: null, stall: 0 }, btn: buildButton(), panel: buildPanel(),
      ui: AM.initialUi(), idleText: '', idleCls: '', slowTimer: 0,
    };
    const radarBtn = document.getElementById('toggle-radar');
    if (radarBtn && radarBtn.parentNode) radarBtn.parentNode.insertBefore(st.btn, radarBtn.nextSibling);
    else if (opts.dock) opts.dock.appendChild(st.btn);
    const dock = document.getElementById('dock');
    if (dock && dock.parentNode) dock.parentNode.insertBefore(st.panel, dock);
    st.btn.addEventListener('click', () => setOn(!st.on, true));
    const retryBtn = document.getElementById('airspace-retry');
    if (retryBtn) retryBtn.addEventListener('click', (e) => {
      e.preventDefault();
      if (st && st.on) load(false);
    });
    map.on('click', onClick);
    renderLegend([]);
    const qsAir = typeof location !== 'undefined' ? new URLSearchParams(location.search || '').get('airspace') : null;
    // ?airspace=1 turns the layer on for this page load; ?airspace=0 turns it off (without changing the saved choice).
    setOn(qsAir === '1' || (qsAir !== '0' && lsGet(STORE_KEY) === '1'), false);
    return true;
  }

  function setView(v) {
    if (!st) return;
    st.mapView = v === 'map';
    if (!st.mapView) st.map.closePopup();
    syncPanel();
  }

  function destroy() {
    if (!st) return;
    cancelPending();
    clearTimeout(st.slowTimer); st.slowTimer = 0;
    st.map.off('moveend', schedule);
    st.map.off('click', onClick);
    clearLayer();
    if (st.btn.parentNode) st.btn.parentNode.removeChild(st.btn);
    if (st.panel.parentNode) st.panel.parentNode.removeChild(st.panel);
    st = null;
  }

  root.AirspaceLayer = { init, setView, destroy, isOn: () => Boolean(st && st.on) };
})(typeof self !== 'undefined' ? self : this);
