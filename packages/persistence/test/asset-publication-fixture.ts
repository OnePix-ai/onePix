import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { AssetPublicationService, assetPublicationIntentSchema } from "@onepix/application";
import { taskRunSchema, type AssetPublicationV1, type NativeFileIdentity } from "@onepix/domain";
import { FsArtifactStore, FsProjectOutputIntentStore, FsProjectRepository, FsTaskWorkspaceStore, FsTaskStore } from "../src/index.js";
import { FileAssetPublicationStore } from "../src/asset-publication-store.js";
import { FileAssetReferenceStore } from "../src/asset-reference-store.js";
import { AssetRetentionOwner } from "../../node-engine/src/internal/utility/assets/retention-owner.js";
import { NativeAssetPackageReader } from "../../node-engine/src/internal/utility/assets/package-reader.js";
import { NativeAssetPublicationOutput, NativeAssetPublicationPayload, nativeAssetPayloadDigest, AssetPublicationWorkspaceOwner } from "../../node-engine/src/internal/utility/assets/publication-owner.js";
import { ProjectOutputPublisher } from "../../node-engine/src/internal/utility/project-output-publisher.js";
import { NativeFsGuardClient } from "../../node-engine/src/internal/native-fs-guard/client.js";
import { nativeFsGuardRuntimeTargetSchema } from "../../node-engine/src/internal/native-fs-guard/manifest.js";
import type {NativeSourceClient} from "../../node-engine/src/internal/native-fs-guard/source-client.js";
import { productEntryNativeFixture } from "../../../tests/support/product-entry-native-fixture.js";
import { assetAdoptionFixture, assetFixtureHash } from "../../application/test/asset-adoption-fixture.js";

const at = "2026-10-20T00:00:00.000Z", clock = { now: () => new Date(at) };
export async function publishedAssetFixture(configure?:(fixture:ReturnType<typeof assetAdoptionFixture>)=>void):Promise<{
 fixture:ReturnType<typeof assetAdoptionFixture>;root:string;tasksRoot:string;scopeRoot:string;artifacts:FsArtifactStore;tasks:FsTaskStore;workspaces:FsTaskWorkspaceStore;
 publications:FileAssetPublicationStore;references:FileAssetReferenceStore;publication:AssetPublicationV1;reader:NativeAssetPackageReader;retention:AssetRetentionOwner;native:{globalRootIdentity:NativeFileIdentity;nativeSource:NativeSourceClient};
}> {
 const fixture = assetAdoptionFixture(); configure?.(fixture); const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-asset-retention-"))), tasksRoot = join(root,"tasks"), scopeRoot = join(root,"workspace"), leaseRoot = join(root,"leases");
 await mkdir(scopeRoot); await mkdir(leaseRoot);
 const native = await productEntryNativeFixture(scopeRoot), artifacts = new FsArtifactStore(tasksRoot, clock), tasks = new FsTaskStore(tasksRoot), workspaces = new FsTaskWorkspaceStore(tasksRoot), publications = new FileAssetPublicationStore(root), references = new FileAssetReferenceStore(root), intents = new FsProjectOutputIntentStore(tasksRoot,clock);
 const request = { schema_version: 1 as const, operation_id: "retained_publication", source_task_id: fixture.publication.source_task_id, source_work: fixture.publication.source_work, manifest: fixture.manifest, target_scope: { kind: "global" as const }, expected_catalog_revision: 0 };
 const rootBinding = { ...fixture.publication.root_binding, identity: native.globalRootIdentity };
 const intent = assetPublicationIntentSchema.parse({ schema_version:1, operation_id:request.operation_id, publication_task_id:fixture.publication.publication_task_id, source_task_id:request.source_task_id, source_work:request.source_work, version: fixture.publication.version, manifest:fixture.manifest, root_binding:rootBinding, payload_digest:nativeAssetPayloadDigest(fixture.manifest), request_digest:assetFixtureHash(request), source_authorization_digest:"e".repeat(64), target_admission_digest:"f".repeat(64), expected_catalog_revision:0 });
 await tasks.saveRun(taskRunSchema.parse({ schema_version:1, task_id:request.source_task_id, pipeline_id:"asset-preparation", pipeline_version:"1.0.0", provider_invocation_scope:"direct", status:"completed",created_at:at,updated_at:at }));
 const authority = { admit:async()=>intent, revalidate:async()=>undefined };
 const payload = new NativeAssetPublicationPayload({ artifacts, workspaces, clock, source:{read:async(_intent,entry)=>fixture.bytes[entry.id as keyof typeof fixture.bytes]},revalidate:authority.revalidate });
 const owner = new AssetPublicationWorkspaceOwner({store:publications,workspaces,verify:async()=>undefined});
 const target = nativeFsGuardRuntimeTargetSchema.parse(`${process.platform}-${process.arch}`);
 const publisher = new ProjectOutputPublisher({ artifacts,workspaces,projects:new FsProjectRepository(join(root,"projects")),intents,globalWorkspaceRoot:scopeRoot,globalRootIdentity:async()=>native.globalRootIdentity,outputOwner:{resolve:async id=>{const result=await owner.resolve(id);if(!result)throw Error("missing_owner");return result;}},nativeClient:new NativeFsGuardClient({executionMode:"development",leaseRoot,resourcesRoot:resolve(".cache/native-fs-guard",target),target}) });
 const publication = await new AssetPublicationService({store:publications,authority,payload,output:new NativeAssetPublicationOutput({store:publications,publisher,intents}),catalog:{select:async()=>undefined}}).publish(request,new AbortController().signal);
 await tasks.saveRun(taskRunSchema.parse({ schema_version:1, task_id:publication.publication_task_id,pipeline_id:"asset-publication",pipeline_version:"1.0.0",provider_invocation_scope:"direct",status:"completed",created_at:at,updated_at:at }));
 const reader = new NativeAssetPackageReader({source:native.nativeSource,locate:async()=>({path:scopeRoot,identity:native.globalRootIdentity,revision:0})});
 const retention = new AssetRetentionOwner({references,publications,closure:reader});
 return {fixture,root,tasksRoot,artifacts,tasks,workspaces,publications,references,publication,reader,retention,scopeRoot,native};
}
