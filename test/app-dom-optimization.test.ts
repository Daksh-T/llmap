import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  applySearchShortcutHint,
  handleGlobalSearchShortcut,
} from "../public/js/search-shortcut.js";

type Listener = (event: any) => void;

class FakeClassList {
  private set = new Set<string>();
  constructor(
    private el: FakeElement,
    initial = "",
  ) {
    for (const token of initial.split(/\s+/).filter(Boolean)) this.set.add(token);
  }
  contains(token: string) {
    return this.set.has(token);
  }
  add(...tokens: string[]) {
    for (const token of tokens) {
      if (!this.set.has(token)) {
        this.set.add(token);
        this.el._recordMutation("class");
      }
    }
  }
  remove(...tokens: string[]) {
    for (const token of tokens) {
      if (this.set.delete(token)) {
        this.el._recordMutation("class");
      }
    }
  }
  toggle(token: string, force?: boolean) {
    const shouldHave = force === undefined ? !this.set.has(token) : Boolean(force);
    if (shouldHave) this.add(token);
    else this.remove(token);
    return shouldHave;
  }
}

class FakeElement {
  id = "";
  tagName: string;
  dataset: Record<string, string> = {};
  style: Record<string, any> = {
    setProperty: (k: string, v: string) => {
      this.style[k] = v;
    },
  };
  value = "";
  hidden = false;
  isContentEditable = false;
  offsetWidth = 340;
  offsetHeight = 200;
  clientWidth = 340;
  offsetParent: FakeElement | null;
  parentElement: FakeElement | null = null;
  children: FakeElement[] = [];
  classList: FakeClassList;
  scrollTop = 0;
  scrollIntoViewCalls: any[] = [];
  focusCalls = 0;
  querySelectorCalls = 0;
  querySelectorAllCalls = 0;
  innerHTMLWrites = 0;
  private attrs = new Map<string, string>();
  private listeners = new Map<string, Listener[]>();
  private _innerHTML = "";
  private _textContent = "";

  constructor(
    tagName: string,
    private doc: FakeDocument,
    opts: { id?: string; classes?: string; attrs?: Record<string, string>; visible?: boolean } = {},
  ) {
    this.tagName = tagName.toUpperCase();
    this.id = opts.id ?? "";
    this.classList = new FakeClassList(this, opts.classes ?? "");
    this.offsetParent = opts.visible === false ? null : this;
    if (opts.attrs) {
      for (const [k, v] of Object.entries(opts.attrs)) {
        this.attrs.set(k, v);
        if (k.startsWith("data-")) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          this.dataset[camel] = v;
        }
      }
    }
  }

  _recordMutation(kind: string) {
    this.doc.mutationLog.push({ target: this, kind });
  }

  get isConnected() {
    return true;
  }

  get firstElementChild(): FakeElement | null {
    return this.children[0] ?? null;
  }

  get nextElementSibling(): FakeElement | null {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx >= 0 ? (this.parentElement.children[idx + 1] ?? null) : null;
  }

  get previousElementSibling(): FakeElement | null {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx > 0 ? (this.parentElement.children[idx - 1] ?? null) : null;
  }

  append(...nodes: FakeElement[]) {
    for (const node of nodes) {
      if (node.parentElement) {
        const idx = node.parentElement.children.indexOf(node);
        if (idx >= 0) node.parentElement.children.splice(idx, 1);
      }
      node.parentElement = this;
      this.children.push(node);
    }
  }

  prepend(...nodes: FakeElement[]) {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i];
      if (node.parentElement) {
        const idx = node.parentElement.children.indexOf(node);
        if (idx >= 0) node.parentElement.children.splice(idx, 1);
      }
      node.parentElement = this;
      this.children.unshift(node);
    }
  }

  after(...nodes: FakeElement[]) {
    const parent = this.parentElement ?? this.doc.body;
    const siblings = parent.children;
    for (const node of nodes) {
      if (node.parentElement) {
        const prevIdx = node.parentElement.children.indexOf(node);
        if (prevIdx >= 0) node.parentElement.children.splice(prevIdx, 1);
      }
      node.parentElement = parent;
    }
    const idx = siblings.indexOf(this);
    if (idx >= 0) siblings.splice(idx + 1, 0, ...nodes);
    else siblings.push(...nodes);
  }

  contains(other: FakeElement | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  get textContent() {
    return this._textContent;
  }
  set textContent(val: string) {
    this._textContent = String(val ?? "");
  }

  get innerHTML() {
    return this._innerHTML;
  }
  set innerHTML(html: string) {
    this.innerHTMLWrites += 1;
    this._innerHTML = html;
    this.children = [];
    // Parse <li><button class="ledger-entry ..." data-id="..." ...>...</button></li>
    const btnRe = /<button\s+class="([^"]*)"[^>]*data-id="(\d+)"([^>]*)>/g;
    let match: RegExpExecArray | null;
    while ((match = btnRe.exec(html))) {
      const [, classes, idStr, rest] = match;
      const li = new FakeElement("li", this.doc);
      const attrs: Record<string, string> = { "data-id": idStr };
      if (rest.includes('aria-current="true"')) attrs["aria-current"] = "true";
      const btn = new FakeElement("button", this.doc, { classes, attrs });
      li.append(btn);
      this.append(li);
    }
    if (!this.children.length && html.includes("<li")) {
      const li = new FakeElement("li", this.doc, { classes: "empty" });
      this.append(li);
    }
  }

  setAttribute(name: string, value: string) {
    const prev = this.attrs.get(name);
    if (prev !== String(value)) {
      this.attrs.set(name, String(value));
      this._recordMutation(`attr:${name}`);
    }
    if (name === "hidden") this.hidden = true;
  }

  getAttribute(name: string) {
    return this.attrs.get(name) ?? null;
  }

  hasAttribute(name: string) {
    return this.attrs.has(name);
  }

  removeAttribute(name: string) {
    if (this.attrs.delete(name)) {
      this._recordMutation(`attr:${name}`);
    }
    if (name === "hidden") this.hidden = false;
  }

  toggleAttribute(name: string, force?: boolean) {
    const shouldHave = force === undefined ? !this.attrs.has(name) : Boolean(force);
    if (shouldHave) this.setAttribute(name, "");
    else this.removeAttribute(name);
    return shouldHave;
  }

  addEventListener(type: string, listener: Listener) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  dispatchEvent(event: any) {
    event.target ??= this;
    event.preventDefault ??= () => {
      event.defaultPrevented = true;
    };
    for (const listener of this.listeners.get(event.type) ?? []) {
      listener(event);
    }
  }

  focus() {
    this.focusCalls += 1;
    this.doc.activeElement = this;
  }

  scrollIntoView(opts?: any) {
    this.scrollIntoViewCalls.push(opts);
  }

  getBoundingClientRect() {
    return { top: 0, left: 0, bottom: 800, right: 1200, width: 1200, height: 800 };
  }

  closest(selector: string): FakeElement | null {
    const parts = selector
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const checkHidden = parts.some((p) => p.includes("[hidden]"));
    const checkInert = parts.some((p) => p.includes("[inert]"));
    const classes = parts.filter((p) => p.startsWith(".")).map((p) => p.slice(1));
    let cur: FakeElement | null = this;
    while (cur) {
      if (checkHidden && (cur.hidden || cur.hasAttribute("hidden"))) return cur;
      if (checkInert && ((cur as any).inert || cur.hasAttribute("inert"))) return cur;
      if (classes.some((cls) => cur!.classList.contains(cls))) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelector(selector: string): FakeElement | null {
    this.querySelectorCalls += 1;
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    this.querySelectorAllCalls += 1;
    const out: FakeElement[] = [];
    const visit = (node: FakeElement) => {
      for (const child of node.children) {
        if (selector.startsWith(".") && child.classList.contains(selector.slice(1))) out.push(child);
        else if (selector.startsWith("[data-id=")) {
          const id = selector.match(/"(\d+)"/)?.[1];
          if (id && child.dataset.id === id) out.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return out;
  }
}

class FakeDocument {
  elementsById = new Map<string, FakeElement>();
  body: FakeElement;
  documentElement: FakeElement;
  activeElement: FakeElement | null = null;
  mutationLog: Array<{ target: FakeElement; kind: string }> = [];
  private listeners = new Map<string, Listener[]>();
  private selectors = new Map<string, FakeElement>();
  private selectorLists = new Map<string, FakeElement[]>();

  constructor() {
    this.body = new FakeElement("body", this, { attrs: { "data-theme": "dark" } });
    this.documentElement = new FakeElement("html", this);
  }

  register(el: FakeElement, selector?: string) {
    if (el.id) this.elementsById.set(el.id, el);
    if (selector) {
      if (!this.selectors.has(selector)) this.selectors.set(selector, el);
      const list = this.selectorLists.get(selector) ?? [];
      list.push(el);
      this.selectorLists.set(selector, list);
    }
    return el;
  }

  getElementById(id: string) {
    return this.elementsById.get(id) ?? null;
  }

  querySelector(selector: string) {
    return this.selectors.get(selector) ?? null;
  }

  querySelectorAll(selector: string) {
    return this.selectorLists.get(selector) ?? [];
  }

  addEventListener(type: string, listener: Listener) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  dispatchEvent(event: any) {
    event.preventDefault ??= () => {
      event.defaultPrevented = true;
    };
    for (const listener of this.listeners.get(event.type) ?? []) {
      listener(event);
    }
  }
}

function makeRecords(count: number) {
  return Array.from({ length: count }, (_, idx) => {
    const id = idx + 1;
    const isMemorial = idx % 3 === 0;
    return {
      id,
      title: isMemorial ? `Memorial Monument ${id}` : `Historic Marker ${id}`,
      description: isMemorial ? `A memorial acknowledging enslaved laborers #${id}.` : `A campus marker #${id}.`,
      lat: 35.0 + idx * 0.01,
      lng: -85.0 + idx * 0.01,
      classification: "Commemorative",
      types: [isMemorial ? "Memorial" : "Marker"],
      type: isMemorial ? "Memorial" : "Marker",
      contexts: ["Campus"],
      scope: "Campus",
      periods: ["2020s"],
      temporal: "2020s",
      spatial: `University ${id % 5}; City, Virginia`,
      place: `Campus Lawn ${id}`,
      label: `Site ${id}`,
      people: [],
      image: null,
      itemUrl: `https://locatinglegacies.org/s/hub/item/${id}`,
    };
  });
}

const APP_SOURCE = readFileSync(join(import.meta.dir, "..", "public", "app.js"), "utf8");
const APP_BODY = APP_SOURCE.replace(/^import\s+.*$/gm, "");

interface HarnessOptions {
  mobile?: boolean;
  search?: string;
  recordCount?: number;
}

async function bootApp(opts: HarnessOptions = {}) {
  const doc = new FakeDocument();
  const ids = [
    "app", "workspace", "main", "map", "mapped-count", "institution-count", "fetched-at",
    "feature-card", "results-list", "results-note", "search-fields", "search-input", "search-shortcut-hint", "type-filter",
    "theme-dark-btn", "theme-light-btn", "sr-status", "ledger", "ledger-toggle",
    "mobile-search-btn", "search-sheet", "search-sheet-fields", "search-sheet-results", "search-sheet-close",
    "filter-chip", "filter-chip-open", "filter-chip-clear",
    "inst-modal", "inst-list", "inst-search", "inst-close", "inst-backdrop",
    "catalog", "catalog-grid", "catalog-search", "catalog-close", "catalog-count",
    "dossier", "dossier-handle", "dossier-expand", "dossier-close", "dossier-grabber", "dossier-grabber-label",
    "sheet-catalog-btn", "sheet-inst-btn", "mapped-btn", "inst-btn",
  ];
  for (const id of ids) {
    const classes = id === "ledger" ? "ledger is-collapsed" : id === "dossier" ? "dossier is-hidden" : "";
    const tag = id === "search-input" || id === "catalog-search" || id === "inst-search" ? "input"
      : id === "type-filter" ? "select"
      : id === "results-list" ? "ol"
      : id === "catalog-grid" ? "ul"
      : "div";
    const el = new FakeElement(tag, doc, { id, classes });
    if (id === "type-filter") el.value = "all";
    if (id === "search-sheet" || id === "catalog" || id === "inst-modal") el.setAttribute("hidden", "");
    doc.register(el);
  }
  doc.register(new FakeElement("div", doc, { classes: "topbar-controls" }), ".topbar-controls");
  doc.register(new FakeElement("div", doc, { classes: "dossier-scroll" }), ".dossier-scroll");
  const mapSkipLink = doc.register(
    new FakeElement("a", doc, { classes: "skip-link", attrs: { href: "#map" } }),
    ".skip-link",
  );
  const skipLink = doc.register(
    new FakeElement("a", doc, { classes: "skip-link", attrs: { href: "#results-list" } }),
    ".skip-link",
  );
  doc.register(skipLink, 'a.skip-link[href="#results-list"]');

  let mobileMatches = Boolean(opts.mobile);
  const mobileListeners: Listener[] = [];
  const matchMedia = (query: string) => ({
    get matches() {
      return query === "(max-width: 760px)" ? mobileMatches : false;
    },
    addEventListener(type: string, fn: Listener) {
      if (query === "(max-width: 760px)" && type === "change") mobileListeners.push(fn);
    },
  });

  let nextRafId = 1;
  const rafQueue = new Map<number, () => void>();
  const requestAnimationFrame = (cb: () => void) => {
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  };
  const cancelAnimationFrame = (id: number) => {
    rafQueue.delete(id);
  };
  const flushRaf = () => {
    while (rafQueue.size) {
      const [id, cb] = rafQueue.entries().next().value!;
      rafQueue.delete(id);
      cb();
    }
  };

  const records = makeRecords(opts.recordCount ?? 346);
  const payload = {
    meta: {
      fetchedAt: new Date().toISOString(),
      totalItems: records.length,
      mappedItems: records.length,
      institutions: 5,
      topTypes: [],
    },
    records,
  };

  let onMarkerClickCb: ((gi: number) => void) | null = null;
  let engineFocusCalls = 0;
  const fakeEngine = {
    setTheme() {},
    setInsets() {},
    setMarkers() {},
    fitBounds() {},
    flyTo() {},
    resize() {},
    isMoving: () => false,
    isVisible: () => true,
    getZoom: () => 12,
    getCenter: () => ({ lat: 35, lng: -85 }),
    focus() {
      engineFocusCalls += 1;
    },
    keyboardTarget: null,
  };

  const createMapLibreEngine = (_container: any, engineOpts: any) => {
    onMarkerClickCb = engineOpts.onMarkerClick;
    return fakeEngine;
  };

  const buildLayout = (list: any[]) =>
    list.map((r) => ({ lat: r.lat, lng: r.lng, members: [r] }));
  const proximityOrder = (list: any[]) => [...list];
  const stackDisplayPosition = (stack: any) => ({ lat: stack.lat, lng: stack.lng });

  const getComputedStyle = () => ({ getPropertyValue: () => "" });
  const win: Record<string, any> = {
    matchMedia,
    innerHeight: 900,
    requestAnimationFrame,
    cancelAnimationFrame,
    getComputedStyle,
  };

  const fakeFetch = async (url: string) => {
    if (url === "/api/config") return new Response(JSON.stringify({}), { status: 200 });
    if (
      url === "/data/legacies.json" ||
      url === "/data/legacies-map.json" ||
      url === "/api/legacies-map" ||
      url === "/api/legacies"
    ) {
      return new Response(JSON.stringify(payload), { status: 200 });
    }
    if (url === "/data/legacies-descriptions.json" || url === "/api/legacies-descriptions") {
      return new Response(
        JSON.stringify({
          meta: payload.meta,
          descriptions: Object.fromEntries(records.map((r) => [String(r.id), r.description])),
        }),
        { status: 200 },
      );
    }
    return new Response("Not found", { status: 404 });
  };

  const fakeLocation = { pathname: "/", search: opts.search ?? "", hash: "" };
  const fakeHistory = { replaceState() {} };

  const buildHaystackFallback = (r: any) => {
    if (r._hay) return r._hay;
    r._hay = [
      r.title, r.description, r.place, r.label, r.spatial,
      ...(r.types || []), ...(r.contexts || []), ...(r.periods || []), ...(r.people || []),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return r._hay;
  };
  const recordsEqualFallback = (a: any[], b: any[]) => {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return (
      JSON.stringify(a, (k, v) => (k === "_hay" ? undefined : v)) ===
      JSON.stringify(b, (k, v) => (k === "_hay" ? undefined : v))
    );
  };

  const runnerParams = [
    "window", "document", "HTMLElement", "Node", "location", "history", "localStorage",
    "fetch", "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle",
    "createMapLibreEngine", "buildLayout", "proximityOrder", "stackDisplayPosition",
    "applySearchShortcutHint", "handleGlobalSearchShortcut",
  ];
  const runnerArgs: any[] = [
    win, doc, FakeElement, FakeElement, fakeLocation, fakeHistory,
    { getItem: () => null, setItem() {} },
    fakeFetch, requestAnimationFrame, cancelAnimationFrame, getComputedStyle,
    createMapLibreEngine, buildLayout, proximityOrder, stackDisplayPosition,
    applySearchShortcutHint, handleGlobalSearchShortcut,
  ];
  if (!/\b(?:function|const|let|var)\s+buildHaystack\b/.test(APP_BODY)) {
    runnerParams.push("buildHaystack");
    runnerArgs.push(buildHaystackFallback);
  }
  if (!/\b(?:function|const|let|var)\s+recordsEqual\b/.test(APP_BODY)) {
    runnerParams.push("recordsEqual");
    runnerArgs.push(recordsEqualFallback);
  }

  const runner = new Function(...runnerParams, APP_BODY);
  runner(...runnerArgs);

  // Wait for initial async dataReady + map boot microtasks
  await new Promise((r) => setTimeout(r, 20));
  flushRaf();

  return {
    doc,
    win,
    mapSkipLink,
    skipLink,
    records,
    flushRaf,
    getAtlas: () => win.__atlas,
    clickMarker: (gi: number) => onMarkerClickCb?.(gi),
    getEngineFocusCalls: () => engineFocusCalls,
    setMobile: (next: boolean) => {
      mobileMatches = next;
      for (const fn of mobileListeners) fn({ matches: next });
    },
  };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("Atlas DOM optimizations (public/app.js)", () => {
  it("defers #results-list build on desktop boot while updating #results-note immediately", async () => {
    const { doc } = await bootApp({ mobile: false, recordCount: 346 });
    const resultsList = doc.getElementById("results-list")!;
    const resultsNote = doc.getElementById("results-note")!;
    const ledger = doc.getElementById("ledger")!;

    expect(ledger.classList.contains("is-collapsed")).toBe(true);
    expect(ledger.hasAttribute("inert")).toBe(true);
    expect(resultsList.children).toHaveLength(0);
    expect(resultsList.innerHTMLWrites).toBe(0);
    expect(resultsNote.textContent).toBe("346 memorials");

    // Filtering while collapsed updates #results-note without building #results-list
    const typeFilter = doc.getElementById("type-filter")!;
    typeFilter.value = "Memorial";
    typeFilter.dispatchEvent({ type: "change" });

    expect(resultsList.children).toHaveLength(0);
    expect(resultsList.innerHTMLWrites).toBe(0);
    expect(resultsNote.textContent).toMatch(/^\d+ results?$/);
  });

  it("flushes #results-list synchronously on #ledger-toggle, marker click, and skip-link activation", async () => {
    // 1. #ledger-toggle click
    const h1 = await bootApp({ mobile: false, recordCount: 25 });
    const list1 = h1.doc.getElementById("results-list")!;
    expect(list1.children).toHaveLength(0);

    h1.doc.getElementById("ledger-toggle")!.dispatchEvent({ type: "click" });
    expect(h1.doc.getElementById("ledger")!.classList.contains("is-collapsed")).toBe(false);
    expect(h1.doc.getElementById("ledger")!.hasAttribute("inert")).toBe(false);
    expect(list1.children).toHaveLength(25);
    expect(list1.innerHTMLWrites).toBe(1);

    // 2. Map marker click while collapsed
    const h2 = await bootApp({ mobile: false, recordCount: 25 });
    const list2 = h2.doc.getElementById("results-list")!;
    expect(list2.children).toHaveLength(0);

    h2.clickMarker(2);
    expect(list2.children).toHaveLength(25);
    const activeBtn = list2.children[2].firstElementChild!;
    expect(activeBtn.classList.contains("is-active")).toBe(true);
    expect(activeBtn.getAttribute("aria-current")).toBe("true");

    // 3. Skip link on desktop
    const h3 = await bootApp({ mobile: false, recordCount: 25 });
    const list3 = h3.doc.getElementById("results-list")!;
    expect(list3.children).toHaveLength(0);

    const skipEvent = { type: "click", defaultPrevented: false };
    h3.skipLink.dispatchEvent(skipEvent);
    expect(skipEvent.defaultPrevented).toBe(true);
    expect(h3.doc.getElementById("ledger")!.classList.contains("is-collapsed")).toBe(false);
    expect(h3.doc.getElementById("ledger")!.hasAttribute("inert")).toBe(false);
    expect(list3.children).toHaveLength(25);
    expect(h3.doc.activeElement).toBe(list3);

    // 4. Skip link to #map routes focus to map engine / #map container
    const mapSkipEvent = { type: "click", defaultPrevented: false };
    h3.mapSkipLink.dispatchEvent(mapSkipEvent);
    expect(mapSkipEvent.defaultPrevented).toBe(true);
    expect(h3.getEngineFocusCalls()).toBe(1);
    expect(h3.doc.activeElement).toBe(h3.doc.getElementById("map"));
  });

  it("defers on mobile boot, flushes synchronously on openSearchSheet, and scrolls active entry into view", async () => {
    const { doc, clickMarker, flushRaf } = await bootApp({ mobile: true, recordCount: 30 });
    const resultsList = doc.getElementById("results-list")!;
    const searchSheet = doc.getElementById("search-sheet")!;

    expect(searchSheet.hasAttribute("hidden")).toBe(true);
    expect(resultsList.children).toHaveLength(0);

    // Select a record on mobile while search sheet is still closed
    clickMarker(5);
    expect(resultsList.children).toHaveLength(0);

    // Open mobile search sheet -> synchronous flush + rAF scrollToActive("center")
    doc.getElementById("mobile-search-btn")!.dispatchEvent({ type: "click" });
    expect(searchSheet.hasAttribute("hidden")).toBe(false);
    expect(resultsList.children).toHaveLength(30);

    const activeBtn = resultsList.children[5].firstElementChild!;
    expect(activeBtn.classList.contains("is-active")).toBe(true);
    expect(activeBtn.getAttribute("aria-current")).toBe("true");

    flushRaf();
    expect(activeBtn.scrollIntoViewCalls.length).toBeGreaterThanOrEqual(1);
    expect(activeBtn.scrollIntoViewCalls[0].block).toBe("center");
  });

  it("flushes on mobile skip-link activation and on applyLayout exposing desktop ledger", async () => {
    // Mobile skip-link
    const h1 = await bootApp({ mobile: true, recordCount: 15 });
    const list1 = h1.doc.getElementById("results-list")!;
    h1.skipLink.dispatchEvent({ type: "click" });
    expect(h1.doc.getElementById("search-sheet")!.hasAttribute("hidden")).toBe(false);
    expect(list1.children).toHaveLength(15);
    h1.flushRaf();
    expect(h1.doc.activeElement).toBe(list1);

    // applyLayout transition: mobile with selected record -> desktop exposes #ledger
    const h2 = await bootApp({ mobile: true, recordCount: 15 });
    const list2 = h2.doc.getElementById("results-list")!;
    h2.clickMarker(3);
    expect(list2.children).toHaveLength(0);
    h2.setMobile(false);
    expect(h2.doc.getElementById("ledger")!.classList.contains("is-collapsed")).toBe(false);
    expect(list2.children).toHaveLength(15);
    expect(list2.children[3].firstElementChild!.getAttribute("aria-current")).toBe("true");
  });

  it("performs O(1) active highlight (<=4 mutations), keyboard navigation, and closeDetails without querySelectorAll", async () => {
    const { doc, clickMarker } = await bootApp({ mobile: false, recordCount: 346 });
    const resultsList = doc.getElementById("results-list")!;

    // Open ledger and select record 0
    doc.getElementById("ledger-toggle")!.dispatchEvent({ type: "click" });
    expect(resultsList.children).toHaveLength(346);

    clickMarker(0);
    const btn0 = resultsList.children[0].firstElementChild!;
    const btn1 = resultsList.children[1].firstElementChild!;
    const btnLast = resultsList.children[345].firstElementChild!;

    // Reset mutation log and query counters before switching selection
    doc.mutationLog.length = 0;
    resultsList.querySelectorCalls = 0;
    resultsList.querySelectorAllCalls = 0;

    clickMarker(1);
    const listMutations = doc.mutationLog.filter((m) => resultsList.contains(m.target));
    expect(listMutations.length).toBeLessThanOrEqual(4);
    expect(resultsList.querySelectorCalls).toBe(0);
    expect(resultsList.querySelectorAllCalls).toBe(0);
    expect(btn0.classList.contains("is-active")).toBe(false);
    expect(btn0.getAttribute("aria-current")).toBeNull();
    expect(btn1.classList.contains("is-active")).toBe(true);
    expect(btn1.getAttribute("aria-current")).toBe("true");

    // Re-selecting the same record causes 0 mutations inside #results-list
    doc.mutationLog.length = 0;
    clickMarker(1);
    expect(doc.mutationLog.filter((m) => resultsList.contains(m.target))).toHaveLength(0);

    // Keyboard navigation inside #results-list (ArrowDown, ArrowUp, End, Home)
    btn1.focus();
    resultsList.dispatchEvent({ type: "keydown", key: "ArrowDown" });
    expect(doc.activeElement).toBe(resultsList.children[2].firstElementChild);
    resultsList.dispatchEvent({ type: "keydown", key: "ArrowUp" });
    expect(doc.activeElement).toBe(btn1);
    resultsList.dispatchEvent({ type: "keydown", key: "End" });
    expect(doc.activeElement).toBe(btnLast);
    resultsList.dispatchEvent({ type: "keydown", key: "Home" });
    expect(doc.activeElement).toBe(btn0);
    expect(resultsList.querySelectorAllCalls).toBe(0);

    // closeDetails returns focus to the previously selected button without querySelector
    const dossierClose = doc.getElementById("dossier-close")!;
    dossierClose.focus();
    dossierClose.dispatchEvent({ type: "click" });
    expect(doc.activeElement).toBe(btn0);
    expect(resultsList.querySelectorCalls).toBe(0);
    expect(resultsList.querySelectorAllCalls).toBe(0);
  });

  it("debounces #catalog-search by 120ms, cancels timers on close/open, and skips identical ID sequences", async () => {
    const { doc } = await bootApp({ mobile: false, recordCount: 60 });
    const catalogBtn = doc.getElementById("mapped-btn")!;
    const catalogSearch = doc.getElementById("catalog-search")!;
    const catalogGrid = doc.getElementById("catalog-grid")!;
    const catalogCount = doc.getElementById("catalog-count")!;
    const catalogClose = doc.getElementById("catalog-close")!;

    // Open catalog -> 1 initial render
    catalogBtn.dispatchEvent({ type: "click" });
    expect(catalogGrid.innerHTMLWrites).toBe(1);
    expect(catalogCount.textContent).toBe("60 records");

    // Type "memorial" across 8 rapid keystrokes (10ms apart) -> 1 rebuild after 120ms
    const query = "memorial";
    for (let i = 1; i <= query.length; i++) {
      catalogSearch.value = query.slice(0, i);
      catalogSearch.dispatchEvent({ type: "input" });
      await wait(10);
    }
    // Before 120ms debounce settles, still only the initial write
    expect(catalogGrid.innerHTMLWrites).toBe(1);

    await wait(140);
    expect(catalogGrid.innerHTMLWrites).toBe(2);
    expect(catalogCount.textContent).toBe("20 of 60 records");

    // Typing a query that yields the exact same filtered ID sequence skips innerHTML replacement
    catalogSearch.value = "memorial monument";
    catalogSearch.dispatchEvent({ type: "input" });
    await wait(140);
    expect(catalogGrid.innerHTMLWrites).toBe(2);
    expect(catalogCount.textContent).toBe("20 of 60 records");

    // Closing catalog cancels a pending debounced search timer
    catalogSearch.value = "marker";
    catalogSearch.dispatchEvent({ type: "input" });
    catalogClose.dispatchEvent({ type: "click" });
    await wait(140);
    expect(catalogGrid.innerHTMLWrites).toBe(2);

    // Reopening catalog with empty search restores all 60 records (sequence changed from 20 -> 60)
    catalogBtn.dispatchEvent({ type: "click" });
    expect(catalogGrid.innerHTMLWrites).toBe(3);
    expect(catalogCount.textContent).toBe("60 records");
  });
});
