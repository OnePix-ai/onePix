import { describe, expect, it } from "vitest";

import {
  canonicalProviderJson,
  createProviderConfigSnapshot,
} from "@onepix/provider-adapters";

const BODY = {
  defaults: {},
  profiles: [],
  revision: 1,
  schema_version: 1,
} as const;

describe("provider configuration snapshots", () => {
  it("derives the full snapshot id from canonical safe content", () => {
    const first = createProviderConfigSnapshot(BODY);
    const second = createProviderConfigSnapshot({
      profiles: [...BODY.profiles],
      defaults: { ...BODY.defaults },
      revision: BODY.revision,
      schema_version: 1,
    });

    expect(first).toEqual(second);
    expect(first.snapshot_id).toBe(
      "provider_snapshot_ef337d436abfb725b9b924ada0b592df5b4e9b5e61dd38cda1b8c6ef0cc593ea",
    );
    expect(first.snapshot_id).toMatch(/^provider_snapshot_[a-f0-9]{64}$/u);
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
