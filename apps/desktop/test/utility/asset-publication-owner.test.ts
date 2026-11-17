import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalCreationValue, AssetPublicationService, assetPublicationIntentSchema } from "@onepix/application";
import { assetVersionManifestSchema } from "@onepix/domain";
import { recordFileName } from "../../../../packages/persistence/src/agent-record-file.js";
import { WorkspacePublicationOwnerResolver } from "../../../../packages/node-engine/src/internal/utility/task-session/workspace-publication-owner.js";
import { FsArtifactStore, FsTaskWorkspaceStore } from "@onepix/persistence";
import { FileAssetPublicationStore } from "../../../../packages/persistence/src/asset-publication-store.js";
import { NativeAssetPublicationPayload, nativeAssetPayloadDigest } from "../../../../packages/node-engine/src/internal/utility/assets/publication-owner.js";
import { NativeAssetPublicationOutput, AssetPublicationWorkspaceOwner } from "../../../../packages/persistence/test/asset-publication-fixture.js";
const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const rootIdentity = `nfi1:darwin:${"1".repeat(16)}:${"2".repeat(16)}:${"3".repeat(32)}`;

it.each(["payload", "intent-index", "queued-authority", "command-caller", "command-intent", "native", "receipt", "catalog"])("reconciles the original publication after a crash at %s", async crashPoint => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-asset-owner-")));
  const store = new FileAssetPublicationStore(root);
  const manifest = assetVersionManifestSchema.parse({ schema_version: 1, asset: { scope: { kind: "global" }, asset_id: "cup", revision: 1 }, name: "Cup", content: { kind: "media", entry_id: "front" }, entries: [{ id: "front", path: "front.png", digest: "a".repeat(64), byte_count: 20, media_type: "image/png", role: "media", required: true, metadata: { kind: "image", width: 2, height: 2 } }], evidence: [] });
  const command = crashPoint.startsWith("command-");
  const request = { schema_version: 1 as const, operation_id: command ? "asset_command_cup" : "publish_cup", source_task_id: `task_${"s".repeat(26)}`, source_work: { id: "work", revision: 0, digest: "b".repeat(64) }, manifest, target_scope: { kind: "global" as const }, expected_catalog_revision: 0 };
  const intent = assetPublicationIntentSchema.parse({ schema_version: 1, operation_id: request.operation_id, publication_task_id: `task_${"p".repeat(26)}`, source_task_id: request.source_task_id, source_work: request.source_work, root_binding: { scope: request.target_scope, root_id: "root_global", identity: rootIdentity, revision: 0 }, version: { ...manifest.asset, digest: hash(manifest) }, manifest, payload_digest: "c".repeat(64), request_digest: hash(request), source_authorization_digest: "e".repeat(64), target_admission_digest: "f".repeat(64), expected_catalog_revision: 0 });
  let nativeRecord: import("@onepix/persistence").ProjectOutputIntentRecordV1 | undefined;
  let actualPublications = 0, fail = true, catalogSelected = false, checkingQueuedAuthority = false;
  const trip = (point: string) => { if (point === crashPoint && fail) { fail = false; throw Error("interrupted"); } };
  const output = new NativeAssetPublicationOutput({
    store,
    ...(command ? { revalidateCommandCaller: async () => trip("command-caller") } : {}),
    publisher: { complete: async (taskId,revalidate) => {
      expect(taskId).toBe(intent.publication_task_id);
      checkingQueuedAuthority = true;
      try { await revalidate?.(); } finally { checkingQueuedAuthority = false; }
      if (!nativeRecord) { actualPublications++; nativeRecord = { schema_version: 1, state: "committed", task_id: taskId, output_owner_task_id: taskId, project_id: `project_${"0".repeat(26)}` as import("@onepix/domain").ProjectId, expected_project_revision: 0, expected_root_identity: rootIdentity, manifest_sha256: intent.payload_digest, artifact_count: 2, total_bytes: 100, attempt_id: "native-original", protocol_version: "2.0", slot: 1, prepared_at: "2026-10-20T00:00:00.000Z", updated_at: "2026-10-20T00:00:00.000Z" }; }
      trip("native");
    } },
    intents: { load: async () => nativeRecord },
  });
  if (crashPoint === "command-intent") {
    const loadByTask = store.loadByTask.bind(store);
    store.loadByTask = async id => {
      const state = await loadByTask(id);
      if (checkingQueuedAuthority && fail && state) {
        fail = false;
        return { ...state, intent: { ...state.intent, source_authorization_digest: "0".repeat(64) } };
      }
      return state;
    };
  }
  const originalCreate = store.createIntent.bind(store);
  store.createIntent = async (...args) => {
    const result = await originalCreate(...args);
    if (crashPoint === "intent-index" && fail) { await unlink(join(root, "asset-publications-v1", recordFileName(`task-index:${intent.publication_task_id}`))); trip("intent-index"); }
    return result;
  };
  const originalCommit = store.commitReceipt.bind(store);
  store.commitReceipt = async (...args) => { const result = await originalCommit(...args); trip("receipt"); return result; };
  const create = () => new AssetPublicationService({ store, authority: { admit: async () => intent, revalidate: async original => { if (checkingQueuedAuthority) { expect(original).toEqual(intent); trip("queued-authority"); } } }, payload: { prepare: async () => { trip("payload"); return { digest: intent.payload_digest, entries: manifest.entries.map(({ id, path, digest, byte_count, media_type }) => ({ id, path, digest, byte_count, media_type })) }; } }, output, catalog: { select: async publication => { expect((await store.load(intent.operation_id))?.receipt).toEqual(publication); trip("catalog"); catalogSelected = true; } } });
  await expect(create().publish(request, new AbortController().signal)).rejects.toThrow(crashPoint === "command-intent" ? "asset_publication_original_intent" : "interrupted");
  if (crashPoint === "queued-authority" || command) expect(actualPublications).toBe(0);
  const result = await create().publish(request, new AbortController().signal);
  expect(result.publication_task_id).toBe(intent.publication_task_id);
  expect(actualPublications).toBe(1);
  expect(catalogSelected).toBe(true);
  expect((await store.loadByTask(intent.publication_task_id))?.receipt).toEqual(result);
  expect((await new FileAssetPublicationStore(root).load(intent.operation_id))?.receipt).toEqual(result);
});

it("copies complete selected bytes into a new publication task without appending to its source", async () => {
 const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-asset-payload-"))), clock = { now: () => new Date("2026-10-20T00:00:00.000Z") };
 const artifacts = new FsArtifactStore(join(root, "tasks"), clock), workspaces = new FsTaskWorkspaceStore(join(root, "tasks"));
 const sourceTask = `task_${"s".repeat(26)}`, publicationTask = `task_${"p".repeat(26)}`, bytes = new Uint8Array([1,2,3]);
 const digest = createHash("sha256").update(bytes).digest("hex");
 await artifacts.put({ task_id: sourceTask, path: "front.png", kind: "image", bytes });
 const before = await artifacts.list(sourceTask);
 const manifest = assetVersionManifestSchema.parse({ schema_version: 1, asset: { scope: { kind: "global" }, asset_id: "cup", revision: 1 }, name: "Cup", content: { kind: "media", entry_id: "front" }, entries: [{ id: "front", path: "front.png", digest, byte_count: 3, media_type: "image/png", role: "media", required: true, metadata: { kind: "image", width: 1, height: 1 } }], evidence: [] });
 const intent = assetPublicationIntentSchema.parse({ schema_version: 1, operation_id: "publish_payload", publication_task_id: publicationTask, source_task_id: sourceTask, source_work: { id: "work", revision: 0, digest: "b".repeat(64) }, root_binding: { scope: { kind: "global" }, root_id: "root_global", identity: rootIdentity, revision: 0 }, version: { ...manifest.asset, digest: hash(manifest) }, manifest, payload_digest: nativeAssetPayloadDigest(manifest), request_digest: "d".repeat(64), source_authorization_digest: "e".repeat(64), target_admission_digest: "f".repeat(64), expected_catalog_revision: 0 });
 const payload = new NativeAssetPublicationPayload({ artifacts, workspaces, clock, source: { withStream:async()=>{throw Error("bounded media must not repeat full admission for every stream chunk");},read: async (_intent, entry) => { const value = await artifacts.get(sourceTask, entry.path); if (!value) throw Error("missing"); return value; } }, revalidate: async () => undefined });
 const first = await payload.prepare(intent, new AbortController().signal);
 expect(first.digest).toBe(intent.payload_digest);
 expect(Array.from((await artifacts.get(publicationTask, "front.png"))!)).toEqual([1, 2, 3]);
 expect(JSON.parse(new TextDecoder().decode(await artifacts.get(publicationTask, "asset-manifest.v1.json")))).toEqual(manifest);
 expect(await artifacts.list(sourceTask)).toEqual(before);
 await payload.prepare(intent, new AbortController().signal);
 expect((await artifacts.list(publicationTask)).length).toBe(2);
 const store = new FileAssetPublicationStore(root); await store.createIntent(intent);
 let revoked = false;
 const owner = new AssetPublicationWorkspaceOwner({ store, workspaces, verify: async () => { if (revoked) throw Error("asset_admission_revoked"); } });
 const originalResolver = new WorkspacePublicationOwnerResolver({ root, tasksRoot: join(root, "tasks"), assets: owner });
 expect(await originalResolver.resolve(publicationTask)).toMatchObject({ output_owner_task_id: publicationTask, expected_root_identity: rootIdentity, expected_root_revision: 0 });
 revoked = true;
 await expect(originalResolver.resolve(publicationTask)).rejects.toThrow("asset_admission_revoked");
 await expect(originalResolver.resolve(sourceTask)).rejects.toThrow();
 const changedSource = new NativeAssetPublicationPayload({ artifacts, workspaces, clock, source: { read: async () => new Uint8Array([9,9,9]) }, revalidate: async () => undefined });
 await expect(changedSource.prepare(intent, new AbortController().signal)).rejects.toThrow("asset_publication_source_changed");
});

it("keeps large media streamed with complete digest verification and live chunk admission",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-large-asset-payload-"))),clock={now:()=>new Date("2026-11-08T00:00:00Z")},bytes=new Uint8Array(16*1024*1024+1).fill(7);
 const artifacts=new FsArtifactStore(join(root,"tasks"),clock),workspaces=new FsTaskWorkspaceStore(join(root,"tasks")),digest=createHash("sha256").update(bytes).digest("hex");
 const manifest=assetVersionManifestSchema.parse({schema_version:1,asset:{scope:{kind:"global"},asset_id:"large_media",revision:1},name:"Large media",content:{kind:"media",entry_id:"media"},entries:[{id:"media",path:"media.mp4",digest,byte_count:bytes.length,media_type:"video/mp4",role:"media",required:true,metadata:{kind:"video",width:2048,height:2048,fps:{numerator:30,denominator:1},duration_frames:30}}],evidence:[]});
 const intent=assetPublicationIntentSchema.parse({schema_version:1,operation_id:"publish_large",publication_task_id:`task_${"p".repeat(26)}`,source_task_id:`task_${"s".repeat(26)}`,source_work:{id:"work",revision:0,digest:"b".repeat(64)},root_binding:{scope:{kind:"global"},root_id:"root_global",identity:rootIdentity,revision:0},version:{...manifest.asset,digest:hash(manifest)},manifest,payload_digest:nativeAssetPayloadDigest(manifest),request_digest:"d".repeat(64),source_authorization_digest:"e".repeat(64),target_admission_digest:"f".repeat(64),expected_catalog_revision:0});
 let reads=0,admissions=0,verified=0;
 const payload=new NativeAssetPublicationPayload({artifacts,workspaces,clock,revalidate:async()=>{admissions++;},source:{read:async()=>{throw Error("large media must stay streamed");},withStream:async(_intent,_entry,consume)=>consume({size:bytes.length,sha256:digest,stat:async()=>{throw Error("unused");},read:async(buffer,offset,length,position)=>{reads++;const chunk=bytes.subarray(position,position+length);buffer.set(chunk,offset);return{bytesRead:chunk.length};},verify:async()=>{verified++;}})}});
 expect((await payload.prepare(intent,new AbortController().signal)).digest).toBe(intent.payload_digest);
 expect(reads).toBeGreaterThan(1);expect(admissions).toBeGreaterThan(reads);expect(verified).toBe(1);
 expect((await artifacts.list(intent.publication_task_id)).find(row=>row.path==="media.mp4")).toMatchObject({size:bytes.length,sha256:digest});
});
