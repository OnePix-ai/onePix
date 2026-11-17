import { expect, it } from "vitest";
import { mkdtemp, realpath, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { canonicalCreationValue, assetPublicationIntentSchema } from "@onepix/application";
import { assetPublicationSchema, assetVersionManifestSchema } from "@onepix/domain";
import {FileAssetCatalogStore} from "../src/asset-catalog-store.js";
import {FileAssetReferenceStore} from "../src/asset-reference-store.js";
import { FileAssetPublicationStore } from "../src/asset-publication-store.js";

const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const rootIdentity = `nfi1:darwin:${"1".repeat(16)}:${"2".repeat(16)}:${"3".repeat(32)}`;
export function publicationIntent() {
  const manifest = assetVersionManifestSchema.parse({ schema_version: 1, asset: { scope: { kind: "global" }, asset_id: "cup", revision: 1 }, name: "Cup", content: { kind: "media", entry_id: "front" }, entries: [{ id: "front", path: "front.png", digest: "a".repeat(64), byte_count: 20, media_type: "image/png", role: "media", required: true, metadata: { kind: "image", width: 2, height: 2 } }], evidence: [] });
  return assetPublicationIntentSchema.parse({ schema_version: 1, operation_id: "publish_cup", publication_task_id: `task_${"p".repeat(26)}`, source_task_id: `task_${"s".repeat(26)}`, source_work: { id: "work", revision: 0, digest: "b".repeat(64) }, root_binding: { scope: { kind: "global" }, root_id: "root_global", identity: rootIdentity, revision: 0 }, version: { ...manifest.asset, digest: hash(manifest) }, manifest, payload_digest: "c".repeat(64), request_digest: "d".repeat(64), source_authorization_digest: "e".repeat(64), target_admission_digest: "f".repeat(64), expected_catalog_revision: 0 });
}
it("persists an immutable publication intent independently of both task histories", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-asset-publication-")));
  const store = new FileAssetPublicationStore(root), original = publicationIntent();
  await store.createIntent(original);
  await store.createIntent(original);
  expect((await new FileAssetPublicationStore(root).load(original.operation_id))?.intent).toEqual(original);
  await expect(store.createIntent({ ...original, payload_digest: "0".repeat(64) })).rejects.toThrow("asset_publication_identity_conflict");
  expect((await store.load(original.operation_id))?.receipt).toBeUndefined();
});
it("cannot commit a declaration without the retained real native receipt", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-asset-receipt-")));
  const store = new FileAssetPublicationStore(root), intent = publicationIntent();
  await store.createIntent(intent);
  await expect(store.commitReceipt(intent.operation_id, { schema_version: 1, operation_id: intent.operation_id, version: intent.version, source_task_id: intent.source_task_id, source_work: intent.source_work, publication_task_id: intent.publication_task_id, root_binding: intent.root_binding, payload_digest: intent.payload_digest, receipt: { native_manifest_digest: intent.payload_digest, outcome: "committed", retained_evidence: { record_id: "forged", digest: "a".repeat(64) } } })).rejects.toThrow("asset_publication_evidence_missing");
});

it("resolves publication tasks only through durable original intent bindings", async () => {
 const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-asset-task-index-"))), store = new FileAssetPublicationStore(root), intent = publicationIntent();
 await store.createIntent(intent);
 expect((await new FileAssetPublicationStore(root).loadByTask(intent.publication_task_id))?.intent.operation_id).toBe(intent.operation_id);
 await expect(store.createIntent({ ...intent, operation_id: "different_publish" })).rejects.toThrow("asset_publication_task_conflict");
 expect(await store.loadByTask(`task_${"z".repeat(26)}`)).toBeUndefined();
});

it("retains immutable command proof and receipt outside deletable task histories with read-only lookup",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-asset-command-proof-"))),store=new FileAssetPublicationStore(root),id="a".repeat(64),proof={command:{operation:"copy"},action_digest:"b".repeat(64),output:{status:"published"}};
 await store.retainCommandEvidence(id,proof,async()=>undefined);
 const reopened=new FileAssetPublicationStore(root);expect(await reopened.commandEvidence(id)).toEqual(proof);
 await expect(reopened.retainCommandEvidence(id,{...proof,output:{status:"changed"}},async()=>undefined)).rejects.toThrow("asset_command_identity_conflict");
 await expect(reopened.retainCommandEvidence("c".repeat(64),proof,async()=>{throw Error("revoked");})).rejects.toThrow("revoked");
 expect(await reopened.commandEvidence("c".repeat(64))).toBeUndefined();
});

it("missing publication, catalog and lifecycle lookups create no evidence directories",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-asset-readonly-"))),store=new FileAssetPublicationStore(root),intent=publicationIntent(),before=await readdir(root);
 expect(await store.load(intent.operation_id)).toBeUndefined();expect(await store.loadByTask(intent.source_task_id)).toBeUndefined();
 await expect(store.findPublication(intent.version)).rejects.toThrow("asset_publication_missing");
 expect(await new FileAssetCatalogStore(root).list(intent.version.scope)).toEqual({revision:0,entries:[]});
 expect(await new FileAssetReferenceStore(root).lifecycle(intent.version)).toEqual({revision:0,archived:false});
 expect(await readdir(root)).toEqual(before);
});

it("discovers an asset project scope after its last published asset is deleted", async () => {
 const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-asset-scope-")));
 try {
  const original = publicationIntent();
  const scope = {kind:"project" as const,project_id:`project_${"r".repeat(26)}`};
  const manifest = {...original.manifest,asset:{...original.manifest.asset,scope}};
  const version = {...manifest.asset,digest:hash(manifest)};
  const publication = assetPublicationSchema.parse({
   schema_version:1,operation_id:original.operation_id,publication_task_id:original.publication_task_id,
   source_task_id:original.source_task_id,source_work:original.source_work,version,payload_digest:original.payload_digest,
   root_binding:{...original.root_binding,scope},receipt:{
    outcome:"committed",native_manifest_digest:original.payload_digest,retained_evidence:{record_id:"receipt",digest:"a".repeat(64)}
   },
  });
  const signal = new AbortController().signal;
  const catalog = new FileAssetCatalogStore(root);
  const publications = new FileAssetPublicationStore(root);
  expect(await publications.listCatalogProjectIds()).toEqual([]);
  await catalog.select(publication,manifest,0,signal);
  expect(await publications.listCatalogProjectIds()).toEqual([scope.project_id]);
  await new FileAssetReferenceStore(root).beginDeletion(version,"remove_last_asset",async()=>undefined);
  await catalog.removeAsset(version,signal);
  expect(await catalog.list(scope)).toMatchObject({revision:2,entries:[]});
  expect(await new FileAssetPublicationStore(root).listCatalogProjectIds()).toEqual([scope.project_id]);
 } finally {
  await rm(root,{recursive:true,force:true});
 }
});
