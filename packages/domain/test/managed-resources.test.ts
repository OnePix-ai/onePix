import { expect, it } from "vitest";
import * as domain from "../src/index.js";

it("keeps media and resource exact references discriminated without widening ResourceKind", () => {
  const ref = { kind: "knowledge", id: "saved-summary", scope: { kind: "global" }, revision: 0, digest: "a".repeat(64) };
  const asset = { asset_id: "scene", scope: { kind: "global" }, revision: 2, digest: "b".repeat(64) };
  expect(domain.managedReferenceSchema).toBeDefined();
  expect(domain.managedReferenceSchema.parse({ kind: "resource", ref })).toEqual({ kind: "resource", ref });
  expect(domain.managedReferenceSchema.parse({ kind: "asset", ref: asset })).toEqual({ kind: "asset", ref: asset });
  expect(domain.managedReferenceSchema.safeParse({ kind: "resource", ref: asset }).success).toBe(false);
  expect(domain.managedReferenceSchema.safeParse({ kind: "asset", ref }).success).toBe(false);
  expect(domain.resourceKindSchema.safeParse("media").success).toBe(false);
});
