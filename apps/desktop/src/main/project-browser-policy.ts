/** Registered before Electron is ready, but handled only in per-window memory partitions. */
export const projectBrowserScheme = {
  scheme: "onepix-page",
  privileges: { standard: true, secure: true, stream: true, corsEnabled: true, supportFetchAPI: true },
};

export function pageAddress(host: string, relativePath: string): string {
  return `onepix-page://${host}/${relativePath.split("/").map(encodeURIComponent).join("/")}`;
}

export function browserPolicy(host: string, online: boolean) {
  function local(url: URL): boolean {
    return url.protocol === "onepix-page:" && url.host === host && !url.username && !url.password;
  }
  function allows(raw: string, type: string): boolean {
    const url = URL.parse(raw);
    if (!url || url.username || url.password) return false;
    if (local(url)) return true;
    if (type !== "mainFrame" && type !== "subFrame") {
      if (url.protocol === "data:" || url.protocol === "blob:") return true;
      if (type === "webSocket" && url.protocol === "wss:") return online;
    }
    return online && (url.protocol === "https:" || url.protocol === "http:");
  }
  return { local, allows };
}

export function browserResponse(response: Response, online: boolean): Response {
  const headers = new Headers(response.headers);
  const remote = online ? " https: http:" : "";
  // Active content belongs only to the unprivileged web view. The main app's
  // CSP, permission handlers, IPC and user profile are never inherited here.
  headers.set("Content-Security-Policy", [
    "default-src 'none'", "base-uri 'self'", "object-src 'none'", "worker-src 'none'",
    "frame-ancestors 'self'", "frame-src 'self'" + remote, "form-action 'self'" + remote,
    "script-src 'self' 'unsafe-inline' blob:" + remote, "style-src 'self' 'unsafe-inline'" + remote,
    "img-src 'self' data: blob:" + remote, "font-src 'self' data:" + remote,
    "media-src 'self' data: blob:" + remote, "connect-src 'self' data: blob:" + remote + (online ? " wss:" : ""),
  ].join("; "));
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-DNS-Prefetch-Control", "off");
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, { headers, status: response.status, statusText: response.statusText });
}
