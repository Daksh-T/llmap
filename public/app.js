import { createMapLibreEngine } from "/js/map-maplibre.js";
import { buildLayout, proximityOrder, stackDisplayPosition } from "/js/layout.js";
import { buildHaystack, recordsEqual } from "/js/records.js";
import { applySearchShortcutHint, handleGlobalSearchShortcut } from "/js/search-shortcut.js";

/* ─────────────────────────────────────────────────────────
   LOCATING LEGACIES ATLAS
   ───────────────────────────────────────────────────────── */

/* ── Environment ──────────────────────────────────────── */

const mq = (query) => window.matchMedia?.(query) ?? { matches: false, addEventListener() {} };
const mobileMQ = mq("(max-width: 760px)");
const hoverMQ = mq("(hover: hover) and (pointer: fine)");
const reducedMotionMQ = mq("(prefers-reduced-motion: reduce)");

const isMobile = () => mobileMQ.matches;
const prefersReducedMotion = () => reducedMotionMQ.matches;

/* ── Map engine ───────────────────────────────────────
   MapLibre GL (see js/map-maplibre.js): GPU-rendered vector basemap and
   markers, with an automatic chain of free basemap providers.
   ───────────────────────────────────────────────────── */

const mapContainer = document.getElementById("map");
let engine = null;

let cartoApiKeyPromise = null;

function getCartoApiKey() {
  if (!cartoApiKeyPromise) {
    const request = fetch("/api/config")
      .then((res) => (res.ok ? res.json() : {}))
      .then((config) => (typeof config?.cartoApiKey === "string" ? config.cartoApiKey : ""))
      .catch(() => "");
    let timer;
    cartoApiKeyPromise = Promise.race([
      request,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(""), 2500);
      }),
    ]).finally(() => clearTimeout(timer));
  }
  return cartoApiKeyPromise;
}

function setMapMoving(moving) {
  // Hide the grain overlay while the map moves: it blends with every pixel
  // beneath it, which is costly to recomposite on each frame.
  clearTimeout(setMapMoving.timer);
  if (moving) document.body.classList.add("is-map-moving");
  else setMapMoving.timer = setTimeout(() => document.body.classList.remove("is-map-moving"), 120);
}

function createEngine() {
  return createMapLibreEngine(mapContainer, {
    theme: document.body.dataset.theme || "dark",
    hoverTooltips: hoverMQ.matches,
    getCartoApiKey,
    onMarkerClick: handleMarkerClick,
    onMoveStart: () => setMapMoving(true),
    onMoveEnd: () => {
      setMapMoving(false);
      if (recheckAfterMove) keepSelectedClearOfSheet();
    },
  });
}

function haversine(a, b) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/* ── State ────────────────────────────────────────────── */

const state = {
  records: [],
  filtered: [],
  selectedId: null,
  markerStacks: [],
  markerGroups: [],
  loaded: false,
};

const descriptionsState = {
  status: "idle", // "idle" | "loading" | "loaded" | "error"
  promise: null,
  byId: null,
};

const THEMES = ["dark", "light"];
const THEME_STORAGE_KEY = "llmap-theme";

/* ── Element refs ─────────────────────────────────────── */

const $ = (id) => document.getElementById(id);

const el = {
  app: $("app"),
  workspace: $("workspace"),
  cartograph: $("main"),
  mappedCount: $("mapped-count"),
  institutionCount: $("institution-count"),
  fetchedAt: $("fetched-at"),
  featureCard: $("feature-card"),
  resultsList: $("results-list"),
  resultsNote: $("results-note"),
  searchFields: $("search-fields"),
  searchInput: $("search-input"),
  searchShortcutHint: $("search-shortcut-hint"),
  typeFilter: $("type-filter"),
  topbarControls: document.querySelector(".topbar-controls"),
  themeToggle: document.querySelector(".theme-toggle"),
  themeDarkBtn: $("theme-dark-btn"),
  themeLightBtn: $("theme-light-btn"),
  srStatus: $("sr-status"),
  // Ledger
  ledger: $("ledger"),
  ledgerToggle: $("ledger-toggle"),
  // Mobile search
  mobileSearchBtn: $("mobile-search-btn"),
  searchSheet: $("search-sheet"),
  searchSheetFields: $("search-sheet-fields"),
  searchSheetTheme: $("search-sheet-theme"),
  searchSheetResults: $("search-sheet-results"),
  searchSheetClose: $("search-sheet-close"),
  filterChip: $("filter-chip"),
  filterChipOpen: $("filter-chip-open"),
  filterChipClear: $("filter-chip-clear"),
  // Modals
  instModal: $("inst-modal"), instList: $("inst-list"),
  instSearch: $("inst-search"), instClose: $("inst-close"), instBackdrop: $("inst-backdrop"),
  catalog: $("catalog"), catalogGrid: $("catalog-grid"),
  catalogSearch: $("catalog-search"), catalogClose: $("catalog-close"),
  catalogCount: $("catalog-count"),
  // Dossier
  dossier: $("dossier"), dossierScroll: document.querySelector(".dossier-scroll"),
  dossierHandle: $("dossier-handle"),
  dossierExpand: $("dossier-expand"),
  dossierClose: $("dossier-close"),
  dossierGrabber: $("dossier-grabber"),
  dossierGrabberLabel: $("dossier-grabber-label"),
};

/* ── Type colours ─────────────────────────────────────── */

const COLOURS = [
  "#e8903a","#e86464","#5ab8e0","#72c47a",
  "#c47ecf","#e0c04a","#50c8a8","#e07898",
  "#7898e0","#d4784a",
];
const _cc = new Map();
function typeColor(t) {
  if (!t) return COLOURS[0];
  if (_cc.has(t)) return _cc.get(t);
  let h = 0;
  for (let i = 0; i < t.length; i++) h = (Math.imul(31, h) + t.charCodeAt(i)) | 0;
  const c = COLOURS[Math.abs(h) % COLOURS.length];
  _cc.set(t, c);
  return c;
}

/* ── Helpers ──────────────────────────────────────────── */

function esc(v) {
  return String(v)
    .replaceAll("&","&amp;").replaceAll("<","&lt;")
    .replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;");
}

function fmtDate(v) {
  return new Date(v).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function safeRecordId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function isTypingTarget(target) {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(target.tagName);
}

const NEW_TAB_NOTE = `<span class="visually-hidden"> (opens in a new tab)</span>`;

const FILTER_ANNOUNCE_DELAY = 400;
const DIALOG_FILTER_ANNOUNCE_DELAY = 400;
const ARROW_SELECT_ANNOUNCE_DELAY = 400;

let announceTimer = 0;
let announceFrame = 0;
function cancelAnnouncement() {
  clearTimeout(announceTimer);
  cancelAnimationFrame(announceFrame);
  announceTimer = 0;
  announceFrame = 0;
}
function announce(message, delay = 0) {
  cancelAnnouncement();
  if (!el.srStatus || !message) return;
  announceTimer = setTimeout(() => {
    announceTimer = 0;
    // Clear first so repeating the same message is still announced
    el.srStatus.textContent = "";
    announceFrame = requestAnimationFrame(() => {
      announceFrame = 0;
      el.srStatus.textContent = message;
    });
  }, delay);
}

/* ── Theme ────────────────────────────────────────────── */

function readStoredTheme() {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStoredTheme(theme) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {}
}

function syncThemeButtons(theme) {
  [el.themeDarkBtn, el.themeLightBtn].forEach((button) => {
    if (!button) return;
    const active = button.dataset.themeValue === theme;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  });
}

function applyTheme(theme, { persist = true } = {}) {
  if (!THEMES.includes(theme)) return;
  if (persist) writeStoredTheme(theme);
  document.body.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  syncThemeButtons(theme);
  engine?.setTheme(theme);
}

function resolveInitialTheme() {
  const storedTheme = readStoredTheme();
  if (THEMES.includes(storedTheme)) return storedTheme;
  return mq("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

/* ═══════════════════════════════════════════════════════
   DIALOGS  (focus trap, inert background, focus return)
   ═══════════════════════════════════════════════════════ */

const dialogStack = [];
const BACKGROUND = () => [el.app, el.dossier, el.searchSheet, el.catalog, el.instModal];
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function canReceiveFocus(node) {
  if (!(node instanceof HTMLElement) || !node.isConnected) return false;
  if (node === document.body || node === document.documentElement) return false;
  if (node.closest("[hidden], [inert]")) return false;
  if (node.offsetParent === null && getComputedStyle(node).position !== "fixed") return false;
  return true;
}

function syncInert() {
  const top = dialogStack[dialogStack.length - 1]?.dialog ?? null;
  for (const node of BACKGROUND()) {
    if (!node) continue;
    const hiddenDossier = node === el.dossier && el.dossier.classList.contains("is-hidden");
    if (hiddenDossier || (top && node !== top)) node.setAttribute("inert", "");
    else node.removeAttribute("inert");
  }
}

/*
 * The topbar's "An interface over locatinglegacies.org" line is for the
 * first look at the map: it steps aside while any panel or dialog is open
 * and returns once they are all closed.
 */
function syncPanelsOpen() {
  const ledgerOpen = !isMobile() && !el.ledger.classList.contains("is-collapsed");
  const dossierOpen = !el.dossier.classList.contains("is-hidden");
  document.body.classList.toggle("has-open-panel", ledgerOpen || dossierOpen || dialogStack.length > 0);
}

function openDialog(dialog, { initialFocus, onClose, manageHidden = true } = {}) {
  if (dialogStack.some((d) => d.dialog === dialog)) return;
  const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  dialogStack.push({ dialog, returnFocus, onClose, manageHidden });
  if (manageHidden) dialog.removeAttribute("hidden");
  syncInert();
  syncPanelsOpen();
  requestAnimationFrame(() => (initialFocus || dialog.querySelector(FOCUSABLE))?.focus({ preventScroll: true }));
}

function closeDialog(dialog, { restoreFocus = true, runOnClose = true } = {}) {
  const index = dialogStack.findIndex((d) => d.dialog === dialog);
  if (index < 0) return null;
  const [entry] = dialogStack.splice(index, 1);
  if (entry.manageHidden) dialog.setAttribute("hidden", "");
  syncInert();
  syncPanelsOpen();
  if (runOnClose) entry.onClose?.();
  if (restoreFocus) {
    if (canReceiveFocus(entry.returnFocus)) {
      entry.returnFocus.focus({ preventScroll: true });
    } else {
      const nextTop = dialogStack[dialogStack.length - 1]?.dialog ?? null;
      if (nextTop) {
        const target =
          nextTop === el.dossier
            ? $("record-title") || el.dossierClose
            : nextTop.querySelector(FOCUSABLE);
        if (canReceiveFocus(target)) target.focus({ preventScroll: true });
      }
    }
  }
  return entry;
}

const isDialogOpen = (dialog) => dialogStack.some((d) => d.dialog === dialog);

document.addEventListener("keydown", (event) => {
  const top = dialogStack[dialogStack.length - 1];
  if (!top) return;

  if (event.key === "Escape") {
    event.preventDefault();
    if (top.dialog === el.dossier) closeDetails();
    else closeDialog(top.dialog);
    return;
  }

  if (event.key === "Tab") {
    const items = [...top.dialog.querySelectorAll(FOCUSABLE)].filter(
      (node) => node.offsetParent !== null || node === document.activeElement,
    );
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (!top.dialog.contains(document.activeElement)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    } else if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
});

/* ═══════════════════════════════════════════════════════
   MAP MARKERS  (proximity-grouped stacks with cycling)
   ═══════════════════════════════════════════════════════ */

// Stacks and campuses are fixed by real distance (see js/layout.js), so the
// map never regroups as it zooms; markers glide and grow instead.

function stackOf(rec) {
  return state.markerStacks.find((s) => s.members.includes(rec)) ?? null;
}

// Where a record is drawn at a zoom (default: the current one)
function displayPosition(rec, zoom = engine?.getZoom() ?? 16) {
  const stack = stackOf(rec);
  return stack ? stackDisplayPosition(stack, zoom) : { lat: Number(rec.lat), lng: Number(rec.lng) };
}

function getMarkerBaseRecord(records) {
  return records.find((rec) => rec.id === state.selectedId) ?? records[0];
}

function markerDescriptor(records, gi) {
  const base = getMarkerBaseRecord(records);
  const active = records.some((rec) => rec.id === state.selectedId);
  const size = records.length === 1 ? (active ? 20 : 14) : (active ? 17 : 13);
  return {
    gi,
    stack: state.markerStacks[gi],
    color: typeColor(base.type),
    // One ring segment per memorial, in cycling order, so a tap visibly advances the lit one
    ring: records.length > 1 ? records.map((r) => typeColor(r.type)) : null,
    current: active ? records.indexOf(base) : -1,
    count: records.length,
    active,
    size,
    label: records.length > 1 ? `${base.title} and ${records.length - 1} more` : base.title,
    tooltip: markerTooltip(records),
  };
}

function markerTooltip(records) {
  const base = getMarkerBaseRecord(records);
  const loc = base.label || base.place || base.spatial || "Mapped memorial";
  const index = records.findIndex((r) => r.id === state.selectedId);
  const overlapNote = records.length < 2 ? ""
    : index >= 0 ? `<br>${index + 1} of ${records.length} here`
    : `<br>${records.length} memorials here`;
  return `<strong>${esc(base.title)}</strong>${esc(loc)}${overlapNote}`;
}

function nextMarkerRecord(records) {
  if (records.length === 1) return records[0];
  const currentIndex = records.findIndex((rec) => rec.id === state.selectedId);
  if (currentIndex < 0) return records[0];
  return records[(currentIndex + 1) % records.length];
}

function handleMarkerClick(gi) {
  const records = state.markerGroups[gi];
  if (!records) return;
  const next = nextMarkerRecord(records);
  // First tap flies to the stack; cycling within it stays put unless the
  // details sheet has grown over the marker.
  const alreadyHere = records.some((r) => r.id === state.selectedId);
  selectRecord(next.id, { pan: alreadyHere ? "if-hidden" : true });
}

function renderMarkers() {
  engine?.setMarkers(state.markerGroups.map(markerDescriptor));
}

function boundsOf(records) {
  let south = 90, north = -90, west = 180, east = -180;
  for (const r of records) {
    const lat = Number(r.lat), lng = Number(r.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    south = Math.min(south, lat); north = Math.max(north, lat);
    west = Math.min(west, lng); east = Math.max(east, lng);
  }
  return south <= north ? { south, west, north, east } : null;
}

function fitToRecords(records, { animate = true } = {}) {
  if (!engine || !records.length) return;
  const bounds = boundsOf(records);
  if (!bounds) return;
  const diagKm = haversine({ lat: bounds.south, lng: bounds.west }, { lat: bounds.north, lng: bounds.east }) / 1000;
  const maxZoom = diagKm < 5 ? 15 : diagKm < 50 ? 13 : diagKm < 300 ? 10 : 7;
  engine.fitBounds(bounds, {
    maxZoom,
    pad: isMobile() ? 36 : 48,
    bottomInset: sheetInset(),
    animate: animate && !prefersReducedMotion(),
  });
}

function rebuildMarkers(fitView = false) {
  state.markerStacks = buildLayout(state.filtered);
  state.markerGroups = state.markerStacks.map((s) => s.members);
  renderMarkers();
  if (fitView) fitToRecords(state.filtered);
}

function getSelectionZoom(rec) {
  const distances = state.filtered
    .filter((entry) => entry.id !== rec.id)
    .map((entry) => haversine(rec, entry))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);

  const nearest = distances[0] ?? Number.POSITIVE_INFINITY;
  const nearby250m = distances.filter((d) => d <= 250).length;
  const nearby1km = distances.filter((d) => d <= 1000).length;
  const nearby5km = distances.filter((d) => d <= 5000).length;
  const nearby25km = distances.filter((d) => d <= 25000).length;

  // 512px-tile zoom levels (shared by both map engines)
  if (nearby250m >= 3 || nearest <= 120) return 16;
  if (nearby1km >= 4 || nearest <= 800) return 15;
  if (nearby5km >= 5 || nearest <= 3500) return 14;
  if (nearby25km >= 7 || nearest <= 12000) return 12;
  return 10;
}

/* ═══════════════════════════════════════════════════════
   DOSSIER: RECORD VIEW
   ═══════════════════════════════════════════════════════ */

const DESC_LIMIT = 380;
const imageDimensions = new Map();

function measureImageFrame(naturalWidth, naturalHeight, containerWidth) {
  const ratio = naturalWidth / naturalHeight;
  const vh = window.innerHeight || 900;
  // On phones the card is a bottom sheet — keep the photo from eating it.
  const scale = isMobile() ? 0.55 : 1;
  const aspect = ratio < 0.85 ? "portrait" : ratio > 1.15 ? "landscape" : "square";
  const maxHeight =
    aspect === "portrait"
      ? Math.min(450, vh * 0.54 * scale)
      : aspect === "landscape"
        ? Math.min(300, vh * 0.38 * scale)
        : Math.min(360, vh * 0.46 * scale);
  const naturalHeightAtWidth = containerWidth / ratio;
  return {
    aspect,
    targetHeight: Math.round(Math.min(naturalHeightAtWidth, maxHeight)),
  };
}

function prefetchAdjacentImages(recordId) {
  const idx = state.filtered.findIndex((entry) => entry.id === recordId);
  if (idx < 0) return;
  for (const neighbor of [state.filtered[idx + 1], state.filtered[idx - 1]]) {
    const url = neighbor?.image;
    if (!url || imageDimensions.has(url)) continue;
    const probe = new Image();
    probe.decoding = "async";
    probe.onload = () => {
      if (probe.naturalWidth && probe.naturalHeight) {
        imageDimensions.set(url, { width: probe.naturalWidth, height: probe.naturalHeight });
      }
    };
    probe.src = url;
  }
}

function renderFeature(rec) {
  if (el.dossierScroll) el.dossierScroll.scrollTop = 0;

  if (!rec) {
    el.featureCard.innerHTML = `
      <div class="record-empty">
        <span class="record-empty-glyph" aria-hidden="true">&#9670;</span>
        <p>Select a memorial to examine its archival record.</p>
      </div>`;
    return;
  }

  const recordId = safeRecordId(rec.id);
  if (recordId == null) {
    el.featureCard.innerHTML = `
      <div class="record-empty" role="alert">
        <span class="record-empty-glyph" aria-hidden="true">&#9888;</span>
        <p>This record has an invalid identifier and cannot be displayed safely.</p>
      </div>`;
    return;
  }

  const place = rec.place || rec.label || rec.spatial || "—";
  const showInstitution = rec.spatial && place !== rec.spatial;
  const typeValues = rec.types?.length ? rec.types : (rec.type ? [rec.type] : []);
  const contextValues = rec.contexts?.length ? rec.contexts : (rec.scope ? [rec.scope] : []);
  const periodValues = rec.periods?.length ? rec.periods : (rec.temporal ? [rec.temporal] : []);
  const fullDesc = rec.description
    || (descriptionsState.status === "error"
      ? "Description is currently unavailable. Open the source record for full details."
      : descriptionsState.status !== "loaded"
        ? "Loading description…"
        : "No public description was provided in the source record.");
  const clipped  = Boolean(rec.description) && fullDesc.length > DESC_LIMIT;
  const preview  = clipped ? fullDesc.slice(0, DESC_LIMIT).trimEnd() + "…" : fullDesc;

  const cachedDim = rec.image ? imageDimensions.get(rec.image) : null;
  const cachedFrame = cachedDim
    ? measureImageFrame(cachedDim.width, cachedDim.height, el.dossierScroll?.clientWidth || 365)
    : null;
  const img = rec.image
    ? `<div class="record-img-wrap${cachedFrame ? " is-ready" : ""}"${cachedFrame ? ` data-aspect="${cachedFrame.aspect}"` : ""}><img class="record-img" src="${esc(rec.image)}" alt="Photograph: ${esc(rec.title)}" decoding="async"${cachedDim ? ` width="${cachedDim.width}" height="${cachedDim.height}"` : ""} /></div>`
    : "";

  const typeBadge = typeValues.length
    ? `<div class="record-type-badge">
         <span class="record-type-dot" style="background:${typeColor(rec.type)}" aria-hidden="true"></span>
         <span class="record-type-name"><span class="visually-hidden">Type: </span>${esc(typeValues.join(" · "))}</span>
       </div>`
    : "";

  const fields = [
    { l: "Location",    v: esc(place) },
    rec.classification ? { l: "Legacies Classification", v: esc(rec.classification) } : null,
    contextValues.length ? { l: "Memorial Context", v: esc(contextValues.join(" · ")) } : null,
    periodValues.length ? { l: "Period", v: esc(periodValues.join(" · ")) } : null,
    showInstitution ? { l: "Institution", v: esc(rec.spatial) } : null,
  ].filter(Boolean).map(
    ({ l, v }) =>
      `<div class="detail-field"><dt class="detail-label">${l}</dt><dd class="detail-value">${v}</dd></div>`,
  ).join("");

  const people = rec.people?.length
    ? `<div class="detail-field">
         <dt class="detail-label">Memorialized</dt>
         <dd>
           <ul class="detail-people">
             ${rec.people.map((p) => `<li class="detail-person">${esc(p)}</li>`).join("")}
           </ul>
         </dd>
       </div>`
    : "";

  el.featureCard.innerHTML = `
    ${img}
    <div class="record-body">
      <span class="record-eyebrow">#${recordId}</span>
      ${typeBadge}
      <h2 class="record-title" id="record-title" tabindex="-1">${esc(rec.title)}</h2>
      <p class="record-desc" id="feat-desc">${esc(preview)}</p>
      ${clipped ? `<button class="record-expand" id="feat-expand" type="button" aria-expanded="false" aria-controls="feat-desc">Show full description <span aria-hidden="true">&rarr;</span></button>` : ""}
      <div class="record-divider" aria-hidden="true"></div>
      <dl class="record-details">
        ${fields}
        ${people}
      </dl>
      <div class="record-actions">
        <a class="record-link primary" href="${esc(rec.itemUrl)}" target="_blank" rel="noopener">Open source record${NEW_TAB_NOTE}</a>
        <a class="record-link subtle" href="/memorials/${recordId}">Permalink</a>
      </div>
    </div>`;

  el.dossier.setAttribute("aria-label", `Memorial details: ${rec.title}`);

  // Smoothly adapt image container height and fade image in without jarring text jumps
  const imgWrap = el.featureCard.querySelector(".record-img-wrap");
  const imgEl = imgWrap?.querySelector(".record-img");
  if (imgWrap && imgEl) {
    const revealLoaded = (animateHeight) => {
      if (!imgEl.naturalWidth || !imgEl.naturalHeight) return;
      imageDimensions.set(rec.image, { width: imgEl.naturalWidth, height: imgEl.naturalHeight });
      const { aspect, targetHeight } = measureImageFrame(
        imgEl.naturalWidth,
        imgEl.naturalHeight,
        imgWrap.clientWidth || el.dossierScroll?.clientWidth || 365,
      );
      imgWrap.dataset.aspect = aspect;

      if (!animateHeight || prefersReducedMotion()) {
        imgWrap.classList.add("is-ready", "is-loaded");
        return;
      }

      const startHeight = imgWrap.offsetHeight;
      if (Math.abs(startHeight - targetHeight) < 2) {
        imgWrap.classList.add("is-ready", "is-loaded");
        return;
      }

      imgWrap.style.height = `${startHeight}px`;
      void imgWrap.offsetHeight;
      imgWrap.style.height = `${targetHeight}px`;
      imgWrap.classList.add("is-loaded");
      imgWrap.addEventListener(
        "transitionend",
        (event) => {
          if (event.propertyName !== "height") return;
          imgWrap.classList.add("is-ready");
          imgWrap.style.height = "";
        },
        { once: true },
      );
    };

    if (imgEl.complete && imgEl.naturalWidth > 0) {
      revealLoaded(false);
    } else {
      imgEl.addEventListener("load", () => revealLoaded(!cachedFrame), { once: true });
      imgEl.addEventListener("error", () => imgWrap.classList.add("is-error"), { once: true });
    }
  }

  prefetchAdjacentImages(recordId);

  // Expand / collapse
  if (clipped) {
    const btn = $("feat-expand"), desc = $("feat-desc");
    let open = false;
    btn.addEventListener("click", () => {
      open = !open;
      desc.textContent = open ? fullDesc : preview;
      btn.setAttribute("aria-expanded", String(open));
      btn.innerHTML = open
        ? `Show less <span aria-hidden="true">&larr;</span>`
        : `Show full description <span aria-hidden="true">&rarr;</span>`;
    });
  }
}

/* ── Dossier visibility (side panel / bottom sheet) ───── */

function syncDossierDialogAttrs(open = !el.dossier.classList.contains("is-hidden")) {
  if (open && isMobile()) {
    el.dossier.setAttribute("role", "dialog");
    el.dossier.setAttribute("aria-modal", "true");
  } else {
    el.dossier.removeAttribute("role");
    el.dossier.removeAttribute("aria-modal");
  }
}

function setDossierOpen(open) {
  el.dossier.classList.toggle("is-hidden", !open);
  if (!open) setDossierExpanded(false);
  document.body.classList.toggle("has-dossier", open);
  syncDossierDialogAttrs(open);

  if (open && isMobile()) {
    if (!isDialogOpen(el.dossier)) {
      openDialog(el.dossier, {
        initialFocus: $("record-title") || el.dossierClose,
        manageHidden: false,
      });
    } else {
      syncInert();
      syncPanelsOpen();
      if (!el.dossier.contains(document.activeElement)) {
        requestAnimationFrame(() => ($("record-title") || el.dossierClose)?.focus({ preventScroll: true }));
      }
    }
  } else {
    if (isDialogOpen(el.dossier)) {
      closeDialog(el.dossier, { restoreFocus: false, runOnClose: false });
    }
    el.dossier.toggleAttribute("inert", !open);
    syncInert();
    syncPanelsOpen();
  }
  syncPanelInsets();
}

/*
 * Desktop panels slide over the map (a transform, which is cheap) instead of
 * squeezing it, so the map never resizes mid-animation. The map is told how
 * much of each side is covered, and overlay controls move out of the way.
 */
function syncPanelInsets({ duration, rightWidth } = {}) {
  const desktop = !isMobile();
  const left = desktop && !el.ledger.classList.contains("is-collapsed") ? el.ledger.offsetWidth : 0;
  const right = desktop && !el.dossier.classList.contains("is-hidden")
    ? (rightWidth ?? (parseFloat(el.dossier.style.width) || el.dossier.offsetWidth))
    : 0;
  el.workspace.style.setProperty("--ledger-offset", `${left}px`);
  el.workspace.style.setProperty("--dossier-offset", `${right}px`);
  if (prefersReducedMotion()) duration = 0;
  engine?.setInsets({ left, right }, duration == null ? undefined : { duration });
}

/*
 * The mobile sheet's height settles only after its photo and text load, so
 * the first camera move can leave the marker under it. When the sheet
 * resizes, nudge the map if (and only if) the selected marker is now hidden.
 * If the map is mid-flight, check again once it lands.
 */
let recheckAfterMove = false;
function keepSelectedClearOfSheet() {
  if (!isMobile() || !engine || state.selectedId == null) return;
  // Expanded or being dragged: the reader is reading, leave the map alone
  if (el.dossier.classList.contains("is-expanded") || el.dossier.classList.contains("is-dragging")) return;
  if (engine.isMoving()) { recheckAfterMove = true; return; }
  recheckAfterMove = false;
  const rec = state.records.find((r) => r.id === state.selectedId);
  if (rec) smartFlyTo(rec, { onlyIfHidden: true });
}
if ("ResizeObserver" in window) {
  let timer = 0;
  new ResizeObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(keepSelectedClearOfSheet, 120);
  }).observe(el.dossier);
}

function setDossierExpanded(expanded) {
  el.dossier.classList.toggle("is-expanded", expanded);
  el.dossierGrabber.setAttribute("aria-expanded", String(expanded));
  el.dossierGrabberLabel.textContent = expanded ? "Collapse details" : "Expand details";
}

/* ═══════════════════════════════════════════════════════
   LEDGER
   ═══════════════════════════════════════════════════════ */

let resultsDirty = false;
let resultsButtonsById = new Map();
let resultsButtons = [];
let activeResultButton = null;

function isResultsVisible() {
  return isMobile()
    ? isDialogOpen(el.searchSheet)
    : !el.ledger.classList.contains("is-collapsed");
}

function flushResults() {
  if (resultsDirty && isResultsVisible()) renderResults();
}

function setLedgerOpen(open) {
  el.ledger.classList.toggle("is-collapsed", !open);
  el.ledgerToggle.setAttribute("aria-expanded", String(open));
  // A collapsed (off-screen) index must not keep focusable children
  el.ledger.toggleAttribute("inert", !open && !isMobile());
  if (open) flushResults();
  syncPanelsOpen();
  syncPanelInsets();
}

function scrollToActive(block = "nearest") {
  const active = activeResultButton;
  if (!(active instanceof HTMLElement) || !active.isConnected) return;
  active.scrollIntoView({ block, behavior: prefersReducedMotion() ? "auto" : "smooth" });
}

// Full re-render — called only when the filtered data set changes
function renderResults() {
  const isFiltered = state.filtered.length !== state.records.length;
  const count = state.filtered.length;
  el.resultsNote.textContent = isFiltered
    ? `${count} result${count === 1 ? "" : "s"}`
    : `${count} memorials`;

  if (!isResultsVisible()) {
    resultsDirty = true;
    return;
  }

  resultsDirty = false;
  resultsButtonsById.clear();
  resultsButtons = [];
  activeResultButton = null;

  if (!count) {
    el.resultsList.innerHTML = `<li class="ledger-empty">No memorials match. Try a different search or type.</li>`;
    return;
  }

  el.resultsList.innerHTML = state.filtered.map((r) => {
    const recordId = safeRecordId(r.id);
    if (recordId == null) return "";
    const active = r.id === state.selectedId;
    const tags = [
      r.type && `<span class="entry-tag entry-tag--type" style="--tag-color:${typeColor(r.type)}">${esc(r.type)}</span>`,
      r.spatial && `<span class="entry-tag">${esc(r.spatial)}</span>`,
    ].filter(Boolean);
    return `
      <li>
        <button class="ledger-entry${active ? " is-active" : ""}" type="button" data-id="${recordId}"${active ? ` aria-current="true"` : ""}>
          <span class="entry-title">${esc(r.title)}</span>
          <span class="entry-loc">${esc(r.label || r.place || r.spatial || "—")}</span>
          <span class="entry-tags">${tags.join("")}</span>
        </button>
      </li>`;
  }).join("");

  for (let li = el.resultsList.firstElementChild; li; li = li.nextElementSibling) {
    const button = li.firstElementChild;
    if (!button || !button.classList.contains("ledger-entry")) continue;
    const id = Number(button.dataset.id);
    resultsButtonsById.set(id, button);
    resultsButtons.push(button);
    if (id === state.selectedId) activeResultButton = button;
  }
}

// Lightweight highlight update — updates only previous and next active buttons
function updateResultsHighlight() {
  if (resultsDirty) return;
  const next = state.selectedId == null ? null : (resultsButtonsById.get(state.selectedId) ?? null);
  if (activeResultButton === next) return;
  if (activeResultButton) {
    activeResultButton.classList.remove("is-active");
    activeResultButton.removeAttribute("aria-current");
  }
  if (next) {
    next.classList.add("is-active");
    next.setAttribute("aria-current", "true");
  }
  activeResultButton = next;
}

el.resultsList.addEventListener("click", (event) => {
  const button = event.target.closest?.(".ledger-entry");
  if (!button) return;
  const id = Number(button.dataset.id);
  if (isMobile() && isDialogOpen(el.searchSheet)) {
    // Picking from the search sheet: close it, then show the card + fly.
    closeDialog(el.searchSheet, { restoreFocus: false });
    selectRecord(id, { pan: true, focusDetails: true });
    return;
  }
  selectRecord(id, { pan: true });
});

// Arrow keys move through the index like a list
el.resultsList.addEventListener("keydown", (event) => {
  const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
  if (!keys.includes(event.key)) return;
  if (!resultsButtons.length) return;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !active.classList.contains("ledger-entry") || !el.resultsList.contains(active)) return;
  event.preventDefault();
  const target =
    event.key === "Home" ? resultsButtons[0]
    : event.key === "End" ? resultsButtons[resultsButtons.length - 1]
    : event.key === "ArrowDown" ? (active.parentElement?.nextElementSibling?.firstElementChild ?? active)
    : (active.parentElement?.previousElementSibling?.firstElementChild ?? active);
  if (!(target instanceof HTMLElement) || !target.classList.contains("ledger-entry")) return;
  target.focus();
  // On desktop, moving through the list previews each memorial on the map
  const nextId = Number(target.dataset.id);
  if (!isMobile() && (target !== active || nextId !== state.selectedId)) {
    selectRecord(nextId, { pan: true, announceDelay: ARROW_SELECT_ANNOUNCE_DELAY });
  }
});

/* ═══════════════════════════════════════════════════════
   SELECTION + FILTERING
   ═══════════════════════════════════════════════════════ */

// Height of the map covered by the mobile bottom sheet
function sheetInset() {
  if (!isMobile() || el.dossier.classList.contains("is-hidden")) return 0;
  // Use layout size, not the on-screen rect: the sheet may still be sliding in.
  const sheetTop = window.innerHeight - el.dossier.offsetHeight;
  const mapRect = mapContainer.getBoundingClientRect();
  return Math.max(0, Math.round(Math.min(mapRect.bottom, window.innerHeight) - sheetTop));
}

function smartFlyTo(rec, { onlyIfHidden = false } = {}) {
  if (!engine) return;
  const targetZoom = getSelectionZoom(rec);
  const currentZoom = engine.getZoom();
  const { lat, lng } = displayPosition(rec, Math.max(currentZoom, targetZoom));
  const bottomInset = sheetInset();

  if (prefersReducedMotion()) {
    engine.flyTo({ lat, lng, zoom: Math.max(currentZoom, targetZoom), bottomInset, animate: false });
    return;
  }

  if (onlyIfHidden) {
    if (!engine.isVisible(lat, lng, { bottomInset, margin: 0.06 })) {
      engine.flyTo({ lat, lng, zoom: currentZoom, bottomInset, mode: "pan", animate: !prefersReducedMotion() });
    }
    return;
  }

  // Already zoomed in and point is comfortably visible — gentle pan
  if (engine.isVisible(lat, lng, { bottomInset }) && currentZoom >= targetZoom - 1) {
    engine.flyTo({ lat, lng, zoom: currentZoom, bottomInset, mode: "pan" });
    return;
  }

  // Nearby: moderate fly
  const dist = haversine(engine.getCenter(), { lat, lng });
  if (dist < 8000 && currentZoom >= targetZoom - 3) {
    engine.flyTo({ lat, lng, zoom: Math.max(currentZoom, targetZoom), bottomInset, mode: "near" });
    return;
  }

  // Distant — full fly
  engine.flyTo({ lat, lng, zoom: targetZoom, bottomInset, mode: "fly" });
}

function selectRecord(id, { pan = false, focusDetails = false, quiet = false, announceDelay = 0, updateUrl = true } = {}) {
  const normalizedId = id == null ? null : safeRecordId(id);
  const prevId = state.selectedId;
  const rec =
    normalizedId == null
      ? null
      : state.filtered.find((r) => r.id === normalizedId) || state.records.find((r) => r.id === normalizedId);
  state.selectedId = rec?.id ?? null;
  renderFeature(rec ?? null);
  updateResultsHighlight();
  renderMarkers();

  if (rec) {
    ensureDescriptions();
    setDossierOpen(true);
    if (!isMobile()) {
      const wasCollapsed = el.ledger.classList.contains("is-collapsed");
      setLedgerOpen(true);
      if (wasCollapsed) setTimeout(scrollToActive, 260);
      else scrollToActive();
    }
    if (!quiet) announce(`Showing details for ${rec.title}`, announceDelay);
    if (focusDetails) {
      $("record-title")?.focus({ preventScroll: true });
    }
  } else {
    if (!quiet) cancelAnnouncement();
    setDossierOpen(false);
  }

  if (pan && rec) {
    // Let the bottom sheet lay out first so the offset is right
    const opts = { onlyIfHidden: pan === "if-hidden" };
    if (isMobile()) requestAnimationFrame(() => smartFlyTo(rec, opts));
    else smartFlyTo(rec, opts);
  }

  if (updateUrl) syncUrl();
}

function isLedgerEntryFocusable(entry) {
  return Boolean(
    entry &&
    entry.offsetParent !== null &&
    !el.ledger.classList.contains("is-collapsed") &&
    !el.ledger.inert,
  );
}

function closeDetails() {
  const id = state.selectedId;
  const returnFocus = dialogStack.find((d) => d.dialog === el.dossier)?.returnFocus ?? null;
  selectRecord(null);
  // Return focus to where the record lives in the index, a visible trigger, mobile search, map, or index toggle
  const entry = !resultsDirty && id != null ? (resultsButtonsById.get(id) ?? null) : null;
  if (isLedgerEntryFocusable(entry) && canReceiveFocus(entry)) {
    entry.focus({ preventScroll: true });
    return;
  }
  if (canReceiveFocus(returnFocus)) {
    returnFocus.focus({ preventScroll: true });
    return;
  }
  if (canReceiveFocus(el.mobileSearchBtn)) {
    el.mobileSearchBtn.focus({ preventScroll: true });
    return;
  }
  if (engine?.keyboardTarget) {
    engine.focus();
    if (document.activeElement === engine.keyboardTarget) return;
  }
  if (canReceiveFocus(el.ledgerToggle)) {
    el.ledgerToggle.focus({ preventScroll: true });
  }
}

function currentQuery() {
  return el.searchInput.value.trim();
}

let hasActiveFilters = false;
let searchInputTimer = 0;

function applyFilters({ fit = true, silent = false, announceDelay = FILTER_ANNOUNCE_DELAY } = {}) {
  clearTimeout(searchInputTimer);
  searchInputTimer = 0;
  const q = currentQuery().toLowerCase();
  const t = el.typeFilter.value;
  const isFiltered = Boolean(q) || t !== "all";
  const wasFiltered = hasActiveFilters;
  hasActiveFilters = isFiltered;
  const fitView = fit && isFiltered;
  state.filtered = state.records.filter((r) => {
    if (t !== "all" && !(r.types?.length ? r.types.includes(t) : r.type === t)) return false;
    return !q || buildHaystack(r).includes(q);
  });

  // Nearby memorials sit next to each other in the index, stacks in one run
  state.filtered = proximityOrder(state.filtered);

  rebuildMarkers(fitView);
  renderResults();
  syncFilterUi();
  if (state.selectedId != null && !state.filtered.some((r) => r.id === state.selectedId))
    selectRecord(null, { quiet: silent });
  else syncUrl();

  if (state.loaded && !silent) {
    const n = state.filtered.length;
    if (isFiltered) {
      announce(`${n} memorial${n === 1 ? "" : "s"} match`, announceDelay);
    } else if (wasFiltered) {
      announce(`Filters cleared. Showing all ${n} memorial${n === 1 ? "" : "s"}`, announceDelay);
    }
  }
}

// Mobile: reflect the active filter on the search button + map chip
function syncFilterUi() {
  const q = currentQuery();
  const t = el.typeFilter.value;
  const active = Boolean(q) || t !== "all";
  const n = state.filtered.length;

  // The search button stays a plain "Search" button; the chip over the map
  // is the one place that shows the active filter (and clears it).
  el.mobileSearchBtn.setAttribute("aria-label", active ? "Search memorials (filter active)" : "Search memorials");

  el.filterChip.hidden = !active;
  if (active) {
    const summary = [q, t !== "all" ? t : ""].filter(Boolean).join(" · ");
    el.filterChipOpen.innerHTML =
      `${esc(summary)} · ${n} result${n === 1 ? "" : "s"}<span class="visually-hidden"> — edit search</span>`;
  }
}

function clearFilters() {
  clearTimeout(searchInputTimer);
  searchInputTimer = 0;
  el.searchInput.value = "";
  el.typeFilter.value = "all";
  applyFilters({ fit: false, announceDelay: 0 });
}

/* ── URL state (shareable deep links) ─────────────────── */

let urlTimer = 0;
function syncUrl() {
  clearTimeout(urlTimer);
  urlTimer = setTimeout(() => {
    const params = new URLSearchParams();
    const q = currentQuery();
    if (q) params.set("q", q);
    if (el.typeFilter.value !== "all") params.set("type", el.typeFilter.value);
    if (state.selectedId != null) params.set("id", String(state.selectedId));
    const search = params.toString();
    const next = `${location.pathname}${search ? `?${search}` : ""}${location.hash}`;
    if (next !== `${location.pathname}${location.search}${location.hash}`) {
      history.replaceState(null, "", next);
    }
  }, 250);
}

function readUrlState() {
  const params = new URLSearchParams(location.search);
  return {
    q: params.get("q")?.slice(0, 200) ?? "",
    type: params.get("type") ?? "",
    id: safeRecordId(params.get("id")),
  };
}

/* ═══════════════════════════════════════════════════════
   MOBILE LAYOUT  (search sheet holds the fields + index)
   ═══════════════════════════════════════════════════════ */

function applyLayout() {
  const dossierOpen = !el.dossier.classList.contains("is-hidden");
  if (isMobile()) {
    el.searchSheetFields.append(el.searchFields);
    if (el.themeToggle && el.searchSheetTheme) el.searchSheetTheme.append(el.themeToggle);
    el.searchSheetResults.append(el.ledger);
    el.ledger.removeAttribute("inert");
    el.ledger.classList.remove("is-collapsed");
    flushResults();
    if (el.dossier.parentElement !== document.body) el.app.after(el.dossier);
    syncDossierDialogAttrs(dossierOpen);
    if (dossierOpen && !isDialogOpen(el.dossier)) {
      if (dialogStack.length === 0) {
        openDialog(el.dossier, {
          initialFocus: $("record-title") || el.dossierClose,
          manageHidden: false,
        });
      } else {
        dialogStack.unshift({
          dialog: el.dossier,
          returnFocus: null,
          onClose: undefined,
          manageHidden: false,
        });
        syncInert();
        syncPanelsOpen();
      }
    } else {
      syncInert();
      syncPanelsOpen();
    }
  } else {
    if (isDialogOpen(el.searchSheet)) closeDialog(el.searchSheet, { restoreFocus: false });
    if (isDialogOpen(el.dossier)) closeDialog(el.dossier, { restoreFocus: false, runOnClose: false });
    if (el.dossier.parentElement !== el.workspace) el.workspace.append(el.dossier);
    syncDossierDialogAttrs(false);
    el.topbarControls.prepend(el.searchFields);
    if (el.themeToggle) el.topbarControls.append(el.themeToggle);
    el.workspace.prepend(el.ledger);
    setLedgerOpen(state.selectedId != null);
    syncInert();
    syncPanelsOpen();
    syncPanelInsets({ duration: 0 });
  }
  setDossierExpanded(false);
  requestAnimationFrame(() => {
    engine?.resize();
    syncPanelInsets({ duration: 0 });
  });
}

function openSearchSheet({ initialFocus = el.searchInput } = {}) {
  el.mobileSearchBtn.setAttribute("aria-expanded", "true");
  openDialog(el.searchSheet, {
    initialFocus,
    onClose: () => el.mobileSearchBtn.setAttribute("aria-expanded", "false"),
  });
  flushResults();
  requestAnimationFrame(() => scrollToActive("center"));
}

el.mobileSearchBtn.addEventListener("click", () => openSearchSheet());
el.filterChipOpen.addEventListener("click", () => openSearchSheet());
el.filterChipClear.addEventListener("click", () => {
  clearFilters();
  el.mobileSearchBtn.focus();
});
el.searchSheetClose.addEventListener("click", () => closeDialog(el.searchSheet));
el.searchInput.addEventListener("keydown", (event) => {
  // "Search" on the phone keyboard: dismiss the sheet and show the results on the map
  if (event.key === "Enter" && isMobile()) {
    event.preventDefault();
    closeDialog(el.searchSheet);
  }
});
// These open on top of the search sheet, so closing them returns to it.
// Picking something in them closes both and shows the result on the map.
$("sheet-catalog-btn").addEventListener("click", () => openCatalog());
$("sheet-inst-btn").addEventListener("click", () => openInstitutions());

mobileMQ.addEventListener?.("change", () => {
  applyLayout();
});

/* ── Bottom-sheet gestures (mobile) ───────────────────── */

el.dossierGrabber.addEventListener("click", () => {
  setDossierExpanded(!el.dossier.classList.contains("is-expanded"));
});

{
  let startY = 0;
  let lastY = 0;
  let dragging = false;
  const surface = el.dossierGrabber;

  surface.addEventListener("touchstart", (event) => {
    if (!isMobile()) return;
    dragging = true;
    startY = lastY = event.touches[0].clientY;
    el.dossier.classList.add("is-dragging");
  }, { passive: true });

  surface.addEventListener("touchmove", (event) => {
    if (!dragging) return;
    lastY = event.touches[0].clientY;
    const dy = Math.max(0, lastY - startY);
    el.dossier.style.transform = dy ? `translateY(${dy}px)` : "";
  }, { passive: true });

  const end = () => {
    if (!dragging) return;
    dragging = false;
    el.dossier.classList.remove("is-dragging");
    el.dossier.style.transform = "";
    const dy = lastY - startY;
    const expanded = el.dossier.classList.contains("is-expanded");
    if (dy > 70) {
      if (expanded) setDossierExpanded(false);
      else closeDetails();
    } else if (dy < -40 && !expanded) {
      setDossierExpanded(true);
    }
  };
  surface.addEventListener("touchend", end);
  surface.addEventListener("touchcancel", end);
}

/* ═══════════════════════════════════════════════════════
   FULL-PAGE CATALOG  (all artifacts, instant search)
   ═══════════════════════════════════════════════════════ */

let catalogSearchTimer = 0;
let lastCatalogIds = null;

function clearCatalogSearchTimer() {
  clearTimeout(catalogSearchTimer);
  catalogSearchTimer = 0;
}

function sameIdSequence(prev, next) {
  if (!prev || prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    if (prev[i] !== next[i]) return false;
  }
  return true;
}

function renderCatalogCards(list, { announceStatus = false, isFiltered = list.length !== state.records.length } = {}) {
  const total = state.records.length;
  const count = list.length;
  const countText = !isFiltered && count === total
    ? `${total} record${total === 1 ? "" : "s"}`
    : `${count} of ${total} records`;
  el.catalogCount.textContent = countText;

  if (announceStatus) {
    const statusText = count === 0 ? "No memorials match your search" : countText;
    announce(statusText, DIALOG_FILTER_ANNOUNCE_DELAY);
  }

  const nextIds = [];
  for (const r of list) {
    const recordId = safeRecordId(r.id);
    if (recordId != null) nextIds.push(recordId);
  }
  if (sameIdSequence(lastCatalogIds, nextIds)) return;
  lastCatalogIds = nextIds;

  if (!list.length) {
    el.catalogGrid.innerHTML = `<li class="catalog-empty">No memorials match your search.</li>`;
    return;
  }
  el.catalogGrid.innerHTML = list.map((r) => {
    const recordId = safeRecordId(r.id);
    if (recordId == null) return "";
    const siteLabel = r.label || r.place || r.spatial || null;
    const showRecordTitle = siteLabel && siteLabel !== r.title;
    const thumbUrl = r.thumb ?? r.square ?? r.image;
    const thumb = thumbUrl
      ? `<img class="cat-thumb" src="${esc(thumbUrl)}" alt="" loading="lazy" decoding="async" />`
      : `<span class="cat-placeholder" aria-hidden="true"><span class="cat-ph-dot" style="background:${typeColor(r.type)}"></span></span>`;
    return `
      <li class="cat-item">
        <button class="cat-card" type="button" data-id="${recordId}">
          ${thumb}
          <span class="cat-body">
            <span class="cat-title">${esc(siteLabel || r.title)}</span>
            ${showRecordTitle ? `<span class="cat-record">${esc(r.title)}</span>` : ""}
            <span class="cat-meta">
              <span class="cat-dot" style="background:${typeColor(r.type)}" aria-hidden="true"></span>
              <span>${esc(r.type || "Unclassified")}</span>
            </span>
            <span class="cat-loc">${esc(r.spatial || siteLabel || "—")}</span>
          </span>
        </button>
      </li>`;
  }).join("");
}

el.catalogGrid.addEventListener("click", (event) => {
  const card = event.target.closest?.(".cat-card");
  if (!card) return;
  const id = Number(card.dataset.id);
  closeDialog(el.catalog, { restoreFocus: false });
  closeDialog(el.searchSheet, { restoreFocus: false });
  // Clear any active filters so the selected record is visible on the map
  el.searchInput.value = "";
  el.typeFilter.value = "all";
  applyFilters({ fit: false, silent: true });
  selectRecord(id, { pan: true, focusDetails: true });
});

function openCatalog(returnTo) {
  clearCatalogSearchTimer();
  el.catalogSearch.value = "";
  renderCatalogCards(state.records);
  openDialog(el.catalog, {
    initialFocus: el.catalogSearch,
    onClose: () => {
      clearCatalogSearchTimer();
      cancelAnnouncement();
    },
  });
  if (returnTo) dialogStack[dialogStack.length - 1].returnFocus = returnTo;
}

el.catalogSearch.addEventListener("input", () => {
  clearCatalogSearchTimer();
  catalogSearchTimer = setTimeout(() => {
    catalogSearchTimer = 0;
    const q = el.catalogSearch.value.trim().toLowerCase();
    if (q) ensureDescriptions();
    const list = q ? state.records.filter((r) => buildHaystack(r).includes(q)) : state.records;
    renderCatalogCards(list, { announceStatus: true, isFiltered: Boolean(q) });
  }, 120);
});

$("mapped-btn").addEventListener("click", () => openCatalog());
el.catalogClose.addEventListener("click", () => closeDialog(el.catalog));

[el.themeDarkBtn, el.themeLightBtn].forEach((button) =>
  button?.addEventListener("click", () => applyTheme(button.dataset.themeValue)),
);

mq("(prefers-color-scheme: light)").addEventListener?.("change", (event) => {
  if (THEMES.includes(readStoredTheme())) return;
  applyTheme(event.matches ? "light" : "dark", { persist: false });
});

/* ═══════════════════════════════════════════════════════
   INSTITUTIONS OVERLAY
   ═══════════════════════════════════════════════════════ */

// Keys use the full "Name; City, State" format from the API's dcterms:spatial field
const INSTITUTION_URLS = {
  "College of William and Mary; Williamsburg, Virginia": "https://locatinglegacies.org/s/william-and-mary/page/home",
  "Davidson College; Davidson, North Carolina": "https://locatinglegacies.org/s/davidson/page/welcome",
  "Elon University; Elon, North Carolina": "https://locatinglegacies.org/s/elon/page/home",
  "Emory University; Atlanta, Georgia": "https://locatinglegacies.org/s/emory/page/welcome",
  "Furman University; Greenville, South Carolina": "https://locatinglegacies.org/s/furman/page/home",
  "Hampden-Sydney College; Hampden Sydney, Virginia": "https://locatinglegacies.org/s/hampden-sydney/page/welcome",
  "Hendrix College; Conway, Arkansas": "https://locatinglegacies.org/s/hendrix/page/welcome",
  "Loyola University Maryland; Baltimore, Maryland": "https://locatinglegacies.org/s/loyola-maryland/page/welcome",
  "Meredith College; Raleigh, North Carolina": "https://locatinglegacies.org/s/meredith/page/home",
  "Rhodes College; Memphis, Tennessee": "https://locatinglegacies.org/s/rhodes/page/welcome",
  "Rollins College; Winter Park, Florida": "https://locatinglegacies.org/s/rollins/page/home",
  "University of Alabama; Tuscaloosa, Alabama": "https://locatinglegacies.org/s/UA/page/welcome",
  "University of Georgia; Athens, Georgia": "https://locatinglegacies.org/s/UGA/page/welcome",
  "University of South Carolina; Columbia, South Carolina": "https://locatinglegacies.org/s/USC/page/welcome",
  "University of the South; Sewanee, Tennessee": "https://locatinglegacies.org/s/Sewanee/page/home",
  "University of Virginia; Charlottesville, Virginia": "https://locatinglegacies.org/s/UVA/page/welcome",
  "Virginia Military Institute; Lexington, Virginia": "https://locatinglegacies.org/s/VMI/page/home",
  "Western Kentucky University; Bowling Green, Kentucky": "https://locatinglegacies.org/s/WKU/page/welcome",
  "Wofford College; Spartanburg, South Carolina": "https://locatinglegacies.org/s/wofford/page/home",
};

function institutionUrl(name) {
  if (INSTITUTION_URLS[name]) return INSTITUTION_URLS[name];
  const shortName = name.split(";")[0].trim().toLowerCase();
  for (const [key, url] of Object.entries(INSTITUTION_URLS)) {
    if (key.split(";")[0].trim().toLowerCase() === shortName) return url;
  }
  return "https://locatinglegacies.org/s/hub/page/partners";
}

let institutionEntries = [];

function renderInstitutions(list, { announceStatus = false, isFiltered = list.length !== institutionEntries.length } = {}) {
  if (announceStatus) {
    const total = institutionEntries.length;
    const count = list.length;
    const statusText = count === 0
      ? "No institutions match"
      : !isFiltered && count === total
        ? `${total} institution${total === 1 ? "" : "s"}`
        : `${count} of ${total} institutions`;
    announce(statusText, DIALOG_FILTER_ANNOUNCE_DELAY);
  }
  if (!list.length) {
    el.instList.innerHTML = `<li class="inst-empty">No institutions match.</li>`;
    return;
  }
  el.instList.innerHTML = list.map(([name, count]) => {
    const url = institutionUrl(name);
    const shortName = name.split(";")[0].trim();
    return `
      <li class="inst-row">
        <button class="inst-filter" type="button" data-inst="${esc(name)}">
          <span class="inst-name">${esc(name)}</span>
          <span class="inst-count">${count} memorial${count !== 1 ? "s" : ""}</span>
        </button>
        <a class="inst-ext-link" href="${esc(url)}" target="_blank" rel="noopener" aria-label="${esc(shortName)} on Locating Legacies (opens in a new tab)"><span aria-hidden="true">&nearr;</span></a>
      </li>`;
  }).join("");
}

el.instList.addEventListener("click", (event) => {
  const button = event.target.closest?.(".inst-filter");
  if (!button) return;
  el.searchInput.value = button.dataset.inst;
  el.typeFilter.value = "all";
  const fromSheet = isDialogOpen(el.searchSheet);
  closeDialog(el.instModal, { restoreFocus: !fromSheet });
  if (fromSheet) closeDialog(el.searchSheet);
  applyFilters();
});

function openInstitutions(returnTo) {
  const counts = new Map();
  for (const r of state.records) if (r.spatial) counts.set(r.spatial, (counts.get(r.spatial) || 0) + 1);
  institutionEntries = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  renderInstitutions(institutionEntries);
  el.instSearch.value = "";
  openDialog(el.instModal, {
    initialFocus: el.instSearch,
    onClose: () => cancelAnnouncement(),
  });
  if (returnTo) dialogStack[dialogStack.length - 1].returnFocus = returnTo;
}

el.instSearch.addEventListener("input", () => {
  const q = el.instSearch.value.trim().toLowerCase();
  const list = q ? institutionEntries.filter(([n]) => n.toLowerCase().includes(q)) : institutionEntries;
  renderInstitutions(list, { announceStatus: true, isFiltered: Boolean(q) });
});

$("inst-btn").addEventListener("click", () => openInstitutions());
el.instClose.addEventListener("click", () => closeDialog(el.instModal));
el.instBackdrop.addEventListener("click", () => closeDialog(el.instModal));

/* ── Global keyboard ─────────────────────────────────── */

applySearchShortcutHint({
  hintEl: el.searchShortcutHint,
  searchInput: el.searchInput,
  mobileSearchBtn: el.mobileSearchBtn,
});

document.addEventListener("keydown", (event) => {
  if (dialogStack.length) return;

  if (event.key === "Escape" && (state.selectedId != null || !el.dossier.classList.contains("is-hidden"))) {
    if (isTypingTarget(event.target) && event.target.tagName === "INPUT") return;
    event.preventDefault();
    closeDetails();
    return;
  }

  // Ctrl+K / Meta+K jumps to search without intercepting single-character keys
  if (
    handleGlobalSearchShortcut(event, {
      hasOpenDialog: dialogStack.length > 0,
      isTypingTarget,
      isMobile,
      openSearchSheet,
      focusSearchInput: () => el.searchInput.focus(),
    })
  ) {
    return;
  }

  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  if (isTypingTarget(event.target)) return;
  // Arrow keys pan the map when it has focus
  if (engine && event.target === engine.keyboardTarget) return;
  // Keep arrow keys inside the dossier for native scrolling and handle interaction
  if (event.target instanceof Node && el.dossier.contains(event.target)) return;
  if (!state.filtered.length) return;

  const currentIndex = state.filtered.findIndex((entry) => entry.id === state.selectedId);
  const startIndex = currentIndex >= 0 ? currentIndex : 0;
  const delta = event.key === "ArrowDown" ? 1 : -1;
  const nextIndex = Math.max(0, Math.min(state.filtered.length - 1, startIndex + delta));
  if (nextIndex === currentIndex) return;

  event.preventDefault();
  const nextId = state.filtered[nextIndex].id;
  selectRecord(nextId, { pan: true });
  const active = document.activeElement;
  if (!active || active === document.body || !active.isConnected) {
    const entry = !resultsDirty && nextId != null ? (resultsButtonsById.get(nextId) ?? null) : null;
    if (isLedgerEntryFocusable(entry)) {
      entry.focus({ preventScroll: true });
    } else {
      requestAnimationFrame(() => $("record-title")?.focus({ preventScroll: true }));
    }
  }
});

/* ═══════════════════════════════════════════════════════
   DOSSIER RESIZE  (pointer + keyboard)
   ═══════════════════════════════════════════════════════ */

{
  const d = el.dossier, h = el.dossierHandle, expandBtn = el.dossierExpand;
  const MIN = 280, MAX = 640, EXPANDED_W = 560, EXPAND_THRESHOLD = 460;
  const getDefaultWidth = () => {
    const cssVal = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--dossier-w"));
    return Number.isFinite(cssVal) && cssVal > 0 ? Math.round(cssVal) : 370;
  };
  const currentWidth = () => Math.round(parseFloat(d.style.width) || d.offsetWidth || getDefaultWidth());
  let restoreWidth = null;
  let isExpanded = false;

  const syncExpandState = (width) => {
    isExpanded = width >= EXPAND_THRESHOLD;
    if (!isExpanded) restoreWidth = null;
    if (expandBtn) {
      expandBtn.setAttribute("aria-expanded", String(isExpanded));
      expandBtn.setAttribute("aria-label", isExpanded ? "Restore details panel" : "Expand details panel");
    }
  };

  const setWidth = (w, { animate = false } = {}) => {
    const width = Math.round(Math.max(MIN, Math.min(MAX, w)));
    d.style.width = `${width}px`;
    h.setAttribute("aria-valuenow", String(width));
    syncExpandState(width);
    syncPanelInsets({ duration: animate ? undefined : 0, rightWidth: width });
    return width;
  };
  let dragging = false, sx = 0, sw = 0;

  h.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    dragging = true; sx = e.clientX; sw = d.offsetWidth;
    h.setPointerCapture(e.pointerId);
    h.classList.add("dragging");
    d.classList.add("is-dragging");
    document.body.style.cursor = "ew-resize";
    document.body.style.userSelect = "none";
    e.preventDefault();
  });
  h.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    setWidth(sw + (sx - e.clientX));
  });
  const stop = () => {
    if (!dragging) return;
    dragging = false;
    h.classList.remove("dragging");
    d.classList.remove("is-dragging");
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    engine?.resize();
  };
  h.addEventListener("pointerup", stop);
  h.addEventListener("pointercancel", stop);

  h.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 64 : 16;
    let width = currentWidth();
    if (e.key === "ArrowLeft") width += step;
    else if (e.key === "ArrowRight") width -= step;
    else if (e.key === "Home") width = MAX;
    else if (e.key === "End") width = MIN;
    else return;
    e.preventDefault();
    setWidth(width);
    engine?.resize();
  });

  expandBtn?.addEventListener("click", () => {
    if (isExpanded) {
      const target = restoreWidth != null && restoreWidth < EXPAND_THRESHOLD ? restoreWidth : getDefaultWidth();
      restoreWidth = null;
      setWidth(target, { animate: true });
    } else {
      restoreWidth = currentWidth();
      setWidth(EXPANDED_W, { animate: true });
    }
    engine?.resize();
  });
}

/* ═══════════════════════════════════════════════════════
   BOOT
   ═══════════════════════════════════════════════════════ */

el.searchInput.addEventListener("input", () => {
  if (el.searchInput.value.trim()) ensureDescriptions();
  clearTimeout(searchInputTimer);
  searchInputTimer = setTimeout(() => applyFilters(), 120);
});
el.typeFilter.addEventListener("change", () => applyFilters());
applyTheme(resolveInitialTheme(), { persist: false });
setLedgerOpen(false);
applyLayout();

el.ledgerToggle.addEventListener("click", () => {
  setLedgerOpen(el.ledger.classList.contains("is-collapsed"));
});

el.dossierClose.addEventListener("click", closeDetails);

for (const link of document.querySelectorAll(".skip-link")) {
  link.addEventListener("click", (event) => {
    const href = link.getAttribute("href");
    if (href === "#map") {
      event.preventDefault();
      if (engine) engine.focus();
      if (document.activeElement !== engine?.keyboardTarget) {
        mapContainer?.focus({ preventScroll: true });
      }
    } else if (href === "#results-list") {
      event.preventDefault();
      if (isMobile()) {
        openSearchSheet({ initialFocus: el.resultsList });
      } else {
        setLedgerOpen(true);
        flushResults();
        el.resultsList.focus({ preventScroll: true });
      }
    }
  });
}

/* ── Data ─────────────────────────────────────────────
   1. /data/legacies-map.json — compact static snapshot written at build time,
      served straight from the CDN (and preloaded by index.html). Instant.
   2. /api/legacies-map — live compact projection, CDN-cached.
   3. /api/legacies — full legacy fallback.
   Archival descriptions load lazily from /data/legacies-descriptions.json
   (fallback /api/legacies-descriptions) on idle, search, or dossier open.
   A snapshot older than SNAPSHOT_MAX_AGE is refreshed in the background.
   ───────────────────────────────────────────────────── */

const SNAPSHOT_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const DEFAULT_ITEM_BASE_URL = "https://locatinglegacies.org/s/hub/item";

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} → ${res.status}`);
  const body = await res.json();
  if (!Array.isArray(body?.records) || !body.meta) throw new Error(`${url} → bad payload`);
  return body;
}

async function fetchDescriptionsJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} → ${res.status}`);
  const body = await res.json();
  if (!body || typeof body.descriptions !== "object" || body.descriptions === null) {
    throw new Error(`${url} → bad descriptions payload`);
  }
  return body;
}

function hydrateRecord(r, itemBaseUrl) {
  const types = Array.isArray(r.types) ? r.types : (r.type ? [r.type] : []);
  const contexts = Array.isArray(r.contexts) ? r.contexts : (r.scope ? [r.scope] : []);
  const periods = Array.isArray(r.periods) ? r.periods : (r.temporal ? [r.temporal] : []);
  const place = r.place ?? null;
  const spatial = r.spatial ?? null;
  const hasDesc = Object.prototype.hasOwnProperty.call(r, "description");
  return {
    ...r,
    types,
    type: r.type ?? types[0] ?? null,
    contexts,
    scope: r.scope ?? contexts[0] ?? null,
    periods,
    temporal: r.temporal ?? periods[0] ?? null,
    place,
    spatial,
    label: r.label ?? place ?? spatial ?? null,
    itemUrl: r.itemUrl || `${itemBaseUrl}/${r.id}`,
    description: hasDesc
      ? r.description
      : descriptionsState.byId
        ? (descriptionsState.byId[String(r.id)] ?? null)
        : null,
  };
}

function mergeDescriptions(descriptions) {
  descriptionsState.byId = descriptions;
  descriptionsState.status = "loaded";
  for (const r of state.records) {
    r.description = descriptions[String(r.id)] ?? null;
    delete r._hay;
  }
  if (state.loaded) {
    if (currentQuery()) {
      applyFilters({ fit: false });
    }
    if (isDialogOpen(el.catalog)) {
      const q = el.catalogSearch.value.trim().toLowerCase();
      if (q) {
        renderCatalogCards(state.records.filter((r) => buildHaystack(r).includes(q)), {
          announceStatus: true,
          isFiltered: true,
        });
      }
    }
    if (state.selectedId != null) {
      const rec = state.records.find((r) => r.id === state.selectedId);
      if (rec) renderFeature(rec);
    }
  }
}

function ensureDescriptions({ preferApi = false, force = false } = {}) {
  if (!force) {
    if (descriptionsState.status === "loaded") return Promise.resolve(descriptionsState.byId);
    if (descriptionsState.status === "error") return Promise.resolve(null);
    if (descriptionsState.promise) return descriptionsState.promise;
  }

  descriptionsState.status = "loading";
  const loader = (async () => {
    try {
      let body;
      if (!preferApi) {
        try {
          body = await fetchDescriptionsJson("/data/legacies-descriptions.json");
        } catch {}
      }
      if (!body) {
        body = await fetchDescriptionsJson("/api/legacies-descriptions");
      }
      mergeDescriptions(body.descriptions);
      return body.descriptions;
    } catch (err) {
      console.warn("Failed to load descriptions:", err);
      descriptionsState.status = "error";
      if (state.loaded && state.selectedId != null) {
        const rec = state.records.find((r) => r.id === state.selectedId);
        if (rec) renderFeature(rec);
      }
      return null;
    } finally {
      if (descriptionsState.promise === loader) {
        descriptionsState.promise = null;
      }
    }
  })();

  descriptionsState.promise = loader;
  return loader;
}

async function loadInitialData() {
  try {
    const snapshot = await fetchJson("/data/legacies-map.json");
    if (snapshot.records.length) return { payload: snapshot, fromSnapshot: true };
  } catch {}
  try {
    return { payload: await fetchJson("/api/legacies-map"), fromSnapshot: false };
  } catch (err) {
    console.warn("Falling back to /api/legacies:", err);
  }
  try {
    return { payload: await fetchJson("/api/legacies"), fromSnapshot: false };
  } catch (err) {
    console.warn("Retrying data load:", err);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    return { payload: await fetchJson("/api/legacies"), fromSnapshot: false };
  }
}

function applyMeta(meta) {
  el.mappedCount.textContent = String(meta.mappedItems);
  el.institutionCount.textContent = String(meta.institutions);
  el.fetchedAt.textContent = `Synced ${fmtDate(meta.fetchedAt)}`;
}

function applyRecords(records, meta) {
  const itemBaseUrl = meta?.itemBaseUrl || DEFAULT_ITEM_BASE_URL;
  if (records.some((r) => Object.prototype.hasOwnProperty.call(r, "description"))) {
    const byId = {};
    for (const r of records) {
      if (r.description) byId[String(r.id)] = r.description;
    }
    descriptionsState.byId = byId;
    descriptionsState.status = "loaded";
  }
  const hydrated = records.map((r) => hydrateRecord(r, itemBaseUrl));
  state.records = hydrated;
  lastCatalogIds = null;
  const types = [...new Set(hydrated.flatMap((r) => r.types?.length ? r.types : (r.type ? [r.type] : [])))].sort();
  const current = el.typeFilter.value;
  el.typeFilter.innerHTML =
    `<option value="all">All types</option>` +
    types.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join("");
  el.typeFilter.value = types.includes(current) ? current : "all";
  return types;
}

async function refreshInBackground(previous) {
  try {
    const live = await fetchJson("/api/legacies-map");
    if (Date.parse(live.meta.fetchedAt) < Date.parse(previous.meta.fetchedAt)) return;
    if (recordsEqual(live.records, previous.records)) {
      applyMeta(live.meta);
      return;
    }
    const selected = state.selectedId;
    const hadDescriptions = descriptionsState.status === "loaded";
    applyRecords(live.records, live.meta);
    applyMeta(live.meta);
    applyFilters({ fit: false, silent: true });
    if (selected != null && state.records.some((r) => r.id === selected)) {
      selectRecord(selected, { quiet: true, updateUrl: false });
    }
    if (hadDescriptions) {
      await ensureDescriptions({ preferApi: true, force: true });
    }
  } catch (err) {
    console.warn("Background refresh failed:", err);
  }
}

const dataReady = (async () => {
  try {
    const { payload, fromSnapshot } = await loadInitialData();
    const types = applyRecords(payload.records, payload.meta);
    applyMeta(payload.meta);

    // Restore a shared link: ?q=…&type=…&id=…
    const initial = readUrlState();
    if (initial.q) el.searchInput.value = initial.q;
    if (initial.type && types.includes(initial.type)) el.typeFilter.value = initial.type;

    applyFilters({ fit: false });
    state.loaded = true;

    if (initial.id && state.records.some((r) => r.id === initial.id)) {
      selectRecord(initial.id, { updateUrl: false });
    }
    if (initial.q) {
      ensureDescriptions();
    }

    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 1500));
    idle(() => ensureDescriptions());

    const age = Date.now() - new Date(payload.meta.fetchedAt).getTime();
    if (fromSnapshot && !(age < SNAPSHOT_MAX_AGE_MS)) {
      idle(() => refreshInBackground(payload));
    }
    return initial;
  } catch (err) {
    console.error(err);
    el.featureCard.innerHTML = `
      <div class="record-empty" role="alert">
        <span class="record-empty-glyph" aria-hidden="true">&#9888;</span>
        <p>Memorial data could not be loaded. Please try again later, or browse the <a href="/memorials">text index</a>.</p>
      </div>`;
    setDossierOpen(true);
    el.fetchedAt.textContent = "Unavailable";
    el.resultsNote.textContent = "Unavailable";
    return null;
  }
})();

/* ── Map boot (in parallel with data) ─────────────── */

(async () => {
  try {
    engine = await createEngine();
  } catch (err) {
    console.error("Map failed to start:", err);
    mapContainer.innerHTML = `<p class="map-error" role="alert">The map could not be displayed on this device. Every memorial is still available in the index and the <a href="/memorials">text index</a>.</p>`;
    return;
  }
  engine.setTheme(document.body.dataset.theme || "dark");
  syncPanelInsets({ duration: 0 });

  const initial = await dataReady;
  renderMarkers();
  if (!initial) return;

  const target = state.selectedId != null ? state.records.find((r) => r.id === state.selectedId) : null;
  if (target) {
    const zoom = getSelectionZoom(target);
    engine.flyTo({ ...displayPosition(target, zoom), zoom, bottomInset: sheetInset(), animate: false });
  } else {
    fitToRecords(state.filtered, { animate: false });
  }
})();

// Read-only handle for debugging in the browser console
Object.defineProperty(window, "__atlas", { value: { get engine() { return engine; }, state } });
