/* ─────────────────────────────────────────────────────────
   MapLibre GL engine (default)

   Vector basemap rendered on the GPU, so zooming and pinching are
   continuous rather than tile-level steps. Markers are drawn as GPU
   circle layers (not DOM elements), so hundreds of them cost nothing
   per frame while the camera moves.
   ───────────────────────────────────────────────────────── */

import { loadScript, loadStyle, withTimeout } from "./load.js";

// Basemaps, tried in order. Stadia (Alidade Smooth Dark, Outdoors) is
// authorised by domain, so no key ships to the browser; localhost works too.
// OpenFreeMap Liberty needs no key. CARTO is the last resort for both; its
// light Voyager style is darkened with a CSS filter for the dark theme.
// `filter: false` means the style is shown as designed, with no CSS filter.
const STYLES = {
  dark: [
    { url: "https://tiles.stadiamaps.com/styles/alidade_smooth_dark.json", filter: false },
    { url: "https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json", filter: true },
    { url: "https://tiles.openfreemap.org/styles/liberty", filter: true },
  ],
  light: [
    { url: "https://tiles.stadiamaps.com/styles/outdoors.json", filter: false },
    { url: "https://tiles.openfreemap.org/styles/liberty", filter: false },
    { url: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json", filter: true },
  ],
};

// Layers that compete with the memorial markers: points of interest, road
// shields, airports, peaks, ski runs, footpaths, one-way arrows. They are
// removed from whichever basemap loads.
const BUSY_SOURCE_LAYERS = new Set(["poi", "aerodrome_label", "mountain_peak", "piste"]);
const BUSY_LAYER_ID = /(^|[-_])(poi|shield|aeroway|airport|cablecar|ski|path|peak|arrow)s?([-_]|$)/;

function quietStyle(style) {
  return {
    ...style,
    layers: style.layers.filter(
      (layer) => !BUSY_SOURCE_LAYERS.has(layer["source-layer"]) && !BUSY_LAYER_ID.test(layer.id),
    ),
  };
}

// Last resort: a plain background so the memorials still show and work.
const FALLBACK_STYLE = (theme) => ({
  version: 8,
  sources: {},
  layers: [
    {
      id: "background",
      type: "background",
      paint: { "background-color": theme === "light" ? "#e9e3d6" : "#2a3128" },
    },
  ],
});

const MARKER_THEME = {
  dark: {
    ring: "rgba(251, 247, 232, 0.84)",
    activeRing: "rgba(250, 244, 220, 0.76)",
    activeFill: "rgba(250, 244, 220, 0.14)",
  },
  light: {
    ring: "rgba(255, 255, 255, 0.92)",
    activeRing: "rgba(255, 255, 255, 0.9)",
    activeFill: "rgba(255, 255, 255, 0.22)",
  },
};

const SOURCE = "atlas-markers";
const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
const HIT_LAYER = "atlas-hit";

export async function createMapLibreEngine(container, options) {
  const { theme: initialTheme, cartoApiKey = "", onMarkerClick, onMoveStart, onMoveEnd, hoverTooltips } = options;

  await Promise.all([
    window.maplibregl ? Promise.resolve() : loadScript("/vendor/maplibre-gl.js"),
    loadStyle("/vendor/maplibre-gl.css"),
  ]);
  const maplibregl = window.maplibregl;
  if (!maplibregl) throw new Error("MapLibre failed to initialise");

  let theme = initialTheme;
  let markerData = { type: "FeatureCollection", features: [] };
  const styleCache = new Map();
  // Set when a basemap host refuses requests mid-session (quota, auth); its
  // styles are skipped from then on.
  const refusedHosts = new Set();

  async function resolveStyle(t) {
    if (styleCache.has(t)) return styleCache.get(t);
    for (const { url, filter } of STYLES[t] || STYLES.dark) {
      if (refusedHosts.has(new URL(url).hostname)) continue;
      try {
        const u = new URL(url);
        if (cartoApiKey && u.hostname.endsWith("cartocdn.com")) u.searchParams.set("key", cartoApiKey);
        const res = await withTimeout(fetch(u), 5000, "timed out");
        if (!res.ok) throw new Error(String(res.status));
        const style = await res.json();
        if (!Array.isArray(style?.layers)) throw new Error("not a style");
        const entry = { style: quietStyle(style), filter };
        styleCache.set(t, entry);
        return entry;
      } catch (err) {
        console.warn(`[map] basemap ${url} unavailable (${err.message}); trying the next one`);
      }
    }
    const fallback = { style: FALLBACK_STYLE(t), filter: false };
    styleCache.set(t, fallback);
    return fallback;
  }

  // Styles that are already themed render unfiltered; see .map-canvas in styles.css
  const applyBasemap = ({ filter }) => {
    container.dataset.basemapFilter = filter ? "on" : "off";
  };
  const initial = await resolveStyle(theme);
  applyBasemap(initial);

  const map = new maplibregl.Map({
    container,
    style: initial.style,
    center: [-88, 35.5],
    zoom: 3.4,
    minZoom: 2,
    maxZoom: 19,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    renderWorldCopies: false,
    fadeDuration: 120,
    maxTileCacheZoomLevels: 6,
    transformRequest: (url) => {
      if (!cartoApiKey) return undefined;
      try {
        const u = new URL(url);
        if (!u.hostname.endsWith("cartocdn.com")) return undefined;
        u.searchParams.set("key", cartoApiKey);
        return { url: u.toString() };
      } catch {
        return undefined;
      }
    },
  });

  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.scrollZoom.setWheelZoomRate(1 / 300);
  map.scrollZoom.setZoomRate(1 / 90);

  map.addControl(
    new maplibregl.NavigationControl({ showCompass: false, visualizePitch: false }),
    "top-right",
  );
  map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");

  const canvas = map.getCanvas();
  canvas.setAttribute("aria-label", "Map of memorial locations");
  canvas.setAttribute("aria-describedby", "map-help");
  canvas.setAttribute("role", "region");

  map.on("movestart", () => onMoveStart?.());
  map.on("moveend", () => onMoveEnd?.());
  map.on("error", (event) => {
    const error = event?.error;
    console.warn("[map]", error?.message || event);
    // A tile host that starts refusing requests (e.g. its free quota ran out)
    // is dropped for the rest of the visit, and the next basemap is loaded.
    if (![401, 402, 403, 429].includes(error?.status) || !error?.url) return;
    let host;
    try { host = new URL(error.url).hostname; } catch { return; }
    if (refusedHosts.has(host) || !Object.values(STYLES).flat().some((s) => new URL(s.url).hostname === host)) return;
    refusedHosts.add(host);
    styleCache.clear();
    const current = theme;
    resolveStyle(current).then((entry) => {
      if (theme !== current) return;
      applyBasemap(entry);
      map.setStyle(entry.style);
    });
  });

  /* ── Marker layers ─────────────────────────────────── */

  const paintFor = (t) => MARKER_THEME[t] || MARKER_THEME.dark;

  function ensureLayers() {
    if (!map.getSource(SOURCE)) {
      map.addSource(SOURCE, { type: "geojson", data: markerData });
    }
    const c = paintFor(theme);
    const radius = ["/", ["get", "size"], 2];
    const sortKey = ["get", "active"];

    const layers = [
      {
        id: "atlas-echo-3",
        filter: [">=", ["get", "count"], 4],
        paint: {
          "circle-radius": ["*", radius, 0.76],
          "circle-color": ["get", "echo3"],
          "circle-translate": [-2, -7],
          "circle-opacity": 0.78,
          "circle-stroke-width": 1,
          "circle-stroke-color": ["get", "echo3"],
          "circle-stroke-opacity": 0.44,
        },
      },
      {
        id: "atlas-echo-2",
        filter: [">=", ["get", "count"], 3],
        paint: {
          "circle-radius": ["*", radius, 0.84],
          "circle-color": ["get", "echo2"],
          "circle-translate": [6, -3],
          "circle-opacity": 0.78,
          "circle-stroke-width": 1,
          "circle-stroke-color": ["get", "echo2"],
          "circle-stroke-opacity": 0.44,
        },
      },
      {
        id: "atlas-echo-1",
        filter: [">=", ["get", "count"], 2],
        paint: {
          "circle-radius": ["*", radius, 0.92],
          "circle-color": ["get", "echo1"],
          "circle-translate": [-6, 4],
          "circle-opacity": 0.78,
          "circle-stroke-width": 1,
          "circle-stroke-color": ["get", "echo1"],
          "circle-stroke-opacity": 0.44,
        },
      },
      {
        id: "atlas-halo",
        filter: ["==", ["get", "active"], 1],
        paint: {
          "circle-radius": ["+", radius, 7],
          "circle-color": c.activeFill,
          "circle-stroke-width": 1,
          "circle-stroke-color": c.activeRing,
        },
      },
      {
        id: "atlas-core",
        layout: { "circle-sort-key": sortKey },
        paint: {
          "circle-radius": radius,
          "circle-color": ["get", "color"],
          "circle-opacity": 0.96,
          "circle-stroke-width": ["case", ["==", ["get", "active"], 1], 2.5, 2],
          "circle-stroke-color": c.ring,
        },
      },
      {
        id: HIT_LAYER,
        layout: { "circle-sort-key": sortKey },
        paint: {
          // Invisible, generous hit target — bigger for fingers
          "circle-radius": ["+", radius, hoverTooltips ? 6 : 14],
          "circle-color": "#000",
          "circle-opacity": 0,
        },
      },
    ];

    for (const layer of layers) {
      if (map.getLayer(layer.id)) {
        for (const [key, value] of Object.entries(layer.paint)) map.setPaintProperty(layer.id, key, value);
        continue;
      }
      map.addLayer({ type: "circle", source: SOURCE, ...layer });
    }
  }

  map.on("style.load", ensureLayers);

  /* ── Interaction ───────────────────────────────────── */

  function featureAt(point) {
    const tol = hoverTooltips ? 4 : 10;
    const features = map.queryRenderedFeatures(
      [[point.x - tol, point.y - tol], [point.x + tol, point.y + tol]],
      { layers: [HIT_LAYER] },
    );
    if (!features.length) return null;
    // Prefer the active marker, then the nearest one. Markers within a pixel
    // or two of each other (common when zoomed out) go to the bigger stack,
    // which is also the bigger circle, so repeated taps land on the same one.
    let best = null;
    let bestDist = Infinity;
    for (const f of features) {
      // Use the exact coordinates: rendered geometry is rounded to tile
      // precision (about a kilometre at low zoom), which made taps on
      // neighbouring markers pick one at random.
      const p = map.project([f.properties.lng, f.properties.lat]);
      const d = Math.hypot(p.x - point.x, p.y - point.y) - (f.properties.active ? 100 : 0);
      const tie = best && Math.abs(d - bestDist) < 2;
      if (tie ? f.properties.count > best.properties.count : d < bestDist) {
        best = f;
        bestDist = Math.min(d, bestDist);
      }
    }
    return best;
  }

  map.on("click", (event) => {
    const feature = featureAt(event.point);
    if (feature) onMarkerClick?.(feature.properties.gi);
  });

  // Repeated taps or clicks on a marker cycle through its stack; they must
  // not also zoom the map (double-click / double-tap zoom). Turn that
  // gesture off while the pointer is on a marker, and back on shortly after.
  let dblZoomTimer = 0;
  const suppressDoubleZoom = () => {
    map.doubleClickZoom.disable();
    clearTimeout(dblZoomTimer);
    dblZoomTimer = setTimeout(() => map.doubleClickZoom.enable(), 500);
  };
  map.on("mousedown", (event) => {
    if (featureAt(event.point)) suppressDoubleZoom();
  });
  map.on("touchstart", (event) => {
    if (event.points?.length === 1 && featureAt(event.point)) suppressDoubleZoom();
  });
  map.on("dblclick", (event) => {
    if (featureAt(event.point)) event.preventDefault();
  });

  const popup = hoverTooltips
    ? new maplibregl.Popup({
        closeButton: false,
        closeOnClick: false,
        className: "atlas-tooltip",
        offset: 14,
        maxWidth: "300px",
        anchor: "bottom",
      })
    : null;
  let hoveredGi = null;

  map.on("mousemove", (event) => {
    const feature = featureAt(event.point);
    canvas.style.cursor = feature ? "pointer" : "";
    if (!popup) return;
    if (!feature) {
      if (hoveredGi != null) popup.remove();
      hoveredGi = null;
      return;
    }
    const gi = feature.properties.gi;
    if (gi !== hoveredGi) {
      hoveredGi = gi;
      popup.setHTML(feature.properties.tooltip);
    }
    popup.setLngLat([feature.properties.lng, feature.properties.lat]).addTo(map);
  });
  canvas.addEventListener("mouseleave", () => {
    popup?.remove();
    hoveredGi = null;
  });
  map.on("movestart", () => {
    popup?.remove();
    hoveredGi = null;
  });

  /* ── Wait for the basemap ───────────────────────────── */

  await new Promise((resolve) => (map.isStyleLoaded() ? resolve() : map.once("style.load", resolve)));

  // Side panels slide over the map rather than resizing it (resizing a WebGL
  // canvas every frame stutters). `insets` is how much of each side they cover;
  // every camera move frames its target inside the uncovered area.
  let insets = { left: 0, right: 0 };
  let lastBottomInset = 0;
  let insetFrame = 0;
  const padding = (bottomInset = 0, base = 0) => {
    lastBottomInset = bottomInset;
    return { top: base, right: base + insets.right, left: base + insets.left, bottom: base + bottomInset };
  };

  /* ── Engine interface ──────────────────────────────── */

  return {
    kind: "maplibre",

    setTheme(next) {
      if (next === theme) return;
      theme = next;
      resolveStyle(next).then((entry) => {
        if (theme !== next) return;
        applyBasemap(entry);
        map.setStyle(entry.style);
      });
    },

    setMarkers(descriptors) {
      markerData = {
        type: "FeatureCollection",
        features: descriptors.map((d) => ({
          type: "Feature",
          geometry: { type: "Point", coordinates: [d.lng, d.lat] },
          properties: {
            gi: d.gi,
            lat: d.lat,
            lng: d.lng,
            color: d.color,
            echo1: d.echoes[0] || d.color,
            echo2: d.echoes[1] || d.color,
            echo3: d.echoes[2] || d.color,
            count: d.count,
            active: d.active ? 1 : 0,
            size: d.size,
            tooltip: d.tooltip,
          },
        })),
      };
      map.getSource(SOURCE)?.setData(markerData);
    },

    flyTo({ lat, lng, zoom, bottomInset = 0, mode = "fly", animate = true }) {
      const camera = { center: [lng, lat], zoom, padding: padding(bottomInset) };
      if (!animate) map.jumpTo(camera);
      else if (mode === "pan") map.easeTo({ ...camera, duration: 380 });
      else map.flyTo({ ...camera, duration: mode === "near" ? 650 : 1100, curve: 1.3 });
    },

    fitBounds({ south, west, north, east }, { maxZoom, pad = 40, bottomInset = 0, animate = true }) {
      map.fitBounds([[west, south], [east, north]], {
        padding: padding(bottomInset, pad),
        maxZoom,
        animate,
        duration: 700,
      });
    },

    /**
     * Panels covering the map's sides changed. Glides the view so what was in
     * the visible middle stays there, in step with the panel's CSS slide. If a
     * camera move starts in the same tick (selecting a memorial), that move
     * already frames with the new insets, so it is left alone.
     */
    setInsets({ left = 0, right = 0 } = {}, { duration = 240 } = {}) {
      if (left === insets.left && right === insets.right) return;
      insets = { left, right };
      cancelAnimationFrame(insetFrame);
      insetFrame = requestAnimationFrame(() => {
        if (map.isMoving()) return;
        map.easeTo({ padding: padding(lastBottomInset), duration, easing: easeOutCubic });
      });
    },

    /** Screen position (CSS px, relative to the map) of a coordinate. */
    project(lat, lng) {
      const p = map.project([lng, lat]);
      return { x: p.x, y: p.y };
    },

    isMoving: () => map.isMoving(),

    getZoom: () => map.getZoom(),
    getCenter() {
      const c = map.getCenter();
      return { lat: c.lat, lng: c.lng };
    },

    isVisible(lat, lng, { bottomInset = 0, margin = 0.12 } = {}) {
      const p = map.project([lng, lat]);
      const w = container.clientWidth - insets.left - insets.right;
      const h = container.clientHeight - bottomInset;
      const x = p.x - insets.left;
      return x > w * margin && x < w * (1 - margin) && p.y > h * margin && p.y < h * (1 - margin);
    },

    resize: () => map.resize(),
    focus: () => canvas.focus({ preventScroll: true }),
    keyboardTarget: canvas,
  };
}
