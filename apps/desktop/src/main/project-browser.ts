import { randomUUID } from "node:crypto";
import { app, BrowserWindow, dialog, session, WebContentsView, type WebContents } from "electron";
import { resolveDesktopLocale, type DesktopLocale } from "./application-menu.js";
import type { ProjectBrowserSource } from "./project-file-service.js";
import { browserPolicy, browserResponse, pageAddress, projectBrowserScheme } from "./project-browser-policy.js";
import { browserToolbar, toolbarHeight } from "./project-browser-toolbar.js";
import { secureWebPreferences } from "./security-policy.js";

interface BrowserOptions {
  parent?: BrowserWindow;
  signal?: AbortSignal;
  locale?: DesktopLocale;
}

const preferences = {
  ...secureWebPreferences,
  devTools: false,
  webviewTag: false,
  navigateOnDragDrop: false,
  disableDialogs: true,
};

function guestPage(source: ProjectBrowserSource, online: boolean, onOfflineLink: () => void) {
  const host = "p-" + randomUUID();
  const policy = browserPolicy(host, online);
  const lifetime = new AbortController();
  const profile = session.fromPartition("onepix-preview-" + host, { cache: false });
  profile.setPermissionCheckHandler(() => false);
  profile.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  profile.setDevicePermissionHandler(() => false);
  profile.setDisplayMediaRequestHandler((_request, respond) => respond({}));
  profile.on("will-download", event => event.preventDefault());
  profile.webRequest.onBeforeRequest((request, callback) => {
    callback({ cancel: !policy.allows(request.url, request.resourceType) });
  });
  profile.protocol.handle(projectBrowserScheme.scheme, async request => {
    if (!policy.local(new URL(request.url))) return new Response(null, { status: 403 });
    const signal = AbortSignal.any([lifetime.signal, request.signal]);
    const result = await source.read(new Request(request, { signal }));
    return browserResponse(result, online);
  });
  const view = new WebContentsView({ webPreferences: { ...preferences, session: profile } });
  const wc = view.webContents;
  wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  wc.on("will-attach-webview", event => event.preventDefault());
  wc.on("will-prevent-unload", event => event.preventDefault());
  function allowNavigation(url: string, main: boolean) {
    if (policy.allows(url, main ? "mainFrame" : "subFrame")) return true;
    if (main && !online && /^https?:/i.test(url)) onOfflineLink();
    return false;
  }
  wc.on("will-frame-navigate", event => {
    if (!allowNavigation(event.url, event.isMainFrame)) event.preventDefault();
  });
  // Honor links using target=_blank without creating an unrestricted child window.
  wc.setWindowOpenHandler(({ url }) => {
    if (allowNavigation(url, true)) {
      setImmediate(() => {
        if (!wc.isDestroyed()) void wc.loadURL(url).catch(() => undefined);
      });
    }
    return { action: "deny" };
  });
  function dispose() {
    lifetime.abort();
    if (!wc.isDestroyed()) wc.close({ waitForBeforeUnload: false });
    profile.protocol.unhandle(projectBrowserScheme.scheme);
    profile.webRequest.onBeforeRequest(null);
    void profile.closeAllConnections().catch(() => undefined);
    void profile.clearStorageData().catch(() => undefined);
  }
  return { view, wc, local: policy.local, entry: pageAddress(host, source.entry), online, dispose };
}

/** A regular window for trusted controls, with an unprivileged page beneath them.
 * Neither document has a preload, a bridge to onePix, or the app's session. */
export async function openProjectBrowser(source: ProjectBrowserSource, options: BrowserOptions = {}) {
  const { parent, signal } = options;
  signal?.throwIfAborted();
  if (parent?.isDestroyed()) throw new Error("Preview owner unavailable");
  const locale = options.locale ?? resolveDesktopLocale(undefined, app.getPreferredSystemLanguages());
  const zh = locale === "zh-CN";
  const toolbar = session.fromPartition("onepix-toolbar-" + randomUUID(), { cache: false });
  const win = new BrowserWindow({
    ...(parent ? { parent, modal: true } : {}),
    title: source.entry.split("/").at(-1) + " · onePix",
    show: false, width: 1280, height: 850, minWidth: 620, minHeight: 400,
    autoHideMenuBar: true,
    webPreferences: { ...preferences, session: toolbar },
  });
  const closed = Promise.withResolvers<void>();
  let guest: ReturnType<typeof guestPage> | undefined;
  let zoom = 100;
  let error = "";
  let confirming = false;
  const close = () => { if (!win.isDestroyed()) win.destroy(); };
  const owner = parent?.webContents;
  signal?.addEventListener("abort", close, { once: true });
  owner?.once("destroyed", close);
  owner?.once("did-navigate", close);
  win.once("closed", () => {
    signal?.removeEventListener("abort", close);
    owner?.removeListener("destroyed", close);
    owner?.removeListener("did-navigate", close);
    guest?.dispose();
    guest = undefined;
    toolbar.protocol.unhandle(projectBrowserScheme.scheme);
    closed.resolve();
  });

  function resize() {
    if (!guest || win.isDestroyed()) return;
    const { width, height } = win.getContentBounds();
    guest.view.setBounds({ x: 0, y: toolbarHeight, width, height: Math.max(1, height - toolbarHeight) });
  }
  function paint() {
    if (!guest || win.isDestroyed() || guest.wc.isDestroyed()) return;
    const { wc, online, local, entry } = guest;
    const url = URL.parse(wc.getURL()) ?? new URL(entry);
    let location = url.href;
    if (local(url)) {
      location = url.pathname.slice(1) + url.search + url.hash;
      try { location = decodeURI(location); } catch { /* retain malformed escapes */ }
    }
    const state = {
      location, online, zoom, error, loading: wc.isLoadingMainFrame(),
      back: wc.navigationHistory.canGoBack(), forward: wc.navigationHistory.canGoForward(),
    };
    void win.webContents.executeJavaScript("window.paint(" + JSON.stringify(state) + ")").catch(() => undefined);
  }
  function mount(online: boolean) {
    // A network change revokes the previous document, requests and cookies.
    const previous = guest;
    const next = guestPage(source, online, () => {
      error = zh ? "当前离线。点击右侧「离线」允许联网，再打开外部链接。" : "Offline. Click Offline to enable network access, then reopen the link.";
      paint();
    });
    guest = next;
    let target = next.entry;
    if (previous) {
      const current = URL.parse(previous.wc.getURL());
      if (current && previous.local(current)) {
        current.hostname = new URL(next.entry).hostname;
        target = current.href;
      }
      win.contentView.removeChildView(previous.view);
      previous.dispose();
    }
    const { wc, view } = next;
    win.contentView.addChildView(view);
    resize();
    error = "";
    wc.on("did-start-loading", () => { if (guest === next) { error = ""; paint(); } });
    wc.on("did-navigate", (_event, _url, status) => {
      if (guest !== next) return;
      if (status >= 400) error = zh ? "网页无法打开，请检查文件和读取权限" : "Page unavailable. Check the file and permissions.";
      wc.setZoomFactor(zoom / 100);
      paint();
    });
    wc.on("did-navigate-in-page", () => {
      if (guest === next) { error = ""; paint(); }
    });
    wc.on("did-stop-loading", paint);
    wc.on("did-fail-load", (_event, code, _reason, _url, main) => {
      if (!main || code === -3 || guest !== next) return;
      error = zh ? "加载失败，请检查文件或网络后重试" : "Page failed to load. Check the file or connection.";
      paint();
    });
    wc.on("render-process-gone", () => {
      if (guest !== next) return;
      error = zh ? "页面已停止响应，请刷新" : "Page stopped responding. Reload to try again.";
      paint();
    });
    bindKeys(wc);
    paint();
    void wc.loadURL(target).catch(() => undefined);
    wc.focus();
  }
  async function toggleNetwork() {
    if (confirming || !guest) return;
    if (guest.online) { mount(false); return; }
    confirming = true;
    try {
      const answer = await dialog.showMessageBox(win, {
        type: "question", defaultId: 0, cancelId: 0,
        message: zh ? "允许此预览窗口联网？" : "Allow this preview window to go online?",
        detail: zh ? "页面将重新加载。网页和外部脚本可以向网络发送当前项目中可读取的内容。请仅对信任的网页开启。关闭窗口后权限失效。"
          : "The page will reload. This page and external scripts could send readable project data over the network. Only enable this for trusted content. Access ends when the window closes.",
        buttons: zh ? ["保持离线", "允许联网"] : ["Stay offline", "Allow network"],
      });
      if (answer.response === 1 && !win.isDestroyed()) mount(true);
    } finally { confirming = false; }
  }
  function control(action: string) {
    if (!guest || win.isDestroyed() || guest.wc.isDestroyed()) return;
    const { wc, entry } = guest;
    const history = wc.navigationHistory;
    switch (action) {
      case "back": if (history.canGoBack()) history.goBack(); break;
      case "forward": if (history.canGoForward()) history.goForward(); break;
      case "reload": if (wc.isLoadingMainFrame()) wc.stop(); else wc.reload(); break;
      case "home": void wc.loadURL(entry).catch(() => undefined); break;
      case "network": void toggleNetwork().catch(() => undefined); return;
      case "plus":
      case "minus":
      case "reset":
        zoom = action === "reset" ? 100 : Math.min(200, Math.max(50, zoom + (action === "plus" ? 10 : -10)));
        wc.setZoomFactor(zoom / 100);
        paint();
        break;
      default: return;
    }
    wc.focus();
  }
  function bindKeys(contents: WebContents) {
    contents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown" || input.isComposing) return;
      if (input.key === "Escape") {
        // A native page dialog (e.g. an image lightbox) owns its first Escape.
        if (guest?.wc === contents) {
          void contents.executeJavaScriptInIsolatedWorld(1001, [{ code: "!!document.querySelector('dialog[open],:popover-open,:fullscreen')" }])
            .then(inUse => { if (!inUse && guest?.wc === contents) close(); }).catch(() => undefined);
        } else close();
        return;
      }
      const key = input.key.toLowerCase();
      const shortcuts: Record<string, string> = { "+": "plus", "=": "plus", "-": "minus", "0": "reset", r: "reload", "[": "back", "]": "forward" };
      const action = input.control || input.meta ? shortcuts[key]
        : input.alt && key === "arrowleft" ? "back" : input.alt && key === "arrowright" ? "forward" : undefined;
      if (action) { event.preventDefault(); control(action); }
    });
  }

  try {
    toolbar.protocol.handle(projectBrowserScheme.scheme, request => {
      const url = new URL(request.url);
      if (url.host !== "toolbar") return new Response(null, { status: 403 });
      if (request.method === "POST" && url.pathname.startsWith("/control/")) {
        control(url.pathname.slice("/control/".length));
        return new Response(null, { status: 204 });
      }
      if (url.pathname !== "/") return new Response(null, { status: 404 });
      return new Response(browserToolbar(locale), { headers: { "Content-Type": "text/html; charset=utf-8" } });
    });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", event => event.preventDefault());
    bindKeys(win.webContents);
    win.on("resize", resize);
    await win.loadURL("onepix-page://toolbar/");
    signal?.throwIfAborted();
    mount(false);
    win.show();
    return { closed: closed.promise };
  } catch (cause) {
    close();
    throw cause;
  }
}
