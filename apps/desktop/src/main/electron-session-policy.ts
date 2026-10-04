import type { SessionPolicyAdapter } from "./security-policy.js";

type BeforeRequestListener = (
  details: { resourceType: string; url: string },
  callback: (result: { cancel: boolean }) => void,
) => void;
type HeadersReceivedListener = (
  details: { responseHeaders?: Record<string, string[]> },
  callback: (result: { responseHeaders: Record<string, string[]> }) => void,
) => void;
interface PermissionDetails {
  readonly isMainFrame?: boolean;
  readonly requestingUrl?: string;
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

export interface ElectronSessionLike {
  readonly webRequest: {
    onBeforeRequest(listener: BeforeRequestListener | null): void;
    onHeadersReceived(listener: HeadersReceivedListener | null): void;
  };
  setPermissionCheckHandler(handler: PermissionCheckHandler | null): void;
  setPermissionRequestHandler(handler: PermissionRequestHandler | null): void;
}

const adapters = new WeakMap<ElectronSessionLike, SessionPolicyAdapter>();

export function createElectronSessionPolicyAdapter(
  electronSession: ElectronSessionLike,
): SessionPolicyAdapter {
  const existing = adapters.get(electronSession);
  if (existing !== undefined) {
    return existing;
  }

  const adapter: SessionPolicyAdapter = {
    setPermissionCheckHandler(handler): void {
      electronSession.setPermissionCheckHandler(
        handler === null ? null : (...args) => handler(...args),
      );
    },
    setPermissionRequestHandler(handler): void {
      electronSession.setPermissionRequestHandler(
        handler === null
          ? null
          : (webContents, permission, callback, details) =>
              handler(webContents, permission, callback, details),
      );
    },
    webRequest: {
      onBeforeRequest(listener) {
        electronSession.webRequest.onBeforeRequest((details, callback) => {
          callback(
            listener({
              resourceType: details.resourceType,
              url: details.url,
            }),
          );
        });
        return eventDisposer(() => {
          electronSession.webRequest.onBeforeRequest(null);
        });
      },
      onHeadersReceived(listener) {
        electronSession.webRequest.onHeadersReceived((details, callback) => {
          callback(
            listener({
              responseHeaders: details.responseHeaders ?? {},
            }),
          );
        });
        return eventDisposer(() => {
          electronSession.webRequest.onHeadersReceived(null);
        });
      },
    },
  };
  adapters.set(electronSession, adapter);
  return adapter;
}

function eventDisposer(dispose: () => void): () => void {
  let active = true;
  return () => {
    if (!active) {
      return;
    }
    dispose();
    active = false;
  };
}
