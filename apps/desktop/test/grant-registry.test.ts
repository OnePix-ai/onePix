import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { mediaLimits } from "@onepix/media";

import {
  RenderGrantRegistry,
  type RenderGrantScope,
} from "../src/main/protocols/grant-registry.js";

const bundleDigest = "a".repeat(64);
const resourceDigest = "b".repeat(64);
const mediaDigest = "c".repeat(64);

function scope(overrides: Partial<RenderGrantScope> = {}): RenderGrantScope {
  return {
    bundle: {
      digest: bundleDigest,
      id: "onepix.1080x1920.editorial",
      version: "1.0.0",
    },
    media: [
      {
        digest: mediaDigest,
        mediaType: "video/mp4",
        size: 10,
        target: "/internal/media/clip.mp4",
      },
    ],
    purpose: "preview",
    resources: [
      {
        digest: resourceDigest,
        mediaType: "image/png",
        size: 17,
        target: "/internal/resources/poster.png",
      },
    ],
    taskId: "task_01j00000000000000000000000",
    ...overrides,
  };
}

function registryAt(now = 1_000) {
  let monotonicNow = now;
  const random = Uint8Array.from({ length: 32 }, (_, index) => index);
  const hashInputs: string[] = [];
  const registry = new RenderGrantRegistry({
    clock: { now: () => monotonicNow },
    hashToken: (token) => {
      hashInputs.push(token);
      return createHash("sha256").update(token).digest("hex");
    },
    randomBytes: (size) => {
      expect(size).toBe(32);
      return random;
    },
  });
  return {
    hashInputs,
    registry,
    setNow(value: number) {
      monotonicNow = value;
    },
  };
}

describe("RenderGrantRegistry", () => {
  it("issues an opaque 256-bit base64url token and hashes the raw token", () => {
    const { hashInputs, registry } = registryAt();

    const token = registry.issue(scope(), 5_000);

    expect(token).toBe(
      Buffer.from(Uint8Array.from({ length: 32 }, (_, index) => index)).toString(
        "base64url",
      ),
    );
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(hashInputs).toEqual([token]);
  });

  it("atomically consumes issued to an opaque active handle once", async () => {
    const { registry } = registryAt();
    const expected = scope();
    const token = registry.issue(expected, 5_000);

    const attempts = await Promise.all([
      Promise.resolve().then(() => registry.consume(token, expected)),
      Promise.resolve().then(() => registry.consume(token, expected)),
    ]);
    const active = attempts.find((value) => value !== undefined);

    expect(attempts.filter((value) => value !== undefined)).toHaveLength(1);
    expect(active).toBeDefined();
    expect(registry.bundleFor(active!)).toEqual(expected.bundle);
    expect(registry.hasContent(active!, "resource", resourceDigest)).toBe(true);
    expect(registry.hasContent(active!, "media", mediaDigest)).toBe(true);
  });

  it("does not burn an issued token when task, bundle, purpose, or content scope is wrong", () => {
    const wrongScopes: RenderGrantScope[] = [
      scope({ taskId: "task_01j11111111111111111111111" }),
      scope({
        bundle: {
          digest: "d".repeat(64),
          id: "onepix.1080x1920.editorial",
          version: "1.0.0",
        },
      }),
      scope({ purpose: "frame" }),
      scope({
        resources: [
          {
            digest: "e".repeat(64),
            mediaType: "image/png",
            size: 17,
            target: "/internal/resources/poster.png",
          },
        ],
      }),
      scope({
        media: [
          {
            digest: mediaDigest,
            mediaType: "video/mp4",
            size: 10,
            target: "/different/internal/clip.mp4",
          },
        ],
      }),
      scope({
        resources: [
          {
            ...scope().resources[0]!,
            size: 18,
          },
        ],
      }),
    ];

    for (const wrong of wrongScopes) {
      const { registry } = registryAt();
      const expected = scope();
      const token = registry.issue(expected, 5_000);
      expect(registry.consume(token, wrong)).toBeUndefined();
      expect(registry.consume(token, expected)).toBeDefined();
    }
  });

  it("treats tokens as case-sensitive and rejects forgeries without leaking secrets", () => {
    const { registry } = registryAt();
    const expected = scope();
    const token = registry.issue(expected, 5_000);
    const forged = `${token.slice(0, -1)}${token.endsWith("A") ? "a" : "A"}`;

    expect(registry.consume(forged, expected)).toBeUndefined();
    expect(() => registry.consume(`${token}/suffix`, expected)).not.toThrow();
    expect(registry.consume(token, expected)).toBeDefined();
  });

  it("expires at now >= expiry, clears roots, and ignores wall-clock changes", () => {
    const wallNow = vi.spyOn(Date, "now").mockReturnValue(9_999_999_999);
    try {
      const issued = registryAt(5_000);
      const token = issued.registry.issue(scope(), 500);
      wallNow.mockReturnValue(1);
      issued.setNow(5_499);
      const active = issued.registry.consume(token, scope());
      expect(active).toBeDefined();
      issued.setNow(5_500);
      expect(issued.registry.bundleFor(active!)).toBeUndefined();
      expect(
        issued.registry.hasContent(active!, "resource", resourceDigest),
      ).toBe(false);

      const boundary = registryAt(8_000);
      const boundaryToken = boundary.registry.issue(scope(), 500);
      boundary.setNow(8_500);
      expect(boundary.registry.consume(boundaryToken, scope())).toBeUndefined();
    } finally {
      wallNow.mockRestore();
    }
  });

  it("never extends lifetime when an injected clock rolls backward", () => {
    const state = registryAt(10_000);
    const token = state.registry.issue(scope(), 100);
    state.setNow(10_090);
    expect(state.registry.hasIssued(token)).toBe(true);
    state.setNow(1);
    expect(state.registry.hasIssued(token)).toBe(true);
    state.setNow(10_100);
    expect(state.registry.hasIssued(token)).toBe(false);
  });

  it("requires a positive TTL no greater than the maximum render timeout", () => {
    const { registry } = registryAt();

    for (const ttl of [0, -1, mediaLimits.maxRenderTimeoutMs + 1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => registry.issue(scope(), ttl)).toThrow("Invalid render grant");
    }
    expect(registry.issue(scope(), mediaLimits.maxRenderTimeoutMs)).toBeTypeOf("string");
  });

  it.each([
    [2 ** 54, 3],
    [2 ** 66, 9_000],
  ] as const)(
    "rejects an imprecise expiry at monotonic now %s with TTL %s",
    (now, ttlMs) => {
      const registry = new RenderGrantRegistry({
        clock: { now: () => now },
        randomBytes: () => new Uint8Array(32),
      });

      expect(() => registry.issue(scope(), ttlMs)).toThrow(
        "Invalid render grant",
      );
    },
  );

  it.each([
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ])("rejects a fractional or unsafe monotonic clock value: %s", (now) => {
    const registry = new RenderGrantRegistry({
      clock: { now: () => now },
      randomBytes: () => new Uint8Array(32),
    });

    expect(() => registry.issue(scope(), 3)).toThrow("Invalid render grant");
  });

  it("requires an exactly representable safe-integer expiry", () => {
    const accepted = registryAt(Number.MAX_SAFE_INTEGER - 3);
    const token = accepted.registry.issue(scope(), 3);
    expect(accepted.registry.hasIssued(token)).toBe(true);
    accepted.setNow(Number.MAX_SAFE_INTEGER);
    expect(accepted.registry.hasIssued(token)).toBe(false);

    const rejected = registryAt(Number.MAX_SAFE_INTEGER - 2);
    expect(() => rejected.registry.issue(scope(), 3)).toThrow(
      "Invalid render grant",
    );
  });

  it("floors the default monotonic clock to integer milliseconds", () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(1_000.75);
    try {
      const registry = new RenderGrantRegistry({
        randomBytes: () => new Uint8Array(32),
      });
      const token = registry.issue(scope(), 1);
      now.mockReturnValue(1_000.999);
      expect(registry.hasIssued(token)).toBe(true);
      now.mockReturnValue(1_001);
      expect(registry.hasIssued(token)).toBe(false);
    } finally {
      now.mockRestore();
    }
  });

  it("takes one descriptor-safe frozen snapshot and rejects accessors and proxies", () => {
    const { registry } = registryAt();
    const getter = vi.fn(() => "preview");
    const accessorScope = {
      ...scope(),
      get purpose(): "preview" {
        return getter() as "preview";
      },
    };
    const proxyRead = vi.fn();
    const proxyScope = new Proxy(scope(), {
      get(target, property, receiver) {
        proxyRead();
        return Reflect.get(target, property, receiver);
      },
    });

    expect(() => registry.issue(accessorScope, 1_000)).toThrow(
      "Invalid render grant",
    );
    expect(getter).not.toHaveBeenCalled();
    expect(() => registry.issue(proxyScope, 1_000)).toThrow(
      "Invalid render grant",
    );
    expect(proxyRead).not.toHaveBeenCalled();

    const mutable = scope();
    const token = registry.issue(mutable, 1_000);
    (mutable.bundle as { digest: string }).digest = "f".repeat(64);
    (mutable.resources[0] as { target: string }).target = "/changed/path";
    const active = registry.consume(token, scope());
    expect(active).toBeDefined();
    expect(Object.isFrozen(registry.bundleFor(active!)!)).toBe(true);
  });

  it("revokes active grants and removes all protocol lookup state", () => {
    const { registry } = registryAt();
    const token = registry.issue(scope(), 5_000);
    const active = registry.consume(token, scope())!;

    expect(registry.hasContent(active, "resource", resourceDigest)).toBe(true);
    registry.revoke(active);
    registry.revoke(active);

    expect(registry.bundleFor(active)).toBeUndefined();
    expect(registry.hasContent(active, "resource", resourceDigest)).toBe(false);
    expect(registry.hasContent(active, "media", mediaDigest)).toBe(false);
  });

  it("matches the complete request scope and projects each digest to one protocol", () => {
    const { registry } = registryAt();
    const expected = scope();
    const active = registry.consume(
      registry.issue(expected, 5_000),
      expected,
    )!;

    expect(
      registry.matchesRequestScope(active, {
        bundle: expected.bundle,
        contentDigests: [mediaDigest, resourceDigest],
        purpose: expected.purpose,
        taskId: expected.taskId,
      }),
    ).toBe(true);
    expect(registry.contentProtocolFor(active, resourceDigest)).toBe(
      "resource",
    );
    expect(registry.contentProtocolFor(active, mediaDigest)).toBe("media");
    expect(registry.contentProtocolFor(active, "f".repeat(64))).toBeUndefined();

    for (const candidate of [
      {
        bundle: expected.bundle,
        contentDigests: [resourceDigest],
        purpose: expected.purpose,
        taskId: expected.taskId,
      },
      {
        bundle: expected.bundle,
        contentDigests: [mediaDigest, resourceDigest],
        purpose: "frame" as const,
        taskId: expected.taskId,
      },
      {
        bundle: expected.bundle,
        contentDigests: [mediaDigest, resourceDigest],
        purpose: expected.purpose,
        taskId: "task_01j11111111111111111111111",
      },
      {
        bundle: { ...expected.bundle, digest: "f".repeat(64) },
        contentDigests: [mediaDigest, resourceDigest],
        purpose: expected.purpose,
        taskId: expected.taskId,
      },
    ]) {
      expect(registry.matchesRequestScope(active, candidate)).toBe(false);
    }
  });

  it("revokes an issued token before activation", () => {
    const { registry } = registryAt();
    const token = registry.issue(scope(), 5_000);

    registry.revoke(token);

    expect(registry.hasIssued(token)).toBe(false);
    expect(registry.consume(token, scope())).toBeUndefined();
  });

  it("rejects sparse arrays and symbol properties without evaluating accessors", () => {
    const { registry } = registryAt();
    const sparse = scope();
    const sparseResources = new Array<RenderGrantScope["resources"][number]>(2);
    sparseResources[1] = sparse.resources[0]!;
    const hidden = Symbol("hidden");
    const symbolScope = scope() as RenderGrantScope & {
      [hidden]?: string;
    };
    Object.defineProperty(symbolScope, hidden, {
      enumerable: false,
      get: () => {
        throw new Error("must not evaluate");
      },
    });

    expect(() =>
      registry.issue(scope({ resources: sparseResources }), 1_000),
    ).toThrow("Invalid render grant");
    expect(() => registry.issue(symbolScope, 1_000)).toThrow(
      "Invalid render grant",
    );
  });

  it("rejects array subclasses and inherited map reentry before invoking species", () => {
    const { registry } = registryAt();
    const speciesRead = vi.fn();
    class ContentArray extends Array<RenderGrantScope["resources"][number]> {
      static override get [Symbol.species](): ArrayConstructor {
        speciesRead();
        return Array;
      }
    }
    const subclass = new ContentArray();
    subclass.push(scope().resources[0]!);

    const mapReentry = vi.fn(() => {
      throw new Error("map reentry");
    });
    const inheritedMap = [...scope().resources];
    Object.setPrototypeOf(
      inheritedMap,
      Object.assign(Object.create(Array.prototype), { map: mapReentry }),
    );

    expect(() =>
      registry.issue(scope({ resources: subclass }), 1_000),
    ).toThrow("Invalid render grant");
    expect(speciesRead).not.toHaveBeenCalled();
    expect(() =>
      registry.issue(scope({ resources: inheritedMap }), 1_000),
    ).toThrow("Invalid render grant");
    expect(mapReentry).not.toHaveBeenCalled();
  });

  it("rejects an own iterator without invoking it", () => {
    const { registry } = registryAt();
    const iterator = vi.fn(() => {
      throw new Error("iterator reentry");
    });
    const resources = [...scope().resources];
    Object.defineProperty(resources, Symbol.iterator, { value: iterator });

    expect(() =>
      registry.issue(scope({ resources }), 1_000),
    ).toThrow("Invalid render grant");
    expect(iterator).not.toHaveBeenCalled();
  });

  it.each([
    "",
    " ",
    "../escape",
    "Task_Upper",
    "20250102_030405_UPPER",
    "20250102_030405_",
  ])("rejects task IDs outside taskIdSchema semantics: %j", (taskId) => {
    const { registry } = registryAt();

    expect(() => registry.issue(scope({ taskId }), 1_000)).toThrow(
      "Invalid render grant",
    );
  });

  it.each([
    "1.0.0-01",
    "1.0.0-alpha..1",
    "1.0.0-alpha.",
    "1.0.0-.alpha",
  ])("rejects malformed immutable bundle prerelease versions: %s", (version) => {
    const { registry } = registryAt();

    expect(() =>
      registry.issue(
        scope({
          bundle: {
            ...scope().bundle,
            version,
          },
        }),
        1_000,
      ),
    ).toThrow("Invalid render grant");
  });

  it.each(["", "not-a-digest", "A".repeat(64), "a".repeat(63)])(
    "rejects non-SHA-256 hashToken output: %j",
    (hash) => {
      const registry = new RenderGrantRegistry({
        hashToken: () => hash,
        randomBytes: () => new Uint8Array(32),
      });

      expect(() => registry.issue(scope(), 1_000)).toThrow(
        "Invalid render grant",
      );
    },
  );

  it.each([
    -1,
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
    mediaLimits.templateAssetBytes + 1,
  ])("rejects an invalid or oversized resource size: %s", (size) => {
    const { registry } = registryAt();

    expect(() =>
      registry.issue(
        scope({
          resources: [{ ...scope().resources[0]!, size }],
        }),
        1_000,
      ),
    ).toThrow("Invalid render grant");
  });

  it.each([
    -1,
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
    mediaLimits.downloadBytes + 1,
  ])("rejects an invalid or oversized media size: %s", (size) => {
    const { registry } = registryAt();

    expect(() =>
      registry.issue(
        scope({
          media: [{ ...scope().media[0]!, size }],
        }),
        1_000,
      ),
    ).toThrow("Invalid render grant");
  });

  it("rejects resource, media, and combined cumulative budget overflow", () => {
    const digest = (index: number) => index.toString(16).padStart(64, "0");
    const resources = Array.from({ length: 4 }, (_, index) => ({
      digest: digest(index + 1),
      mediaType: "image/png",
      size: mediaLimits.templateAssetBytes,
      target: `resource-${index}`,
    }));
    const media = [
      {
        digest: digest(10),
        mediaType: "video/mp4",
        size: Math.floor(mediaLimits.downloadBytes / 2) + 1,
        target: "media-1",
      },
      {
        digest: digest(11),
        mediaType: "video/mp4",
        size: Math.floor(mediaLimits.downloadBytes / 2) + 1,
        target: "media-2",
      },
    ];
    const combinedResources = resources.slice(0, 3);
    const combinedMedia = [
      {
        ...media[0]!,
        size: mediaLimits.downloadBytes - mediaLimits.templateBundleBytes + 1,
      },
    ];

    expect(() =>
      registryAt().registry.issue(scope({ resources }), 1_000),
    ).toThrow("Invalid render grant");
    expect(() =>
      registryAt().registry.issue(scope({ media }), 1_000),
    ).toThrow("Invalid render grant");
    expect(() =>
      registryAt().registry.issue(
        scope({ media: combinedMedia, resources: combinedResources }),
        1_000,
      ),
    ).toThrow("Invalid render grant");
  });

  it("rejects duplicate declarations within one protocol scope", () => {
    const duplicateResource = {
      ...scope().resources[0]!,
      target: "/internal/resources/duplicate.png",
    };

    expect(() =>
      registryAt().registry.issue(
        scope({ resources: [scope().resources[0]!, duplicateResource] }),
        1_000,
      ),
    ).toThrow("Invalid render grant");
  });

  it("treats each protocol scope as a canonical unordered digest set", () => {
    const secondResource = {
      digest: "d".repeat(64),
      mediaType: "image/webp",
      size: 9,
      target: "/internal/resources/second.webp",
    };
    const secondMedia = {
      digest: "e".repeat(64),
      mediaType: "audio/wav",
      size: 8,
      target: "/internal/media/second.wav",
    };
    const issued = scope({
      media: [scope().media[0]!, secondMedia],
      resources: [secondResource, scope().resources[0]!],
    });
    const consumed = scope({
      media: [secondMedia, scope().media[0]!],
      resources: [scope().resources[0]!, secondResource],
    });
    const { registry } = registryAt();

    const active = registry.consume(
      registry.issue(issued, 1_000),
      consumed,
    );

    expect(active).toBeDefined();
    expect(registry.hasContent(active!, "resource", secondResource.digest)).toBe(
      true,
    );
    expect(registry.hasContent(active!, "media", secondMedia.digest)).toBe(
      true,
    );
  });

  it("rejects one digest declared in both protocol scopes", () => {
    const sharedDigest = resourceDigest;
    const resources = Array.from({ length: 3 }, (_, index) => ({
      digest: index === 0 ? sharedDigest : `${index}`.repeat(64),
      mediaType: "image/png",
      size: mediaLimits.templateAssetBytes,
      target: `resource-${index}`,
    }));
    const mediaAtLimit = {
      digest: sharedDigest,
      mediaType: "video/mp4",
      size: mediaLimits.downloadBytes - mediaLimits.templateBundleBytes,
      target: "media-shared",
    };
    const acceptedScope = scope({ media: [mediaAtLimit], resources });

    expect(() =>
      registryAt().registry.issue(acceptedScope, 1_000),
    ).toThrow("Invalid render grant");
  });

  it("rejects token-hash reuse while the original grant remains active", () => {
    const { registry } = registryAt();
    const expected = scope();
    const token = registry.issue(expected, 5_000);
    expect(registry.consume(token, expected)).toBeDefined();

    expect(() => registry.issue(expected, 5_000)).toThrow(
      "Invalid render grant",
    );
  });

  it("rejects distinct raw tokens injected into the same active token hash", () => {
    let seed = 1;
    const hashInputs: string[] = [];
    const registry = new RenderGrantRegistry({
      hashToken: (token) => {
        hashInputs.push(token);
        return "f".repeat(64);
      },
      randomBytes: () => new Uint8Array(32).fill(seed++),
    });
    const expected = scope();
    const firstToken = registry.issue(expected, 5_000);
    expect(registry.consume(firstToken, expected)).toBeDefined();

    expect(() => registry.issue(expected, 5_000)).toThrow(
      "Invalid render grant",
    );
    expect(hashInputs[0]).toBe(firstToken);
    expect(hashInputs.at(-1)).not.toBe(firstToken);
  });

  it("rejects a forged active handle without disturbing the real grant", () => {
    const { registry } = registryAt();
    const expected = scope();
    const token = registry.issue(expected, 5_000);
    const active = registry.consume(token, expected)!;
    const forged = Object.freeze({});

    expect(registry.bundleFor(forged)).toBeUndefined();
    expect(registry.hasContent(forged, "resource", resourceDigest)).toBe(false);
    registry.revoke(forged);
    expect(registry.bundleFor(active)).toEqual(expected.bundle);
  });
});
