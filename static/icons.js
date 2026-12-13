'use strict';
/* Shared 24x24 aircraft silhouettes (pointing north / up) for Map SVG and Canvas Path2D. */
const AircraftIcons = (() => {
  const PATHS = {
    jet: 'M12 1.5c.9 0 1.5.9 1.5 2v6.2l8 4.6v2.2l-8-2.3v4.4l2.2 1.7v1.7L12 20.9l-3.7 1.1v-1.7l2.2-1.7v-4.4l-8 2.3v-2.2l8-4.6V3.5c0-1.1.6-2 1.5-2z',
    heavy: 'M12 1c1.15 0 1.85 1 1.85 2.4v5.5l9.15 4.8v2.5l-9.15-2.1v4.7l3 2.1v1.7L12 21.3l-4.85 1.3v-1.7l3-2.1v-4.7L1 16.2v-2.5l9.15-4.8V3.4C10.15 2 10.85 1 12 1z',
    ga: 'M12 2c.75 0 1.25.7 1.25 1.7v3.6h8.25v2.2h-8.25v7.3l2.9 1.5v1.5L12 19l-4.15.8v-1.5l2.9-1.5V9.5H2.5V7.3h8.25V3.7C10.75 2.7 11.25 2 12 2z',
    heli: 'M12 4.2c1.5 0 2.5 1.4 2.5 3.6 0 1.7-.7 3.1-1.6 3.9v6.8l2.1.8v1.3l-2.1-.3v1.1h-1.8v-1.1l-2.1.3v-1.3l2.1-.8v-6.8C10.2 10.9 9.5 9.5 9.5 7.8c0-2.2 1-3.6 2.5-3.6zM4.2 3.4l1.1-1.1 6.7 5.6 6.7-5.6 1.1 1.1-6.5 5.4 6.5 5.4-1.1 1.1-6.7-5.6-6.7 5.6-1.1-1.1 6.5-5.4-6.5-5.4z',
  };

  const LABELS = {
    jet: 'Jet',
    heavy: 'Heavy jet',
    ga: 'Light aircraft',
    heli: 'Helicopter',
  };

  const p2d = {};
  const svgs = {};
  for (const [k, d] of Object.entries(PATHS)) {
    svgs[k] = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
  }

  function kindOf(a) {
    if (a && a.kind && PATHS[a.kind]) return a.kind;
    return a && a.ga ? 'ga' : 'jet';
  }

  function path2d(a) {
    const k = kindOf(a);
    if (!p2d[k] && typeof Path2D !== 'undefined') p2d[k] = new Path2D(PATHS[k]);
    return p2d[k];
  }

  function svg(a) {
    return svgs[kindOf(a)];
  }

  function label(a) {
    return LABELS[kindOf(a)] || 'Aircraft';
  }

  return { PATHS, kindOf, path2d, svg, label };
})();
