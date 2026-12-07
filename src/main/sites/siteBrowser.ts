import { randomUUID } from "node:crypto";
import { BrowserWindow, session } from "electron";
import { checkSiteHostSafety, type ProxyResolver } from "./siteConnection";
import type { SiteRenderRequest, SiteRenderResult } from "./siteSource";

const RENDER_TIMEOUT_MS = 15_000;
const RECYCLE_AFTER_RENDERS = 25;
const IDLE_CLOSE_MS = 20_000;

export interface IsolatedSiteBrowser {
  render(req: SiteRenderRequest): Promise<SiteRenderResult>;
  dispose(): Promise<void>;
}

/**
 * Ephemeral, non-persistent Electron sandbox for L2 structure probing and L3 CSR fallback.
 * Enforces origin locking and shared SSRF / private-IP checks via webRequest.
 */
export function createElectronSiteBrowser(
  resolveProxy?: ProxyResolver,
  signal?: AbortSignal,
): IsolatedSiteBrowser {
  let part: Electron.Session | null = null;
  let win: BrowserWindow | null = null;
  let renders = 0;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let activeReq: {
    scopeOrigin: string;
    scopePrefix?: string;
    explicitLanOrigin?: string;
  } | null = null;
  const safetyCache = new Map<string, Promise<boolean>>();
  let queue: Promise<void> = Promise.resolve();

  function clearIdleTimer() {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function scheduleIdleClose() {
    clearIdleTimer();
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (win && !win.isDestroyed()) win.destroy();
      win = null;
    }, IDLE_CLOSE_MS);
    idleTimer.unref?.();
  }

  function ensureSession() {
    if (part) return part;
    const s = session.fromPartition(`moonbeam-docsite-${randomUUID()}`, {
      cache: false,
    });
    s.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    s.setPermissionCheckHandler(() => false);
    s.on("will-download", (_ev, item) => item.cancel());
    s.webRequest.onBeforeRequest((details, cb) => {
      const req = activeReq;
      if (!req) {
        cb({ cancel: true });
        return;
      }
      let url: URL;
      try {
        url = new URL(details.url);
      } catch {
        cb({ cancel: true });
        return;
      }
      if (url.protocol === "data:" || url.protocol === "blob:") {
        const subFrame =
          details.resourceType === "mainFrame" ||
          details.resourceType === "subFrame";
        cb({ cancel: subFrame });
        return;
      }
      if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password
      ) {
        cb({ cancel: true });
        return;
      }
      const sameOriginOnly = [
        "mainFrame",
        "subFrame",
        "webSocket",
        "ping",
        "cspReport",
        "xhr",
      ].includes(details.resourceType);
      if (sameOriginOnly && url.origin !== req.scopeOrigin) {
        cb({ cancel: true });
        return;
      }
      if (
        details.resourceType === "mainFrame" &&
        req.scopePrefix &&
        !url.pathname.startsWith(req.scopePrefix)
      ) {
        cb({ cancel: true });
        return;
      }
      void checkSiteHostSafety(
        url,
        resolveProxy,
        signal,
        req.explicitLanOrigin,
        safetyCache,
      ).then(
        (ok) => cb({ cancel: !ok }),
        () => cb({ cancel: true }),
      );
    });
    part = s;
    return s;
  }

  function ensureWindow() {
    if (win && !win.isDestroyed() && renders < RECYCLE_AFTER_RENDERS)
      return win;
    if (win && !win.isDestroyed()) win.destroy();
    renders = 0;
    const created = new BrowserWindow({
      show: false,
      width: 1280,
      height: 900,
      webPreferences: {
        session: ensureSession(),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        backgroundThrottling: false,
      },
    });
    created.webContents.setAudioMuted(true);
    created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win = created;
    return created;
  }

  async function renderOnce(req: SiteRenderRequest): Promise<SiteRenderResult> {
    clearIdleTimer();
    signal?.throwIfAborted();
    const target = new URL(req.url);
    if (target.origin !== req.scopeOrigin) {
      throw new Error("浏览器渲染请求超出允许的文档站来源");
    }
    const safe = await checkSiteHostSafety(
      target,
      resolveProxy,
      signal,
      req.scopeOrigin,
      safetyCache,
    );
    if (!safe) {
      throw new Error("浏览器渲染地址未通过公网或显式局域网安全校验");
    }
    activeReq = {
      scopeOrigin: req.scopeOrigin,
      scopePrefix: req.scopePrefix,
      explicitLanOrigin: req.scopeOrigin,
    };
    const w = ensureWindow();
    renders++;
    let httpStatus = 200;
    try {
      await new Promise<void>((resolve, reject) => {
        let done = false;
        let subresourceGraceTimer: ReturnType<typeof setTimeout> | null = null;
        const timer = setTimeout(() => {
          finish(new Error(`页面渲染超时：${req.url}`));
        }, RENDER_TIMEOUT_MS);
        const onAbort = () => finish(signal?.reason ?? new Error("已取消渲染"));
        const finish = (err?: unknown) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          if (subresourceGraceTimer) clearTimeout(subresourceGraceTimer);
          signal?.removeEventListener("abort", onAbort);
          w.webContents.removeListener("did-finish-load", onLoad);
          w.webContents.removeListener("dom-ready", onDomReady);
          w.webContents.removeListener("did-fail-load", onFail);
          w.webContents.removeListener("did-navigate", onNavigate);
          if (err) reject(err);
          else resolve();
        };
        const onLoad = () => finish();
        // Do not let a hanging third-party async script or beacon hold did-finish-load indefinitely once DOM is ready.
        const onDomReady = () => {
          if (subresourceGraceTimer) return;
          subresourceGraceTimer = setTimeout(() => finish(), 3_500);
        };
        const onNavigate = (_ev: Electron.Event, _u: string, code: number) => {
          if (code > 0) httpStatus = code;
        };
        const onFail = (
          _ev: Electron.Event,
          errorCode: number,
          errorDesc: string,
          _validatedUrl: string,
          isMainFrame: boolean,
        ) => {
          if (isMainFrame && errorCode !== -3) {
            finish(new Error(`浏览器加载页面失败（${errorDesc}）`));
          }
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        w.webContents.once("did-finish-load", onLoad);
        w.webContents.once("dom-ready", onDomReady);
        w.webContents.on("did-navigate", onNavigate);
        w.webContents.on("did-fail-load", onFail);
        void w.loadURL(req.url).catch((err) => finish(err));
      });
      signal?.throwIfAborted();
      if (httpStatus === 404 || httpStatus === 410) {
        throw Object.assign(new Error(`找不到文档站资源：${req.url}`), {
          code: "ENOENT",
        });
      }
      if (httpStatus >= 400) {
        throw new Error(`无法读取 ${req.url}（HTTP ${httpStatus}）`);
      }

      const readyJson = JSON.stringify(req.readySelector ?? null);
      const expandJson = JSON.stringify(req.expandSelector ?? null);
      const settleMs = Math.max(50, Math.min(3000, req.settleMs ?? 250));
      const extracted = (await w.webContents.executeJavaScript(`(async () => {
        const readySel = ${readyJson};
        const expandSel = ${expandJson};
        const settleMs = ${settleMs};
        const deadline = Date.now() + 4500;
        let lastText = '';
        let stableAt = Date.now();
        while (Date.now() < deadline) {
          const readyOk = !readySel || Boolean(document.querySelector(readySel));
          const text = (document.body?.innerText || '').trim();
          if (text !== lastText) {
            lastText = text;
            stableAt = Date.now();
          }
          if (readyOk && Date.now() - stableAt >= settleMs && text.length > 0) break;
          await new Promise(r => setTimeout(r, 80));
        }
        if (expandSel) {
          let clicks = 0;
          for (const el of document.querySelectorAll(expandSel)) {
            if (++clicks > 40) break;
            if (el instanceof HTMLElement) el.click();
          }
          if (clicks > 0) await new Promise(r => setTimeout(r, 200));
        }
        return {
          html: document.documentElement ? document.documentElement.outerHTML : '',
          finalUrl: location.href,
        };
      })()`)) as SiteRenderResult;

      if (new URL(extracted.finalUrl).origin !== req.scopeOrigin) {
        throw new Error("浏览器渲染跳转到允许来源之外");
      }
      return extracted;
    } finally {
      activeReq = null;
      scheduleIdleClose();
    }
  }

  return {
    render(req) {
      const next = queue.then(() => renderOnce(req));
      queue = next.then(
        () => {},
        () => {},
      );
      return next;
    },
    async dispose() {
      clearIdleTimer();
      activeReq = null;
      if (win && !win.isDestroyed()) {
        win.destroy();
      }
      win = null;
      if (part) {
        try {
          await part.clearStorageData();
        } catch {
          // ignore cleanup errors on shutdown
        }
        part = null;
      }
    },
  };
}
