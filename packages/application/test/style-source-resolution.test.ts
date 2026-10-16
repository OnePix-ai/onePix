import { expect, it } from "vitest";
import { defaultStyleBrand, defaultStyleLayout, type StyleSourceBody } from "@onepix/domain";
import { readStyleDependencies } from "../src/resources/style-resolution.js";
import type { ResourceOwnedRevision } from "../src/resources/contracts.js";

const ref = (id: string) => ({ id, kind: "style" as const, scope: { kind: "global" as const }, revision: 1, digest: "a".repeat(64) });
const owned = (id: string, body: StyleSourceBody): ResourceOwnedRevision<StyleSourceBody> => ({ metadata: { schema_version: 1, ref: ref(id), name: id, summary: "", origin: "user", dependencies: [], created_at: "2026-10-16T00:00:00Z", updated_at: "2026-10-16T00:00:00Z", applicability: { stages: [], tags: [], languages: [], condition: "" } }, body });
const access = { actor: "user", task_scope: { kind: "global" }, allow_global: true } as const;
it("reads only the exact typed leaves of a preset", async () => {
  const layout = owned("layout", { schema_version: 2, style_type: "layout", description: "", spec: defaultStyleLayout });
  const brand = owned("brand", { schema_version: 2, style_type: "brand", description: "", spec: defaultStyleBrand });
  const preset = owned("preset", { schema_version: 2, style_type: "preset", description: "", spec: { schema_version: 1, layout: ref("layout"), brand: ref("brand"), art: null, camera: null } });
  const result = await readStyleDependencies(access, preset, { readRevision: async (_context, requested) => ({ status: "ok", value: requested.id === "layout" ? layout : brand }) });
  expect(result.map(value => value.metadata.ref.id)).toEqual(["layout", "brand"]);
  await expect(readStyleDependencies(access, preset, { readRevision: async () => ({ status: "ok", value: brand }) })).rejects.toThrow(/exact/u);
});
