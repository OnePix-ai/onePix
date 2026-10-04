import { trustedAppOrigin } from "./security-policy.js";

export interface ResolvedFrame {
  readonly detached: boolean;
  readonly frameToken: string;
  isDestroyed(): boolean;
  readonly origin: string;
  readonly parent: ResolvedFrame | null;
  readonly processId: number;
  readonly routingId: number;
  readonly top: ResolvedFrame | null;
  readonly url: string;
}

export interface CurrentFrameResolver {
  /**
   * Production must accept only Electron-branded WebFrameMain event frames and resolve
   * their current frame through frameToken/current lookup (for example,
   * WebFrameMain.fromFrameToken). Structural properties on `frame` are never trusted.
   */
  resolveCurrent(frame: unknown): ResolvedFrame | undefined;
}

interface ResolvedSnapshot {
  destroyed: boolean;
  detached: boolean;
  frameToken: string;
  origin: string;
  parent: ResolvedFrame | null;
  processId: number;
  routingId: number;
  top: ResolvedFrame | null;
  url: string;
}

export interface TrustedSenderSnapshot {
  readonly frame: unknown;
  readonly frameToken: string;
  readonly processId: number;
  readonly routingId: number;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function snapshotResolved(frame: ResolvedFrame): ResolvedSnapshot | undefined {
  try {
    const isDestroyed = frame.isDestroyed;
    if (typeof isDestroyed !== "function") {
      return undefined;
    }
    const snapshot = {
      destroyed: isDestroyed.call(frame),
      detached: frame.detached,
      frameToken: frame.frameToken,
      origin: frame.origin,
      parent: frame.parent,
      processId: frame.processId,
      routingId: frame.routingId,
      top: frame.top,
      url: frame.url,
    };
    return typeof snapshot.frameToken === "string" &&
      snapshot.frameToken.length > 0 &&
      isPositiveSafeInteger(snapshot.processId) &&
      isPositiveSafeInteger(snapshot.routingId)
        ? snapshot
        : undefined;
  } catch {
    return undefined;
  }
}

function hasTrustedUrlOrigin(value: string): boolean {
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

function isTrustedFrameSnapshot(snapshot: ResolvedSnapshot): boolean {
  return (
    snapshot.detached === false &&
    snapshot.destroyed === false &&
    snapshot.origin === trustedAppOrigin &&
    snapshot.parent === null &&
    hasTrustedUrlOrigin(snapshot.url)
  );
}

export function resolveTrustedSender(
  frame: unknown,
  appOrigin: string,
  resolver: CurrentFrameResolver | undefined,
): TrustedSenderSnapshot | undefined {
  if (resolver === undefined || appOrigin !== trustedAppOrigin) {
    return undefined;
  }

  let resolved: ResolvedFrame | undefined;
  try {
    resolved = resolver.resolveCurrent(frame);
  } catch {
    return undefined;
  }
  if (resolved === undefined) {
    return undefined;
  }

  const current = snapshotResolved(resolved);
  if (current === undefined || current.top === null || !isTrustedFrameSnapshot(current)) {
    return undefined;
  }
  const top = snapshotResolved(current.top);
  if (
    top === undefined ||
    !isTrustedFrameSnapshot(top) ||
    top.frameToken !== current.frameToken ||
    top.processId !== current.processId ||
    top.routingId !== current.routingId
  ) {
    return undefined;
  }

  return {
    frame,
    frameToken: current.frameToken,
    processId: current.processId,
    routingId: current.routingId,
  };
}

export function isTrustedSender(
  frame: unknown,
  appOrigin: string,
  resolver: CurrentFrameResolver | undefined,
): boolean {
  return resolveTrustedSender(frame, appOrigin, resolver) !== undefined;
}
