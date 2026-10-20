import { expect, it } from "vitest";
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AssetAdoptionService } from "@onepix/application";
import { assetAdoptionFixture, assetFixtureHash } from "../../../../packages/application/test/asset-adoption-fixture.js";
import { FileAssetAdoptionStore } from "../../../../packages/persistence/src/asset-adoption-store.js";
import { DualScopeAssetAdoptionAuthority, NativeAssetAdoptionMaterializer } from "../../../../packages/node-engine/src/internal/utility/assets/adoption-owner.js";
import { FsArtifactStore, FsTaskStore, FsTaskWorkspaceStore, TaskResourceStore } from "@onepix/persistence";

it.each(["global", "project"] as const)("adopts %s assets with independent scope proofs and real current-task bytes", async kind => {
 const fixture = assetAdoptionFixture(kind === "global" ? { kind } : { kind, project_id: `project_${"a".repeat(26)}` });
 const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-adopt-version-"))), tasksRoot = join(root, "tasks"), at = "2026-10-20T00:00:00.000Z";
 await new FsTaskWorkspaceStore(tasksRoot).create({ schema_version: 1, task_id: fixture.request.target_task_id, output_policy: "global", project_id: fixture.request.target_scope.project_id, display_title: "Project work with global final output", created_at: at, updated_at: at });
 await new FsTaskStore(tasksRoot).saveMetadata(fixture.request.target_task_id, { task_id: fixture.request.target_task_id, created_at: at, status: "pending", input: {} });
 const resources = new TaskResourceStore(tasksRoot), artifacts = new FsArtifactStore(tasksRoot, { now: () => new Date(at) }), store = new FileAssetAdoptionStore(root);
 let sourceAllowed = true, targetAllowed = true;
 const authority = new DualScopeAssetAdoptionAuthority({
   source: { authorize: async version => { if (!sourceAllowed) throw Error("asset_source_scope_denied"); return { version, root_binding: fixture.publication.root_binding, authorization_digest: "e".repeat(64) }; } },
   target: { authorize: async request => { if (!targetAllowed) throw Error("asset_target_scope_denied"); return { target_task_id: request.target_task_id, target_work: request.target_work, target_scope: request.target_scope, admission_digest: "f".repeat(64) }; } },
 });
 const target = new NativeAssetAdoptionMaterializer({ resources, artifacts, revalidate: (admission, signal) => authority.revalidate(admission, signal) });
 const service = () => new AssetAdoptionService({ authority, store, source: { open: async () => fixture, read: async (_admission, entry) => fixture.bytes[entry.id as keyof typeof fixture.bytes] }, target });
 const receipt = await service().adopt(fixture.request, new AbortController().signal);
 expect(receipt.entries.every(entry => entry.target.task_id === fixture.request.target_task_id)).toBe(true);
 const definition = receipt.entries.find(entry => entry.entry_id === "definition")!, front = receipt.entries.find(entry => entry.entry_id === "front")!;
 expect(JSON.parse(new TextDecoder().decode((await resources.resolve(definition.target as import("@onepix/domain").ResourceRef)).bytes)).front).toEqual(front.target);
 expect(definition.transform).toBe("json-remap"); expect(front.transform).toBe("identity");
 expect(receipt.source_authorization_digest).not.toBe(receipt.target_admission_digest);
 expect(receipt.version.scope).toEqual(fixture.manifest.asset.scope);
 expect(receipt.publication_digest).toBe(assetFixtureHash(fixture.publication));
 expect((await service().adopt(fixture.request, new AbortController().signal)).entries).toEqual(receipt.entries);
 sourceAllowed = false;
 await expect(service().adopt({ ...fixture.request, id: "other_adoption" }, new AbortController().signal)).rejects.toThrow("asset_source_scope_denied");
 // Already adopted bytes remain readable; they do not confer a new source grant.
 expect((await resources.resolve(definition.target as import("@onepix/domain").ResourceRef)).bytes.length).toBeGreaterThan(0);
 sourceAllowed = true; targetAllowed = false;
 await expect(service().adopt({ ...fixture.request, id: "third_adoption" }, new AbortController().signal)).rejects.toThrow("asset_target_scope_denied");
});
