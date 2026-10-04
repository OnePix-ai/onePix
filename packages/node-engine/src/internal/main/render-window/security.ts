import { parseScopedProtocolUrl } from "../protocols/render-protocol.js";

export const renderWindowContentSecurityPolicy =
  "default-src 'none'; script-src onepix-render://host/host.js; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self'; media-src 'self'; font-src 'self'; worker-src 'none'; child-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'self'";

type BeforeRequestListener = (
  details: { url: string },
  callback: (result: { cancel: boolean }) => void,
) => void;
type HeadersReceivedListener = (
  details: { responseHeaders?: Record<string, string[]> },
  callback: (result: {
    responseHeaders: Record<string, string[]>;
  }) => void,
) => void;
type PermissionCheckHandler = (...args: unknown[]) => boolean;
type PermissionRequestHandler = (
  webContents: unknown,
  permission: string,
  callback: (allowed: boolean) => void,
  ...details: unknown[]
) => void;
type DownloadListener = (event: { preventDefault(): void }) => void;

export interface RenderSecuritySessionLike {
  readonly webRequest: {
    onBeforeRequest(listener: BeforeRequestListener | null): void;
    onHeadersReceived(listener: HeadersReceivedListener | null): void;
  };
  setPermissionCheckHandler(handler: PermissionCheckHandler | null): void;
  setPermissionRequestHandler(handler: PermissionRequestHandler | null): void;
  on(event: "will-download", listener: DownloadListener): void;
  removeListener(event: "will-download", listener: DownloadListener): void;
}

export interface RenderWindowSecurityRegistration {
  dispose(): void;
}

class RetryablePolicyCleanup {
  #actions: Array<() => void>;

  constructor(actions: Array<() => void>) {
    this.#actions = actions;
  }

  get complete(): boolean {
    return this.#actions.length === 0;
  }

  run(): void {
    const failed: Array<() => void> = [];
    for (const action of this.#actions) {
      try {
        action();
      } catch {
        failed.push(action);
      }
    }
    this.#actions = failed;
    if (failed.length > 0) {
      throw new Error("Render security cleanup failed");
    }
  }
}

const pendingPolicyCleanup = new Set<RetryablePolicyCleanup>();

export function isAllowedRenderWindowUrl(value: string): boolean {
  const parsed = parseScopedProtocolUrl(value, "onepix-render", "host");
  if (parsed.status !== "ok") {
    return false;
  }
  const { segments } = parsed;
  if (
    segments.length === 1 &&
    (segments[0] === "index.html" ||
      segments[0] === "host.js" ||
      segments[0] === "host.css")
  ) {
    return true;
  }
  if (
    segments.length === 2 &&
    segments[0] === "render" &&
    segments[1] === "manifest.json"
  ) {
    return true;
  }
  if (
    segments.length >= 3 &&
    segments[0] === "render" &&
    segments[1] === "bundle"
  ) {
    return true;
  }
  return (
    segments.length === 3 &&
    segments[0] === "render" &&
    (segments[1] === "resource" || segments[1] === "media") &&
    /^[a-f0-9]{64}$/u.test(segments[2] ?? "")
  );
}

export function installRenderWindowSecurity(
  session: RenderSecuritySessionLike,
): RenderWindowSecurityRegistration {
  retryPendingPolicyCleanup();
  const cleanupActions: Array<() => void> = [];
  try {
    session.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: !isAllowedRenderWindowUrl(details.url) });
    });
    cleanupActions.push(() => session.webRequest.onBeforeRequest(null));

    session.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: withRenderCsp(details.responseHeaders ?? {}),
      });
    });
    cleanupActions.push(() => session.webRequest.onHeadersReceived(null));

    session.setPermissionCheckHandler(() => false);
    cleanupActions.push(() => session.setPermissionCheckHandler(null));

    session.setPermissionRequestHandler(
      (_webContents, _permission, callback) => callback(false),
    );
    cleanupActions.push(() => session.setPermissionRequestHandler(null));

    const denyDownload: DownloadListener = (event) => event.preventDefault();
    session.on("will-download", denyDownload);
    cleanupActions.push(() =>
      session.removeListener("will-download", denyDownload),
    );
  } catch {
    const cleanup = new RetryablePolicyCleanup(cleanupActions);
    try {
      cleanup.run();
    } catch {
      pendingPolicyCleanup.add(cleanup);
    }
    throw new Error("Render security installation failed");
  }

  const cleanup = new RetryablePolicyCleanup(cleanupActions);
  return { dispose: () => cleanup.run() };
}

function retryPendingPolicyCleanup(): void {
  for (const cleanup of [...pendingPolicyCleanup]) {
    try {
      cleanup.run();
    } catch {
      // Keep strong ownership until a later install can retry.
    }
    if (cleanup.complete) {
      pendingPolicyCleanup.delete(cleanup);
    }
  }
  if (pendingPolicyCleanup.size > 0) {
    throw new Error("Render security cleanup pending");
  }
}

function withRenderCsp(
  responseHeaders: Record<string, string[]>,
): Record<string, string[]> {
  const headers: Record<string, string[]> = {};
  for (const [name, values] of Object.entries(responseHeaders)) {
    if (name.toLowerCase() !== "content-security-policy") {
      headers[name] = values;
    }
  }
  headers["Content-Security-Policy"] = [
    renderWindowContentSecurityPolicy,
  ];
  return headers;
}
