import { expect, it } from "vitest";
import { resolveAssetAdoptionScopes } from "../../../../packages/node-engine/src/internal/main/planning-workspace-resolution.js";
import { assetAdoptionFixture } from "../../../../packages/application/test/asset-adoption-fixture.js";

it("authenticates project context independently of the final output directory", async () => {
 const fixture = assetAdoptionFixture({ kind: "project", project_id: `project_${"a".repeat(26)}` });
 const targetRoot = { ...fixture.publication.root_binding, scope: fixture.request.target_scope, root_id: "target_root" };
 const options = { source: { authorize: async () => ({ version: fixture.request.version, root_binding: fixture.publication.root_binding, authorization_digest: "e".repeat(64) }) }, target: { authorize: async () => ({ target_task_id: fixture.request.target_task_id, target_work: fixture.request.target_work, target_scope: fixture.request.target_scope, root_binding: targetRoot, admission_digest: "f".repeat(64) }) }, workspaces: { load: async () => ({ schema_version: 1 as const, task_id: fixture.request.target_task_id, output_policy: "global" as const, project_id: fixture.request.target_scope.project_id, display_title: "Project with global final output", created_at: "2026-10-20T00:00:00.000Z", updated_at: "2026-10-20T00:00:00.000Z" }) }, files: { workspaceRoot: async () => ({ root_identity: targetRoot.identity, revision: 0 }) } };
 const result = await resolveAssetAdoptionScopes(options, fixture.request, new AbortController().signal);
 expect(result.target.target_scope).toEqual(fixture.request.target_scope);
 expect(result.source.version.scope).toEqual(fixture.request.version.scope);
 await expect(resolveAssetAdoptionScopes(options, { ...fixture.request, target_scope: { kind: "global" } }, new AbortController().signal)).rejects.toThrow("asset_target_scope_denied");
 await expect(resolveAssetAdoptionScopes({ ...options, files: { workspaceRoot: async () => ({ root_identity: "nfi1:darwin:" + "0".repeat(16) + ":" + "0".repeat(16) + ":" + "0".repeat(32), revision: 0 }) } }, fixture.request, new AbortController().signal)).rejects.toThrow("asset_scope_root_changed");
});
