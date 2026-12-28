import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { WorkspaceBridgeHost } from "../../src/main/workspace-bridge-host.js";
import { WorkspaceBridgeClient } from "../../src/utility/agent/workspace-client.js";
import { executeWorkspaceCommand, workspaceBridgeResponseSchema } from "../../src/shared/workspace-bridge.js";
class Port extends EventEmitter { peer?: Port; closed = false; start() {} close() { this.closed = true; this.emit("close"); } postMessage(data: unknown) { queueMicrotask(() => this.peer?.emit("message", { data })); } }
const read = {schema_version:1, root_id:"root_global", operation:"read", path:"第二集.md", offset:0, length:262144};
const write = {schema_version:1, root_id:"root_global", operation:"write", path:"brief.txt", text:"test", expected_sha256:null};
const session = {session_id:"task_session_01k00000000000000000000000",action_id:"action_abc"};
it.each([
  [read, Error("workspace_time_binding_mismatch"), "workspace_time_binding_mismatch"],
  [read, Error("workspace_not_authorized"), "workspace_not_authorized"],
  [read, Object.assign(Error("/private/sample"), {code:"EACCES"}), "workspace_not_authorized"],
  [read, Object.assign(Error("/private/sample"), {code:"PROJECT_FILE_NOT_FOUND"}), "workspace_file_not_found"],
  [read, Error("workspace_time_expired"), "workspace_operation_timeout"],
  [read, Error("workspace_time_binding_mismatch: /private/sample"), "workspace_operation_outcome_unknown"],
  [read, Object.assign(Error("/private/sample"), {code:"ENOENT"}), "workspace_operation_outcome_unknown"],
  [write, Error("workspace_not_authorized"), "workspace_operation_outcome_unknown"],
  [write, Error("workspace_time_expired"), "workspace_operation_outcome_unknown"],
] as const)("returns only the same safe error code over the bridge and standalone (%#)", async (command, failure, code) => {
  const first = new Port(), second = new Port(); first.peer = second; second.peer = first;
  const execute = async () => { throw failure; };
  const host = new WorkspaceBridgeHost({execute, lookup:async()=>({}), describe:async()=>({}), skillGrant:async()=>({})}, "generation_abc");
  host.attach(first);
  const client = new WorkspaceBridgeClient(); client.attach("generation_abc",second);
  const sent = vi.spyOn(first,"postMessage");
  const request = {...session, command};
  const signal = new AbortController().signal;
  try {
    await expect(client.execute(request, signal)).rejects.toMatchObject({message:code});
    expect(sent.mock.calls[0]?.[0]).toMatchObject({status:"failed",code});
    expect(JSON.stringify(sent.mock.calls)).not.toContain("/private/");
    await expect(executeWorkspaceCommand(command, execute)).rejects.toMatchObject({message:code});
  } finally { client.dispose(); host.dispose(); }
});

it("rejects extra details or unexpected error codes in a failed bridge response", () => {
  const envelope = {schema_version:1,generation_id:"gen",request_id:"op",status:"failed"};
  expect(workspaceBridgeResponseSchema.safeParse({...envelope,code:"workspace_file_not_found"}).success).toBe(true);
  expect(workspaceBridgeResponseSchema.safeParse({...envelope,code:"workspace_file_not_found",message:"/private/brief"}).success).toBe(false);
  expect(workspaceBridgeResponseSchema.safeParse({...envelope,code:"workspace_other"}).success).toBe(false);
});

it.each([[read,"workspace_operation_timeout"],[write,"workspace_operation_outcome_unknown"]] as const)(
  "only classifies an expired read bridge as a timeout (%#)", async (command,code) => {
    vi.useFakeTimers();
    const client = new WorkspaceBridgeClient();
    client.attach("generation_abc",new Port());
    try {
      const result = expect(client.execute({...session,command},new AbortController().signal)).rejects.toMatchObject({message:code});
      await Promise.all([result, vi.advanceTimersByTimeAsync(600000)]);
    } finally {client.dispose(); vi.useRealTimers();}
  },
);
it("materializes selected creation file content through the owned native bridge",async()=>{
 const first=new Port(),second=new Port();first.peer=second;second.peer=first;
 const reference={schema_version:1 as const,id:`agent_file_${"a".repeat(32)}`,digest:"a".repeat(64),display_name:"剧本.md",kind:"text" as const,scope:{kind:"global" as const}};
 const fileReference=async(request:{session_id:string;reference:typeof reference})=>({schema_version:1,reference:request.reference,text:{content:"三个镜头必须使用同一件冬装"}});
 const host=new WorkspaceBridgeHost({execute:async()=>{throw Error("no mutation");},lookup:async()=>({}),describe:async()=>({}),skillGrant:async()=>({}),fileReference},"generation_files");
 host.attach(first);const client=new WorkspaceBridgeClient();client.attach("generation_files",second);
 try{expect(await client.fileReference({session_id:"task_session_01k00000000000000000000000",reference},new AbortController().signal)).toMatchObject({reference,text:{content:"三个镜头必须使用同一件冬装"}});}finally{client.dispose();}
});
it("binds dedicated host requests to a generation and closes stale-generation work", async () => {
  const first = new Port(), second = new Port(); first.peer = second; second.peer = first;
  let effects = 0;
  const host = new WorkspaceBridgeHost({ execute: async () => { effects++; return { schema_version: 1, result: "actual" }; }, lookup: async () => ({}), describe: async () => ({ root_id: "root_global" }), skillGrant: async () => ({ root_id: "root_global" }) }, "generation_abc");
  host.attach(first);
  const client = new WorkspaceBridgeClient(); client.attach("generation_abc", second);
  expect(await client.execute({ session_id: "task_session_01k00000000000000000000000", action_id: "action_abc", command: { schema_version: 1, root_id: "root_global", operation: "read", path: "brief.txt", offset: 0, length: 5 } }, new AbortController().signal)).toMatchObject({ result: "actual" });
  expect(effects).toBe(1);
  first.emit("message", { data: { schema_version: 1, generation_id: "generation_other", request_id: "request_other", kind: "describe", session_id: "task_session_01k00000000000000000000000" } });
  expect(first.closed).toBe(true);
  client.dispose();
});
it("reads the original workspace grant and revocation through the current bridge", async () => {
  const first = new Port(), second = new Port(); first.peer = second; second.peer = first;
  const grant = { schema_version: 1, root_id: "root_global", grant_id: "grant_original", revision: 2, revoked: true, output_prefix: "onepix-output/task_original", readable_prefixes: [""], writable_prefixes: ["onepix-output/task_original"], protected_prefixes: ["onepix-output/task_original/media"], operations: ["read", "write"] };
  const host = new WorkspaceBridgeHost({ execute: async () => ({}), lookup: async () => ({}), describe: async () => ({ root_id: "root_global" }), skillGrant: async () => grant }, "generation_grant");
  host.attach(first);
  const client = new WorkspaceBridgeClient(); client.attach("generation_grant", second);
  expect(await client.skillGrant("task_session_01k00000000000000000000000", new AbortController().signal)).toEqual(grant);
  client.dispose();
});

import { assertSkillTrialWorkspaceSafety } from "../../src/main/workspace-authority.js";
it("refuses unsafe applied-trial workspace requests before their owner can mutate", () => {
  const scratch = "onepix-output/task_original/skill-trials/trial_original";
  const write = {schema_version:1 as const,root_id:"root_global",operation:"write" as const,path:`${scratch}/note.txt`,text:"trial",expected_sha256:null};
  expect(() => assertSkillTrialWorkspaceSafety(write,scratch,["source"])).not.toThrow();
  for (const command of [
    {...write,path:"source/brief.txt"},
    {...write,expected_sha256:"a".repeat(64)},
    {...write,path:`${scratch}/protected/note.txt`},
    {schema_version:1 as const,root_id:"root_global",operation:"move" as const,path:"source/brief.txt",source_kind:"file" as const,destination:`${scratch}/brief.txt`,expected_sha256:"a".repeat(64)},
    {schema_version:1 as const,root_id:"root_global",operation:"copy" as const,path:"source/brief.txt",source_kind:"file" as const,destination:"source/overwritten.txt",expected_sha256:"a".repeat(64)},
  ]) expect(() => assertSkillTrialWorkspaceSafety(command,scratch,[`${scratch}/protected`])).toThrow("skill_trial_workspace_scope_denied");
  expect(() => assertSkillTrialWorkspaceSafety({schema_version:1,root_id:"root_global",operation:"mkdir",path:"onepix-output/task_original/skill-trials"},scratch,[])).not.toThrow();
  expect(() => assertSkillTrialWorkspaceSafety({schema_version:1,root_id:"root_global",operation:"mkdir",path:"source"},scratch,[])).toThrow("skill_trial_workspace_scope_denied");
});

it("uses read-only asset directory admission without inventing an action identity", async () => {
  const first = new Port(), second = new Port(); first.peer = second; second.peer = first;
  let received: unknown;
  const host = new WorkspaceBridgeHost({ execute: async () => { throw Error("no mutation"); }, lookup: async () => ({}), describe: async () => ({}), skillGrant: async () => ({}), assetDirectoryAdmission: async request => { received = request; return { task_session_id: request.session_id, source_scopes: [{ kind: "global" }] }; } }, "generation_directory");
  host.attach(first);
  const client = new WorkspaceBridgeClient(); client.attach("generation_directory", second);
  expect(client.assetDirectoryAdmission).toBeDefined();
  try {
    expect(await client.assetDirectoryAdmission({ session_id: "task_session_01k00000000000000000000000" }, new AbortController().signal)).toMatchObject({ source_scopes: [{ kind: "global" }] });
    expect(received).not.toHaveProperty("action_id");
  } finally { client.dispose(); }
});
