import { expect, it, vi } from "vitest";
import { mkdtemp, realpath, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { canonicalCreationValue, assetPublicationIntentSchema } from "@onepix/application";
import { assetPublicationSchema, assetVersionManifestSchema, MANAGED_ASSET_ROOT_ID } from "@onepix/domain";
import {FileAssetCatalogStore, assetCatalogStateSchema} from "../src/asset-catalog-store.js";
import {FileAssetReferenceStore} from "../src/asset-reference-store.js";
import { FileAssetPublicationStore } from "../src/asset-publication-store.js";
import { seedNativeAssetIntent } from "./asset-publication-fixture.js";

const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const rootIdentity = `nfi1:darwin:${"1".repeat(16)}:${"2".repeat(16)}:${"3".repeat(32)}`;
export function publicationIntent() {
  const manifest = assetVersionManifestSchema.parse({ schema_version: 1, asset: { scope: { kind: "global" }, asset_id: "cup", revision: 1 }, name: "Cup", content: { kind: "media", entry_id: "front" }, entries: [{ id: "front", path: "front.png", digest: "a".repeat(64), byte_count: 20, media_type: "image/png", role: "media", required: true, metadata: { kind: "image", width: 2, height: 2 } }], evidence: [] });
  return assetPublicationIntentSchema.parse({ schema_version: 1, operation_id: "publish_cup", publication_task_id: `task_${"p".repeat(26)}`, source_task_id: `task_${"s".repeat(26)}`, source_work: { id: "work", revision: 0, digest: "b".repeat(64) }, root_binding: { scope: { kind: "global" }, root_id: MANAGED_ASSET_ROOT_ID, identity: rootIdentity, revision: 0 }, version: { ...manifest.asset, digest: hash(manifest) }, manifest, payload_digest: "c".repeat(64), request_digest: "d".repeat(64), source_authorization_digest: "e".repeat(64), target_admission_digest: "f".repeat(64), expected_catalog_revision: 0 });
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
it("cannot commit a declaration without retained proof of managed bytes", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-asset-receipt-")));
  const store = new FileAssetPublicationStore(root), intent = publicationIntent();
  await store.createIntent(intent);
  await expect(store.commitReceipt(intent.operation_id, { schema_version: 1, operation_id: intent.operation_id, version: intent.version, source_task_id: intent.source_task_id, source_work: intent.source_work, publication_task_id: intent.publication_task_id, root_binding: intent.root_binding, payload_digest: intent.payload_digest, receipt: { managed_manifest_digest: intent.payload_digest, outcome: "committed", retained_evidence: { record_id: "forged", digest: "a".repeat(64) } } })).rejects.toThrow("asset_publication_evidence_missing");
});

it("rejects a new workspace-bound publication before it can leave a record", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-asset-custody-")));
  try {
    const store = new FileAssetPublicationStore(root), original = publicationIntent();
    const retired = { ...original, root_binding: { ...original.root_binding, root_id: "root_global" } };
    await expect(store.createIntent(retired)).rejects.toThrow("asset_publication_custody_mismatch");
    expect(await store.load(retired.operation_id)).toBeUndefined();
    expect(await store.loadByTask(retired.publication_task_id)).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each([
  { owner: "an unfinished native intent", resolves: true },
  { owner: "a missing intent", resolves: false },
  { owner: "a native intent with a mismatched source task", resolves: false },
  { owner: "an unfinished managed intent", resolves: false },
])("only bypasses an authentic retired publication origin when it points to $owner", async ({ owner, resolves }) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-asset-publication-origin-")));
  try {
    const store = new FileAssetPublicationStore(root);
    const references = new FileAssetReferenceStore(root);
    const current = publicationIntent();
    const interrupted = assetPublicationIntentSchema.parse({
      ...current,
      operation_id: "interrupted_publish_cup",
      publication_task_id: `task_${"n".repeat(26)}`,
      root_binding: { ...current.root_binding, root_id: owner === "an unfinished managed intent" ? MANAGED_ASSET_ROOT_ID : "root_global" },
    });
    if (owner === "an unfinished managed intent") await store.createIntent(interrupted);
    else if (owner !== "a missing intent") await seedNativeAssetIntent(root, interrupted);
    const operationId = interrupted.operation_id;
    const originTask = owner === "a native intent with a mismatched source task" ? `task_${"x".repeat(26)}` : interrupted.source_task_id;
    await references.addEdges([originTask, interrupted.publication_task_id].map(taskId => ({
      id: `ref_${hash({ operationId, taskId }).slice(0, 40)}`,
      from: { kind: "publication", id: operationId, scope: interrupted.version.scope, task_id: taskId },
      to: interrupted.version,
      relation: "publication",
    })));

    await store.createIntent(current);
    const retained_evidence = await store.retainManagedEvidence(current, async () => undefined, async () => undefined, () => undefined);
    const publication = await store.commitReceipt(current.operation_id, assetPublicationSchema.parse({
      schema_version: 1,
      operation_id: current.operation_id,
      publication_task_id: current.publication_task_id,
      source_task_id: current.source_task_id,
      source_work: current.source_work,
      version: current.version,
      root_binding: current.root_binding,
      payload_digest: current.payload_digest,
      receipt: { outcome: "committed", managed_manifest_digest: current.payload_digest, retained_evidence },
    }));
    const found = new FileAssetPublicationStore(root).findPublication(current.version);
    if (resolves) await expect(found).resolves.toEqual(publication);
    else await expect(found).rejects.toThrow("asset_publication_missing");

    const [versionEdges, taskEdges] = await Promise.all([
      references.forVersion(current.version),
      references.forTask(originTask),
    ]);
    expect(versionEdges.find(edge => edge.relation === "publication")?.from.id)
      .toBe(resolves ? current.operation_id : interrupted.operation_id);
    expect(taskEdges.some(edge => edge.relation === "publication" && edge.from.id === interrupted.operation_id)).toBe(!resolves);
    if (resolves) {
      expect(taskEdges.filter(edge => edge.relation === "publication").map(edge => edge.from.id)).toEqual([current.operation_id]);
      expect((await store.load(interrupted.operation_id))?.intent).toEqual(interrupted);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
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
    outcome:"committed",managed_manifest_digest:original.payload_digest,retained_evidence:{record_id:"receipt",digest:"a".repeat(64)}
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

it("[agent-perf] reuses validated catalog parses only for identical envelopes and bounds receipt reads", async () => {
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-asset-batch-")));
 const store=new FileAssetPublicationStore(root), catalog=new FileAssetCatalogStore(root);
 const abort=new AbortController(),scope={kind:"global" as const};
 try {
  for(const [index,key] of [..."abcdef"].entries()) {
   const intent=publicationIntent();
   intent.operation_id+=key;
   intent.publication_task_id=`task_${key.repeat(26)}`;
   intent.manifest.asset.asset_id+=key;
   intent.version={...intent.manifest.asset,digest:hash(intent.manifest)};
   await store.createIntent(intent);
   const retained_evidence=await store.retainManagedEvidence(intent,async()=>undefined,async()=>undefined,()=>undefined);
   const publication=await store.commitReceipt(intent.operation_id,assetPublicationSchema.parse({
     schema_version:1,operation_id:intent.operation_id,publication_task_id:intent.publication_task_id,
     source_task_id:intent.source_task_id,source_work:intent.source_work,version:intent.version,
     root_binding:intent.root_binding,payload_digest:intent.payload_digest,
     receipt:{outcome:"committed",managed_manifest_digest:intent.payload_digest,retained_evidence},
   }));
   await catalog.select(publication,intent.manifest,index,abort.signal);
  }
  const parse=vi.spyOn(assetCatalogStateSchema,"parse"), load=store.load.bind(store);
  let active=0, peak=0;
  const read=vi.spyOn(store,"load").mockImplementation(async id=>{
   peak=Math.max(peak,++active);
   try {return await load(id);} finally {active--;}
  });
  const [first]=await store.listRetainedByScope([scope],abort.signal);
  expect(first).toHaveLength(6);
  expect(peak).toBe(4);
  expect(active).toBe(0);
  expect(await store.listRetainedByScope([scope],abort.signal)).toEqual([first]);
  expect(read).toHaveBeenCalledTimes(12); // No receipt or availability caching.
  expect(parse).toHaveBeenCalledTimes(1);
  const version=first![0]!.publication.version;
  await new FileAssetReferenceStore(root).beginDeletion(version,"remove_cup",async()=>undefined);
  await catalog.removeAsset(version,abort.signal);
  parse.mockClear();
  await store.listRetainedByScope([scope],abort.signal);
  expect(parse).toHaveBeenCalledTimes(1);
  read.mockClear();
  read.mockImplementationOnce(async()=>{abort.abort();throw Error("cancel");});
  await expect(store.listRetainedByScope([scope],abort.signal)).rejects.toThrow();
  expect(active).toBe(0);
  expect(read.mock.calls.length).toBeLessThanOrEqual(4);
 } finally { vi.restoreAllMocks(); await rm(root,{recursive:true,force:true}); }
});
