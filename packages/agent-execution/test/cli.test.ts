import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { taskSessionCreateAgentRequestSchema, taskSessionCreationNewIntentRequestSchema } from "@onepix/contracts";
import { runAgentCli } from "../src/index.js";
const task=`task_session_${"a".repeat(26)}`;
const request={schema_version:1,task_session_id:task};
const operation = `task_session_operation_${"b".repeat(26)}`;
const model = {
  provider_id: "openai-compatible",
  profile_id: `provider_profile_${"c".repeat(26)}`,
  model_id: "task-model",
};
const taskModels = {
  schema_version: 3,
  permission_mode: "read-only",
  source_selections: { knowledge: [], skills: [] },
  model_overrides: { schema_version: 2, planning: model, execution: { text: model, video: null } },
};
function harness(source=JSON.stringify(request)) {
 const stdout:string[]=[],stderr:string[]=[];
 return {stdout,stderr,io:{async readText(){return source;},stdout:(s:string)=>{stdout.push(s);},stderr:(s:string)=>{stderr.push(s);}}};
}
describe("delivered creation CLI boundary",()=>{
 it("uses the desktop history scopes, event cursors and reference identities for inspect and feedback", async () => {
  const target = { task_session_id: "task_session_" + "d".repeat(26), sequence: 103 };
  const history = { mode: "search", scope: "project", query: "窗台", include_archived: true, cursor: target, page_size: 2 };
  const ref = { ...target, sha256: "a".repeat(64), offset: 240, include_archived: true };
  const message = { ...request, idempotency_key: operation, expected_revision: 5, message: "沿用第一集的表演", history_references: [ref] };
  const intent = { ...request, operation_id: operation, expected_revision: 4, expected_metadata_revision: 5, document_revision: 3,
   message: message.message, history_references: [ref], agent_composition: taskModels,
   creation_authorization: { schema_version: 1, execution_policy: {mode: "direct"}, capabilities: ["creation.compose"], budget: {max_calls: 2} } };
  const create = { ...request, idempotency_key: operation, initial_message: message.message, display_title: "新集",
    history_references: [ref], output_policy: "global" };
  for (const [command, input] of [
   ["tasks", { schema_version: 1, project_id: null, history }],
   ["create", { kind: "agent", request: create }],
   ["inspect", { ...request, history }],
   ["inspect", { ...request, history: { mode: "outline" } }],
   ["inspect", { ...request, history: { mode: "context", target, include_archived: true } }],
   ["inspect", { ...request, conversation_latest: true, conversation_page_size: 80 }],
   ["inspect", { ...request, conversation_before_sequence: 99 }],
   ["feedback", message], ["new-intent", intent],
  ] as const) {
   let forwarded: unknown;
   const h = harness(JSON.stringify(input));
   expect(await runAgentCli([command, "input.json"], h.io, {
    async execute(parsed) { forwarded = parsed; return { status: "ready", value: {} }; },
   })).toBe(0);
   expect(forwarded).toEqual({ command, input });
  }
  for (const [command, input] of [
   ["tasks", { schema_version: 1, history }],
   ["create", { kind: "agent", request: { ...create, initial_message: undefined } }],
   ["inspect", { ...request, history, creation_text_comparison: { from_revision: 1, to_revision: 2 } }],
   ["inspect", { ...request, history: { ...history, project_id: "other" } }],
   ["inspect", { ...request, history: { mode: "context" } }],
   ["inspect", { ...request, history: { ...history, page_size: 51 } }],
   ["inspect", { ...request, conversation_latest: true, conversation_after_sequence: 0 }],
   ["inspect", { ...request, conversation_before_sequence: 3, conversation_after_sequence: 0 }],
   ["feedback", { ...message, history_references: [{ ...ref, excerpt: "caller supplied" }] }],
   ["feedback", { ...message, history_references: Array.from({length: 5}, (_, sequence) => ({...ref, sequence})) }],
   ["feedback", { ...message, recovery_control: { original_operation_id: operation, after_sequence: 1 } }],
   ["new-intent", { ...intent, history_references: [{ ...ref, sha256: "bad" }] }],
  ] as const) {
   expect(await runAgentCli(["validate", command, "input.json"], harness(JSON.stringify(input)).io)).toBe(2);
  }
 });
 it("forwards task archive queries and standalone revision-checked changes without accepting server-owned fields", async () => {
  const scope = { schema_version: 1, project_id: `project_${"c".repeat(26)}`, search: "木木", page_size: 8, cursor: task };
  const target = { ...request, expected_revision: 4, idempotency_key: operation };
  for (const [command, input] of [
   ["tasks", { ...scope, archived: true }],
   ["tasks", { ...scope, project_id: null, archived: false, search: task }],
   ["update", { ...target, archived: true }],
   ["update", { ...target, archived: false }],
  ] as const) {
   const h = harness(JSON.stringify(input));
   let forwarded: unknown;
   expect(await runAgentCli([command, "input.json"], h.io, {
    async execute(parsed) { forwarded = parsed; return { status: "ready", value: {} }; },
   })).toBe(0);
   expect(forwarded).toEqual({ command, input });
  }
  for (const [command, input] of [
   ["tasks", { ...scope, archived: "true" }],
   ["update", { ...target, archived: "true" }],
   ["update", { ...request, archived: true }],
   ["update", { ...target, archived: true, display_title: "new name" }],
   ["update", { ...target, archived: false, run_task_id: `task_${"c".repeat(26)}` }],
   ["update", { ...target, archived: true, archived_at: "2026-12-01T00:00:00Z" }],
   ["update", { ...target, archived: true, can_archive: true }],
  ] as const) {
   expect(await runAgentCli(["validate", command, "input.json"], harness(JSON.stringify(input)).io)).toBe(2);
  }
 });
 it("allows only scoped HTML entry points for the interactive browser, never arbitrary URLs or permission overrides", async () => {
  const request={schema_version:1, scope:{kind:"global"},relative_path:"审片/资产库.html",view:"browser"};
  for (const input of [request,{...request,scope:{kind:"project",project_id:`project_${"a".repeat(26)}`},relative_path:"pages/episode.HTM"}]){
   expect(await runAgentCli(["validate","file-preview","request.json"],harness(JSON.stringify(input)).io)).toBe(0);
  }
  for (const input of [{...request,allow_network:true},{...request,url:"https://example.invalid"},
   ...["剧本.md","剧本.markdown","../untrusted.html","file:///page.html","https://example.invalid/page.html"].map(relative_path=>({...request,relative_path}))]){
   expect(await runAgentCli(["validate","file-preview","request.json"],harness(JSON.stringify(input)).io)).toBe(2);
  }
 });
 it("accepts scoped HTML and Markdown file previews and restricts source view to Markdown", async () => {
  const global = {schema_version:1, scope:{kind:"global"}, relative_path:"审片/第一集.html"};
  const project = {...global, scope:{kind:"project",project_id:`project_${"a".repeat(26)}`},relative_path:"story.HTM"};
  for (const input of [global,project,{...global,relative_path:"审片/剧本.md"},{...project,relative_path:"review.MARKDOWN",view:"source"}]) {
   const h=harness(JSON.stringify(input));
   expect(await runAgentCli(["validate","file-preview","request.json"],h.io)).toBe(0);
  }
  for (const input of [
   {...global,view:"source"}, {...project,relative_path:"notes.md",view:"execute"}, {...global,relative_path:"../notes.md"},
   {...global,scope:{kind:"project"}}, {...global,node_id:"untrusted"}, {...global,schema_version:2},
   ...["/outside.html","../outside.htm","one/../../outside.htm","file:///hidden.html","clip.mp4","page.html.txt",".secret.html"].map(relative_path=>({...global,relative_path})),
  ]) {
   const h=harness(JSON.stringify(input));
   expect(await runAgentCli(["validate","file-preview","request.json"],h.io)).toBe(2);
  }
 });
 it("reports the blocking provider receipt separately from stale revisions without echoing private diagnostics", async()=>{
  const input={...request,operation_id:operation,expected_revision:14,expected_metadata_revision:2,document_revision:3,
    message:"Use selected clips",agent_composition:taskModels,
    creation_authorization:{schema_version:1,execution_policy:{mode:"direct"},capabilities:["creation.compose"],budget:{max_calls:2}}};
  const blocking_task_id="task_"+"a".repeat(26);
  for(const error of [
   {code:"PROVIDER_RESULT_UNRESOLVED",blocking_task_id},
   {code:"REVISION_CONFLICT",current:{revision:15,metadata_revision:2,document_revision:3}},
  ]){
    const h=harness(JSON.stringify(input));
    expect(await runAgentCli(["new-intent","request.json"],h.io,{execute:async()=>{
      throw Object.assign(Error("private"),error,{token:"private"});
    }})).toBe(3);
    const result=JSON.parse(h.stdout.join(""));
    expect(result).toMatchObject(error.code==="REVISION_CONFLICT"?
      {error:error.code,current:error.current,expected:{revision:14,metadata_revision:2,document_revision:3}}:
      {error:error.code,blocking_task_id,next_action:"cloud-tasks",retry_generation:false});
    expect(JSON.stringify(result)).not.toContain("private");
  }
 });
 it("requires a local task and exactly one saved key or original cloud ID to recover a download", async () => {
  const lookup = {schema_version:1, task_id:`task_${"b".repeat(26)}`};
  const input = {...lookup, cloud_task_key:"c".repeat(64)};
  const legacy = {...lookup, cloud_task_id:"remote-job.123"};
  for(const [command,body] of [["cloud-tasks",lookup],["cloud-tasks",{...input,refresh:true}],["recover-download",input],["recover-download",legacy],
    ["recover-download",{...input,follow_until_ready:true}]] as const) {
   const h=harness(JSON.stringify(body));
   expect(await runAgentCli(["validate",command,"request.json"],h.io)).toBe(0);
  }
  for(const body of [lookup, {...input,cloud_task_key:"remote-job"}, {...input,cloud_task_id:"remote-job"},
    {...legacy,follow_until_ready:true},{...input,follow_until_ready:true,refresh_only:true},
    {...legacy,cloud_task_id:"https://private.invalid/signed"}, {...legacy,cloud_task_id:"../job"}, {...legacy,schema_version:2},
    {...legacy,extra:true}, {...input,url:"https://private.invalid/signed"}, {...input,task_id:"../not-local"}]) {
   const h=harness(JSON.stringify(body));
   expect(await runAgentCli(["validate","recover-download","request.json"],h.io)).toBe(2);
   expect(h.stdout.join("")).not.toContain("private.invalid");
  }
 });
 it("does not echo a supplied cloud ID if recovery is interrupted before validation", async () => {
  const task_id=`task_${"b".repeat(26)}`, cloud_task_id="unverified-job";
  const h=harness(JSON.stringify({schema_version:1,task_id,cloud_task_id}));
  const execute=async()=>{throw Object.assign(Error("private"),{code:"NATIVE_FS_GUARD_EXECUTION_LOST"});};
  expect(await runAgentCli(["recover-download","request.json"],h.io,{execute})).toBe(13);
  expect(JSON.parse(h.stdout.join(""))).toMatchObject({command:"recover-download",status:"unknown",
   task_id,next_action:"cloud-tasks",lookup:{schema_version:1,task_id}});
  expect(h.stdout.join("")).not.toContain(cloud_task_id);
 });
 it("points interrupted cloud downloads back to their receipt without authorizing a new generation", async () => {
  const task_id=`task_${"b".repeat(26)}`, cloud_task_key="c".repeat(64);
  const h=harness(JSON.stringify({schema_version:1,task_id,cloud_task_key}));
  const execute=async()=>{throw Object.assign(Error("Private transport details"),{code:"NATIVE_FS_GUARD_EXECUTION_LOST"});};
  expect(await runAgentCli(["recover-download","request.json"],h.io,{execute})).toBe(13);
  expect(JSON.parse(h.stdout.join(""))).toMatchObject({command:"recover-download",status:"unknown",
   task_id,cloud_task_key,next_action:"cloud-tasks",lookup:{schema_version:1,task_id}});
  expect(h.stdout.join("")).not.toContain("Private transport details");
 });
 it.each(["OPERATION_ID_REUSED", "REVIEW_CONFLICT"] as const)("reports typed creation %s as a safe conflict",async code=>{
  const {CreationSessionError}=await import("@onepix/application");const h=harness();
  expect(await runAgentCli(["inspect","request.json"],h.io,{execute:async()=>{throw new CreationSessionError(code);}})).toBe(3);
  expect(JSON.parse(h.stdout.join(""))).toEqual({schema_version:1,status:"conflict",command:"inspect",error:"REVISION_CONFLICT"});
 });
 it("never guesses conflict from arbitrary sensitive exception messages",async()=>{
  const h=harness();expect(await runAgentCli(["inspect","request.json"],h.io,{execute:async()=>{throw Error("OPERATION_ID_REUSED provider-secret /private/credentials");}})).toBe(5);
  expect(h.stdout.join("")).not.toMatch(/provider-secret|credentials|OPERATION_ID_REUSED/u);
 });
 it("returns a safe, actionable outcome when a selected skill was retired", async () => {
  const h = harness(JSON.stringify({kind:"agent",request:{...request,idempotency_key:operation,display_title:"Task with a skill",output_policy:"global",agent_composition:taskModels}}));
  const execute = async () => { throw Object.assign(Error("Sensitive resource path /private/credentials"), { code: "SKILL_SELECTION_UNAVAILABLE" }); };
  expect(await runAgentCli(["create", "request.json"], h.io, { execute })).toBe(5);
  expect(JSON.parse(h.stdout.join(""))).toEqual({schema_version:1,status:"failed",command:"create",error:"SKILL_SELECTION_UNAVAILABLE",hint:"Reselect the skill's current effective version or remove it from source_selections.skills, then submit the task request again."});
 });
 it("does not enter a command whose observation was already aborted", async()=>{
  const h=harness(), control=new AbortController();control.abort();let entered=false;
  expect(await runAgentCli(["inspect","request.json"],h.io,{execute:async()=>{entered=true;return{status:"ready",value:null};}},control.signal)).toBe(13);
  expect(entered).toBe(false);
 });
 it("reports observation interruption after the original accepted work drains",async()=>{
  const h=harness(),control=new AbortController(),release=Promise.withResolvers<void>();let drained=false;
  const original=runAgentCli(["inspect","request.json"],h.io,{execute:async()=>{control.abort();await release.promise;drained=true;return{status:"completed",value:{durable:true}};}},control.signal);
  await Promise.resolve();expect(h.stdout).toEqual([]);release.resolve();expect(await original).toBe(13);expect(drained).toBe(true);
  expect(JSON.parse(h.stdout.join(""))).toMatchObject({status:"unknown",error:"OBSERVATION_INTERRUPTED"});
 });
 it("preserves an unknown outcome when the native execution lease is lost", async () => {
  const h = harness(JSON.stringify({ ...request, task_id: `task_${"b".repeat(26)}` }));
  const execute = async () => { throw Object.assign(Error("Private native transport details"), { code: "NATIVE_FS_GUARD_EXECUTION_LOST" }); };
  expect(await runAgentCli(["resume", "request.json"], h.io, { execute })).toBe(13);
  expect(JSON.parse(h.stdout.join(""))).toMatchObject({ schema_version: 1, status: "unknown", command: "resume", error: "OBSERVATION_INTERRUPTED", task_session_id: task, task_id: "task_" + "b".repeat(26), next_action: "status" });
 });
 it("reports an absent host instead of advertising static executable capabilities",async()=>{
  const h=harness();expect(await runAgentCli(["capabilities"],h.io)).toBe(4);
  expect(JSON.parse(h.stdout.join(""))).toMatchObject({schema_version:1,status:"unavailable",error:"HOST_UNAVAILABLE"});
 });
 it("validates current requests offline without trusting old grant artifacts",async()=>{
  const h=harness();expect(await runAgentCli(["validate","inspect","request.json"],h.io)).toBe(0);
  expect(JSON.parse(h.stdout.join(""))).toMatchObject({status:"valid",command:"inspect"});
  const old=harness(JSON.stringify({...request,approval:{approved_commands:[]}}));
  expect(await runAgentCli(["validate","inspect","request.json"],old.io)).toBe(2);
 });
 it.each(['{"schema_version":1,"schema_version":1}',JSON.stringify({...request,operation_id:"edit"})," ".repeat(4*1024*1024+1)])("refuses malformed, foreign-field or oversized input without exposing it",async source=>{
  const h=harness(source);expect(await runAgentCli(["validate","inspect","request.json"],h.io)).toBe(2);
  expect(h.stdout.join("")).not.toContain(source);
 });
 it("requires original aggregate and work revisions for mutation",async()=>{
  const h=harness(JSON.stringify({...request,operation_id:`task_session_operation_${"b".repeat(26)}`,expected_revision:2}));
  expect(await runAgentCli(["validate","continue","request.json"],h.io)).toBe(2);
  const current=harness(JSON.stringify({...request,operation_id:`task_session_operation_${"b".repeat(26)}`,expected_revision:2,document_revision:1}));
  expect(await runAgentCli(["validate","continue","request.json"],current.io)).toBe(0);
 });
});
it("requires the exact reviewed plan identity and digest for approval",async()=>{
 const {creationCliSchemas}=await import("../src/cli.js");
 const request={schema_version:1,task_session_id:`task_session_${"a".repeat(26)}`,expected_revision:0,idempotency_key:`task_session_operation_${"b".repeat(26)}`};
 expect(creationCliSchemas.approve.safeParse(request).success).toBe(false);
});

describe("delegated execution in the installed CLI Skill", () => {
  const guide = readFileSync(new URL("../../../skills/onepix-cli-dev/references/requests.md", import.meta.url), "utf8");
  function example(heading: string) {
    const section = guide.split("## " + heading + "\n")[1]?.split("\n## ")[0];
    const json = section?.match(/\x60{3}json\n([\s\S]*?)\n\x60{3}/u)?.[1];
    if (!json) throw Error("Missing example for " + heading);
    return JSON.parse(json);
  }
  it("validates the mixed attachment example and shares the desktop composition limits", async () => {
    const exampleBatch = example("Conversation file attachments");
    const h = harness(JSON.stringify(exampleBatch));
    expect(await runAgentCli(["validate", "file-references", "request.json"], h.io)).toBe(0);
    expect(exampleBatch.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ request: expect.objectContaining({ kind: "agent", relative_path: expect.any(String) }) }),
      expect.objectContaining({ request: expect.objectContaining({ kind: "agent", absolute_path: expect.any(String) }) }),
    ]));
    const file = { schema_version: 1, id: "agent_file_" + "c".repeat(32), scope: { kind: "global" },
      display_name: "brief.md", kind: "text", digest: "a".repeat(64) };
    const files = Array.from({ length: 16 }, (_, index) => ({ ...file, id: "agent_file_" + index.toString(16).repeat(32) }));
    for (const file_references of [files, [...files, { ...file, id: "agent_file_" + "ac".repeat(16) }], [file, file],
      [{ ...file, absolute_path: "/private/brief.md" }]]) {
      const payload = { ...request, idempotency_key: operation, display_title: "Episode", output_policy: "global",
        agent_composition: { ...taskModels, file_references } };
      const desktop = taskSessionCreateAgentRequestSchema.safeParse(payload);
      expect(desktop.success).toBe(file_references === files);
      const cli = harness(JSON.stringify({ kind: "agent", request: payload }));
      expect(await runAgentCli(["validate", "create", "request.json"], cli.io)).toBe(desktop.success ? 0 : 2);
    }
  });
  it("uses the desktop request for automatic execution without implicitly granting research", async () => {
    const input = example("Agent execution choices");
    const desktop = taskSessionCreateAgentRequestSchema.parse(input.request);
    expect(desktop.agent_composition).toMatchObject({ schema_version: 3, execution_selection: "agent" });
    expect(desktop.creation_authorization?.execution_policy).toEqual({ mode: "direct" });
    expect(desktop.research_authorization).toBeUndefined();
    const dispatched: unknown[] = [];
    expect(await runAgentCli(["create", "request.json"], harness(JSON.stringify(input)).io, {
      execute: async parsed => { dispatched.push(parsed); return { status: "ready", value: null }; },
    })).toBe(0);
    expect(dispatched).toEqual([{ command: "create", input: { kind: "agent", request: desktop } }]);
  });

  it("keeps the task permissions and the explicitly bounded web search grant on a new intent", async () => {
    const input = {
      ...request, operation_id: operation, expected_revision: 3, expected_metadata_revision: 2, document_revision: 1,
      message: "Use a public source if needed.", agent_composition: { ...taskModels, execution_selection: "agent" },
      creation_authorization: { schema_version: 1, execution_policy: { mode: "direct" }, capabilities: ["standard"], budget: { max_calls: 8 } },
      research_authorization: example("Authorized research in a creation task"),
    };
    const desktop = taskSessionCreationNewIntentRequestSchema.parse(input);
    const dispatched: unknown[] = [];
    expect(await runAgentCli(["new-intent", "request.json"], harness(JSON.stringify(input)).io, {
      execute: async parsed => { dispatched.push(parsed); return { status: "ready", value: null }; },
    })).toBe(0);
    expect(dispatched).toEqual([{ command: "new-intent", input: desktop }]);
    expect(desktop).toEqual(input);
    expect(desktop.research_authorization).toMatchObject({ allowed_actions: ["web.search"], connectors: ["exa"], budget: { max_operations: 3 } });
  });

  it("rejects invented automatic authorization modes before dispatch", async () => {
    const input = { ...request, expected_revision: 2, idempotency_key: operation,
      agent_composition: { ...taskModels, execution_selection: "full-access" } };
    expect(await runAgentCli(["validate", "update", "request.json"], harness(JSON.stringify(input)).io)).toBe(2);
  });
});

it.each([
  ["create", {
    kind: "agent",
    request: { ...request, idempotency_key: operation, display_title: "Task model", output_policy: "global", agent_composition: taskModels },
  }],
  ["update", {
    ...request, idempotency_key: operation, expected_revision: 2, agent_composition: { ...taskModels, execution_selection: "agent" },
  }],
  ["new-intent", {
    ...request,
    operation_id: operation,
    expected_revision: 3,
    expected_metadata_revision: 2,
    document_revision: 1,
    message: "Continue with the models selected for this task.",
    agent_composition: taskModels,
    creation_authorization: {
      schema_version: 1,
      execution_policy: { mode: "plan_review" },
      capabilities: ["standard"],
      budget: { max_calls: 8, cost_policy: { kind: "unknown_allowed" } },
    },
  }],
] as const)("forwards the task's permission mode and model overrides through %s", async (command, input) => {
  const h = harness(JSON.stringify(input));
  const dispatched: unknown[] = [];
  expect(await runAgentCli([command, "request.json"], h.io, {
    execute: async (request) => {
      dispatched.push(request);
      return { status: "ready", value: null };
    },
  })).toBe(0);
  expect(dispatched).toEqual([{ command, input }]);
});

it("rejects provider credentials in a task model update", async () => {
  const h = harness(JSON.stringify({
    ...request,
    idempotency_key: operation,
    expected_revision: 2,
    agent_composition: {
      ...taskModels,
      model_overrides: { schema_version: 2, planning: { ...model, api_key: "fixture-secret" } },
    },
  }));
  expect(await runAgentCli(["validate", "update", "request.json"], h.io)).toBe(2);
  expect(JSON.parse(h.stdout.join(""))).toEqual({ schema_version: 1, status: "invalid", error: "INVALID_REQUEST" });
});

describe("conversation asset references", () => {
  const project_id = `project_${"p".repeat(26)}`;
  const versions = [
    { kind: "global" },
    { kind: "project", project_id },
    { kind: "project", project_id: `project_${"q".repeat(26)}` },
  ].map((scope, index) => ({ scope, asset_id: "scene", revision: index, digest: String(index).repeat(64) }));
  const authorization = (references: unknown[]) => ({
    schema_version: 1, execution_policy: { mode: "plan_review" }, capabilities: ["standard"],
    budget: { max_calls: 8 }, assets: { publish_global: false, references },
  });
  const create = (references: unknown[]) => ({
    kind: "agent",
    request: {
      ...request, idempotency_key: operation, display_title: "Three scenes", project_id, output_policy: "project",
      initial_message: "Use the selected scenes.", creation_authorization: authorization(references),
    },
  });
  const newIntent = (references: unknown[]) => ({
    ...request, operation_id: operation, expected_revision: 3, expected_metadata_revision: 2,
    document_revision: 1, message: "Update the scenes.", agent_composition: taskModels,
    creation_authorization: authorization(references),
  });

  it.each([
    ["create", create(versions)],
    ["new-intent", newIntent(versions)],
    ["new-intent", newIntent([])],
  ] as const)("forwards the same explicit selection as the desktop through %s", async (command, input) => {
    const h = harness(JSON.stringify(input));
    const dispatched: unknown[] = [];
    expect(await runAgentCli([command, "request.json"], h.io, {
      execute: async parsed => {
        dispatched.push(parsed);
        return { status: "ready", value: null };
      },
    })).toBe(0);
    const desktop = "request" in input
      ? { kind: "agent", request: taskSessionCreateAgentRequestSchema.parse(input.request) }
      : taskSessionCreationNewIntentRequestSchema.parse(input);
    expect(dispatched).toEqual([{ command, input: desktop }]);
    expect(dispatched).toEqual([{ command, input }]);
  });

  it("rejects unpinned, duplicate and oversized selections before host execution", async () => {
    for (const invalid of [
      [{ ...versions[0], digest: undefined }], [{ ...versions[0], path: "/private" }],
      [versions[0], versions[0]], Array.from({ length: 65 }, (_, i) => ({ ...versions[0], asset_id: `scene_${i}` })),
    ]) {
      for (const [command, input] of [["create", create(invalid)], ["new-intent", newIntent(invalid)]] as const) {
        const h = harness(JSON.stringify(input));
        expect(await runAgentCli(["validate", command, "request.json"], h.io)).toBe(2);
        expect(JSON.parse(h.stdout.join(""))).toEqual({ schema_version: 1, status: "invalid", error: "INVALID_REQUEST" });
      }
    }
  });
});

it("finds projects and tasks without requiring a request file", async () => {
  const h = harness();
  const execute = async (value: unknown) => ({ status: "ready" as const, value });
  for (const command of ["projects", "tasks"]) {
    expect(await runAgentCli([command], h.io, { execute })).toBe(0);
    expect(JSON.parse(h.stdout.at(-1)!)).toMatchObject({
      command, value: { command, input: { schema_version: 1 } },
    });
  }
  const filtered = harness(JSON.stringify({
    schema_version: 1, project_id: null, phase: "awaiting_approval", search: "brief", page_size: 2,
  }));
  expect(await runAgentCli(["tasks", "request.json"], filtered.io, { execute })).toBe(0);
  expect(JSON.parse(filtered.stdout.at(-1)!).value.input).toMatchObject({
    project_id: null, phase: "awaiting_approval", page_size: 2,
  });
});

it("requires the original run and task session for CLI recovery", async () => {
  const { creationCliSchemas } = await import("../src/cli.js");
  const run = `task_${"d".repeat(26)}`;
  expect(creationCliSchemas.resume.safeParse({ ...request, task_id: run }).success).toBe(true);
  expect(creationCliSchemas.resume.safeParse({ schema_version: 1, task_id: run }).success).toBe(false);
});

describe("direct production receipts", () => {
 const task_id = "task_" + "c".repeat(26);
 const start = {task_id,workspace:{output_policy:"global",display_title:"Test"},
  input:{schema_version:1,pipeline_id:"image-to-video",pipeline_version:"1.0.0",input:{}}};
 it.each(["inspect","status"])("looks up %s by original task without a derived session ID",async command=>{
  const h=harness(JSON.stringify({schema_version:1,task_id}));
  expect(await runAgentCli(["validate",command,"request.json"],h.io)).toBe(0);
 });
 it("returns lookup details even when the initial submission cannot be confirmed",async()=>{
  const h=harness(JSON.stringify(start));
  const execute=async()=>{throw Object.assign(Error("secret"),{code:"NATIVE_FS_GUARD_EXECUTION_LOST"})};
  expect(await runAgentCli(["start","request.json"],h.io,{execute})).toBe(13);
  expect(JSON.parse(h.stdout.join(""))).toMatchObject({task_id,admission:"unknown",interruption:"ownership_lost",
   next_action:"status",lookup:{schema_version:1,task_id},error:"OBSERVATION_INTERRUPTED"});
  expect(h.stdout.join("")).not.toContain("secret");
 });
 it("retains an observed admission when the caller interrupts during draining",async()=>{
  const h=harness(JSON.stringify(start)), controller=new AbortController();
  const execute=async()=>{controller.abort();return {status:"completed" as const,value:{task_session_id:task,untrusted:"secret"}}};
  expect(await runAgentCli(["start","request.json"],h.io,{execute},controller.signal)).toBe(13);
  expect(JSON.parse(h.stdout.join(""))).toMatchObject({task_id,task_session_id:task,admission:"accepted",last_status:"completed",next_action:"status"});
  expect(h.stdout.join("")).not.toContain("secret");
 });
});

it("looks up a locally accepted submission if ownership is lost before the response",async()=>{
  const task_id="task_"+"z".repeat(26);
  const h=harness(JSON.stringify({task_id,workspace:{output_policy:"global",display_title:"Test"},
    input:{schema_version:1,pipeline_id:"image-to-video",pipeline_version:"1.0.0",input:{}}}));
  const execute=async()=>{throw Object.assign(Error("private"),{code:"NATIVE_FS_GUARD_EXECUTION_LOST"})};
  const lookupAdmission=async(id:string)=>id===task_id ? task : undefined;
  expect(await runAgentCli(["start","request.json"],h.io,{execute,lookupAdmission})).toBe(13);
  expect(JSON.parse(h.stdout.join(""))).toMatchObject({task_id,task_session_id:task,admission:"accepted",next_action:"status"});
});
it("accepts ordered batch requests but rejects duplicate binding identities before writes",async()=>{
  const request={schema_version:1,kind:"agent",scope:{kind:"global"},relative_path:"shot.png",task_session_id:task};
  for(const size of [1,2]){
    const h=harness(JSON.stringify({schema_version:1,items:Array(size).fill({key:"shot-01",request})}));
    expect(await runAgentCli(["validate","file-references","request.json"],h.io)).toBe(size===1?0:2);
  }
});

it("accepts one explicit local or scoped source per Agent attachment, including before task creation", async () => {
  const agent = { schema_version: 1, kind: "agent", scope: { kind: "global" } };
  const local = { ...agent, absolute_path: "/Users/editor/素材/第一集 01.docx" };
  const relative = { ...agent, relative_path: "第一集/剧本.md" };
  for (const input of [local, relative, { ...local, task_session_id: task },
    { ...relative, task_session_id: task }, { ...agent, absolute_path: "C:\\production\\cut.mp4" }]) {
    const h = harness(JSON.stringify(input));
    expect(await runAgentCli(["validate", "file-reference", "request.json"], h.io)).toBe(0);
    expect(h.stdout.join("")).not.toContain("editor");
  }
  const invalid = [
    agent, { ...local, kind: "pipeline", task_id: "task_" + "a".repeat(26), workspace: { output_policy: "global", display_title: "Demo" } },
    { ...relative, ...local }, { ...local, task_session_id: "untrusted" }, { ...local, recursive: true },
    ...["", "~/sample.txt", "a/b", "../x", "//host/share/x", "/a/../b", "https://host/x", "file:///a", "/a\0b"].map(absolute_path => ({ ...agent, absolute_path })),
  ];
  for (const input of invalid) {
    for (const [command, payload] of [["file-reference", input], ["file-references", {
      schema_version: 1, items: [{ key: "ok", request: relative }, { key: "bad", request: input }],
    }]] as const) {
      const h = harness(JSON.stringify(payload));
      expect(await runAgentCli(["validate", command, "request.json"], h.io)).toBe(2);
      expect(h.stdout.join("")).not.toContain("editor");
    }
  }
});

it("accepts the desktop precision edit request on the same CLI revision contract", async () => {
 const base={...request,operation_id:operation,expected_revision:17,document_revision:3};
 const cut={left_clip_id:"clip_1",right_clip_id:"clip_2"};
 for (const fields of [
  {type:"roll_visual_cut",...cut,preserve_transitions:true},
  {type:"slide_visual_clip",left_clip_id:"clip_1",clip_id:"clip_2",right_clip_id:"clip_3"},
  {type:"slip_visual_clip",clip_id:"clip_2"},
  {type:"roll_audio_cut",...cut,track_id:"sync"},
  {type:"roll_audio_cut",...cut,track_id:"sync",right_track_id:"sync2"},
 ]) {
  const edit={...fields,delta_frames:-3,expected_revision:3};
  const validate=(value:object)=>runAgentCli(["validate","edit","request.json"],harness(JSON.stringify({...base,edit:value})).io);
  expect(await validate(edit)).toBe(0);
  expect(await validate({...edit,expected_revision:17})).toBe(2);
  expect(await validate({...edit,delta_frames:0})).toBe(2);
 }
});
