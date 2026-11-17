import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { ArtifactStore } from "@onepix/application";
import type { AssetPublicationV1, AssetVersionManifestV1, ResourceScope } from "@onepix/domain";
import { FileMaterialManagementStore, materialDeletionPlanSchema, materialSourceOwnerId, type MaterialDeletionPlanV1 } from "@onepix/persistence";
import type { NativeSourceClient } from "../../native-fs-guard/source-client.js";
import type { NativeWorkspaceClient } from "../../native-fs-guard/workspace-client.js";
import { productionDigest } from "../short-drama/files.js";
import { nativeAssetPayloadSpecifications } from "./publication-owner.js";

const NATIVE_DELETION_MAX_FILES = 128;
const NATIVE_DELETION_MAX_BYTES = 2 * 1024 ** 3;

interface Options {
 tasksRoot: string;
 artifacts: ArtifactStore;
 store: FileMaterialManagementStore;
 source: Pick<NativeSourceClient, "root" | "withFile">;
 native: Pick<NativeWorkspaceClient, "removeOwnedFiles">;
}

export class NativeMaterialFileCleanup {
 constructor(readonly options: Options) {}

 async prepare(rows: readonly { publication: AssetPublicationV1; manifest: AssetVersionManifestV1 }[], signal: AbortSignal): Promise<MaterialDeletionPlanV1> {
  const root = this.options.tasksRoot, rootIdentity = await this.options.source.root(root);
  const files: MaterialDeletionPlanV1["files"] = [], seen = new Set<string>(), sourceOperations = [];
  const observe = async (path: string, sha256: string, byte_count: number) => {
   if (seen.has(path)) return;
   const original = await open(join(root, path), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
   try {
    await this.options.source.withFile({ root, rootIdentity, relativePath: path, original, maxBytes: byte_count, signal }, async reader => {
     if (reader.sha256 !== sha256 || reader.size !== byte_count) throw Error("material_cleanup_source_changed");
     files.push({ root: "artifacts", path, identity: reader.identity, sha256, byte_count });
    });
   } finally { await original.close(); }
   seen.add(path);
  };
  for (const { publication, manifest } of rows) {
   for (const file of nativeAssetPayloadSpecifications(manifest)) {
    await observe(`${publication.publication_task_id}/${file.relative_path}`, file.sha256, file.byte_count);
   }
   if (!publication.operation_id.startsWith("material_publication_")) continue;
   const operationId = publication.operation_id.replace("material_publication_", "material_operation_");
   const operation = await this.options.store.operation(operationId);
   if (!operation?.intent || productionDigest(operation.intent.version) !== productionDigest(publication.version)) throw Error("material_cleanup_original_missing");
   const sourceOwner = materialSourceOwnerId(operationId);
   for (const record of await this.options.artifacts.list(sourceOwner)) {
    if (record.task_id !== sourceOwner) throw Error("material_cleanup_original_changed");
    await observe(`${record.task_id}/${record.path}`, record.sha256, record.size);
   }
   sourceOperations.push(operationId);
  }
  return materialDeletionPlanSchema.parse({ artifact_root_identity: rootIdentity, source_operations: sourceOperations, files });
 }

 async remove(plan: MaterialDeletionPlanV1, scope: ResourceScope, operationId: string, signal: AbortSignal, check: () => Promise<void>) {
  if (plan.files.some(file => file.root !== "artifacts")) throw Error("material_cleanup_requires_new_operation");
  const root = this.options.tasksRoot, rootIdentity = await this.options.source.root(root);
  if (rootIdentity !== plan.artifact_root_identity) throw Error("material_cleanup_root_changed");
  for (let offset = 0; offset < plan.files.length;) {
   let end = offset + 1;
   let bytes = plan.files[offset]!.byte_count;
   while (end < plan.files.length && end - offset < NATIVE_DELETION_MAX_FILES) {
    const next = plan.files[end]!.byte_count;
    if (bytes + next > NATIVE_DELETION_MAX_BYTES) break;
    bytes += next;
    end++;
   }
   await check();
   await this.options.native.removeOwnedFiles({
    project_root: root, root_identity: rootIdentity,
    lease_id: `material-cleanup-${productionDigest([scope, "artifacts"]).slice(0, 32)}`,
    operation_id: productionDigest([operationId, "artifacts", offset]),
    files: plan.files.slice(offset, end).map(({ root: _root, ...file }) => file),
   }, signal);
   offset = end;
  }
 }
}
