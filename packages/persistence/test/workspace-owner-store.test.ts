import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FileWorkspaceOwnerStore } from "../src/workspace-owner-store.js";

describe("workspace original owner evidence", () => {
  it("persists inherited permission overrides across restart under the original revision lease", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-workspace-acl-")));
    const input = { schema_version: 2, session_id: "task_session_01k00000000000000000000000", original_sha256: "a".repeat(64), source: "initialization", source_operation_id: "initialize_acl", task_id: "task_acl", root_id: "root_global", root_identity: "nfi1:windows:0000000000000001:00000000000000000000000000000002", root_revision: 0, scope: { kind: "global" }, created_at: "2026-09-12T09:00:00.000Z", writable_prefixes: [], revision: 0, revoked: false };
    const store = new FileWorkspaceOwnerStore(root);
    await store.create(input);
    const path_permissions = [{ schema_version: 1 as const, path: "sources", read: false }, { schema_version: 1 as const, path: "sources/public.txt", read: true, write: true }];
    await store.updateGrant(input.session_id, 0, { writable_prefixes: [], revoked: false, path_permissions });
    expect(await new FileWorkspaceOwnerStore(root).get(input.session_id)).toMatchObject({ revision: 1, path_permissions });
    await expect(store.updateGrant(input.session_id, 0, { writable_prefixes: [], revoked: false, path_permissions: [] })).rejects.toThrow("workspace_grant_conflict");
    expect((await store.get(input.session_id))?.path_permissions).toEqual(path_permissions);
  });
  it("persists one original task owner and rejects changed intent after restart", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-workspace-owner-")));
    try {
      const input = { schema_version: 2, session_id: "task_session_01k00000000000000000000000", original_sha256: "a".repeat(64),
        source: "initialization", source_operation_id: "initialize_abc", task_id: "task_01k00000000000000000000000",
        root_id: "root_global", root_identity: "nfi1:windows:0000000000000001:00000000000000000000000000000002", root_revision: 0, scope: { kind: "global" },
        created_at: "2026-09-12T09:00:00.000Z", writable_prefixes: ["onepix-output/task_01k00000000000000000000000"], revision: 0, revoked: false };
      const first = await new FileWorkspaceOwnerStore(root).create(input);
      expect(await new FileWorkspaceOwnerStore(root).create(input)).toEqual(first);
      await expect(new FileWorkspaceOwnerStore(root).create({ ...input, task_id: "task_01k00000000000000000000001" })).rejects.toThrow("workspace_owner_conflict");
      const revoked = await new FileWorkspaceOwnerStore(root).updateGrant(input.session_id, 0, { writable_prefixes: [], revoked: true });
      expect(revoked.revision).toBe(1);
      expect((await new FileWorkspaceOwnerStore(root).get(input.session_id))?.revoked).toBe(true);
      await expect(new FileWorkspaceOwnerStore(root).updateGrant(input.session_id, 0, { writable_prefixes: [""], revoked: false })).rejects.toThrow("workspace_grant_conflict");
    } finally { /* Original fixtures remain in the trial output. */ }
  });
});

it("[agent-perf] rejects an unstarted import only for its original binding without replacing reserved or completed slots", async () => {
  const { FileWorkspaceOperationStore } = await import("../src/workspace-owner-store.js");
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-unstarted-import-")));
  const operation_id = "a".repeat(64), binding_sha256 = "b".repeat(64);
  const store = new FileWorkspaceOperationStore(root);
  await expect(store.rejectUnstartedImport(operation_id, binding_sha256)).rejects.toThrow("workspace_import_conflict");
  const original = await store.create({ schema_version: 2, operation_id, binding_sha256, task_id: "task_01k00000000000000000000000",
    session_id: "task_session_01k00000000000000000000000", action_id: "action_original", command_sha256: "c".repeat(64),
    root_id: "root_global", root_identity: "nfi1:windows:0000000000000001:00000000000000000000000000000002", root_revision: 0 });
  await expect(store.rejectUnstartedImport(operation_id, "e".repeat(64))).rejects.toThrow("workspace_import_conflict");
  expect(await store.getImport(operation_id)).toBeUndefined();
  expect(await store.hasPendingImport(operation_id)).toBe(false);
  const result = await store.rejectUnstartedImport(operation_id, binding_sha256);
  expect(result).toEqual({ schema_version: 1, operation_id, binding_sha256, status: "conflict", sha256: null, byte_count: 0 });
  const restarted = new FileWorkspaceOperationStore(root);
  expect(await restarted.reserveImport(operation_id)).toBe(false);
  expect(await restarted.getImport(operation_id)).toEqual(result);
  const other = "d".repeat(64);
  await store.create({ ...original, operation_id: other });
  expect(await store.reserveImport(other)).toBe(true);
  expect(await restarted.rejectUnstartedImport(other, binding_sha256)).toBeUndefined();
  expect(await store.hasPendingImport(other)).toBe(true);
  const receipt = { schema_version: 1, operation_id: other, binding_sha256, status: "committed", sha256: "d".repeat(64), byte_count: 5,
    resource: { schema_version: 1, task_id: original.task_id, id: `res_${"a".repeat(26)}`, digest: "d".repeat(64) }, display_name: "voice.wav" };
  await store.finishImport(other, receipt);
  expect(await restarted.rejectUnstartedImport(other, binding_sha256)).toEqual(receipt);
  expect(await store.getImport(other)).toEqual(receipt);
});

it("retains import intent across restart and binds the resource result to its original operation", async () => {
  const { FileWorkspaceOperationStore } = await import("../src/workspace-owner-store.js");
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-workspace-import-evidence-")));
  try {
    const operation_id = "a".repeat(64), binding_sha256 = "b".repeat(64), task_id = "task_01k00000000000000000000000";
    const store = new FileWorkspaceOperationStore(root);
    await store.create({ schema_version: 2, operation_id, binding_sha256, task_id, session_id: "task_session_01k00000000000000000000000", action_id: "action_original", command_sha256: "c".repeat(64), root_id: "root_global", root_identity: "nfi1:windows:0000000000000001:00000000000000000000000000000002", root_revision: 0 });
    expect(await store.reserveImport(operation_id)).toBe(true);
    const restarted = new FileWorkspaceOperationStore(root);
    expect(await restarted.reserveImport(operation_id)).toBe(false);
    expect(await restarted.getImport(operation_id)).toBeUndefined();
    const receipt = { schema_version: 1, operation_id, binding_sha256, status: "committed", sha256: "d".repeat(64), byte_count: 5,
      resource: { schema_version: 1, task_id, id: `res_${"a".repeat(26)}`, digest: "d".repeat(64) }, display_name: "voice.wav" };
    await restarted.finishImport(operation_id, receipt);
    expect(await new FileWorkspaceOperationStore(root).getImport(operation_id)).toEqual(receipt);
    await expect(restarted.finishImport(operation_id, { ...receipt, binding_sha256: "e".repeat(64) })).rejects.toThrow("workspace_import_conflict");
    expect(await restarted.denyPendingImport(operation_id,binding_sha256)).toEqual(receipt);
    const id="e".repeat(64);
    await restarted.create({...((await restarted.get(operation_id))!),operation_id:id});
    await expect(restarted.denyPendingImport(id,binding_sha256)).rejects.toThrow("workspace_import_conflict");
    await restarted.reserveImport(id);
    await expect(restarted.denyPendingImport(id,"e".repeat(64))).rejects.toThrow("workspace_import_conflict");
    const deny=await restarted.denyPendingImport(id,binding_sha256);
    expect(deny).toMatchObject({operation_id:id,status:"denied",sha256:null,byte_count:0});
    expect(await new FileWorkspaceOperationStore(root).getImport(id)).toEqual(deny);
    await expect(restarted.finishImport(id,{...receipt,operation_id:id})).rejects.toThrow("workspace_import_conflict");
  } finally { /* Original fixtures remain in the trial output. */ }
});


it("stores original native custody once, reopens it on restart, and never backfills an unwitnessed completion",async()=>{
 const {FileWorkspaceOperationStore}=await import("../src/workspace-owner-store.js");
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-original-native-custody-"))),store=new FileWorkspaceOperationStore(root);
 const identity="nfi1:windows:0000000000000001:00000000000000000000000000000002",operation_id="a".repeat(64),binding_sha256="b".repeat(64);
 const original={schema_version:2 as const,operation_id,binding_sha256,task_id:"task_01k00000000000000000000000",session_id:"task_session_01k00000000000000000000000",action_id:"original_action",command_sha256:"c".repeat(64),root_id:"root_global",root_identity:identity,root_revision:0};
 const receipt={schema_version:1,operation_id,binding_sha256,status:"committed",sha256:"d".repeat(64),byte_count:8};
 const witness={schema_version:1,custody_root_identity:identity,custody_namespace_identity:identity,record_identity:identity,record_sha256:"e".repeat(64),operation_id,binding_sha256};
 await store.create(original);expect(await store.getCompletionRecord(operation_id)).toBeUndefined();
 await store.finishCompletion(operation_id,receipt,witness);
 const restarted=new FileWorkspaceOperationStore(root);expect(await restarted.getCompletionRecord(operation_id)).toEqual({schema_version:2,id:operation_id+":completion",original,receipt,history_witness:witness});
 expect(await restarted.getCompletion(operation_id)).toEqual(receipt);
 await restarted.finishCompletion(operation_id,receipt,witness);
 for(const changed of [{...witness,record_sha256:"f".repeat(64)},{...witness,operation_id:"f".repeat(64)},{...witness,binding_sha256:"f".repeat(64)},{...witness,schema_version:2},{...witness,untrusted:true}])await expect(restarted.finishCompletion(operation_id,receipt,changed)).rejects.toThrow();
 const oldId="f".repeat(64);await store.create({...original,operation_id:oldId});await store.finishCompletion(oldId,{...receipt,operation_id:oldId});
 expect((await restarted.getCompletionRecord(oldId))?.history_witness).toBeUndefined();
 await expect(restarted.finishCompletion(oldId,{...receipt,operation_id:oldId},{...witness,operation_id:oldId})).rejects.toThrow("workspace_completion_conflict");
 expect((await restarted.getCompletionRecord(oldId))?.history_witness).toBeUndefined();
});

it("persists separate trial directory custody once and refuses absent, foreign or backfilled setup witnesses after restart",async()=>{
 const {FileWorkspaceOperationStore}=await import("../src/workspace-owner-store.js");
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-trial-setup-custody-"))),store=new FileWorkspaceOperationStore(root);
 const identity="nfi1:windows:0000000000000001:00000000000000000000000000000002",operation_id="a".repeat(64),binding_sha256="b".repeat(64);
 const owner={session_id:"task_session_01k00000000000000000000000",task_id:"task_01k00000000000000000000000",action_id:"original_setup",command_sha256:"c".repeat(64)};
 const trial_setup={schema_version:1 as const,kind:"trial-directory-setup" as const,owner,trial_id:"trial_original",original_owner_digest:"d".repeat(64),trial_action_id:"trial_action",trial_operation_id:"trial_operation",candidate_sha256:"e".repeat(64),page_sha256:"f".repeat(64),path:"scratch"};
 const original={schema_version:2 as const,operation_id,binding_sha256,...owner,root_id:"root_global",root_identity:identity,root_revision:0,trial_setup};
 const receipt={schema_version:1,operation_id,binding_sha256,status:"committed",sha256:null,byte_count:0};
 const custody={schema_version:1,custody_root_identity:identity,custody_namespace_identity:identity,record_identity:identity,record_sha256:"e".repeat(64),operation_id,binding_sha256};
 const setup={schema_version:1,kind:"directory-setup-witness",custody,root_identity:identity,path:"scratch",target_identity:identity,parents:[],parent_identity:identity};
 await store.create(original);await expect(store.finishCompletion(operation_id,receipt)).rejects.toThrow("workspace_completion_conflict");expect(await store.getCompletion(operation_id)).toBeUndefined();
 for(const changed of [{...setup,path:"other"},{...setup,custody:{...custody,operation_id:"f".repeat(64)}},{...setup,kind:"history-witness"},{...setup,extra:true}])await expect(store.finishCompletion(operation_id,receipt,undefined,changed)).rejects.toThrow();
 await store.finishCompletion(operation_id,receipt,undefined,setup);
 const restarted=new FileWorkspaceOperationStore(root);expect(await restarted.getCompletionRecord(operation_id)).toEqual({schema_version:2,id:operation_id+":completion",original,receipt,setup_witness:setup});
 await restarted.finishCompletion(operation_id,receipt,undefined,setup);
 await expect(restarted.finishCompletion(operation_id,receipt,undefined,{...setup,custody:{...custody,record_sha256:"f".repeat(64)}})).rejects.toThrow("workspace_completion_conflict");
 const oldId="f".repeat(64),{trial_setup:_setup,...ordinary}=original;await store.create({...ordinary,operation_id:oldId});await store.finishCompletion(oldId,{...receipt,operation_id:oldId});
 await expect(restarted.finishCompletion(oldId,{...receipt,operation_id:oldId},undefined,{...setup,custody:{...custody,operation_id:oldId}})).rejects.toThrow("workspace_completion_conflict");
 expect((await restarted.getCompletionRecord(oldId))?.setup_witness).toBeUndefined();expect((await restarted.getCompletionRecord(operation_id))?.history_witness).toBeUndefined();
});
