import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";

const PUBLIC_DIR = path.resolve(import.meta.dir, "../public");

function findChrome(): string | null {
  for (const candidate of [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ]) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

const FIXTURE_PHOTO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500" viewBox="0 0 800 500">
  <rect width="800" height="500" fill="#3a4538"/>
  <rect x="40" y="40" width="720" height="420" fill="#5b6755" stroke="#d3a35c" stroke-width="6"/>
</svg>`;

const FIXTURE_DATA = {
  meta: {
    fetchedAt: "2026-12-10T12:00:00.000Z",
    mappedItems: 2,
    institutions: 2,
  },
  records: [
    {
      id: 1755,
      title: "Stained glass portrait of St. Peter Claver",
      description:
        "A memorial window in Alumni Memorial Chapel acknowledging the history of slavery and the enslaved. " +
        "This extended description ensures the expand description control is also rendered for focus-trap checks. " +
        "Additional archival notes document the historical context, provenance, and campus commemoration efforts " +
        "spanning multiple decades of institutional reflection and public memory work across the university community.",
      lat: 39.3465,
      lng: -76.6186,
      place: "Alumni Memorial Chapel",
      label: "Loyola University Maryland",
      spatial: "Loyola University Maryland; Baltimore, Maryland",
      type: "Visual Work of Art",
      types: ["Visual Work of Art"],
      contexts: ["Chapel"],
      periods: ["20th Century"],
      people: ["St. Peter Claver"],
      image: "/test-photo.svg",
      itemUrl: "https://locatinglegacies.org/item/1755",
    },
    {
      id: 1756,
      title: "Memorial to Enslaved Laborers",
      description: "A circular granite memorial honoring enslaved laborers.",
      lat: 38.0336,
      lng: -78.508,
      place: "Triangle of Grass",
      label: "University of Virginia",
      spatial: "University of Virginia; Charlottesville, Virginia",
      type: "Memorial",
      types: ["Memorial"],
      contexts: ["Campus"],
      periods: ["21st Century"],
      people: [],
      image: "/test-photo.svg",
      itemUrl: "https://locatinglegacies.org/item/1756",
    },
  ],
};

class CDPClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.onmessage = (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    };
  }

  static async connect(wsUrl: string): Promise<CDPClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error(`Failed to connect to CDP at ${wsUrl}`));
    });
    return new CDPClient(ws);
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval<T = any>(expression: string): Promise<T> {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result?.value as T;
  }

  async click(selector: string): Promise<void> {
    const pt = await this.eval<{ x: number; y: number } | null>(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!pt) throw new Error(`Element not found: ${selector}`);
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y });
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
  }

  async pressKey(key: string, { shift = false } = {}): Promise<void> {
    const modifiers = shift ? 8 : 0;
    const windowsVirtualKeyCode = key === "Tab" ? 9 : key === "Escape" ? 27 : 0;
    await this.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key,
      code: key,
      modifiers,
      windowsVirtualKeyCode,
      nativeVirtualKeyCode: windowsVirtualKeyCode,
    });
    await this.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code: key,
      modifiers,
      windowsVirtualKeyCode,
      nativeVirtualKeyCode: windowsVirtualKeyCode,
    });
  }

  async waitFor(expression: string, timeoutMs = 5000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await this.eval<boolean>(`Boolean(${expression})`)) return;
      await Bun.sleep(40);
    }
    throw new Error(`Timed out waiting for: ${expression}`);
  }

  close() {
    this.ws.close();
  }
}

const chromePath = findChrome();

describe.skipIf(!chromePath)("mobile dossier modal and inert background (WCAG 2.2 SC 2.4.11)", () => {
  let server: ReturnType<typeof Bun.serve>;
  let chromeProc: ReturnType<typeof Bun.spawn>;
  let cdp: CDPClient;
  let baseUrl = "";
  let failDataRequests = false;

  beforeAll(async () => {
    server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (
          url.pathname === "/data/legacies.json" ||
          url.pathname === "/api/legacies" ||
          url.pathname === "/data/legacies-map.json" ||
          url.pathname === "/api/legacies-map"
        ) {
          if (failDataRequests) {
            return new Response("Upstream error", { status: 500 });
          }
          return new Response(JSON.stringify(FIXTURE_DATA), {
            headers: { "content-type": "application/json" },
          });
        }
        if (url.pathname === "/api/config") {
          return new Response("{}", { headers: { "content-type": "application/json" } });
        }
        if (url.pathname === "/test-photo.svg") {
          return new Response(FIXTURE_PHOTO_SVG, {
            headers: { "content-type": "image/svg+xml" },
          });
        }
        const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
        const filePath = path.resolve(PUBLIC_DIR, rel);
        if (!filePath.startsWith(PUBLIC_DIR)) return new Response("Forbidden", { status: 403 });
        if (!existsSync(filePath)) return new Response("Not found", { status: 404 });
        return new Response(Bun.file(filePath));
      },
    });
    baseUrl = `http://127.0.0.1:${server.port}`;

    chromeProc = Bun.spawn(
      [
        chromePath!,
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--remote-debugging-port=0",
        "about:blank",
      ],
      { stderr: "pipe" },
    );

    const reader = chromeProc.stderr.getReader();
    let stderrBuf = "";
    let port = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      stderrBuf += new TextDecoder().decode(value);
      const m = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) {
        port = m[1];
        break;
      }
    }
    reader.releaseLock();

    const targets = (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())) as Array<{
      type: string;
      webSocketDebuggerUrl: string;
    }>;
    const pageTarget = targets.find((t) => t.type === "page");
    if (!pageTarget) throw new Error("No page target found in headless Chrome");

    cdp = await CDPClient.connect(pageTarget.webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Page.bringToFront");
  });

  afterAll(() => {
    cdp?.close();
    chromeProc?.kill();
    server?.stop(true);
  });

  async function setViewport(width: number, height: number, mobile: boolean) {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: mobile ? 2 : 1,
      mobile,
    });
  }

  async function openPage(urlPath: string, { width, height, mobile }: { width: number; height: number; mobile: boolean }) {
    await setViewport(width, height, mobile);
    await cdp.send("Page.navigate", { url: "about:blank" });
    await Bun.sleep(40);
    await cdp.send("Page.navigate", { url: `${baseUrl}${urlPath}` });
  }

  async function countObscuredFocusableOutsideDossier(): Promise<number> {
    return cdp.eval<number>(`(() => {
      const dossier = document.getElementById('dossier');
      const dRect = dossier.getBoundingClientRect();
      const sel = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
      const nodes = [...document.querySelectorAll(sel)].filter((n) => {
        if (dossier.contains(n)) return false;
        if (n.closest('[hidden], [inert]')) return false;
        if (n.offsetParent === null && getComputedStyle(n).position !== 'fixed') return false;
        const r = n.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      return nodes.filter((n) => {
        const r = n.getBoundingClientRect();
        return r.left >= dRect.left && r.right <= dRect.right && r.top >= dRect.top && r.bottom <= dRect.bottom;
      }).length;
    })()`);
  }

  it("opens mobile #dossier as a modal dialog with inert #app, 0 obscured controls, and Tab wrap in default and expanded states", async () => {
    failDataRequests = false;
    await openPage("/?id=1755", { width: 390, height: 844, mobile: true });
    await cdp.waitFor(
      `document.querySelector('#dossier') && !document.querySelector('#dossier').classList.contains('is-hidden') && document.querySelector('#record-title')`,
    );
    await Bun.sleep(320);

    const state = await cdp.eval(`(() => {
      const dossier = document.getElementById('dossier');
      const app = document.getElementById('app');
      return {
        parentTag: dossier.parentElement?.tagName,
        role: dossier.getAttribute('role'),
        ariaModal: dossier.getAttribute('aria-modal'),
        appInert: app.hasAttribute('inert'),
        dossierInert: dossier.hasAttribute('inert'),
        dossierHiddenAttr: dossier.hasAttribute('hidden'),
        activeInsideDossier: dossier.contains(document.activeElement),
        activeId: document.activeElement?.id || document.activeElement?.tagName,
      };
    })()`);

    expect(state).toEqual({
      parentTag: "BODY",
      role: "dialog",
      ariaModal: "true",
      appInert: true,
      dossierInert: false,
      dossierHiddenAttr: false,
      activeInsideDossier: true,
      activeId: "record-title",
    });

    // 0 reachable focusable elements obscured in default mobile height
    expect(await countObscuredFocusableOutsideDossier()).toBe(0);

    // Tab forward through all focusable controls and verify wrap stays inside #dossier
    const focusableIds = await cdp.eval<string[]>(`(() => {
      const dossier = document.getElementById('dossier');
      const sel = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
      return [...dossier.querySelectorAll(sel)]
        .filter((n) => n.offsetParent !== null)
        .map((n) => n.id || n.className);
    })()`);
    expect(focusableIds.length).toBeGreaterThanOrEqual(4);

    // Focus last item, Tab should wrap to first
    await cdp.eval(`(() => {
      const dossier = document.getElementById('dossier');
      const sel = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
      const items = [...dossier.querySelectorAll(sel)].filter((n) => n.offsetParent !== null);
      items[items.length - 1].focus();
    })()`);
    await cdp.pressKey("Tab");
    const wrappedForward = await cdp.eval(`(() => ({
      activeId: document.activeElement?.id || document.activeElement?.className,
      insideDossier: document.getElementById('dossier').contains(document.activeElement),
    }))()`);
    expect(wrappedForward).toEqual({ activeId: focusableIds[0], insideDossier: true });

    // Shift+Tab from first should wrap to last
    await cdp.pressKey("Tab", { shift: true });
    const wrappedBackward = await cdp.eval(`(() => ({
      activeId: document.activeElement?.id || document.activeElement?.className,
      insideDossier: document.getElementById('dossier').contains(document.activeElement),
    }))()`);
    expect(wrappedBackward).toEqual({
      activeId: focusableIds[focusableIds.length - 1],
      insideDossier: true,
    });

    // Expand mobile #dossier and verify still inert #app and 0 obscured controls
    await cdp.click("#dossier-grabber");
    await Bun.sleep(320);
    const expandedState = await cdp.eval(`(() => ({
      expanded: document.getElementById('dossier').classList.contains('is-expanded'),
      appInert: document.getElementById('app').hasAttribute('inert'),
      dossierInert: document.getElementById('dossier').hasAttribute('inert'),
    }))()`);
    expect(expandedState).toEqual({ expanded: true, appInert: true, dossierInert: false });
    expect(await countObscuredFocusableOutsideDossier()).toBe(0);

    // Escape closes #dossier, clears #app inert, sets #dossier inert, returns focus to #mobile-search-btn
    await cdp.pressKey("Escape");
    await Bun.sleep(100);
    const afterEscape = await cdp.eval(`(() => ({
      dossierHidden: document.getElementById('dossier').classList.contains('is-hidden'),
      dossierInert: document.getElementById('dossier').hasAttribute('inert'),
      appInert: document.getElementById('app').hasAttribute('inert'),
      activeId: document.activeElement?.id,
    }))()`);
    expect(afterEscape).toEqual({
      dossierHidden: true,
      dossierInert: true,
      appInert: false,
      activeId: "mobile-search-btn",
    });
  });

  it("keeps closed #dossier inert after opening and closing #search-sheet, and handles sheet handoff + swipe-down", async () => {
    failDataRequests = false;
    await openPage("/", { width: 390, height: 844, mobile: true });
    await cdp.waitFor(`window.__atlas?.state?.loaded === true`);
    await Bun.sleep(120);

    // Open and close search sheet without selecting a record
    await cdp.click("#mobile-search-btn");
    await cdp.waitFor(`!document.getElementById('search-sheet').hasAttribute('hidden')`);
    await cdp.pressKey("Escape");
    await cdp.waitFor(`document.getElementById('search-sheet').hasAttribute('hidden')`);

    const closedInert = await cdp.eval(`(() => ({
      dossierHidden: document.getElementById('dossier').classList.contains('is-hidden'),
      dossierInert: document.getElementById('dossier').hasAttribute('inert'),
      appInert: document.getElementById('app').hasAttribute('inert'),
    }))()`);
    expect(closedInert).toEqual({ dossierHidden: true, dossierInert: true, appInert: false });

    // Open #dossier via #search-sheet handoff
    await cdp.click("#mobile-search-btn");
    await cdp.waitFor(`!document.getElementById('search-sheet').hasAttribute('hidden') && document.querySelector('.ledger-entry')`);
    await cdp.click(".ledger-entry");
    await cdp.waitFor(`!document.getElementById('dossier').classList.contains('is-hidden')`);
    await Bun.sleep(100);

    const afterHandoff = await cdp.eval(`(() => ({
      searchSheetHidden: document.getElementById('search-sheet').hasAttribute('hidden'),
      appInert: document.getElementById('app').hasAttribute('inert'),
      dossierInert: document.getElementById('dossier').hasAttribute('inert'),
      activeId: document.activeElement?.id,
    }))()`);
    expect(afterHandoff).toEqual({
      searchSheetHidden: true,
      appInert: true,
      dossierInert: false,
      activeId: "record-title",
    });

    // Swipe down on #dossier-grabber closes #dossier and restores focus to #mobile-search-btn
    await cdp.eval(`(() => {
      const grabber = document.getElementById('dossier-grabber');
      const touchStart = new Event('touchstart', { bubbles: true });
      Object.defineProperty(touchStart, 'touches', { value: [{ clientY: 400 }] });
      grabber.dispatchEvent(touchStart);
      const touchMove = new Event('touchmove', { bubbles: true });
      Object.defineProperty(touchMove, 'touches', { value: [{ clientY: 520 }] });
      grabber.dispatchEvent(touchMove);
      grabber.dispatchEvent(new Event('touchend', { bubbles: true }));
    })()`);
    await Bun.sleep(100);

    const afterSwipe = await cdp.eval(`(() => ({
      dossierHidden: document.getElementById('dossier').classList.contains('is-hidden'),
      dossierInert: document.getElementById('dossier').hasAttribute('inert'),
      appInert: document.getElementById('app').hasAttribute('inert'),
      activeId: document.activeElement?.id,
    }))()`);
    expect(afterSwipe).toEqual({
      dossierHidden: true,
      dossierInert: true,
      appInert: false,
      activeId: "mobile-search-btn",
    });
  });

  it("transitions an open #dossier cleanly across the 760px breakpoint in both directions without losing selection", async () => {
    failDataRequests = false;
    await openPage("/?id=1755", { width: 390, height: 844, mobile: true });
    await cdp.waitFor(
      `document.querySelector('#dossier') && !document.querySelector('#dossier').classList.contains('is-hidden')`,
    );
    await Bun.sleep(200);

    // Resize mobile -> desktop
    await setViewport(1280, 800, false);
    await cdp.waitFor(`document.getElementById('dossier').parentElement?.id === 'workspace'`);
    await Bun.sleep(150);

    const desktopState = await cdp.eval(`(() => {
      const dossier = document.getElementById('dossier');
      return {
        selectedId: window.__atlas.state.selectedId,
        parentId: dossier.parentElement?.id,
        role: dossier.getAttribute('role'),
        ariaModal: dossier.getAttribute('aria-modal'),
        dossierHidden: dossier.classList.contains('is-hidden'),
        dossierInert: dossier.hasAttribute('inert'),
        appInert: document.getElementById('app').hasAttribute('inert'),
        dossierOffset: document.getElementById('workspace').style.getPropertyValue('--dossier-offset'),
      };
    })()`);
    expect(desktopState).toEqual({
      selectedId: 1755,
      parentId: "workspace",
      role: null,
      ariaModal: null,
      dossierHidden: false,
      dossierInert: false,
      appInert: false,
      dossierOffset: "370px",
    });

    // Resize desktop -> mobile while #dossier is still open
    await setViewport(390, 844, true);
    await cdp.waitFor(`document.getElementById('dossier').parentElement?.tagName === 'BODY'`);
    await Bun.sleep(150);

    const mobileAgain = await cdp.eval(`(() => {
      const dossier = document.getElementById('dossier');
      return {
        selectedId: window.__atlas.state.selectedId,
        parentTag: dossier.parentElement?.tagName,
        role: dossier.getAttribute('role'),
        ariaModal: dossier.getAttribute('aria-modal'),
        dossierHidden: dossier.classList.contains('is-hidden'),
        dossierInert: dossier.hasAttribute('inert'),
        appInert: document.getElementById('app').hasAttribute('inert'),
      };
    })()`);
    expect(mobileAgain).toEqual({
      selectedId: 1755,
      parentTag: "BODY",
      role: "dialog",
      ariaModal: "true",
      dossierHidden: false,
      dossierInert: false,
      appInert: true,
    });
  });

  it("closes cleanly on Escape when opened in the mobile data-load error state with no selected record", async () => {
    failDataRequests = true;
    await openPage("/", { width: 390, height: 844, mobile: true });
    await cdp.waitFor(
      `document.querySelector('#dossier') && !document.querySelector('#dossier').classList.contains('is-hidden') && document.querySelector('#feature-card [role="alert"]')`,
      8000,
    );
    await Bun.sleep(100);

    const errorOpen = await cdp.eval(`(() => ({
      selectedId: window.__atlas.state.selectedId,
      appInert: document.getElementById('app').hasAttribute('inert'),
      dossierInert: document.getElementById('dossier').hasAttribute('inert'),
      activeId: document.activeElement?.id,
    }))()`);
    expect(errorOpen).toEqual({
      selectedId: null,
      appInert: true,
      dossierInert: false,
      activeId: "dossier-close",
    });

    await cdp.pressKey("Escape");
    await Bun.sleep(100);

    const errorClosed = await cdp.eval(`(() => ({
      dossierHidden: document.getElementById('dossier').classList.contains('is-hidden'),
      dossierInert: document.getElementById('dossier').hasAttribute('inert'),
      dossierRole: document.getElementById('dossier').getAttribute('role'),
      dossierAriaModal: document.getElementById('dossier').getAttribute('aria-modal'),
      appInert: document.getElementById('app').hasAttribute('inert'),
      activeId: document.activeElement?.id,
    }))()`);
    expect(errorClosed).toEqual({
      dossierHidden: true,
      dossierInert: true,
      dossierRole: null,
      dossierAriaModal: null,
      appInert: false,
      activeId: "mobile-search-btn",
    });
    failDataRequests = false;
  });

  it("omits role=dialog and aria-modal on closed mobile #dossier so map tooltip Escape is not blocked", async () => {
    failDataRequests = false;
    await openPage("/", { width: 390, height: 844, mobile: true });
    await cdp.waitFor(`window.__atlas?.state?.loaded === true`);
    await Bun.sleep(100);

    const initialClosed = await cdp.eval(`(() => {
      const dossier = document.getElementById('dossier');
      return {
        dossierHidden: dossier.classList.contains('is-hidden'),
        role: dossier.getAttribute('role'),
        ariaModal: dossier.getAttribute('aria-modal'),
        matchingOpenModal: Boolean(document.querySelector('[role="dialog"][aria-modal="true"]:not([hidden])')),
      };
    })()`);
    expect(initialClosed).toEqual({
      dossierHidden: true,
      role: null,
      ariaModal: null,
      matchingOpenModal: false,
    });

    // Open #dossier -> role and aria-modal are set
    await cdp.click("#mobile-search-btn");
    await cdp.waitFor(`!document.getElementById('search-sheet').hasAttribute('hidden') && document.querySelector('.ledger-entry')`);
    await cdp.click(".ledger-entry");
    await cdp.waitFor(`!document.getElementById('dossier').classList.contains('is-hidden')`);
    await Bun.sleep(100);

    const whileOpen = await cdp.eval(`(() => {
      const dossier = document.getElementById('dossier');
      return {
        role: dossier.getAttribute('role'),
        ariaModal: dossier.getAttribute('aria-modal'),
        matchingOpenModal: Boolean(document.querySelector('[role="dialog"][aria-modal="true"]:not([hidden])')),
      };
    })()`);
    expect(whileOpen).toEqual({
      role: "dialog",
      ariaModal: "true",
      matchingOpenModal: true,
    });

    // Close #dossier -> role and aria-modal are removed again
    await cdp.pressKey("Escape");
    await Bun.sleep(100);

    const afterClose = await cdp.eval(`(() => {
      const dossier = document.getElementById('dossier');
      return {
        dossierHidden: dossier.classList.contains('is-hidden'),
        role: dossier.getAttribute('role'),
        ariaModal: dossier.getAttribute('aria-modal'),
        matchingOpenModal: Boolean(document.querySelector('[role="dialog"][aria-modal="true"]:not([hidden])')),
      };
    })()`);
    expect(afterClose).toEqual({
      dossierHidden: true,
      role: null,
      ariaModal: null,
      matchingOpenModal: false,
    });
  });

  it("inserts open #dossier underneath an active modal on desktop->mobile resize so closing the overlay keeps #app inert", async () => {
    failDataRequests = false;
    await openPage("/?id=1755", { width: 1280, height: 800, mobile: false });
    await cdp.waitFor(
      `document.querySelector('#dossier') && !document.querySelector('#dossier').classList.contains('is-hidden') && document.querySelector('#mapped-btn')`,
    );
    await Bun.sleep(150);

    // Open #catalog on desktop while #dossier is already open
    await cdp.click("#mapped-btn");
    await cdp.waitFor(`!document.getElementById('catalog').hasAttribute('hidden')`);
    await Bun.sleep(100);

    // Resize desktop -> mobile while both #dossier and #catalog are open
    await setViewport(390, 844, true);
    await cdp.waitFor(`document.getElementById('dossier').parentElement?.tagName === 'BODY'`);
    await Bun.sleep(150);

    const whileCatalogOnTop = await cdp.eval(`(() => {
      const dossier = document.getElementById('dossier');
      return {
        catalogHidden: document.getElementById('catalog').hasAttribute('hidden'),
        dossierHidden: dossier.classList.contains('is-hidden'),
        dossierRole: dossier.getAttribute('role'),
        dossierAriaModal: dossier.getAttribute('aria-modal'),
        dossierInert: dossier.hasAttribute('inert'),
        appInert: document.getElementById('app').hasAttribute('inert'),
      };
    })()`);
    expect(whileCatalogOnTop).toEqual({
      catalogHidden: false,
      dossierHidden: false,
      dossierRole: "dialog",
      dossierAriaModal: "true",
      dossierInert: true,
      appInert: true,
    });

    // Close #catalog -> #app MUST stay inert while mobile #dossier remains open and active
    await cdp.pressKey("Escape");
    await cdp.waitFor(`document.getElementById('catalog').hasAttribute('hidden')`);
    await Bun.sleep(120);

    const afterCatalogClose = await cdp.eval(`(() => {
      const dossier = document.getElementById('dossier');
      return {
        catalogHidden: document.getElementById('catalog').hasAttribute('hidden'),
        dossierHidden: dossier.classList.contains('is-hidden'),
        dossierInert: dossier.hasAttribute('inert'),
        appInert: document.getElementById('app').hasAttribute('inert'),
        activeInsideDossier: dossier.contains(document.activeElement),
      };
    })()`);
    expect(afterCatalogClose).toEqual({
      catalogHidden: true,
      dossierHidden: false,
      dossierInert: false,
      appInert: true,
      activeInsideDossier: true,
    });

    // Pressing Escape again closes #dossier and clears #app inert
    await cdp.pressKey("Escape");
    await Bun.sleep(100);

    const afterDossierClose = await cdp.eval(`(() => ({
      dossierHidden: document.getElementById('dossier').classList.contains('is-hidden'),
      dossierInert: document.getElementById('dossier').hasAttribute('inert'),
      dossierRole: document.getElementById('dossier').getAttribute('role'),
      appInert: document.getElementById('app').hasAttribute('inert'),
    }))()`);
    expect(afterDossierClose).toEqual({
      dossierHidden: true,
      dossierInert: true,
      dossierRole: null,
      appInert: false,
    });
  });
});
