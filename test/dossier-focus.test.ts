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

const LONG_DESCRIPTION =
  "A detailed historical memorial record examining the architecture, inscriptions, and archival context of this site. ".repeat(
    18,
  );

const FIXTURE_DATA = {
  meta: {
    fetchedAt: "2026-12-10T12:00:00.000Z",
    total: 3,
    institutions: 2,
  },
  records: [
    {
      id: 12,
      title: "Memorial to Enslaved Laborers",
      description: LONG_DESCRIPTION,
      lat: 38.0336,
      lng: -78.508,
      place: "Central Grounds",
      label: "University of Virginia",
      spatial: "University of Virginia; Charlottesville, Virginia",
      type: "Monument",
      types: ["Monument", "Memorial"],
      contexts: ["University Grounds", "Public Commemoration"],
      periods: ["21st Century"],
      people: [
        "Isabella Gibbons",
        "William Gibbons",
        "Henry Martin",
        "Fountain Hughes",
        "Unnamed Enslaved Builders",
        "Additional Commemorated Community Members",
      ],
      image: "/test-photo.svg",
      itemUrl: "https://locatinglegacies.org/item/12",
    },
    {
      id: 1755,
      title: "Stained glass portrait of St. Peter Claver",
      description:
        "A memorial window in Alumni Memorial Chapel acknowledging the history of slavery and the enslaved.",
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
      id: 2001,
      title: "Founders Hall Commemorative Plaque",
      description: "A bronze plaque documenting the history of enslaved workers on campus.",
      lat: 37.5407,
      lng: -77.436,
      place: "Founders Hall",
      label: "University of Virginia",
      spatial: "University of Virginia; Charlottesville, Virginia",
      type: "Marker",
      types: ["Marker"],
      contexts: ["Academic Building"],
      periods: ["21st Century"],
      people: ["Unnamed Workers"],
      image: "/test-photo.svg",
      itemUrl: "https://locatinglegacies.org/item/2001",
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

  async pressKey(key: string, code = key, windowsVirtualKeyCode?: number): Promise<void> {
    const vk =
      windowsVirtualKeyCode ??
      ({
        ArrowDown: 40,
        ArrowUp: 38,
        ArrowLeft: 37,
        ArrowRight: 39,
        Escape: 27,
      }[key] ?? 0);
    await this.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key,
      code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
    });
    await this.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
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

describe.skipIf(!chromePath)("dossier keyboard focus and arrow-key guard", () => {
  let server: ReturnType<typeof Bun.serve>;
  let chromeProc: ReturnType<typeof Bun.spawn>;
  let cdp: CDPClient;
  let baseUrl = "";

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
          return new Response(JSON.stringify(FIXTURE_DATA), {
            headers: { "content-type": "application/json" },
          });
        }
        if (
          url.pathname === "/data/legacies-descriptions.json" ||
          url.pathname === "/api/legacies-descriptions"
        ) {
          return new Response(
            JSON.stringify({
              meta: { fetchedAt: FIXTURE_DATA.meta.fetchedAt },
              descriptions: Object.fromEntries(
                FIXTURE_DATA.records.map((r) => [String(r.id), r.description]),
              ),
            }),
            { headers: { "content-type": "application/json" } },
          );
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
        if (!existsSync(filePath)) return new Response("Not Found", { status: 404 });
        const file = Bun.file(filePath);
        return new Response(file);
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
    chromeProc.stderr.cancel().catch(() => {});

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
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
  });

  afterAll(() => {
    cdp?.close();
    chromeProc?.kill("SIGKILL");
    server?.stop(true);
  });

  async function navigateDesktop(pathAndQuery = "/") {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send("Page.navigate", { url: "about:blank" });
    await cdp.waitFor(`location.href === 'about:blank'`);
    await cdp.send("Page.navigate", { url: `${baseUrl}${pathAndQuery}` });
    await cdp.waitFor(`document.getElementById('results-note')?.textContent === '3 memorials'`);
    await Bun.sleep(320);
  }

  it("Flow A: keeps #record-title focused and scrolls .dossier-scroll on ArrowDown after selecting catalog card 12", async () => {
    await navigateDesktop("/");

    // Open full-page catalog and select card 12
    await cdp.click("#mapped-btn");
    await cdp.waitFor(`!document.getElementById('catalog').hidden && document.querySelector('.cat-card[data-id="12"]')`);
    await cdp.click('.cat-card[data-id="12"]');

    await cdp.waitFor(
      `document.activeElement && document.activeElement.id === 'record-title' && document.querySelector('.record-eyebrow')?.textContent === '#12'`,
    );
    await Bun.sleep(320);

    // Expand description if clipped so .dossier-scroll is guaranteed to overflow at 1280x800
    await cdp.eval(`(() => {
      const btn = document.getElementById('feat-expand');
      if (btn) btn.click();
      document.getElementById('record-title').focus({ preventScroll: true });
    })()`);

    const before = await cdp.eval(`(() => {
      const scroller = document.querySelector('.dossier-scroll');
      return {
        activeId: document.activeElement?.id || null,
        eyebrow: document.querySelector('.record-eyebrow')?.textContent || null,
        scrollTop: scroller.scrollTop,
        overflows: scroller.scrollHeight > scroller.clientHeight,
      };
    })()`);
    expect(before.activeId).toBe("record-title");
    expect(before.eyebrow).toBe("#12");
    expect(before.overflows).toBe(true);

    await cdp.pressKey("ArrowDown");
    await cdp.waitFor(`document.querySelector('.dossier-scroll').scrollTop > ${before.scrollTop}`, 2000);

    const after = await cdp.eval(`(() => {
      const scroller = document.querySelector('.dossier-scroll');
      return {
        activeId: document.activeElement?.id || null,
        eyebrow: document.querySelector('.record-eyebrow')?.textContent || null,
        scrollTop: scroller.scrollTop,
      };
    })()`);
    expect(after.eyebrow).toBe("#12");
    expect(after.activeId).toBe("record-title");
    expect(after.scrollTop).toBeGreaterThan(before.scrollTop);
  });

  it("keeps #dossier-handle focused on ArrowDown/ArrowUp without switching memorials", async () => {
    await navigateDesktop("/?id=12");
    await cdp.waitFor(`!document.getElementById('dossier').classList.contains('is-hidden')`);

    await cdp.eval(`document.getElementById('dossier-handle').focus()`);
    await cdp.pressKey("ArrowDown");
    await Bun.sleep(80);

    const state = await cdp.eval(`(() => ({
      activeId: document.activeElement?.id || null,
      eyebrow: document.querySelector('.record-eyebrow')?.textContent || null,
    }))()`);
    expect(state.activeId).toBe("dossier-handle");
    expect(state.eyebrow).toBe("#12");
  });

  it("Flow B1: returns focus to map canvas or #ledger-toggle (never BODY) when closing via #dossier-close with collapsed #ledger", async () => {
    await navigateDesktop("/?id=1755");
    await cdp.waitFor(
      `!document.getElementById('dossier').classList.contains('is-hidden') && document.querySelector('.record-eyebrow')?.textContent === '#1755'`,
    );

    // Collapse desktop #ledger
    await cdp.click("#ledger-toggle");
    await cdp.waitFor(
      `document.getElementById('ledger').classList.contains('is-collapsed') && document.getElementById('ledger').inert === true`,
    );

    // Close dossier via #dossier-close button
    await cdp.click("#dossier-close");
    await cdp.waitFor(`document.getElementById('dossier').classList.contains('is-hidden')`);

    const focusAfterClose = await cdp.eval(`(() => ({
      tag: document.activeElement?.tagName || null,
      id: document.activeElement?.id || null,
      className: typeof document.activeElement?.className === 'string' ? document.activeElement.className : '',
    }))()`);
    expect(focusAfterClose.tag).not.toBe("BODY");
    expect(
      focusAfterClose.id === "ledger-toggle" || focusAfterClose.className.includes("maplibregl-canvas"),
    ).toBe(true);
  });

  it("Flow B2: returns focus to map canvas or #ledger-toggle (never BODY) when closing via Escape with collapsed #ledger", async () => {
    await navigateDesktop("/?id=1755");
    await cdp.waitFor(
      `!document.getElementById('dossier').classList.contains('is-hidden') && document.querySelector('.record-eyebrow')?.textContent === '#1755'`,
    );

    // Collapse desktop #ledger
    await cdp.click("#ledger-toggle");
    await cdp.waitFor(
      `document.getElementById('ledger').classList.contains('is-collapsed') && document.getElementById('ledger').inert === true`,
    );

    // Focus #record-title inside dossier, then press Escape
    await cdp.eval(`document.getElementById('record-title').focus({ preventScroll: true })`);
    await cdp.pressKey("Escape");
    await cdp.waitFor(`document.getElementById('dossier').classList.contains('is-hidden')`);

    const focusAfterEscape = await cdp.eval(`(() => ({
      tag: document.activeElement?.tagName || null,
      id: document.activeElement?.id || null,
      className: typeof document.activeElement?.className === 'string' ? document.activeElement.className : '',
    }))()`);
    expect(focusAfterEscape.tag).not.toBe("BODY");
    expect(
      focusAfterEscape.id === "ledger-toggle" || focusAfterEscape.className.includes("maplibregl-canvas"),
    ).toBe(true);
  });

  it("moves focus to the active .ledger-entry instead of leaving it on BODY during external ArrowDown navigation", async () => {
    await navigateDesktop("/");
    await cdp.eval(`document.body.focus()`);

    await cdp.pressKey("ArrowDown");
    await cdp.waitFor(`!document.getElementById('dossier').classList.contains('is-hidden')`);

    const focusAfterArrow = await cdp.eval(`(() => ({
      tag: document.activeElement?.tagName || null,
      isLedgerEntry: Boolean(document.activeElement?.classList?.contains('ledger-entry')),
      isActiveEntry: Boolean(document.activeElement?.classList?.contains('is-active')),
    }))()`);
    expect(focusAfterArrow.tag).not.toBe("BODY");
    expect(focusAfterArrow.isLedgerEntry).toBe(true);
    expect(focusAfterArrow.isActiveEntry).toBe(true);
  });
});
