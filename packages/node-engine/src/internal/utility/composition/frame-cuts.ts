import { createHash } from "node:crypto";
import { canonicalCreationValue, frameCutInputSchema, frameCutPlan, type FrameCutInput } from "@onepix/application";
import type { TaskWorkspaceSelectionV1 } from "@onepix/contracts";
import { resourceRefSchema, taskIdSchema, type ArtifactRef, type ResourceRef } from "@onepix/domain";
import { compositionLimits, frameCutJobSchema } from "@onepix/media";
import { composeFrameCuts, preflightFrameCuts, type VerifiedFfmpegRuntime } from "@onepix/media/node";
import type { FsArtifactStore, FsTaskStore, FsTaskWorkspaceStore, TaskResourceStore } from "@onepix/persistence";
import { createFrameCutDefinition, frameCutOutputSchema, type FrameCutOutput } from "@onepix/pipelines/creation-composition";
import type { UtilityLocalPipelineTask } from "../runtime.js";
import type { DesktopCreationEntry } from "../task-session/creation-entry.js";
import type { DesktopCreationTaskInitializer } from "../task-session/creation-task-initializer.js";

type CutRequest = { task_id:string; workspace:Pick<TaskWorkspaceSelectionV1,"output_policy"|"project_id">; input:unknown };
type Source = ArtifactRef | ResourceRef;
type Ports = {
  tasks:FsTaskStore;
  workspaces:FsTaskWorkspaceStore;
  resources:TaskResourceStore;
  artifacts:FsArtifactStore;
  entry:()=>DesktopCreationEntry;
  initializer:DesktopCreationTaskInitializer;
  runtime:()=>Promise<VerifiedFfmpegRuntime>;
  utilityRoot:string;
};
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const id=(task:string,input:FrameCutInput)=>"art_"+hash({task,input}).slice(0,26);
function sameScope(a:CutRequest["workspace"],b:CutRequest["workspace"]){
  return a.output_policy===b.output_policy && a.project_id===b.project_id;
}

export function createLocalFrameCuts(ports:Ports) {
  async function readSource(ref:Source, scope:CutRequest["workspace"], signal:AbortSignal) {
    signal.throwIfAborted();
    const workspace=await ports.workspaces.load(ref.task_id);
    if(!workspace||!sameScope(workspace,scope))return;
    if(!("kind" in ref))return ports.resources.withStream(ref, async stream=>{
      if(stream.size>compositionLimits.maxSourceBytes || !/^(video|audio)\//u.test(stream.mediaType))return;
      const chunks:Uint8Array[]=[];
      for await(const chunk of stream.chunks)chunks.push(chunk);
      return Buffer.concat(chunks);
    },signal);

    // A manifest entry alone is insufficient. The original task must have
    // adopted this exact artifact into its authorized work.
    const entry=ports.entry();
    const admission=await entry.originalAdmission(ref.task_id);
    if(!admission||admission.scope!==scope.output_policy||admission.project_id!==scope.project_id)return;
    const state=await entry.sessions.get(admission.task_session_id);
    if(!state||state.session.scope!==admission.scope||state.session.project_id!==admission.project_id||
      !state.document.artifacts.some(a=>a.digest===ref.digest&&a.kind===ref.kind&&hash(a.content)===hash(ref)))return;
    const record=(await ports.artifacts.list(ref.task_id)).find(r=>
      r.kind===ref.kind&&r.sha256===ref.digest&&r.size<=compositionLimits.maxSourceBytes);
    return record&&ports.artifacts.getVerified(record);
  }
  async function source(ref:Source,scope:CutRequest["workspace"],signal:AbortSignal) {
    try { return await readSource(ref,scope,signal); }
    catch { signal.throwIfAborted(); return undefined; }
  }
  async function verifySource(ref:Source,scope:CutRequest["workspace"],signal:AbortSignal) {
    return !!(await source(ref,scope,signal));
  }

  async function prepare({task_id,workspace,input:raw}:CutRequest,signal:AbortSignal,admit?:()=>Promise<void>){
    const input=frameCutInputSchema.parse(raw);
    const scope=new Map<string,Source>();
    const alias=(ref:Source)=>{
      const bound=resourceRefSchema.parse({schema_version:1,id:"res_"+hash(ref).slice(0,26),task_id,digest:ref.digest});
      scope.set(bound.id,ref);
      return bound;
    };
    const job=frameCutJobSchema.parse({
      width:input.width,height:input.height,fps:input.fps,...(input.range&&{range:input.range}),
      clips:input.clips.map(({take_id:_,video,audio,...clip})=>({...clip,video:alias(video),
        ...(audio&&{audio:typeof audio==="object"?{...audio,source:alias(audio.source)}:audio})})),
      output:{schema_version:1,id:id(task_id,input),task_id,kind:"video"},
    });
    const context={taskId:taskIdSchema.parse(task_id),correlationId:"correlation_"+hash(task_id).slice(0,26),signal,admit};
    const options={
      artifactStore:ports.artifacts, utilityRoot:ports.utilityRoot, runtime:await ports.runtime(),
      inputBytes:{async resolve(ref:Source,active:AbortSignal){
        const origin=scope.get(ref.id);
        if(!origin||ref.task_id!==task_id||origin.digest!==ref.digest)return;
        return source(origin,workspace,active);
      }},
    };
    return {options,context,job,input};
  }

  async function preflight(request:CutRequest,signal:AbortSignal){
    const {options,context,job,input}=await prepare(request,signal);
    const existing=await ports.workspaces.load(request.task_id);
    const prior=await ports.entry().originalAdmission(request.task_id);
    const conflict=(existing&&!sameScope(existing,request.workspace)) ||
      (prior&&(prior.source.kind!=="direct"||"kind" in prior.request||prior.request.pipeline_id!=="creation.compose"||
        hash(prior.request.input)!==hash(input)));
    const report=conflict?{ok:false,issues:[{code:"IDENTITY_CONFLICT"}]}:await preflightFrameCuts(options,context,job);
    return {...frameCutPlan(input),ready:report.ok,issues:report.issues,
      width:input.width,height:input.height,fps:input.fps,
      estimated_new_video_calls:0,estimated_cost:{kind:"known",microunits:0},
      clips:input.clips.map(c=>({shot_id:c.shot_id,...(c.take_id&&{take_id:c.take_id}),video:c.video,audio:c.audio??"original"})),
    };
  }

  async function original(task:string,input:FrameCutInput,signal:AbortSignal) {
    signal.throwIfAborted();
    const run=await ports.tasks.loadRun(taskIdSchema.parse(task));
    if(!run)throw Error("frame_cut_run_missing");
    const value=await ports.initializer.original(run);
    if(value.admission.source.kind!=="direct"||hash(value.request.input)!==hash(input))throw Error("frame_cut_input_changed");
    return value;
  }
  async function admit(task:string,input:FrameCutInput,signal:AbortSignal){await original(task,input,signal);}

  async function compose(task_id:string,input:FrameCutInput,signal:AbortSignal){
    const {admission}=await original(task_id,input,signal);
    const workspace={output_policy:admission.scope,...(admission.project_id&&{project_id:admission.project_id})};
    const {options,context,job}=await prepare({task_id,workspace,input},signal,()=>admit(task_id,input,signal));
    const {artifact,probe,evidence}=await composeFrameCuts(options,context,job);
    const record=(await ports.artifacts.list(artifact.task_id)).find(r=>r.path==="media/"+artifact.id+".mp4"&&r.sha256===artifact.digest);
    if(!record||evidence.video.frames!==frameCutPlan(input).render_frames)throw Error("frame_cut_receipt_invalid");
    return frameCutOutputSchema.parse({
      schema_version:1,kind:"frame_cuts",task_id,pipeline:{id:"creation.compose",version:"1.0.0"},
      final_video:artifact,probe,duration_frames:evidence.video.frames,byte_count:record.size,
      evidence_digest:hash(evidence),input_digest:admission.input_digest,
    });
  }

  async function finalize(task:string,input:FrameCutInput,result:FrameCutOutput,signal:AbortSignal) {
    const owner=await original(task,input,signal);
    const {final_video:ref}=result;
    if(result.task_id!==task||ref.id!==id(task,input)||result.input_digest!==owner.admission.input_digest||
      result.duration_frames!==frameCutPlan(input).render_frames)throw Error("frame_cut_output_changed");
    const record=(await ports.artifacts.list(ref.task_id)).find(r=>r.path==="media/"+ref.id+".mp4"&&
      r.kind==="video"&&r.sha256===ref.digest&&r.size===result.byte_count);
    if(!record||!(await ports.artifacts.getVerified(record)))throw Error("frame_cut_publication_missing");
    signal.throwIfAborted();
    await ports.initializer.metadata.finalize({...owner,result,completed_at:new Date().toISOString()});
  }

  const task:UtilityLocalPipelineTask={
    definition:createFrameCutDefinition(), services:{admit,compose,finalize},
    recover:(run,request,signal)=>ports.initializer.recover(run,request,signal,undefined,undefined,finalize),
  };
  return {task,preflight,verifySource};
}
