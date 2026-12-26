export const secureWebPreferences = Object.freeze({
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
});

export const contentSecurityPolicy =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' onepix-media: onepix-project: onepix-resource: data:; media-src 'self' onepix-media: onepix-project: blob:; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'";

export const trustedAppOrigin = "onepix://app";
export const trustedAppUrl = "onepix://app/index.html";

type Dispose = () => void;
interface PermissionDetails {
  readonly isMainFrame?: boolean;
  readonly requestingUrl?: string;
  readonly mediaType?: string;
  readonly mediaTypes?: readonly string[];
}
type PermissionCheckHandler = (
  webContents: unknown,
  permission: string,
  requestingOrigin: string,
  details?: PermissionDetails,
) => boolean;
type PermissionRequestHandler = (
  webContents: unknown,
  permission: string,
  callback: (allowed: boolean) => void,
  details?: PermissionDetails,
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

interface ActiveSessionPolicy {
  readonly cleanup: RetryableCleanup;
  cleanupPending: boolean;
  owner: object;
}

const pendingInstallCleanup = new WeakMap<SessionPolicyAdapter, RetryableCleanup>();
const activePolicies = new WeakMap<SessionPolicyAdapter, ActiveSessionPolicy>();

export function isTrustedNavigationUrl(value: string): boolean {
  return (
    value === trustedAppUrl ||
    value === `${trustedAppUrl}#settings` ||
    value === `${trustedAppUrl}#tasks`
  );
}

export function isTrustedAppDocumentUrl(value: string): boolean {
  return value.split("#", 1)[0] === trustedAppUrl;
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

function trustedMicrophone(origin: string, details: PermissionDetails | undefined, request: boolean):boolean {
  if (origin !== trustedAppOrigin || details?.isMainFrame !== true ||
      !isTrustedAppDocumentUrl(details.requestingUrl ?? "")) return false;
  return request ? details.mediaTypes?.length === 1 && details.mediaTypes[0] === "audio"
    : details.mediaType === "audio";
}

function isTrustedFullscreenRequest(
  permission: string,
  requestingOrigin: string,
  details: PermissionDetails | undefined,
): boolean {
  // Hash routes share the same trusted document, including the product history
  // page. Navigation policy remains separate from fullscreen permission.
  return permission === "fullscreen" &&
    requestingOrigin === trustedAppOrigin &&
    details?.isMainFrame === true &&
    isTrustedAppDocumentUrl(details.requestingUrl ?? "");
}

export function installSessionPolicy(session: SessionPolicyAdapter): Dispose {
  retryFailedInstallCleanup(session);
  const current = activePolicies.get(session);
  if (current?.cleanupPending === true) {
    current.cleanup.run();
    activePolicies.delete(session);
  }

  const owner = {};
  const installed = activePolicies.get(session);
  if (installed !== undefined) {
    installed.owner = owner;
    return createPolicyDisposer(session, installed, owner);
  }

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

    session.setPermissionCheckHandler(
      (_webContents, permission, requestingOrigin, details) =>
        permission === "media" ? trustedMicrophone(requestingOrigin, details, false) :
        isTrustedFullscreenRequest(permission, requestingOrigin, details),
    );
    cleanupActions.unshift(() => session.setPermissionCheckHandler(null));

    session.setPermissionRequestHandler(
      (_webContents, permission, callback, details) => callback(
        permission === "media" ? trustedMicrophone(trustedAppOrigin, details, true) :
        isTrustedFullscreenRequest(permission, trustedAppOrigin, details),
      ),
    );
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
  const policy: ActiveSessionPolicy = {
    cleanup,
    cleanupPending: false,
    owner,
  };
  activePolicies.set(session, policy);
  return createPolicyDisposer(session, policy, owner);
}

function createPolicyDisposer(
  session: SessionPolicyAdapter,
  policy: ActiveSessionPolicy,
  owner: object,
): Dispose {
  let released = false;
  return () => {
    if (released) {
      return;
    }
    if (activePolicies.get(session) !== policy || policy.owner !== owner) {
      released = true;
      return;
    }
    try {
      policy.cleanup.run();
    } catch {
      policy.cleanupPending = true;
      throw new Error("Security policy cleanup failed");
    }
    policy.cleanupPending = false;
    activePolicies.delete(session);
    released = true;
  };
}
