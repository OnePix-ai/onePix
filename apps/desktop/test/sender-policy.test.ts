import { describe, expect, it } from "vitest";

import {
  isTrustedSender,
  type CurrentFrameResolver,
  type ResolvedFrame,
} from "../src/main/sender-policy.js";

const appOrigin = "onepix://app";

class FakeFrame implements ResolvedFrame {
  detached = false;
  destroyed = false;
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

function resolverFor(frame: ResolvedFrame): CurrentFrameResolver {
  return {
    fromId: (processId, routingId) =>
      processId === frame.processId && routingId === frame.routingId ? frame : undefined,
  };
}

describe("isTrustedSender", () => {
  it("accepts the current authoritative onePix main frame", () => {
    const frame = new FakeFrame();

    expect(isTrustedSender(frame, appOrigin, resolverFor(frame))).toBe(true);
  });

  it("rejects structural lookalikes, stale frames, resolver mismatch, and resolver failures", () => {
    const frame = new FakeFrame();
    const lookalike: {
      detached: boolean;
      isDestroyed(): boolean;
      origin: string;
      parent: null;
      processId: number;
      routingId: number;
      top: unknown;
      url: string;
    } = {
      detached: false,
      isDestroyed: () => false,
      origin: appOrigin,
      parent: null,
      processId: 42,
      routingId: 7,
      top: undefined,
      url: "onepix://app/index.html",
    };
    lookalike.top = lookalike;

    expect(isTrustedSender(lookalike, appOrigin, undefined)).toBe(false);
    expect(isTrustedSender(lookalike, appOrigin, resolverFor(frame))).toBe(false);
    expect(isTrustedSender(frame, appOrigin, { fromId: () => undefined })).toBe(false);
    expect(isTrustedSender(frame, appOrigin, { fromId: () => new FakeFrame() })).toBe(false);
    expect(
      isTrustedSender(frame, appOrigin, {
        fromId: () => {
          throw new Error("resolver failed");
        },
      }),
    ).toBe(false);
  });

  it("rejects detached, destroyed, subframe, and distinct-top frames", () => {
    const detached = new FakeFrame();
    detached.detached = true;
    expect(isTrustedSender(detached, appOrigin, resolverFor(detached))).toBe(false);

    const destroyed = new FakeFrame();
    destroyed.destroyed = true;
    expect(isTrustedSender(destroyed, appOrigin, resolverFor(destroyed))).toBe(false);

    const subframe = new FakeFrame();
    subframe.parent = new FakeFrame();
    expect(isTrustedSender(subframe, appOrigin, resolverFor(subframe))).toBe(false);

    const distinctTop = new FakeFrame();
    distinctTop.top = new FakeFrame();
    expect(isTrustedSender(distinctTop, appOrigin, resolverFor(distinctTop))).toBe(false);
  });

  it("requires the mandatory exact serialized origin and URL origin", () => {
    for (const origin of ["null", "file://", "onepix://app.evil", "onepix://app:444"]) {
      const frame = new FakeFrame();
      frame.origin = origin;
      expect(isTrustedSender(frame, appOrigin, resolverFor(frame))).toBe(false);
    }

    for (const url of [
      "devtools://devtools/bundled/inspector.html",
      "data:text/html,hello",
      "file:///tmp/index.html",
      "onepix://app.evil/index.html",
      "onepix://app:444/index.html",
      "onepix://user@app/index.html",
    ]) {
      const frame = new FakeFrame();
      frame.url = url;
      expect(isTrustedSender(frame, appOrigin, resolverFor(frame))).toBe(false);
    }
  });

  it("snapshots untrusted IDs and rejects mutable getters and proxies", () => {
    const authoritative = new FakeFrame();
    let processReads = 0;
    let routingReads = 0;
    const mutable = new Proxy(authoritative, {
      get(target, property, receiver) {
        if (property === "processId") {
          processReads += 1;
          return processReads === 1 ? 42 : 99;
        }
        if (property === "routingId") {
          routingReads += 1;
          return routingReads === 1 ? 7 : 8;
        }
        return Reflect.get(target, property, receiver);
      },
    });

    expect(isTrustedSender(mutable, appOrigin, { fromId: () => authoritative })).toBe(false);
    expect(processReads).toBe(1);
    expect(routingReads).toBe(1);
  });
});
