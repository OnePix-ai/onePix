export const secureWebPreferences = Object.freeze({
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
});

export const contentSecurityPolicy =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' onepix-media: onepix-resource: data:; media-src 'self' onepix-media:; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'";

export const trustedAppOrigin = "onepix://app";
export const trustedAppUrl = "onepix://app/index.html";

type Dispose = () => void;
type PermissionCheckHandler = (...args: unknown[]) => boolean;
type PermissionRequestHandler = (
  webContents: unknown,
  permission: string,
  callback: (allowed: boolean) => void,
) => void;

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
  setPermissionCheckHandler(handler: PermissionCheckHandler | null): void;
  setPermissionRequestHandler(handler: PermissionRequestHandler | null): void;
}

class RetryableCleanup {
  #actions: Dispose[];
  #running = false;

  constructor(actions: Dispose[]) {
    this.#actions = actions;
  }

  get hasPending(): boolean {
    return this.#actions.length > 0;
  }

  run(): void {
    if (this.#running || this.#actions.length === 0) {
      return;
    }
    this.#running = true;
    const failed: Dispose[] = [];
    try {
      for (const action of this.#actions) {
        try {
          action();
        } catch {
          failed.push(action);
        }
      }
      this.#actions = failed;
    } finally {
      this.#running = false;
    }
    if (failed.length > 0) {
      throw new Error("Security policy cleanup failed");
    }
  }
}

const pendingInstallCleanup = new WeakMap<SessionPolicyAdapter, RetryableCleanup>();

export function isTrustedNavigationUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "onepix:" &&
      url.hostname === "app" &&
      url.port === "" &&
      url.username === "" &&
      url.password === ""
    );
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

function retryFailedInstallCleanup(session: SessionPolicyAdapter): void {
  const pending = pendingInstallCleanup.get(session);
  if (pending === undefined) {
    return;
  }
  pending.run();
  if (!pending.hasPending) {
    pendingInstallCleanup.delete(session);
  }
}

export function installSessionPolicy(session: SessionPolicyAdapter): Dispose {
  retryFailedInstallCleanup(session);
  const cleanupActions: Dispose[] = [];

  try {
    const disposeBeforeRequest = session.webRequest.onBeforeRequest(({ resourceType, url }) => {
      const normalizedType = resourceType.toLowerCase();
      const isFrame = normalizedType === "mainframe" || normalizedType === "subframe";
      return { cancel: isFrame && !isTrustedNavigationUrl(url) };
    });
    cleanupActions.unshift(disposeBeforeRequest);

    const disposeHeaders = session.webRequest.onHeadersReceived(({ responseHeaders }) => ({
      responseHeaders: withContentSecurityPolicy(responseHeaders),
    }));
    cleanupActions.unshift(disposeHeaders);

    session.setPermissionCheckHandler(() => false);
    cleanupActions.unshift(() => session.setPermissionCheckHandler(null));

    session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    cleanupActions.unshift(() => session.setPermissionRequestHandler(null));
  } catch {
    const rollback = new RetryableCleanup(cleanupActions);
    try {
      rollback.run();
    } catch {
      pendingInstallCleanup.set(session, rollback);
    }
    throw new Error("Security policy installation failed");
  }

  const cleanup = new RetryableCleanup(cleanupActions);
  return () => cleanup.run();
}
