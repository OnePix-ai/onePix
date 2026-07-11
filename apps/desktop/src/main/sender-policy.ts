import { trustedAppOrigin } from "./security-policy.js";

export interface ResolvedFrame {
  readonly detached: boolean;
  isDestroyed(): boolean;
  readonly origin: string;
  readonly parent: ResolvedFrame | null;
  readonly processId: number;
  readonly routingId: number;
  readonly top: ResolvedFrame | null;
  readonly url: string;
}

export interface CurrentFrameResolver {
  fromId(processId: number, routingId: number): ResolvedFrame | undefined;
}

interface InputSnapshot {
  frame: object;
  processId: number;
  routingId: number;
}

interface ResolvedSnapshot {
  destroyed: boolean;
  detached: boolean;
  origin: string;
  parent: ResolvedFrame | null;
  processId: number;
  routingId: number;
  top: ResolvedFrame | null;
  url: string;
}

export interface TrustedSenderSnapshot {
  readonly frame: ResolvedFrame;
  readonly processId: number;
  readonly routingId: number;
}

function isRecord(value: unknown): value is Record<PropertyKey, unknown> {
  return typeof value === "object" && value !== null;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function snapshotInput(value: unknown): InputSnapshot | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  try {
    const processId = value.processId;
    const routingId = value.routingId;
    if (!isPositiveSafeInteger(processId) || !isPositiveSafeInteger(routingId)) {
      return undefined;
    }
    return { frame: value, processId, routingId };
  } catch {
    return undefined;
  }
}

function snapshotResolved(frame: ResolvedFrame): ResolvedSnapshot | undefined {
  try {
    const isDestroyed = frame.isDestroyed;
    if (typeof isDestroyed !== "function") {
      return undefined;
    }
    return {
      destroyed: isDestroyed.call(frame),
      detached: frame.detached,
      origin: frame.origin,
      parent: frame.parent,
      processId: frame.processId,
      routingId: frame.routingId,
      top: frame.top,
      url: frame.url,
    };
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

export function resolveTrustedSender(
  frame: unknown,
  appOrigin: string,
  resolver: CurrentFrameResolver | undefined,
): TrustedSenderSnapshot | undefined {
  if (resolver === undefined || appOrigin !== trustedAppOrigin) {
    return undefined;
  }

  const input = snapshotInput(frame);
  if (input === undefined) {
    return undefined;
  }

  let resolved: ResolvedFrame | undefined;
  try {
    resolved = resolver.fromId(input.processId, input.routingId);
  } catch {
    return undefined;
  }
  if (resolved === undefined || resolved !== input.frame) {
    return undefined;
  }

  const current = snapshotResolved(resolved);
  const trusted =
    current !== undefined &&
    current.detached === false &&
    current.destroyed === false &&
    current.origin === trustedAppOrigin &&
    current.parent === null &&
    current.top === resolved &&
    current.processId === input.processId &&
    current.routingId === input.routingId &&
    hasTrustedUrlOrigin(current.url);
  return trusted
    ? { frame: resolved, processId: current.processId, routingId: current.routingId }
    : undefined;
}

export function isTrustedSender(
  frame: unknown,
  appOrigin: string,
  resolver: CurrentFrameResolver | undefined,
): frame is ResolvedFrame {
  return resolveTrustedSender(frame, appOrigin, resolver) !== undefined;
}
