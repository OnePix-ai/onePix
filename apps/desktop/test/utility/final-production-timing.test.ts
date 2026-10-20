import { requireVideoCreationDocument } from "@onepix/domain";
import {z} from "zod";
import {standardContextSchema} from "@onepix/pipelines";
import {verifyFinalProductionTiming} from "../../../../packages/node-engine/src/internal/utility/composition/final-production-timing.js";
import {expect,it} from "vitest";
import {DesktopPipelineRunCompositionPort} from "../../../../packages/node-engine/src/internal/utility/composition/full-pipeline-port.js";
import {finalTimingFixture,digest} from "./final-production-timing-fixture.js";

it("issues measured final timing only from original result proofs and verified native sources",async()=>{
 const f=await finalTimingFixture();try{
  const before=structuredClone(f.state),port=new DesktopPipelineRunCompositionPort(f.options),timing=await port.resolveFinalTiming({task_id:f.taskId,pipeline_id:"standard",context:f.checkpoint.context},new AbortController().signal);
  expect(timing).toMatchObject({task_id:f.taskId,from_plan_digest:digest(f.state.production_phase!.production),produced_checkpoint_digest:digest(f.checkpoint),from_work:f.state.production_phase!.production!.work,sources:[{speech:{samples:410112,sample_rate:48000},visual:{timing:{duration_ticks:"150",time_base:{numerator:1,denominator:30}}}}]});
  expect(timing!.document_digest).toMatch(/^[a-f0-9]{64}$/);expect(f.puts).toHaveBeenCalledTimes(1);expect(f.probe).toHaveBeenCalledTimes(2);expect(f.native).toHaveBeenCalled();expect(f.state).toEqual(before);
 }finally{await f.close();}
});

it.each(["checkpoint","work","bytes","incomplete-call","intent","closed","existing-work"] as const)("refuses %s before measuring or issuing final timing",async defect=>{
 const f=await finalTimingFixture();try{
  if(defect==="checkpoint")(f.checkpoint.context.inventory as {size_bytes:number}[])[0]!.size_bytes++;
  if(defect==="work")f.state.document.revision++;
  if(defect==="bytes")f.bytesById.set(`art_${"s".repeat(26)}`,new Uint8Array([9,9,9,9]));
  if(defect==="incomplete-call")f.state.operations[0]!.provider_calls![0]!.status="unknown";
  if(defect==="intent")f.intent.mockRejectedValue(Error("production_phase_unconsumed_intent"));
  if(defect==="closed")f.state.session.phase="completed";
  if(defect==="existing-work")requireVideoCreationDocument(f.admission.document).shots.push(structuredClone(requireVideoCreationDocument(f.state.document).shots[0]!));
  const port=new DesktopPipelineRunCompositionPort(f.options);
  await expect(async()=>port.resolveFinalTiming({task_id:f.taskId,pipeline_id:"standard",context:f.checkpoint.context},new AbortController().signal)).rejects.toBeDefined();
  expect(f.probe).not.toHaveBeenCalled();expect(f.puts).not.toHaveBeenCalled();
 }finally{await f.close();}
});

it("retains the exact owned timing overlay after restart and active checkpoint cleanup",async()=>{
 const f=await finalTimingFixture();try{
  const signal=new AbortController().signal,port=new DesktopPipelineRunCompositionPort(f.options),request={task_id:f.taskId,pipeline_id:"standard" as const,context:f.checkpoint.context},timing=(await port.resolveFinalTiming(request,signal))!;
  const verified=await verifyFinalProductionTiming(f.options,timing,z.record(z.string(),z.json()).parse({...request.context,final_timing:timing}),signal);
  expect(verified.document.brief.output.duration_frames).toBe(257);expect(verified.document.timeline.clips.map(row=>[row.source_in_frame,row.duration_frames])).toEqual([[0,150],[0,107]]);
  const finalOwner={...f.owner,phase:{kind:"final"},checkpoint:verified.checkpoint,checkpoint_digest:digest(verified.checkpoint),document:verified.document,document_digest:digest(verified.document)};f.ownerRead.mockImplementation(async id=>(id.endsWith("_storyboard")?f.owner:finalOwner) as never);
  f.options.checkpoints.load=async()=>undefined;
  const restored=await new DesktopPipelineRunCompositionPort(f.options).resolveFinalTiming(request,signal);expect(restored).toEqual(timing);expect(f.puts).toHaveBeenCalledOnce();
  f.run.status="completed";f.state.operations[0]!.status="succeeded";f.state.document=verified.document;f.state.session.phase="completed";
  await expect(verifyFinalProductionTiming(f.options,timing,verified.checkpoint.context,signal,true)).resolves.toMatchObject({document:verified.document});
 }finally{await f.close();}
});
it.each(["context","document","receipt","bytes"] as const)("rejects changed %s on timing receipt re-entry",async defect=>{
 const f=await finalTimingFixture();try{
  const signal=new AbortController().signal,port=new DesktopPipelineRunCompositionPort(f.options),timing=(await port.resolveFinalTiming({task_id:f.taskId,pipeline_id:"standard",context:f.checkpoint.context},signal))!,context=z.record(z.string(),z.json()).parse({...f.checkpoint.context,final_timing:timing});
  if(defect==="context")context.title="Changed";
  if(defect==="document")timing.document_digest="e".repeat(64);
  if(defect==="receipt")f.resources.delete(timing.receipt_ref.id);
  if(defect==="bytes")f.bytesById.set(`art_${"v".repeat(26)}`,new Uint8Array([8,8,8,8]));
  await expect(verifyFinalProductionTiming(f.options,timing,context,signal)).rejects.toBeDefined();expect(f.puts).toHaveBeenCalledOnce();
 }finally{await f.close();}
});
it("uses only the measured video clock when the source contains unselected audio",async()=>{
 const f=await finalTimingFixture();try{
  const original=f.probe.getMockImplementation()!;f.probe.mockImplementation(async(...args)=>{const result=await original(...args);if(result.kind==="composition-source"&&result.evidence.kind==="video")return {...result,evidence:{...result.evidence,audio:{samples:241824,sample_rate:48000 as const,channels:2 as const}}};return result;});
  const timing=await new DesktopPipelineRunCompositionPort(f.options).resolveFinalTiming({task_id:f.taskId,pipeline_id:"standard",context:f.checkpoint.context},new AbortController().signal);expect(timing!.sources[0]!.visual.timing!.duration_ticks).toBe("150");
 }finally{await f.close();}
});
it.each(["image","workflow-speech","workflow-visual","explicit"] as const)("leaves %s on its existing composition path",async mode=>{
 const f=await finalTimingFixture();try{
  const context=standardContextSchema.parse(f.checkpoint.context);
  if(mode==="image")context.input.authoring!.visual_kind="image";
  if(mode==="workflow-visual"&&!("mode" in context.input.visual))context.input.visual.workflow_id="workflow.original";
  if(mode==="workflow-speech")context.input.speech={mode:"workflow",selection:{profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"original",model_id:"original",workflow_id:"workflow.original"},reference_audio:null,speed:1,voice_id:"original"} as never;
  if(mode==="explicit")context.input.authoring!.output=requireVideoCreationDocument(f.state.document).brief.output;
  const timing=await new DesktopPipelineRunCompositionPort(f.options).resolveFinalTiming({task_id:f.taskId,pipeline_id:"standard",context:JSON.parse(JSON.stringify(context))},new AbortController().signal);
  expect(timing).toBeUndefined();expect(f.native).not.toHaveBeenCalled();expect(f.probe).not.toHaveBeenCalled();expect(f.puts).not.toHaveBeenCalled();
 }finally{await f.close();}
});
it("refuses a native admission callback with no active ownership before measuring",async()=>{const f=await finalTimingFixture();try{Object.assign(f.options,{nativeAdmission:()=>undefined});await expect(new DesktopPipelineRunCompositionPort(f.options).resolveFinalTiming({task_id:f.taskId,pipeline_id:"standard",context:f.checkpoint.context},new AbortController().signal)).rejects.toThrow("final_timing_original_evidence_denied");expect(f.probe).not.toHaveBeenCalled();expect(f.puts).not.toHaveBeenCalled();}finally{await f.close();}});
