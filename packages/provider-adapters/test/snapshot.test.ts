import { describe, expect, it } from "vitest";

import {
  canonicalProviderJson,
  createProviderConfigSnapshot,
  verifyProviderConfigSnapshot,
} from "@onepix/provider-adapters";

const BODY = {
  defaults: {},
  profiles: [],
  revision: 1,
  schema_version: 2,
} as const;

describe("provider configuration snapshots", () => {
  it("derives the full snapshot id from canonical safe content", () => {
    const first = createProviderConfigSnapshot(BODY);
    const second = createProviderConfigSnapshot({
      profiles: [...BODY.profiles],
      defaults: { ...BODY.defaults },
      revision: BODY.revision,
      schema_version: 2,
    });

    expect(first).toEqual(second);
    expect(first.snapshot_id).toBe(
      "provider_snapshot_2711b98f38e5e3d31ba0cf395af2d8bb2efebacd8cb1d871eca3b41558e186f6",
    );
    expect(first.snapshot_id).toMatch(/^provider_snapshot_[a-f0-9]{64}$/u);
  });

  it("verifies a canonical safe snapshot and rejects unknown keys or a mismatched digest", () => {
    const snapshot = createProviderConfigSnapshot(BODY);

    expect(verifyProviderConfigSnapshot(snapshot)).toEqual(snapshot);
    expect(() => verifyProviderConfigSnapshot({ ...snapshot, unexpected: true })).toThrow();
    expect(() => verifyProviderConfigSnapshot({
      ...snapshot,
      snapshot_id: `provider_snapshot_${"0".repeat(64)}`,
    })).toThrow();
  });

  it("sorts record keys recursively while preserving array order", () => {
    expect(canonicalProviderJson({ z: [{ b: true, a: "first" }, 2], a: { y: null, x: 1 } }))
      .toBe('{"a":{"x":1,"y":null},"z":[{"a":"first","b":true},2]}');
  });

  it.each([
    ["cycles", (() => { const value: { self?: unknown } = {}; value.self = value; return value; })()],
    ["undefined", { value: undefined }],
    ["non-finite numbers", { value: Number.NaN }],
    ["non-plain prototypes", new Date("2026-07-28T00:00:00.000Z")],
    ["sparse arrays", [, "present"]],
    ["unsupported values", { value: 1n }],
  ])("rejects %s", (_description, value) => {
    expect(() => canonicalProviderJson(value)).toThrow();
  });

});
