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

const FIXTURE_RECORDS = Array.from({ length: 346 }, (_, i) => {
  const id = 1000 + i + 1;
  const types = ["Visual Work of Art", "Named Building", "Marker", "Street Name"];
  const type = types[i % types.length];
  return {
    id,
    title:
      i === 0
        ? "Stained glass portrait of St. Peter Claver baptizing a kneeling enslaved person"
        : i === 1
          ? "Flannery O'Connor Hall; a residence hall dedicated to author Flannery O'Connor"
          : i === 2
            ? "Thea Bowman Hall; a residence hall dedicated to Thea Bowman"
            : `Memorial entry ${i + 1}`,
    description: `Archival record description for memorial ${i + 1}.`,
    lat: 35.0 + (i % 40) * 0.1,
    lng: -82.0 + Math.floor(i / 40) * 0.1,
    place: i === 0 ? "Loyola University Maryland, 4501, North Charles Street" : `Campus site ${i + 1}`,
    label: i === 0 ? "Loyola University Maryland, 4501, North Charles Street" : `Campus site ${i + 1}`,
    spatial: "Loyola University Maryland; Baltimore, Maryland",
    type,
    types: [type],
    contexts: ["Campus"],
    periods: ["20th Century"],
    people: [],
    image: null,
    itemUrl: `https://locatinglegacies.org/item/${id}`,
  };
});

const FIXTURE_DATA = {
  meta: {
    fetchedAt: "2026-12-10T12:00:00.000Z",
    mappedItems: FIXTURE_RECORDS.length,
    total: FIXTURE_RECORDS.length,
    institutions: 1,
  },
  records: FIXTURE_RECORDS,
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

  async setViewport(width: number, height: number, mobile = width <= 760): Promise<void> {
    await this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile,
    });
    await Bun.sleep(100);
  }

  async click(selector: string): Promise<void> {
    const pt = await this.eval<{ x: number; y: number } | null>(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!pt) throw new Error(`Element not found: ${selector}`);
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y });
    await this.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: pt.x,
      y: pt.y,
      button: "left",
      clickCount: 1,
    });
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: pt.x,
      y: pt.y,
      button: "left",
      clickCount: 1,
    });
  }

  async pressTab(): Promise<void> {
    await this.send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "Tab",
      code: "Tab",
      windowsVirtualKeyCode: 9,
      nativeVirtualKeyCode: 9,
    });
    await this.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Tab",
      code: "Tab",
      windowsVirtualKeyCode: 9,
      nativeVirtualKeyCode: 9,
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

describe.skipIf(!chromePath)("search sheet reflow and theme toggle relocation", () => {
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
        if (url.pathname === "/api/config") {
          return new Response("{}", { headers: { "content-type": "application/json" } });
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
  });

  afterAll(() => {
    cdp?.close();
    chromeProc?.kill();
    server?.stop(true);
  });

  async function loadPage(width: number, height: number, { clearStorage = false } = {}) {
    await cdp.setViewport(width, height);
    await cdp.send("Page.navigate", { url: `${baseUrl}/` });
    await cdp.waitFor(`window.__atlas?.state?.loaded === true`);
    if (clearStorage) {
      await cdp.eval(`localStorage.clear()`);
      await cdp.send("Page.reload", {});
      await cdp.waitFor(`window.__atlas?.state?.loaded === true`);
    }
  }

  it("persists manual theme selection across 1280x1024 -> 640x512 -> 320x256 resizes and reloads", async () => {
    await loadPage(1280, 1024, { clearStorage: true });

    await cdp.click("#theme-light-btn");
    const desktopState = await cdp.eval(`({
      theme: document.body.dataset.theme,
      stored: localStorage.getItem('llmap-theme'),
      lightPressed: document.getElementById('theme-light-btn').getAttribute('aria-pressed'),
      darkPressed: document.getElementById('theme-dark-btn').getAttribute('aria-pressed'),
    })`);
    expect(desktopState).toEqual({
      theme: "light",
      stored: "light",
      lightPressed: "true",
      darkPressed: "false",
    });

    await cdp.setViewport(640, 512);
    const at640 = await cdp.eval(`({
      theme: document.body.dataset.theme,
      stored: localStorage.getItem('llmap-theme'),
      parentId: document.querySelector('.theme-toggle').parentElement.id,
    })`);
    expect(at640).toEqual({
      theme: "light",
      stored: "light",
      parentId: "search-sheet-theme",
    });

    await cdp.setViewport(320, 256);
    const at320 = await cdp.eval(`({
      theme: document.body.dataset.theme,
      stored: localStorage.getItem('llmap-theme'),
      parentId: document.querySelector('.theme-toggle').parentElement.id,
    })`);
    expect(at320).toEqual({
      theme: "light",
      stored: "light",
      parentId: "search-sheet-theme",
    });

    // Reloading at 320x256 preserves stored theme
    await cdp.send("Page.reload", {});
    await cdp.waitFor(`window.__atlas?.state?.loaded === true`);
    const afterReload = await cdp.eval(`document.body.dataset.theme`);
    expect(afterReload).toBe("light");
  });

  it("relocates the single .theme-toggle into #search-sheet at 320x256 and 390x844 and back on desktop", async () => {
    for (const [w, h] of [
      [320, 256],
      [390, 844],
    ] as const) {
      await loadPage(w, h, { clearStorage: true });

      // Mobile topbar remains clean with only the Search trigger
      const topbarButtons = await cdp.eval(`
        [...document.querySelectorAll('.mobile-actions button')].map((b) => b.id)
      `);
      expect(topbarButtons).toEqual(["mobile-search-btn"]);

      await cdp.click("#mobile-search-btn");
      await cdp.waitFor(`!document.getElementById('search-sheet').hidden`);

      const toggleState = await cdp.eval(`(() => {
        const toggles = document.querySelectorAll('.theme-toggle');
        const dark = document.getElementById('theme-dark-btn');
        const light = document.getElementById('theme-light-btn');
        const dr = dark.getBoundingClientRect();
        const lr = light.getBoundingClientRect();
        return {
          count: toggles.length,
          parentId: toggles[0].parentElement.id,
          darkVisible: dr.width > 0 && dr.height > 0,
          lightVisible: lr.width > 0 && lr.height > 0,
        };
      })()`);
      expect(toggleState).toEqual({
        count: 1,
        parentId: "search-sheet-theme",
        darkVisible: true,
        lightVisible: true,
      });

      await cdp.click("#theme-light-btn");
      const switchedLight = await cdp.eval(`({
        theme: document.body.dataset.theme,
        stored: localStorage.getItem('llmap-theme'),
        lightPressed: document.getElementById('theme-light-btn').getAttribute('aria-pressed'),
        darkPressed: document.getElementById('theme-dark-btn').getAttribute('aria-pressed'),
      })`);
      expect(switchedLight).toEqual({
        theme: "light",
        stored: "light",
        lightPressed: "true",
        darkPressed: "false",
      });

      await cdp.click("#theme-dark-btn");
      const switchedDark = await cdp.eval(`({
        theme: document.body.dataset.theme,
        stored: localStorage.getItem('llmap-theme'),
        lightPressed: document.getElementById('theme-light-btn').getAttribute('aria-pressed'),
        darkPressed: document.getElementById('theme-dark-btn').getAttribute('aria-pressed'),
      })`);
      expect(switchedDark).toEqual({
        theme: "dark",
        stored: "dark",
        lightPressed: "false",
        darkPressed: "true",
      });

      // Resizing back to desktop returns .theme-toggle to .topbar-controls
      await cdp.setViewport(1280, 1024);
      const desktopToggle = await cdp.eval(`({
        parentClass: document.querySelector('.theme-toggle').parentElement.className,
        sheetHidden: document.getElementById('search-sheet').hidden,
      })`);
      expect(desktopToggle).toEqual({
        parentClass: "topbar-controls",
        sheetHidden: true,
      });
    }
  });

  it("wraps .search-sheet-links with zero horizontal overflow at 320x256 and 320x800", async () => {
    for (const [w, h] of [
      [320, 256],
      [320, 800],
    ] as const) {
      await loadPage(w, h);

      const topbarOverflow = await cdp.eval(`(() => {
        const tb = document.querySelector('.topbar');
        return tb.scrollWidth - tb.clientWidth;
      })()`);
      expect(topbarOverflow).toBeLessThanOrEqual(0);

      await cdp.click("#mobile-search-btn");
      await cdp.waitFor(`!document.getElementById('search-sheet').hidden`);

      const metrics = await cdp.eval(`(() => {
        const sheet = document.getElementById('search-sheet');
        const linksWrap = document.querySelector('.search-sheet-links');
        const links = [...linksWrap.querySelectorAll('.sheet-link')].map((el) => {
          const r = el.getBoundingClientRect();
          return {
            text: el.textContent.trim(),
            left: Math.round(r.left),
            right: Math.round(r.right),
            top: Math.round(r.top),
            width: Math.round(r.width),
            height: Math.round(r.height),
          };
        });
        return {
          sheetOverflow: sheet.scrollWidth - sheet.clientWidth,
          linksOverflow: linksWrap.scrollWidth - linksWrap.clientWidth,
          flexWrap: getComputedStyle(linksWrap).flexWrap,
          links,
        };
      })()`);

      expect(metrics.sheetOverflow).toBeLessThanOrEqual(0);
      expect(metrics.linksOverflow).toBeLessThanOrEqual(0);
      expect(metrics.flexWrap).toBe("wrap");
      expect(metrics.links).toHaveLength(3);
      for (const link of metrics.links) {
        expect(link.left).toBeGreaterThanOrEqual(0);
        expect(link.right).toBeLessThanOrEqual(w);
        expect(link.width).toBeGreaterThan(0);
        expect(link.height).toBeGreaterThanOrEqual(36);
      }
      // At 320px width, links wrap onto at least 2 rows
      const distinctTops = new Set(metrics.links.map((l: any) => l.top));
      expect(distinctTops.size).toBeGreaterThanOrEqual(2);
    }
  });

  it("reflows #search-sheet into a single vertical scroll region at 320x256 so all 346 memorials are scrollable and activatable", async () => {
    await loadPage(320, 256);
    await cdp.click("#mobile-search-btn");
    await cdp.waitFor(`!document.getElementById('search-sheet').hidden`);

    const reflowMetrics = await cdp.eval(`(() => {
      const sheet = document.getElementById('search-sheet');
      const list = document.getElementById('results-list');
      return {
        sheetOverflowY: getComputedStyle(sheet).overflowY,
        sheetScrollHeight: sheet.scrollHeight,
        sheetClientHeight: sheet.clientHeight,
        listHeight: Math.round(list.getBoundingClientRect().height),
        itemCount: list.querySelectorAll('.ledger-entry').length,
      };
    })()`);

    expect(reflowMetrics.sheetOverflowY).toBe("auto");
    expect(reflowMetrics.sheetClientHeight).toBe(256);
    expect(reflowMetrics.sheetScrollHeight).toBeGreaterThan(10000);
    // Must not collapse to a tiny 26px strip
    expect(reflowMetrics.listHeight).toBeGreaterThan(10000);
    expect(reflowMetrics.itemCount).toBe(346);

    // Scroll to the very last (346th) memorial and activate it
    await cdp.eval(`(() => {
      const items = document.querySelectorAll('#results-list .ledger-entry');
      items[items.length - 1].scrollIntoView({ block: 'center' });
    })()`);
    await Bun.sleep(60);

    const lastScroll = await cdp.eval(`(() => {
      const sheet = document.getElementById('search-sheet');
      const items = document.querySelectorAll('#results-list .ledger-entry');
      const last = items[items.length - 1];
      const r = last.getBoundingClientRect();
      return {
        scrollTop: sheet.scrollTop,
        scrollLeft: sheet.scrollLeft,
        top: r.top,
        bottom: r.bottom,
        id: last.dataset.id,
      };
    })()`);

    expect(lastScroll.scrollTop).toBeGreaterThan(10000);
    expect(lastScroll.scrollLeft).toBe(0);
    expect(lastScroll.top).toBeGreaterThanOrEqual(0);
    expect(lastScroll.bottom).toBeLessThanOrEqual(256);

    await cdp.click(`#results-list .ledger-entry[data-id="${lastScroll.id}"]`);
    await cdp.waitFor(`document.getElementById('search-sheet').hidden`);
    const selectedId = await cdp.eval(`window.__atlas.state.selectedId`);
    expect(selectedId).toBe(Number(lastScroll.id));
  });

  it("maintains logical keyboard Tab order through fields, theme buttons, links, and results at 320x256", async () => {
    await loadPage(320, 256);
    await cdp.click("#mobile-search-btn");
    await cdp.waitFor(`!document.getElementById('search-sheet').hidden`);
    await Bun.sleep(60);

    // Start from the Close ("Done") button to walk the full sheet Tab sequence
    await cdp.eval(`document.getElementById('search-sheet-close').focus()`);

    const visited: string[] = [];
    for (let i = 0; i < 9; i++) {
      const active = await cdp.eval(`(() => {
        const a = document.activeElement;
        return {
          id: a?.id || '',
          className: a?.className || '',
          href: a?.getAttribute?.('href') || '',
          scrollLeft: document.getElementById('search-sheet').scrollLeft,
        };
      })()`);
      expect(active.scrollLeft).toBe(0);
      visited.push(active.id || active.href || active.className);
      await cdp.pressTab();
    }

    expect(visited).toEqual([
      "search-sheet-close",
      "search-input",
      "type-filter",
      "theme-dark-btn",
      "theme-light-btn",
      "sheet-catalog-btn",
      "sheet-inst-btn",
      "/memorials",
      "ledger-entry",
    ]);
  });
});
