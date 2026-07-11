export const secureWebPreferences = Object.freeze({
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
});

export const contentSecurityPolicy =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' onepix-media: onepix-resource: data:; media-src 'self' onepix-media:; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'";

type Dispose = () => void;

export interface SessionPolicyAdapter {
  readonly webRequest: {
    onBeforeRequest(
      listener: (details: { resourceType: string; url: string }) => { cancel: boolean },
    ): Dispose;
    onHeadersReceived(
      listener: (details: { responseHeaders: Record<string, string[]> }) => {
        responseHeaders: Record<string, string[]>;
      },
    ): Dispose;
  };
  setPermissionRequestHandler(
    handler:
      | ((webContents: unknown, permission: string, callback: (allowed: boolean) => void) => void)
      | undefined,
  ): void;
  setWindowOpenHandler?(handler: ((details: unknown) => { action: "deny" }) | undefined): void;
}

function isOnePixUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "onepix:" && url.hostname.length > 0;
  } catch {
    return false;
  }
}

function withContentSecurityPolicy(responseHeaders: Record<string, string[]>): Record<string, string[]> {
  const headers: Record<string, string[]> = {};
  for (const [name, value] of Object.entries(responseHeaders)) {
    if (name.toLowerCase() !== "content-security-policy") {
      headers[name] = value;
    }
  }
  headers["Content-Security-Policy"] = [contentSecurityPolicy];
  return headers;
}

export function installSessionPolicy(session: SessionPolicyAdapter): Dispose {
  const disposeBeforeRequest = session.webRequest.onBeforeRequest(({ resourceType, url }) => ({
    cancel: resourceType.toLowerCase() === "mainframe" && !isOnePixUrl(url),
  }));
  const disposeHeaders = session.webRequest.onHeadersReceived(({ responseHeaders }) => ({
    responseHeaders: withContentSecurityPolicy(responseHeaders),
  }));
  session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  session.setWindowOpenHandler?.(() => ({ action: "deny" }));

  let disposed = false;
  return () => {
    if (disposed) {
      return;
    }
    disposed = true;
    try {
      disposeBeforeRequest();
    } catch {
      // A stale network listener remains deny-by-default through its installed callback.
    }
    try {
      disposeHeaders();
    } catch {
      // See the before-request cleanup note above.
    }
    try {
      session.setPermissionRequestHandler(undefined);
    } catch {
      // Electron adapters may not support replacing a handler during teardown.
    }
    try {
      session.setWindowOpenHandler?.(undefined);
    } catch {
      // Electron adapters may not support replacing a handler during teardown.
    }
  };
}
