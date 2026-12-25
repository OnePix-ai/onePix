import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { FsAgentBatchAdmissionStore } from "@onepix/persistence";
import { resourceRefSchema, type PipelineRequestV1 } from "@onepix/domain";
import { createDirectEpisodes, type DirectEpisodePorts } from "../src/cli-episodes.js";
import { createEpisodeHost } from "../src/cli-episodes-host.js";

const project_id = "project_" + "a".repeat(26);
const workspace = { display_title:"Film", output_policy:"project" as const, project_id };
const locked = resourceRefSchema.parse({ schema_version:1, task_id:"task_lock", id:"res_"+"b".repeat(26),digest:"a".repeat(64) });
const selection = { model_id:"happywan", provider_id:"dashscope", profile_id:"provider_profile_"+"a".repeat(26) };
const video = { schema_version:2, images:[], media:[], parameters:{duration:5,resolution:"480P"}, prompt:"Go", selection, height:720, width:1280 };
const shot = (shot_id:string, take_id = "A") => ({shot_id,take_id,source:{kind:"generate",video}});
const manifest = {
  schema_version:1, series_id:"M", requested_episode_ids:["E01","E02"],
  max_new_video_calls:3, concurrency:2,
  episodes:[
    {episode_id:"E01",shots:[
      {shot_id:"intro",take_id:"A",source:{kind:"locked",resource:locked}},
      shot("S14"),
      {...shot("S15"),depends_on:[{episode_id:"E01",shot_id:"S14"}]},
    ]},
    {episode_id:"E02",shots:[shot("S01")]},
    {episode_id:"E03",shots:[shot("S99")]},
  ],
};
function request(input:Record<string, any> = manifest, task_id = "task_season") {
  return {workspace,task_id,input:{schema_version:1 as const,pipeline_id:"series-production",pipeline_version:"1.0.0",input}};
}
const snap=(id:string)=>"provider_snapshot_"+createHash("sha256").update(id).digest("hex");
async function fixture(onTest:(ctx:ReturnType<typeof setup>)=>Promise<void>){
  const dir=await realpath(await mkdtemp(join(tmpdir(),"onepix-episodes-")));
  try { await onTest(setup(dir)); } finally { await rm(dir,{recursive:true,force:true}); }
}
function setup(dir:string){
  const submitted:string[]=[];
  const admitted=new Map<string,PipelineRequestV1>();
  const unfinished=new Set<string>();
  const context={snapshot:snap("1"),locked:true,badInput:false,active:0,peak:0};
  const store = new FsAgentBatchAdmissionStore(dir);
  const ports:DirectEpisodePorts={
    store,
    snapshotId:()=>context.snapshot,
    assertWorkspace:async target=>target===project_id,
    verifyLocked:async ref=>context.locked&&ref.digest===locked.digest,
    check:async ()=>context.badInput?[{code:"MODEL_UNAVAILABLE",path:["selection"]}]:[],
    existing:async child=>{
      const prior=admitted.get(child.task_id);
      if(!prior)return false;
      return JSON.stringify(prior)===JSON.stringify(child.input)?"same":"conflict";
    },
    observe:async task_id=>!admitted.has(task_id)?undefined:unfinished.has(task_id)?{status:"unknown",next_action:"reconcile"}:{status:"completed",next_action:"export"},
    dispatch:async (child, snapshot)=>{
      expect(snapshot).toBe(context.snapshot);
      expect(child.input.pipeline_id).toBe("image-to-video");
      submitted.push(child.task_id);
      context.peak=Math.max(context.peak,++context.active);
      expect(await ports.store.getEpisodes("task_season")).toBeDefined();
      await new Promise(resolve=>setTimeout(resolve,2));
      admitted.set(child.task_id,child.input);
      context.active--;
    },
  };
  return {dir,submitted,admitted,unfinished,context,store,ports,api:createDirectEpisodes(ports)};
}
const signal=new AbortController().signal;
it("continues the original approved manifest after a live parent finishes, even after restart",()=>fixture(async ({api,submitted,ports,unfinished})=>{
  const input={...manifest,follow_dependencies_ms:10};
  const plan=await api.preflight(request(input),signal);
  expect(plan.value.ready).toBe(true);
  const parent=plan.value.shots[1]!.task_id;
  const child=plan.value.shots[2]!.task_id;
  const signed={...input,preflight_digest:plan.value.preflight_digest};
  unfinished.add(parent);
  await api.start(request(signed),signal);
  expect(submitted).not.toContain(child);
  let checks=0;
  const restarted=createDirectEpisodes({...ports,async observe(id,...args) {
    if (id===parent && ++checks===1) return {status:"pending",execution_owner:"busy",next_action:"wait"};
    unfinished.delete(parent);
    return ports.observe(id,...args);
  }});
  const replay={...signed,replay_batch_id:"task_season"};
  expect((await restarted.start(request(replay),signal)).status).toBe("completed");
  expect(submitted).toEqual([parent,plan.value.shots[3]!.task_id,child]);
  expect(checks).toBeGreaterThan(1);
  await expect(restarted.start(request({...replay,follow_dependencies_ms:200}),signal)).rejects.toMatchObject({code:"IDENTITY_CONFLICT"});
  await expect(restarted.start(request({...replay,preflight_digest:"f".repeat(64)}),signal)).rejects.toMatchObject({code:"REVISION_CONFLICT"});
}));
it("does not turn a missing or mismatched replay into a fresh batch or poll an uncertain parent",()=>fixture(async ({api,submitted,ports})=>{
  const input={...manifest,follow_dependencies_ms:10};
  const plan=await api.preflight(request(input),signal);
  expect(plan.value.ready).toBe(true);
  const signed={...input,preflight_digest:plan.value.preflight_digest};
  for(const replay_batch_id of ["task_season","task_other"]) {
    await expect(api.start(request({...signed,replay_batch_id}),signal)).rejects.toMatchObject({code:"IDENTITY_CONFLICT"});
  }
  expect(submitted).toEqual([]);
  const parent=plan.value.shots[1]!.task_id;
  let checks=0;
  const restarted=createDirectEpisodes({...ports,async observe(id,...args){
    if (id===parent && submitted.includes(parent)) {
      checks++;
      return {status:"pending",execution_owner:"unknown",next_action:"wait"};
    }
    return ports.observe(id,...args);
  }});
  expect((await restarted.start(request(signed),signal)).status).toBe("unknown");
  expect(checks).toBe(2);
  expect(submitted).toEqual([parent,plan.value.shots[3]!.task_id]);
}));
it("stops scheduling on CLI disconnect without cancelling an already accepted shot",()=>fixture(async ({api,ports,submitted})=>{
  const input={...manifest,concurrency:1,follow_dependencies_ms:3000};
  const plan=await api.preflight(request(input),signal);
  const signed=request({...input,preflight_digest:plan.value.preflight_digest});
  const observer=new AbortController();
  const pending=createDirectEpisodes({...ports,async dispatch(child,snapshot,owned){
    observer.abort(Error("disconnect"));
    owned.throwIfAborted();
    return ports.dispatch(child,snapshot,owned);
  }});
  await expect(pending.start(signed,signal,observer.signal)).rejects.toThrow("disconnect");
  expect(submitted).toEqual([plan.value.shots[1]!.task_id]);
  await api.start(signed,signal);
  expect(submitted).toHaveLength(3);
  expect(new Set(submitted).size).toBe(3);
}));
it("refuses an invalidated locked prerequisite and a competing claim before a queued dispatch",()=>fixture(async ({api,ports,submitted,context})=>{
  const input={...manifest,concurrency:1,episodes:[{
    episode_id:"E01", shots:[manifest.episodes[0]!.shots[0],shot("S14"),
      {...shot("S15"),depends_on:[{episode_id:"E01",shot_id:"intro"}]}],
  },manifest.episodes[1]]};
  const plan=await api.preflight(request(input),signal);
  const taken=plan.value.shots[3]!.task_id;
  const raced=createDirectEpisodes({...ports,async dispatch(...args) {
    await ports.dispatch(...args);
    context.locked=false;
  },existing:async child=>submitted.length>0&&child.task_id===taken?"conflict":ports.existing(child)});
  const result=await raced.start(request({...input,preflight_digest:plan.value.preflight_digest}),signal);
  expect(submitted).toEqual([plan.value.shots[1]!.task_id]);
  expect(result.value.shots[3]).toMatchObject({status:"unknown",next_action:"reconcile"});
}));
it("keeps a finite monitoring allowance, stops if the owner is still running and rechecks the snapshot on wake",()=>fixture(async ({ports,submitted,context})=>{
  const input={...manifest,follow_dependencies_ms:5};
  const api=createDirectEpisodes({...ports,async observe(id,...args) {
    if (id===submitted[0]) return {status:"pending",execution_owner:"busy",next_action:"wait"};
    return ports.observe(id,...args);
  }});
  const plan=await api.preflight(request(input),signal);
  expect(plan.value.ready).toBe(true);
  const signed=request({...input,preflight_digest:plan.value.preflight_digest});
  const state=await api.start(signed,signal);
  expect(state.status).toBe("pending");
  let observations=0;
  const restarted=createDirectEpisodes({...ports,async observe(id,...args){
    if(id===submitted[0]) {
      if(++observations===1) return {status:"pending",execution_owner:"busy",next_action:"wait"};
      context.snapshot=snap("3");
    }
    return ports.observe(id,...args);
  }});
  await expect(restarted.start(signed,signal)).rejects.toMatchObject({code:"REVISION_CONFLICT"});
  expect(submitted).toHaveLength(2);
}));
it("recovers only the original local publication and releases its dependent without reissuing a generation",()=>fixture(async ({api,ports,submitted,unfinished})=>{
  const input={...manifest,recover_publications:true};
  const plan=await api.preflight(request(input),signal);
  expect(plan.value.ready).toBe(true);
  const parent=plan.value.shots[1]!.task_id;
  const signed=request({...input,preflight_digest:plan.value.preflight_digest});
  unfinished.add(parent);
  await api.start(signed,signal);
  const recovered:string[]=[];
  const restarted=createDirectEpisodes({...ports,async observe(id,...args){
    if (unfinished.has(id)) return {status:"failed",execution_owner:"free",next_action:"resume",
      recovery_scope:"publication_only",task_session_id:"session_original"};
    return ports.observe(id,...args);
  },async recoverPublication(task,session,scope){
    expect(session).toBe("session_original");
    expect(scope.project_id).toBe(project_id);
    expect(scope.snapshot_id).toBe(snap("1"));
    recovered.push(task);
    unfinished.delete(task);
  }});
  await restarted.status("task_season",signal);
  expect(recovered).toEqual([]);
  expect((await restarted.start(signed,signal)).status).toBe("completed");
  expect(recovered).toEqual([parent]);
  expect(submitted).toEqual([parent,plan.value.shots[3]!.task_id,plan.value.shots[2]!.task_id]);
  unfinished.add(parent);
  const other=request({...input,requested_episode_ids:["E01"]},"task_other");
  const reuse=await restarted.preflight(other,signal);
  await restarted.start(request({...other.input.input,preflight_digest:reuse.value.preflight_digest},"task_other"),signal);
  expect(recovered).toEqual([parent]);
}));
it("checks direct task ownership again under the task lease before admitting any episode work",()=>fixture(async ({dir,store,context})=>{
  const taskId="task_season";
  let acquired=false, dispatches=0;
  type Args=Parameters<typeof createEpisodeHost>;
  const host=createEpisodeHost({
    creationEntry:{originalAdmission:async()=>undefined, dependencies:{ownership:{
      async withTask(id:string,active:AbortSignal,work:(signal:AbortSignal)=>Promise<void>){
        expect(id).toBe(taskId);
        // A direct task finished preparing in the preflight-to-lease window.
        acquired=true;
        return work(active);
      },
    }},start:async()=>{dispatches++;}},
    providerHost:{retainCurrent:()=>({snapshot_id:context.snapshot,release(){}})},
    projectRepository:{get:async()=>({project_id})},
    taskWorkspaceStore:{load:async()=>acquired ? workspace : undefined},
  } as unknown as Args[0],dir,{} as Args[2],()=>({
    preflight:async()=>({value:{issues:[]}}),
  }) as unknown as ReturnType<Args[3]>,async()=>{throw Error("unexpected lookup");});
  const draft={...manifest,requested_episode_ids:["E02"]};
  const plan=await host.preflight(request(draft),signal);
  expect(plan.status).toBe("ready");
  await expect(host.start(request({...draft,preflight_digest:plan.value.preflight_digest}),signal))
    .rejects.toMatchObject({code:"IDENTITY_CONFLICT"});
  expect(acquired).toBe(true);
  expect(dispatches).toBe(0);
  expect(await store.getEpisodes(taskId)).toBeUndefined();
}));
it("passes a publication-only lease and original admission through the desktop and CLI host",()=>fixture(async ({api,dir,context,admitted,submitted})=>{
  const input={...manifest,requested_episode_ids:["E02"],recover_publications:true};
  const plan=await api.preflight(request(input),signal);
  const signed=request({...input,preflight_digest:plan.value.preflight_digest});
  await api.start(signed,signal);
  const id=submitted[0]!;
  const session="session_shot";
  const digest="b".repeat(64);
  const original={scope:"project",project_id,source:{kind:"direct"},task_session_id:session,
    identity_digest:digest,provider_snapshot:{id:context.snapshot},request:admitted.get(id)!};
  const calls:unknown[][]=[];
  type Args=Parameters<typeof createEpisodeHost>;
  const host=createEpisodeHost({
    creationEntry:{originalAdmission:async(task:string)=>task===id?original:undefined,
      async resume(...args:unknown[]){calls.push(args);}},
    providerHost:{retainCurrent:()=>({snapshot_id:context.snapshot,release(){}})},
    projectRepository:{get:async()=>({project_id})},
    taskWorkspaceStore:{load:async()=>undefined},
  } as unknown as Args[0],dir,{} as Args[2],()=>{throw Error("unexpected generation");},async()=>(
    calls.length ? {status:"completed",value:{next_action:"export"}} :
    {status:"failed",value:{next_action:"resume",execution_owner:"free",recovery_scope:"publication_only",retry_generation:false}}
  ));
  original.provider_snapshot.id=snap("2");
  await host.start(signed,signal);
  expect(calls).toEqual([]);
  original.provider_snapshot.id=context.snapshot;
  expect((await host.start(signed,signal)).status).toBe("completed");
  expect(calls).toEqual([[id,session,{publicationOnly:digest,signal}]]);
}));
it("blocks generation when a deterministic child id already names another batch",()=>fixture(async ({api,dir,context})=>{
  const draft={...manifest,requested_episode_ids:["E02"]};
  const child=(await api.preflight(request(draft),signal)).value.shots[0]!.task_id;
  const other={...manifest,requested_episode_ids:["E01"],episodes:[{
    episode_id:"E01",shots:[{shot_id:"intro",take_id:"A",source:{kind:"locked",resource:locked}}],
  }]};
  const prior=await api.preflight(request(other,child),signal);
  await api.start(request({...other,preflight_digest:prior.value.preflight_digest},child),signal);
  type Args=Parameters<typeof createEpisodeHost>;
  const host=createEpisodeHost({
    creationEntry:{originalAdmission:async()=>undefined},
    providerHost:{retainCurrent:()=>({snapshot_id:context.snapshot,release(){}})},
    projectRepository:{get:async()=>({project_id})},
    taskWorkspaceStore:{load:async()=>undefined},
  } as unknown as Args[0],dir,{} as Args[2],()=>({
    preflight:async()=>({value:{issues:[]}}),
  }) as unknown as ReturnType<Args[3]>,async()=>{throw Error("unexpected lookup");});
  expect(await host.preflight(request(draft),signal)).toMatchObject({
    status:"failed",value:{issues:[{code:"IDENTITY_CONFLICT",episode_id:"E02",shot_id:"S01"}]},
  });
}));
it("hands off unsent shots by original batch identity after restart without starting a child or repeating paid work",()=>fixture(async ({api,submitted,unfinished,ports})=>{
  const plan=await api.preflight(request(),signal);
  const parent=plan.value.shots[1]!.task_id;
  const child=plan.value.shots[2]!.task_id;
  const signed=request({...manifest,preflight_digest:plan.value.preflight_digest});
  unfinished.add(parent);
  await api.start(signed,signal);
  const restarted=createDirectEpisodes(ports);
  const query={schema_version:1 as const,project_id,series_id:"M",episode_id:"E01"};
  const before=await restarted.lookup(query,signal);
  expect(before.value).toMatchObject({automatic_retry:false,shots:[
    {status:"completed"},
    {status:"unknown",next_action:"reconcile",lookup:{schema_version:1,task_id:parent}},
    {status:"ready",dispatch_state:"not_dispatched",next_action:"status",reason:"dependency_incomplete",
      lookup:{schema_version:1,task_id:parent},preflight_digest:plan.value.preflight_digest},
  ]});
  unfinished.clear();
  const next=await restarted.lookup({...query,shot_id:"S15"},signal);
  const replay={next_action:"replay_batch",lookup:{schema_version:1,task_id:"task_season"}};
  expect(next.value).toMatchObject({...replay,automatic_retry:false,shots:[{
    ...replay,dispatch_state:"not_dispatched",reason:"original_request_required",status:"ready",task_id:child,
    preflight_digest:plan.value.preflight_digest,
  }]});
  expect(await restarted.status("task_season",signal)).toMatchObject({status:"ready",value:{...replay,automatic_retry:false}});
  expect(submitted).toHaveLength(2);
  await restarted.start(signed,signal);
  await restarted.start(signed,signal);
  expect(submitted).toEqual([parent,plan.value.shots[3]!.task_id,child]);
}));
it("distinguishes a stopped owner from an active one on the original admitted child",()=>fixture(async ({api,ports,submitted})=>{
  const input={...manifest,requested_episode_ids:["E02"]};
  const plan=await api.preflight(request(input),signal);
  await api.start(request({...input,preflight_digest:plan.value.preflight_digest}),signal);
  const task_id=submitted[0]!;
  for (const [next_action,owner,status,expected] of [
    ["resume","free","ready","resume"],["reconcile","free","unknown","reconcile"],
    ["wait","unknown","unknown","reconcile"],["wait","busy","pending","wait"],
  ] as const) {
    const restarted=createDirectEpisodes({...ports,observe:async ()=>({status:"pending",next_action,execution_owner:owner})});
    const state=await restarted.lookup({schema_version:1,project_id,series_id:"M",episode_id:"E02"},signal);
    expect(state.value.shots).toMatchObject([{
      task_id,dispatch_state:"accepted",next_action:expected,status,lookup:{schema_version:1,task_id},
    }]);
  }
  expect(submitted).toEqual([task_id]);
}));
it("does not reveal a foreign project session or claim a different request occupying an admitted shot ID",()=>fixture(async ({api,dir,submitted,admitted})=>{
  const input={...manifest,requested_episode_ids:["E02"]};
  const plan=await api.preflight(request(input),signal);
  await api.start(request({...input,preflight_digest:plan.value.preflight_digest}),signal);
  const task_id=submitted[0]!;
  const original=admitted.get(task_id)!;
  const owner={scope:"project",project_id,source:{kind:"direct"},request:original,task_session_id:"session_hidden"};
  let reads=0;
  type Args=Parameters<typeof createEpisodeHost>;
  const restarted=createEpisodeHost({
    creationEntry:{originalAdmission:async ()=>owner},
  } as unknown as Args[0],dir,{} as Args[2],()=>{throw Error("Status cannot preflight")},async ()=>{
    reads++;
    return {status:"completed",value:{next_action:"export"}};
  });
  const query={schema_version:1 as const,project_id,series_id:"M",episode_id:"E02",shot_id:"S01"};
  for (const mismatch of [
    {project_id:"project_"+"b".repeat(26),request:original},
    {project_id,request:{...original,input:{...original.input,prompt:"different"}}},
  ]) {
    Object.assign(owner,mismatch);
    const status=await restarted.status("task_season",signal);
    const lookup=await restarted.lookup(query,signal);
    expect(status).toMatchObject({status:"failed",value:{shots:[{status:"failed",next_action:"inspect_identity"}]}});
    expect(lookup.value.shots).toMatchObject([{status:"failed",next_action:"inspect_identity"}]);
    expect(JSON.stringify([status,lookup])).not.toContain("session_hidden");
  }
  expect(reads).toBe(0);
  Object.assign(owner,{project_id,request:original});
  expect((await restarted.status("task_season",signal))?.status).toBe("completed");
  expect(reads).toBe(1);
}));
it("keeps unverified locked references out of the durable batch index and status output",()=>fixture(async ({api,store,context})=>{
  context.locked=false;
  const input={...manifest,allow_partial:true};
  const plan=await api.preflight(request(input),signal);
  await api.start(request({...input,preflight_digest:plan.value.preflight_digest}),signal);
  expect((await store.getEpisodes("task_season"))!.shots[0]).not.toHaveProperty("resource");
  expect((await api.status("task_season",signal))!.value.shots[0]).not.toHaveProperty("resource");
}));
it("admits the scoped takes before dispatch, gates dependencies, and recovers using only batch or project shot identity",()=>fixture(async ({api,ports,store,submitted,context})=>{
  const plan=await api.preflight(request(),signal);
  expect(plan.value).toMatchObject({ready:true,estimated_new_video_calls:3,estimated_cost:{kind:"unknown"},shots:[
    {shot_id:"intro",state:"locked"},{shot_id:"S14",resolution:"480P"},{shot_id:"S15"},{shot_id:"S01"},
  ]});
  expect(submitted).toEqual([]);
  expect(plan.value).toMatchObject({
    estimated_planning_calls:0,requires_composition:true,
    review_seams:[{episode_id:"E01",left:"intro",right:"S14"},{episode_id:"E01",left:"S14",right:"S15"}],
  });
  const signed=request({...manifest,preflight_digest:plan.value.preflight_digest});
  const started=await api.start(signed,signal);
  expect(started.status).toBe("completed");
  expect(context.peak).toBe(2);
  expect(submitted).toEqual([plan.value.shots[1]!.task_id,plan.value.shots[3]!.task_id,plan.value.shots[2]!.task_id]);
  const next=createDirectEpisodes(ports);
  expect((await next.status("task_season",signal))?.status).toBe("completed");
  expect((await next.lookup({schema_version:1,series_id:"M",project_id,episode_id:"E01",shot_id:"S14"},signal)).value.shots)
    .toMatchObject([{batch_id:"task_season",task_id:submitted[0],take_id:"A",next_action:"export"}]);
  expect(await store.list()).toEqual([]);
  expect((await next.start(signed,signal)).status).toBe("completed");
  expect(submitted).toHaveLength(3);
  await expect(next.start(request({...signed.input.input,concurrency:1}),signal)).rejects.toMatchObject({code:"IDENTITY_CONFLICT"});
}));
it("prevents model drift, alias collisions, reusing an approved call budget and an invalid dependency",()=>fixture(async ({api,context,submitted})=>{
  const plan=await api.preflight(request(),signal);
  context.snapshot=snap("2");
  await expect(api.start(request({...manifest,preflight_digest:plan.value.preflight_digest}),signal)).rejects.toMatchObject({code:"REVISION_CONFLICT"});
  expect((await api.preflight(request({...manifest,max_new_video_calls:2}),signal)).value.issues).toContainEqual(expect.objectContaining({code:"VIDEO_BUDGET_EXCEEDED"}));
  expect((await api.preflight(request({...manifest,requested_episode_ids:["E01","E01"]}),signal)).value.ready).toBe(false);
  expect((await api.preflight(request({...manifest,episodes:[{episode_id:"E01",shots:[{...shot("S14"),depends_on:[{episode_id:"E01",shot_id:"S14"}]}]}],requested_episode_ids:["E01"]}),signal)).value.ready).toBe(false);
  expect(submitted).toEqual([]);
}));
it("does not reissue unknown submissions and blocks only dependent takes when partial dispatch is authorized",()=>fixture(async ({api,submitted,unfinished,context})=>{
  context.locked=false;
  expect((await api.preflight(request(),signal)).value.ready).toBe(false);
  const input={...manifest,allow_partial:true};
  const plan=await api.preflight(request(input),signal);
  expect(plan.value.ready).toBe(true);
  expect(plan.value.issues).toContainEqual(expect.objectContaining({code:"LOCKED_SOURCE_UNAVAILABLE",shot_id:"intro"}));
  unfinished.add(plan.value.shots[1]!.task_id);
  const signed=request({...input,preflight_digest:plan.value.preflight_digest});
  expect((await api.start(signed,signal)).status).toBe("unknown");
  expect((await api.start(signed,signal)).status).toBe("unknown");
  expect(submitted).toEqual([plan.value.shots[1]!.task_id,plan.value.shots[3]!.task_id]);
  unfinished.clear();
  await api.start(signed,signal);
  expect(submitted.at(-1)).toBe(plan.value.shots[2]!.task_id);
  expect(submitted).toHaveLength(3);
}));
it("creates only the explicitly requested alternate take and keeps the original addressable",()=>fixture(async ({api,submitted})=>{
  const original=await api.preflight(request(),signal);
  await api.start(request({...manifest,preflight_digest:original.value.preflight_digest}),signal);
  const edit={...manifest,max_new_video_calls:1,requested_episode_ids:["E01"],
    episodes:[{episode_id:"E01",shots:[shot("S14","B"),shot("S15")]}]};
  const plan=await api.preflight(request(edit,"task_alternate"),signal);
  expect(plan.value).toMatchObject({ready:true,estimated_new_video_calls:1,shots:[{state:"generate"},{state:"reuse"}]});
  await api.start(request({...edit,preflight_digest:plan.value.preflight_digest},"task_alternate"),signal);
  expect(submitted).toHaveLength(4);
  const query = {schema_version:1 as const,project_id,series_id:"M",episode_id:"E01",shot_id:"S14"};
  const {value} = await api.lookup(query,signal);
  expect(value.shots.map(row=>row.take_id).sort()).toEqual(["A","B"]);
  expect(new Set(value.shots.map(row=>row.task_id)).size).toBe(2);
  expect((await api.lookup({...query,take_id:"A"},signal)).value.shots).toMatchObject([{batch_id:"task_season"}]);
}));
it("does not promote omitted or previously blocked work into a paid retry",()=>fixture(async ({api,submitted,context})=>{
  const first={...manifest,allow_partial:true};
  context.badInput=true;
  const plan=await api.preflight(request(first),signal);
  expect(plan.value.ready).toBe(true);
  expect(plan.value.estimated_new_video_calls).toBe(0);
  const req=request({...first,preflight_digest:plan.value.preflight_digest});
  expect((await api.start(req,signal)).status).toBe("failed");
  context.badInput=false;
  expect((await api.start(req,signal)).status).toBe("failed");
  expect(submitted).toEqual([]);
}));
it("revalidates unsent takes on a partial replay even if the first admission was valid", () => fixture(async ({api,ports,context,submitted}) => {
  const input = {...manifest,allow_partial:true};
  const plan = await api.preflight(request(input),signal);
  const signed = request({...input,preflight_digest:plan.value.preflight_digest});
  const dispatch = ports.dispatch;
  await createDirectEpisodes({...ports, dispatch: async () => { throw Error("shutdown before submission"); }}).start(signed,signal);
  expect(submitted).toEqual([]);
  context.badInput = true;
  const replay = await createDirectEpisodes({...ports,dispatch}).start(signed,signal);
  expect(submitted).toEqual([]);
  expect(replay.status).toBe("failed");
}));
it("surfaces invalid video settings only on their own take and blocks its consumers",()=>fixture(async ({api})=>{
  const invalid={...shot("S14"),source:{kind:"generate",video:{...video,parameters:{duration:1200}}}};
  const input = {...manifest,allow_partial:true,episodes:[
    {episode_id:"E01",shots:[invalid,{...shot("S15"),depends_on:[{episode_id:"E01",shot_id:"S14"}]}]},
    {episode_id:"E02",shots:[shot("S01")]},
  ]};
  expect((await api.preflight(request(input),signal)).value).toMatchObject({ready:true,
    estimated_new_video_calls:1,issues:[{shot_id:"S14",code:"INVALID_PIPELINE_INPUT"},{shot_id:"S15",code:"DEPENDENCY_UNAVAILABLE"}],
    shots:[{state:"blocked"},{state:"blocked"},{state:"generate"}],
  });
}));
it("can lock an adopted video artifact and rejects image or audio claims",()=>fixture(async ({api})=>{
  const clip=(kind:string)=>({...manifest,requested_episode_ids:["E01"],max_new_video_calls:0,episodes:[
    {episode_id:"E01",shots:[{shot_id:"S1",take_id:"A",source:{kind:"locked",resource:{...locked,kind,id:"art_"+"c".repeat(26)}}}]},
  ]});
  expect((await api.preflight(request(clip("video")),signal)).value).toMatchObject({
    ready:true,estimated_cost:{kind:"known",microunits:0},shots:[{state:"locked",resource:{kind:"video"}}],
  });
  expect((await api.preflight(request(clip("audio")),signal)).value.ready).toBe(false);
}));
