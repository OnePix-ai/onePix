import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { assetPublicationIntentSchema, type AssetPublicationIntentV1 } from "@onepix/application";
import { assetPublicationSchema, taskRunSchema, taskWorkspaceRecordSchema, type AssetPublicationV1 } from "@onepix/domain";
import { FsArtifactStore, FsProjectOutputIntentStore, FsProjectRepository, FsTaskWorkspaceStore, FsTaskStore, type ProjectOutputIntentRecordV1 } from "../src/index.js";
import { FileAssetPublicationStore } from "../src/asset-publication-store.js";
import { FileAssetReferenceStore } from "../src/asset-reference-store.js";
import { writeAgentRecord } from "../src/agent-record-file.js";
import { ManagedAssetStorage } from "../../node-engine/src/internal/shared/managed-asset-storage.js";
import { AssetRetentionOwner } from "../../node-engine/src/internal/utility/assets/retention-owner.js";
import type { NativeAssetPackageReader } from "../../node-engine/src/internal/utility/assets/package-reader.js";
import { NativeAssetPublicationPayload, nativeAssetPayloadDigest } from "../../node-engine/src/internal/utility/assets/publication-owner.js";
import { ProjectOutputPublisher } from "../../node-engine/src/internal/utility/project-output-publisher.js";
import { NativeFsGuardClient } from "../../node-engine/src/internal/native-fs-guard/client.js";
import { nativeFsGuardRuntimeTargetSchema } from "../../node-engine/src/internal/native-fs-guard/manifest.js";
import { productEntryNativeFixture } from "../../../tests/support/product-entry-native-fixture.js";
import { assetAdoptionFixture, assetFixtureHash } from "../../application/test/asset-adoption-fixture.js";

const namespace = "asset-publications-v1";
const at = "2026-10-20T00:00:00.000Z";
const clock = { now: () => new Date(at) };

export async function seedNativeAssetIntent(root: string, intent: AssetPublicationIntentV1) {
  const operation_id = intent.operation_id;
  const indexId = `task-index:${intent.publication_task_id}`;
  await writeAgentRecord(root, namespace, operation_id, { schema_version: 1, id: operation_id, intent });
  await writeAgentRecord(root, namespace, indexId, {
    schema_version: 1, id: indexId, operation_id, task_id: intent.publication_task_id,
  });
}

export async function seedNativeAssetPublication(root: string, intent: AssetPublicationIntentV1, proof: ProjectOutputIntentRecordV1) {
  const { operation_id, publication_task_id, source_task_id, source_work, version, root_binding, payload_digest } = intent;
  const proofId = `native_${assetFixtureHash({ operationId: operation_id, proof })}`;
  const evidence = { schema_version: 1, id: proofId, operation_id, proof };
  const publication = assetPublicationSchema.parse({
    schema_version: 1, operation_id, publication_task_id, source_task_id, source_work, version, root_binding, payload_digest,
    receipt: { native_manifest_digest: proof.manifest_sha256, outcome: "committed", retained_evidence: { record_id: proofId, digest: assetFixtureHash(evidence) } },
  });
  await seedNativeAssetIntent(root, intent);
  await writeAgentRecord(root, "asset-native-evidence-v1", proofId, evidence);
  const references = new FileAssetReferenceStore(root);
  await references.addEdges([source_task_id, publication_task_id].map(taskId => ({
    id: `ref_${assetFixtureHash({ operationId: operation_id, taskId }).slice(0, 40)}`,
    from: { kind: "publication", id: operation_id, scope: version.scope, task_id: taskId },
    to: version, relation: "publication",
  })));
  await writeAgentRecord(root, namespace, operation_id, { schema_version: 1, id: operation_id, intent, receipt: publication });
  return publication;
}

export async function seedMigratedAssetLocation(root: string, version: AssetPublicationV1["version"], binding: AssetPublicationV1["root_binding"]) {
  const id = `location:${assetFixtureHash(version)}`;
  await writeAgentRecord(root, namespace, id, { id, location: { schema_version: 1, version, revision: 1, binding } });
}

export async function publishedAssetFixture(
  configure?: (fixture: ReturnType<typeof assetAdoptionFixture>) => void, { migrated = true }: { migrated?: boolean } = {},
): Promise<{
  fixture: ReturnType<typeof assetAdoptionFixture>;
  root: string; tasksRoot: string; scopeRoot: string;
  artifacts: FsArtifactStore; tasks: FsTaskStore; workspaces: FsTaskWorkspaceStore;
  publications: FileAssetPublicationStore; references: FileAssetReferenceStore; publication: AssetPublicationV1;
  reader: NativeAssetPackageReader; retention: AssetRetentionOwner; native: Awaited<ReturnType<typeof productEntryNativeFixture>>;
  managedStorage: ManagedAssetStorage;
}> {
  const fixture = assetAdoptionFixture();
  configure?.(fixture);
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-asset-retention-")));
  const tasksRoot = join(root, "tasks"), scopeRoot = join(root, "workspace"), leaseRoot = join(root, "leases");
  await mkdir(tasksRoot);
  await mkdir(scopeRoot);
  await mkdir(leaseRoot);
  const native = await productEntryNativeFixture(scopeRoot);
  const artifacts = new FsArtifactStore(tasksRoot, clock), tasks = new FsTaskStore(tasksRoot), workspaces = new FsTaskWorkspaceStore(tasksRoot);
  const publications = new FileAssetPublicationStore(root), references = new FileAssetReferenceStore(root), intents = new FsProjectOutputIntentStore(tasksRoot, clock);
  const managedStorage = new ManagedAssetStorage({ root, tasksRoot, source: native.nativeSource });
  const request = {
    schema_version: 1 as const, operation_id: "retained_publication", source_task_id: fixture.publication.source_task_id,
    source_work: fixture.publication.source_work, manifest: fixture.manifest, target_scope: { kind: "global" as const }, expected_catalog_revision: 0,
  };
  const rootBinding = { ...fixture.publication.root_binding, identity: native.globalRootIdentity };
  const intent = assetPublicationIntentSchema.parse({
    schema_version: 1, operation_id: request.operation_id, publication_task_id: fixture.publication.publication_task_id,
    source_task_id: request.source_task_id, source_work: request.source_work, version: fixture.publication.version,
    manifest: fixture.manifest, root_binding: rootBinding, payload_digest: nativeAssetPayloadDigest(fixture.manifest),
    request_digest: assetFixtureHash(request), source_authorization_digest: "e".repeat(64), target_admission_digest: "f".repeat(64), expected_catalog_revision: 0,
  });
  await tasks.saveRun(taskRunSchema.parse({
    schema_version: 1, task_id: request.source_task_id, pipeline_id: "asset-preparation", pipeline_version: "1.0.0",
    provider_invocation_scope: "direct", status: "completed", created_at: at, updated_at: at,
  }));
  const signal = new AbortController().signal;
  const centralBinding = await managedStorage.binding(intent.version.scope, signal);
  const payload = new NativeAssetPublicationPayload({
    artifacts, workspaces, clock, source: { read: async (_intent, entry) => fixture.bytes[entry.id as keyof typeof fixture.bytes] },
    revalidate: async () => undefined,
  });
  await payload.prepare({ ...intent, root_binding: centralBinding }, signal);

  // Construct the original on-disk native evidence with an actual task output,
  // without exposing any retired publication operation through product APIs.
  const target = nativeFsGuardRuntimeTargetSchema.parse(`${process.platform}-${process.arch}`);
  const publisher = new ProjectOutputPublisher({
    artifacts, workspaces, projects: new FsProjectRepository(join(root, "projects")), intents,
    globalWorkspaceRoot: scopeRoot, globalRootIdentity: async () => native.globalRootIdentity,
    outputOwner: { resolve: async id => {
      if (id !== intent.publication_task_id) throw Error("missing_owner");
      const workspace = taskWorkspaceRecordSchema.parse(await workspaces.load(id));
      return { output_owner_task_id: id, workspace, expected_root_identity: rootBinding.identity, expected_root_revision: rootBinding.revision };
    } },
    nativeClient: new NativeFsGuardClient({ executionMode: "development", leaseRoot, resourcesRoot: resolve(".cache/native-fs-guard", target), target }),
  });
  await publisher.complete(intent.publication_task_id, async () => undefined);
  const proof = await intents.load(intent.publication_task_id);
  if (!proof || proof.state !== "committed") throw Error("fixture_output_missing");
  const publication = await seedNativeAssetPublication(root, intent, proof);
  if (migrated) await seedMigratedAssetLocation(root, publication.version, centralBinding);
  await tasks.saveRun(taskRunSchema.parse({
    schema_version: 1, task_id: publication.publication_task_id, pipeline_id: "asset-publication", pipeline_version: "1.0.0",
    provider_invocation_scope: "direct", status: "completed", created_at: at, updated_at: at,
  }));
  const reader = managedStorage.packages;
  const retention = new AssetRetentionOwner({ references, publications, closure: reader });
  return { fixture, root, tasksRoot, artifacts, tasks, workspaces, publications, references, publication, reader, retention, scopeRoot, native, managedStorage };
}
