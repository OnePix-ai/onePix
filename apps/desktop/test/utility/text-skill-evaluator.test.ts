import { provenEvaluationProfile } from "./evaluation-model-capability-fixture.js";
import { expect, it } from "vitest";
import { skillResourceBodySchema } from "@onepix/library-management";

import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { canonicalCreationValue, type ResourceResult, type ResourceMutationContext } from "@onepix/application";
import { FsTaskStore, FsTaskWorkspaceStore, TaskResourceStore, FileSkillEvaluationAttemptStore, FileResourceOwnerRepository, FileResourceIntentAdmissionStore, FileResourceAttachmentStore } from "@onepix/persistence";
import { SkillResourceOwner, type SkillResourceBody, type SkillEvaluationRequest } from "@onepix/library-management";
import { ToolRegistry } from "@onepix/tools";
import { compileSkillBundleV2 } from "@onepix/skills";
import { createProviderConfigSnapshot } from "@onepix/provider-adapters/snapshot";
import { type ProviderRegistryLease, type ProviderConfigSnapshot, type TextGenerationRequest, type TextReasoningMode, type TextGenerationResult } from "@onepix/model-ports";
import { createAgentRuntimeFactory } from "../../src/utility/agent/runtime-factory.js";
import { DesktopSkillEvaluationCalls, type SkillEvaluationDemand } from "../../src/utility/resources/skill-evaluation-calls.js";
import { DesktopTextSkillEvaluator, textSkillEvaluationPolicyDigest } from "../../src/utility/resources/text-skill-evaluator.js";
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const task = `task_${"e".repeat(26)}`;
const selection = { profile_id: `provider_profile_${"e".repeat(26)}`, provider_id: "openai-compatible", model_id: "model" };
const sha = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const digest = (value: unknown) => sha(canonicalCreationValue(value));
const bytesDigest = { digest: async (bytes: Uint8Array) => sha(bytes) };
const scope = {kind: "global"} as const;
const identity = {kind:"skill",id:"writing",scope} as const;
const context = (name: string): ResourceMutationContext => ({actor:"agent",task_scope:scope,allow_global:true,allow_global_write:true,operation_id:`resource_operation_${name}`,timestamp:"2026-09-09T01:00:00Z"});
function value<T>(result: ResourceResult<T>): T { expect(result.status,JSON.stringify(result)).toBe("ok"); if(result.status!=="ok") throw Error(JSON.stringify(result)); return result.value; }
const body = (): SkillResourceBody => ({schema_version:1,manifest:{schema_version:2,id:"writing",version:"1.0.0",description:"Preserve facts",capabilities:["text"],dependencies:{commands:[],skills:[]},permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]},execution:{worker_role:"editor",max_turns:1,max_retries:0,completion_artifact_kinds:["script"]}},markdown:"---\nname: writing\ndescription: Preserve facts\n---\nKeep both facts. Use all supplied references.",files:[],resource_dependencies:[],examples:[{id:"two-facts",execution:{kind:"text"},input:"A is red. B is blue.",criteria:[{id:"facts",instruction:"Retain the colors of A and B."}]}]});
const createIntent = (input=body()) => ({schema_version:1,action:"create",identity,fields:{name:"Writing",summary:"Keep facts",applicability:{stages:["script"],tags:[],languages:["en"],condition:"Editing text"}},body:input,reason:"Save method"});
async function fixture(reasoning: { global?: TextReasoningMode; override?: TextReasoningMode } = {}) {
 const root = await mkdtemp(join(tmpdir(),"onepix-text-evaluator-")); roots.push(root);
 const tasksRoot=join(root,"tasks"),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),resources=new TaskResourceStore(tasksRoot);
 const state={generated:0,restored:0,retained:0,puts:0,unknown:false,judge:"pass",missingDemand:false};
 const requests:TextGenerationRequest[]=[]; const demands=new Map<string,SkillEvaluationDemand>(); const captured:SkillEvaluationRequest[]=[];
 const clock={now:()=>new Date("2026-09-09T01:00:00Z")},timestamp=clock.now().toISOString();
 await workspaces.create({schema_version:1,task_id:task,display_title:"Original host evaluation",output_policy:"global",created_at:timestamp,updated_at:timestamp});
 await tasks.saveRun({schema_version:1,task_id:task,pipeline_id:"standard",pipeline_version:"1.0.0",status:"running",provider_invocation_scope:"agent-interactive",created_at:timestamp,updated_at:timestamp});
 await tasks.saveMetadata(task,{task_id:task,status:"running",created_at:timestamp,input:{authorized_operations:["resource_operation_first","resource_operation_second","resource_operation_direct"]}});
  const adapter = { id: "openai-compatible", version: "1.0.0" };
  const providerSnapshot = createProviderConfigSnapshot({ schema_version: 6, revision: 1, defaults: {}, agent_defaults: { planning: selection, ...(reasoning.global === undefined ? {} : { reasoning_mode: reasoning.global }) }, profiles: [provenEvaluationProfile({ adapter, alias: "Owned", config: {}, credential_kind: "bearer", credential_ref: `credential_${"e".repeat(26)}`, display_name: "Owned", enabled: true, endpoint: { kind: "https", origin: "https://api.example", proxy: null }, limits: { concurrency: 1, connect_timeout_ms: 5000, first_byte_timeout_ms: 30000, idle_timeout_ms: 30000, max_attempts: 1, retry_base_delay_ms: 250, retry_max_delay_ms: 250, total_timeout_ms: 60000 }, models: [{ adapter, capabilities: ["text"], input_modalities: ["text"], output_modalities: ["text", "json"], model_id: selection.model_id, provider_id: selection.provider_id, verified: true, version: "1.0.0", parameter_schema: {} }], profile_id: selection.profile_id, provider_id: selection.provider_id, result_origins: ["https://api.example"], template_id: "openai-compatible", template_version: 1 })] });

 const unused=():never=>{throw Error("Unrelated capability")};
 function lease(snapshot:ProviderConfigSnapshot):ProviderRegistryLease {
  return {snapshot,snapshot_id:snapshot.snapshot_id,defaults:snapshot.defaults,catalog:snapshot.profiles.flatMap(profile=>profile.models.map(model=>({alias:profile.alias,profile_id:profile.profile_id,model}))),workflow_catalog:[],retain:unused,release:()=>{},resolveText:()=>({generate:async(request)=>{
   state.generated++; requests.push(structuredClone(request)); if(state.unknown) throw Error("Accepted transport lost");
   if(request.response_format==="text") return {response_format:"text",response:"A remains red. B remains blue.",adapter,diagnostics:[],usage:{input_tokens:20,output_tokens:12,total_tokens:32}};
   const check={id:"facts",passed:state.judge!=="fail",evidence:state.judge==="fail"?"The original output omits a stated fact.":"Both original colors are present."};
   const response=state.judge==="duplicate"?{checks:[check,check]}:state.judge==="missing"?{checks:[]}:state.judge==="boolean"?{checks:[{...check,passed:"true"}]}:{checks:[check]};
   return {response_format:"json",response,adapter,diagnostics:[],usage:{input_tokens:30,output_tokens:10,total_tokens:40}} as TextGenerationResult;
  }}),resolveTranscription:unused,resolveVision:unused,resolveImage:unused,videoInputRoles:unused,resolveVideo:unused,resolveSpeech:unused,resolveWorkflow:unused};
 }
 const runtime=createAgentRuntimeFactory({executionMode:"packaged",providerHost:{retainAgentCurrent:()=>{state.retained++;return lease(providerSnapshot)},restore:async(snapshot,taskId,invocation)=>{expect(snapshot).toEqual(providerSnapshot);expect(taskId).toBe(task);expect(invocation).toBe("agent-interactive");state.restored++;return lease(snapshot)}}});
 const model=(await runtime.beginSkillEvaluation(task, reasoning.override === undefined ? undefined : { schema_version: 2, reasoning_mode: reasoning.override }))!;model.release();
 const journal=()=>new FileSkillEvaluationAttemptStore(root,()=>timestamp);
 const signal=new AbortController().signal;
 const authorize=async(demand:SkillEvaluationDemand)=>{
  expect(demand).toEqual(demands.get(demand.binding.operation_id));
  const run=await tasks.loadRun(task),workspace=await workspaces.load(task),metadata=await tasks.loadMetadata(task);
  if(run?.status!=="running"||workspace?.project_id||!(metadata?.input.authorized_operations as string[]).includes(demand.binding.operation_id))throw Error("Original host grant absent");
 };
 const calls=()=>new DesktopSkillEvaluationCalls({call_allowance:{kind:"standalone"},resources:{resolve:resources.resolve.bind(resources),putJson:async(...args)=>{state.puts++;return resources.putJson(...args)}},store:journal(),runtime,authorize,clock,publicationSignal:signal});
 // Test host authority grants only operations in the original real task metadata; production resolver remains separate.
 const resolveDemand=async(ctx:ResourceMutationContext,request:SkillEvaluationRequest)=>{
  captured.push(request);if(state.missingDemand)return undefined;
  if(!demands.has(ctx.operation_id)) demands.set(ctx.operation_id,{binding:{schema_version:1,...request.binding,task_id:task,scope,authorization_digest:digest({task,operation:ctx.operation_id}),policy_digest:textSkillEvaluationPolicyDigest},identity:model.identity,budget:{created_at:timestamp,deadline_at:"2026-09-09T01:10:00Z",max_calls:32,max_input_tokens:4_194_304,max_output_tokens:131_072}});
  const demand=demands.get(ctx.operation_id)!;await authorize(demand);return structuredClone(demand);
 };
 const evaluator=()=>new DesktopTextSkillEvaluator({calls:calls(),resolveDemand,signal});
 const isSystemId=()=>false;
 const files=new FileResourceAttachmentStore({root,isSystemId});
 const owner=()=>new SkillResourceOwner({repository:new FileResourceOwnerRepository({root,kind:"skill",body:skillResourceBodySchema,isSystemId}),admissions:new FileResourceIntentAdmissionStore({root,kind:"skill",body:skillResourceBodySchema,isSystemId}),isSystemId,files,bytesDigest,digests:{digest:async(v)=>digest(v)},runtime:{snapshot:async()=>({tools:new ToolRegistry(),commands:[],skills:[],capabilities:["text"],permissions:body().manifest.permissions})},evaluation:evaluator()});
 const validate=async(name="first")=>{const current=value(await owner().get(context(name),identity))!;return value(await owner().mutate(context(name),{schema_version:1,action:"validate",identity,expected_revision:current.state.ref.revision,expected_state_revision:current.state.state_revision,reason:"Execute original text cases"}));};
 const direct=async(input=body()):Promise<SkillEvaluationRequest>=>{const bundle=await compileSkillBundleV2({schema_version:2,manifest:input.manifest,files:[{path:"SKILL.md",encoding:"utf8",media_type:"text/markdown",content:input.markdown}]},bytesDigest);return {binding:{operation_id:context("direct").operation_id,resource_ref:{...identity,revision:0,digest:digest(input)},bundle_digest:bundle.bundle_digest,examples_digest:digest(input.examples)},bundle,examples:input.examples}};
 return {root,state,requests,demands,captured,journal,resources,tasks,files,owner,validate,evaluator,direct,signal};
}
it("enables only after original execution and judge records, then replays after restart without calls or writes",async()=>{
 const f=await fixture();value(await f.owner().mutate(context("save"),createIntent()));
 expect(value(await f.owner().loadEffective(context("read"),identity))).toBeUndefined();
 const completed=await f.validate();expect(completed.completion_receipt?.result).toMatchObject({validation:"passed",enabled:true});
 expect(f.state.generated).toBe(2);expect(f.requests.map(r=>r.response_format)).toEqual(["text","json"]);
 expect(f.requests[0]!.prompt).toContain(JSON.stringify(body().markdown));expect(f.requests[1]!.prompt).toContain("A remains red. B remains blue.");
 const before={...f.state};const result=value(await f.evaluator().reconcile(context("first"),f.captured[0]!));expect(result.state).toBe("completed");expect(f.state).toEqual(before);
 const admission=(await f.journal().read(f.demands.get(context("first").operation_id)!.binding))!;
 for(const id of ["case_0_execute","case_0_judge"]){const call=(await f.journal().findCall(admission,id))!;expect(call.state).toBe("completed");expect(JSON.parse(new TextDecoder().decode((await f.resources.resolve(call.terminal!.response)).bytes)).result.usage).toBeDefined();}
});
it("keeps last-good effective after an actual failed edited-method judgment",async()=>{
 const f=await fixture();value(await f.owner().mutate(context("save"),createIntent()));await f.validate();const previous=value(await f.owner().loadEffective(context("read"),identity))!;
 value(await f.owner().mutate(context("edit"),{...createIntent({...body(),markdown:body().markdown+"\nShorten aggressively."}),action:"update",expected_revision:0}));f.state.judge="fail";
 expect((await f.validate("second")).completion_receipt?.result).toMatchObject({validation:"failed",enabled:true});expect(value(await f.owner().loadEffective(context("read"),identity))!.ref).toEqual(previous.ref);expect(f.state.generated).toBe(4);
});
it.each(["duplicate","missing","boolean"])("fails invalid %s judgment without enabling or resubmitting",async(judge)=>{const f=await fixture();f.state.judge=judge;value(await f.owner().mutate(context("save"),createIntent()));expect((await f.validate()).completion_receipt?.result).toMatchObject({validation:"failed",enabled:false});const result=value(await f.evaluator().reconcile(context("first"),f.captured[0]!));expect(result.state).toBe("completed");expect(f.state.generated).toBe(2);});
it("retains unknown original dispatch and cannot enable on restart",async()=>{const f=await fixture();f.state.unknown=true;value(await f.owner().mutate(context("save"),createIntent()));expect((await f.validate()).settlement).toBe("pending");f.state.unknown=false;const result=value(await f.evaluator().reconcile(context("first"),f.captured[0]!));expect(result).toMatchObject({state:"pending",progress:"unknown"});expect(f.state.generated).toBe(1);expect(value(await f.owner().loadEffective(context("read"),identity))).toBeUndefined();});
it.each(["unmarked","media","permission","dependency","missing-demand","digest"])("does not evaluate or enable %s prerequisites",async(fault)=>{
 const f=await fixture();let input=body();
 if(fault==="unmarked")delete input.examples[0]!.execution;
 if(fault==="media")input={...input,manifest:{...input.manifest,capabilities:["video.generate"]}};
 if(fault==="permission")input={...input,manifest:{...input.manifest,permissions:{...input.manifest.permissions,browser:true}}};
 if(fault==="dependency")input={...input,manifest:{...input.manifest,dependencies:{...input.manifest.dependencies,skills:[{id:"other",version:"1.0.0"}]}}};
 f.state.missingDemand=fault==="missing-demand";const request=await f.direct(input);if(fault==="digest")request.binding.examples_digest="a".repeat(64);
 const outcome=await f.evaluator().reconcile(context("direct"),request);
 if(fault==="digest")expect(outcome.status).toBe("error");else expect(value(outcome).state).toBe("unavailable");
 expect(f.state.generated).toBe(0);
});
it("uses all actual owned UTF8 reference bytes without truncation",async()=>{
 const f=await fixture(),reference="Preserve literal <&> \"quotes\" and the two colors.\n第二行 reference.",input=body();
 const ref=value(await f.files.put(context("save"),identity,{media_type:"text/plain",bytes:new TextEncoder().encode(reference)}));
 input.files=[{path:"references/facts.txt",encoding:"utf8",ref}];value(await f.owner().mutate(context("save"),createIntent(input)));
 expect((await f.validate()).completion_receipt?.result).toMatchObject({validation:"passed"});expect(f.requests[0]!.prompt).toContain(JSON.stringify(reference));
});
it.each(["unmarked","unsupported-file","large-source"])("leaves %s unavailable in the actual owner",async(fault)=>{
 const f=await fixture(),input=body();if(fault==="unmarked")delete input.examples[0]!.execution;
 if(fault==="large-source")input.markdown+="x".repeat(17000);
 if(fault==="unsupported-file"){const ref=value(await f.files.put(context("save"),identity,{media_type:"text/plain",bytes:new TextEncoder().encode("Required template guidance")}));input.files=[{path:"templates/example.txt",encoding:"utf8",ref}];}
 value(await f.owner().mutate(context("save"),createIntent(input)));expect((await f.validate()).completion_receipt?.result).toMatchObject({validation:"pending",enabled:false});expect(f.state.generated).toBe(0);
});
it.each(["calls","input","output","binding","policy","revoked"])("rejects %s grant without new model dispatch",async(fault)=>{
 const f=await fixture(),request=await f.direct();f.state.unknown=true;value(await f.evaluator().reconcile(context("direct"),request));
 const demand=f.demands.get(context("direct").operation_id)!;
 if(fault==="calls")demand.budget.max_calls=1;
 if(fault==="input")demand.budget.max_input_tokens=1;
 if(fault==="output")demand.budget.max_output_tokens=1;
 if(fault==="binding")demand.binding.bundle_digest="b".repeat(64);
 if(fault==="policy")demand.binding.policy_digest="b".repeat(64);
 if(fault==="revoked")await f.tasks.saveRun({...(await f.tasks.loadRun(task))!,status:"cancelled"});
 f.state.unknown=false;const result=await f.evaluator().reconcile(context("direct"),request);expect(result.status!=="ok"||result.value.state!=="completed").toBe(true);expect(f.state.generated).toBe(1);
});
it("detaches original caller input before asynchronous verification",async()=>{
 const f=await fixture(),request=await f.direct();const pending=f.evaluator().reconcile(context("direct"),request);request.examples[0]!.input="Changed after dispatch";request.binding.bundle_digest="b".repeat(64);
 expect(value(await pending).state).toBe("completed");expect(f.requests[0]!.prompt).toContain("A is red. B is blue.");expect(f.requests[0]!.prompt).not.toContain("Changed after dispatch");
});
it("rejects tampered compiled bytes even with an originally verified bundle shape",async()=>{
 const f=await fixture(),request=await f.direct();const forged=JSON.parse(JSON.stringify(request));forged.bundle.files[0].content+="Changed source";
 expect((await f.evaluator().reconcile(context("direct"),forged)).status).toBe("error");expect(f.state.generated).toBe(0);
});

it("preserves an explicit strict text execution marker and keeps old unmarked examples readable", () => {
 const example = { id: "facts", input: "Keep facts", criteria: [{id: "facts", instruction: "Preserve both facts"}] };
 const schema = skillResourceBodySchema.shape.examples;
 expect(schema.parse([{...example, execution: {kind: "text"}}])[0]).toHaveProperty("execution", {kind: "text"});
 expect(schema.parse([example])[0]).not.toHaveProperty("execution");
 expect(schema.safeParse([{...example,execution:{kind:"video"}}]).success).toBe(false);
 expect(schema.safeParse([{...example,execution:{kind:"text", extra:true}}]).success).toBe(false);
});

it("inherits original skill evaluation thinking before request evidence and reservation", async () => {
 const f=await fixture({global:"fast",override:"deep"});
 const request=await f.direct();
 expect(value(await f.evaluator().reconcile(context("direct"),request)).state).toBe("completed");
 expect(f.requests).toHaveLength(2);
 for(const actual of f.requests)expect(actual.reasoning).toEqual({schema_version:1,mode:"deep",effort:"high"});
 const demand=f.demands.get(context("direct").operation_id)!,admission=(await f.journal().read(demand.binding))!;
 for(const id of ["case_0_execute","case_0_judge"]){const attempt=(await f.journal().findCall(admission,id))!;const evidence=JSON.parse(new TextDecoder().decode((await f.resources.resolve(attempt.call.request)).bytes));expect(evidence.request.reasoning).toEqual({schema_version:1,mode:"deep",effort:"high"});}
 const generated=f.state.generated;
 expect(value(await f.evaluator().reconcile(context("direct"),request)).state).toBe("completed");
 expect(f.state.generated).toBe(generated);
});
