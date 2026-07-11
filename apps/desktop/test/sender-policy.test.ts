import { describe, expect, it } from "vitest";

import {
  isTrustedSender,
  resolveTrustedSender,
  type CurrentFrameResolver,
  type ResolvedFrame,
} from "../src/main/sender-policy.js";

const appOrigin = "onepix://app";

class FakeFrame implements ResolvedFrame {
  detached = false;
  destroyed = false;
  frameToken = "frame-token-1";
  origin = appOrigin;
  parent: ResolvedFrame | null = null;
  processId = 42;
  routingId = 7;
  top: ResolvedFrame | null = this;
  url = "onepix://app/index.html";

  isDestroyed(): boolean {
    return this.destroyed;
  }
}

class BrandedResolver implements CurrentFrameResolver {
  readonly branded = new WeakSet<object>();
  current: ResolvedFrame | undefined;
  throwOnResolve = false;

  constructor(eventFrame: object, current: ResolvedFrame | undefined) {
    this.branded.add(eventFrame);
    this.current = current;
  }

  resolveCurrent(frame: unknown): ResolvedFrame | undefined {
    if (this.throwOnResolve) {
      throw new Error("resolver failed");
    }
    return typeof frame === "object" && frame !== null && this.branded.has(frame)
      ? this.current
      : undefined;
  }
}

function separateTopFor(frame: FakeFrame): FakeFrame {
  const top = new FakeFrame();
  top.frameToken = frame.frameToken;
  top.processId = frame.processId;
  top.routingId = frame.routingId;
  frame.top = top;
  return top;
}

describe("isTrustedSender", () => {
  it("accepts distinct current and top wrappers for the same underlying frame", () => {
    const eventFrame = {};
    const current = new FakeFrame();
    separateTopFor(current);
    const resolver = new BrandedResolver(eventFrame, current);

    expect(isTrustedSender(eventFrame, appOrigin, resolver)).toBe(true);
    expect(resolveTrustedSender(eventFrame, appOrigin, resolver)).toMatchObject({
      frame: eventFrame,
      frameToken: "frame-token-1",
      processId: 42,
      routingId: 7,
    });
  });

  it("revalidates a stored token identity when the resolver returns a fresh wrapper", () => {
    const eventFrame = {};
    const first = new FakeFrame();
    separateTopFor(first);
    const resolver = new BrandedResolver(eventFrame, first);
    const snapshot = resolveTrustedSender(eventFrame, appOrigin, resolver);
    const fresh = new FakeFrame();
    separateTopFor(fresh);
    resolver.current = fresh;

    const revalidated = resolveTrustedSender(snapshot?.frame, appOrigin, resolver);
    expect(revalidated).toMatchObject({
      frameToken: snapshot?.frameToken,
      processId: snapshot?.processId,
      routingId: snapshot?.routingId,
    });
  });

  it("rejects token mismatch, stale wrappers, unbranded lookalikes, and resolver throws", () => {
    const eventFrame = {};
    const current = new FakeFrame();
    const top = separateTopFor(current);
    const resolver = new BrandedResolver(eventFrame, current);

    top.frameToken = "different-token";
    expect(isTrustedSender(eventFrame, appOrigin, resolver)).toBe(false);

    top.frameToken = current.frameToken;
    resolver.current = undefined;
    expect(isTrustedSender(eventFrame, appOrigin, resolver)).toBe(false);

    resolver.current = current;
    expect(isTrustedSender({ processId: 42, routingId: 7 }, appOrigin, resolver)).toBe(false);

    resolver.throwOnResolve = true;
    expect(isTrustedSender(eventFrame, appOrigin, resolver)).toBe(false);
  });

  it("rejects detached, destroyed, subframe, and invalid top snapshots", () => {
    for (const mutate of [
      (frame: FakeFrame) => {
        frame.detached = true;
      },
      (frame: FakeFrame) => {
        frame.destroyed = true;
      },
      (frame: FakeFrame) => {
        frame.parent = new FakeFrame();
      },
      (frame: FakeFrame) => {
        const top = separateTopFor(frame);
        top.detached = true;
      },
      (frame: FakeFrame) => {
        const top = separateTopFor(frame);
        top.destroyed = true;
      },
    ]) {
      const eventFrame = {};
      const current = new FakeFrame();
      mutate(current);
      expect(isTrustedSender(eventFrame, appOrigin, new BrandedResolver(eventFrame, current))).toBe(
        false,
      );
    }
  });

  it("requires exact mandatory origin and URL origin on current and top", () => {
    for (const mutate of [
      (frame: FakeFrame) => {
        frame.origin = "null";
      },
      (frame: FakeFrame) => {
        frame.url = "file:///tmp/index.html";
      },
      (frame: FakeFrame) => {
        frame.url = "onepix://app.evil/index.html";
      },
      (frame: FakeFrame) => {
        const top = separateTopFor(frame);
        top.origin = "onepix://app.evil";
      },
      (frame: FakeFrame) => {
        const top = separateTopFor(frame);
        top.url = "onepix://app:444/index.html";
      },
    ]) {
      const eventFrame = {};
      const current = new FakeFrame();
      mutate(current);
      expect(isTrustedSender(eventFrame, appOrigin, new BrandedResolver(eventFrame, current))).toBe(
        false,
      );
    }
  });

  it("never reads getters or proxy traps from the event frame outside the adapter", () => {
    let getterReads = 0;
    const target = Object.defineProperties({}, {
      frameToken: {
        get() {
          getterReads += 1;
          throw new Error("must not read event frame fields");
        },
      },
      processId: {
        get() {
          getterReads += 1;
          throw new Error("must not read event frame fields");
        },
      },
    });
    let proxyReads = 0;
    const eventFrame = new Proxy(target, {
      get(object, property, receiver) {
        proxyReads += 1;
        return Reflect.get(object, property, receiver);
      },
    });
    const current = new FakeFrame();
    separateTopFor(current);

    expect(isTrustedSender(eventFrame, appOrigin, new BrandedResolver(eventFrame, current))).toBe(
      true,
    );
    expect(getterReads).toBe(0);
    expect(proxyReads).toBe(0);
  });
});
