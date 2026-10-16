import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { defaultStyleBrand, defaultStyleLayout, styleSourceBodySchema, type StyleSourceBody } from "@onepix/domain";
import { unwrapResource } from "@onepix/application";
import { FileResourceOwnerRepository, FileResourceIntentAdmissionStore, FileResourceAttachmentStore, FileResourceCatalog } from "@onepix/persistence";
import { canonicalAgentJson } from "../../persistence/src/agent-record-file.js";
import { StyleFontLoader, StyleSourceValidator } from "@onepix/resources/node";
import { StyleResourceOwner } from "../src/style-owner.js";
import { describeResource } from "../src/resource-descriptor.js";

it("publishes exact leaf dependencies and validates the actual preset fonts", async () => {
  const root = await mkdtemp(join(tmpdir(), "onepix-style-v2-"));
  try {
    const context = { actor: "user", task_scope: { kind: "global" }, allow_global: true, operation_id: "resource_operation_v2", timestamp: "2026-10-16T00:00:00Z" } as const;
    const repository = new FileResourceOwnerRepository({ root, kind: "style", body: styleSourceBodySchema, isSystemId: () => false });
    const files = new FileResourceAttachmentStore({ root, isSystemId: () => false });
    const validator = new StyleSourceValidator({ files, fonts: new StyleFontLoader({ packagedRoot: resolve("resources"), files }), styles: repository });
    const owner = new StyleResourceOwner({ repository, admissions: new FileResourceIntentAdmissionStore({ root, kind: "style", body: styleSourceBodySchema, isSystemId: () => false }), files, validation: validator, isSystemId: () => false, digests: { digest: async value => createHash("sha256").update(canonicalAgentJson(value)).digest("hex") }, bytesDigest: { digest: async bytes => createHash("sha256").update(bytes).digest("hex") } });
    const save = async (id: string, body: StyleSourceBody) => {
      const identity = { id, kind: "style", scope: context.task_scope } as const;
      unwrapResource(await owner.mutate({ ...context, operation_id: `resource_operation_${id}` }, { schema_version: 1, action: "create", identity, fields: { name: id, summary: "", applicability: { stages: [], tags: [], languages: [], condition: "" } }, body, reason: "Create a style component" }));
      return unwrapResource(await owner.get(context, identity))!.content;
    };
    const layout = await save("layout", { schema_version: 2, style_type: "layout", description: "", spec: defaultStyleLayout });
    const brand = await save("brand", { schema_version: 2, style_type: "brand", description: "", spec: defaultStyleBrand });
    const preset = await save("preset", { schema_version: 2, style_type: "preset", description: "", spec: { schema_version: 1, layout: { ...layout.metadata.ref, kind: "style" }, brand: { ...brand.metadata.ref, kind: "style" }, art: null, camera: null } });
    expect(preset.metadata.dependencies).toEqual([layout.metadata.ref, brand.metadata.ref]);
    const catalog = new FileResourceCatalog({ root, describe: describeResource });
    const page = unwrapResource(await catalog.list(context, { scope: context.task_scope, kinds: ["style"], query: "", lifecycle: "live", defaults_only: false, limit: 32, style_type: "preset" }));
    expect(page.items.map(item => [item.ref.id, item.style_type])).toEqual([["preset", "preset"]]);
    expect(await validator.validate(context, preset)).toEqual({ state: "passed", issues: [] });
    const broken = structuredClone(preset);
    if (broken.body.schema_version !== 2 || broken.body.style_type !== "preset") throw Error("missing preset");
    broken.body.spec.brand = { ...layout.metadata.ref, kind: "style" };
    expect((await validator.validate(context, broken)).state).toBe("failed");
  } finally { await rm(root, { recursive: true, force: true }); }
});
