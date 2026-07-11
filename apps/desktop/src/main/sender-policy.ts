export interface SenderFrame {
  isMainFrame?: true;
  origin?: string;
  parent?: null;
  processId: number;
  routingId: number;
  top: {
    origin?: string;
    processId: number;
    routingId: number;
    url: string;
  };
  url: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function originFor(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (
      url.protocol !== "onepix:" ||
      url.hostname.length === 0 ||
      url.username.length > 0 ||
      url.password.length > 0
    ) {
      return undefined;
    }
    return `${url.protocol}//${url.host}`;
  } catch {
    return undefined;
  }
}

export function isTrustedSender(frame: unknown, appOrigin: string): frame is SenderFrame {
  try {
    if (!isRecord(frame) || !isRecord(frame.top)) {
      return false;
    }
    const declaresElectronMainFrame = "parent" in frame && frame.parent === null;
    const declaresAdapterMainFrame = !("parent" in frame) && frame.isMainFrame === true;
    if (!declaresElectronMainFrame && !declaresAdapterMainFrame) {
      return false;
    }
    if (
      typeof frame.url !== "string" ||
      typeof frame.top.url !== "string" ||
      !isPositiveSafeInteger(frame.processId) ||
      !isPositiveSafeInteger(frame.routingId) ||
      !isPositiveSafeInteger(frame.top.processId) ||
      !isPositiveSafeInteger(frame.top.routingId)
    ) {
      return false;
    }

    const expectedOrigin = originFor(appOrigin);
    return (
      expectedOrigin !== undefined &&
      (!("origin" in frame) || frame.origin === expectedOrigin) &&
      (!("origin" in frame.top) || frame.top.origin === expectedOrigin) &&
      originFor(frame.url) === expectedOrigin &&
      originFor(frame.top.url) === expectedOrigin &&
      frame.processId === frame.top.processId &&
      frame.routingId === frame.top.routingId
    );
  } catch {
    return false;
  }
}
