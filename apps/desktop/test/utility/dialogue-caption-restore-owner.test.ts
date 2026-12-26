import {expect,it,vi} from "vitest";
import {FileWorkspaceOwnerStore} from "@onepix/persistence";
import {applyCreationEdit,videoCreationDocumentSchema} from "@onepix/domain";
import {buildDramaStoryboardDocument,deriveDialogueClock,shortDramaPipelineInputSchema,type DialogueCaptionRestoreIntent} from "@onepix/application";
import {NativeDialogueCaptionRestores} from "../../../../packages/node-engine/src/internal/utility/short-drama/caption-restore.js";
import type {CreationResourceExecution} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-runner-factory.js";
import {productionFixture,digest} from "../../../../packages/application/test/production-snapshot-fixture.js";
import {productionAuthoringFixture} from "../../../../packages/application/test/production-authoring-fixture.js";
import {dramaCreationFlowFixture} from "./drama-creation-flow-fixture.js";
import {creationAdmissionIdentity,creationAdmissionAuthorization} from "@onepix/agent-contracts";
import {CreationOperationService} from "@onepix/application";
import {NativeDramaScreenplayOwner} from "../../../../packages/node-engine/src/internal/utility/short-drama/screenplay-owner.js";
import {NativeRetainedScreenplayReader} from "../../../../packages/node-engine/src/internal/utility/short-drama/retained-screenplay.js";
import {NativeWordingRevisions} from "../../../../packages/node-engine/src/internal/utility/short-drama/wording-revision.js";
import {NativeProductionStageStore} from "../../../../packages/node-engine/src/internal/utility/short-drama/records.js";
import {readCreationText} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-text-comparison.js";
import {DesktopCreationTaskInitializer} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-task-initializer.js";

async function fixture(unlocked=false){
 const native=await dramaCreationFlowFixture({schema_version:1,mode:"interactive"}),signal=new AbortController().signal,f=productionFixture(),input=shortDramaPipelineInputSchema.parse(productionAuthoringFixture()),original=structuredClone(f.document);
 if(unlocked){f.screenplay.value.scenes[0]!.utterances[1]!.locked=false;f.dialogue[1]!.utterance_digest=digest(f.screenplay.value.scenes[0]!.utterances[1]);}
 original.id=native.admission.document.id;original.shots=[];original.timeline.clips=[];original.artifacts=[];original.audio_tracks=[];
 const third={...f.screenplay.value.scenes[0]!.utterances[0]!,utterance_id:"line_A2"};f.screenplay.value.scenes[0]!.utterances.push(third);f.dialogue.push({...structuredClone(f.dialogue[0]!),utterance_id:third.utterance_id,utterance_digest:digest(third)});
 const cues=f.screenplay.value.scenes[0]!.utterances.map(row=>({utterance_id:row.utterance_id,delivery:"on_screen" as const}));f.performances[1]={...structuredClone(f.performances[0]!),shot_id:"S2",dialogue_cues:cues,speaker_targets:[{slot:"left",instance_id:"person_A"},{slot:"right",instance_id:"person_B"}]};f.performances[2]!.dialogue_cues=[];f.performances[2]!.speaker_targets=[];
 input.shots[1]={...structuredClone(input.shots[0]!),shot_id:"S2",dialogue_cues:cues,speaker_targets:f.performances[1].speaker_targets,duration_policy:"auto"};delete input.shots[1].duration_frames;input.shots[2]!.dialogue_cues=[];input.shots[2]!.speaker_targets=[];input.screenplay={kind:"inline",value:f.screenplay.value};input.work={id:original.id,revision:original.revision,digest:digest(original)};
 const clock=deriveDialogueClock({schema_version:1,output:input.output,lead_frames:input.lead_frames,tail_frames:input.tail_frames,shots:input.shots.map(row=>({shot_id:row.shot_id,duration_policy:row.duration_policy,duration_frames:row.duration_frames,utterance_ids:row.dialogue_cues.map(cue=>cue.utterance_id)})),dialogue:f.dialogue}),generated=await buildDramaStoryboardDocument({...f,original,input,clock});
 const id=native.admission.task_session_id;await native.entry.bind(native.admission.task_id,(await native.workspaces.load(native.admission.task_id))!);
 await new FileWorkspaceOwnerStore(native.root).create({schema_version:2,session_id:id,task_id:native.admission.task_id,original_sha256:native.admission.identity_digest,source:"admission",source_operation_id:native.admission.operation_id,scope:{kind:"global"},root_id:"root_global",root_identity:"nfi1:darwin:"+"1".repeat(16)+":"+"2".repeat(16)+":"+"3".repeat(32),root_revision:0,created_at:native.clock.now().toISOString(),writable_prefixes:[],revision:0,revoked:false});
 const screenplay=await native.resources.putJson(native.admission.task_id,f.screenplay.value,signal),snapshot=await native.resources.putJson(native.admission.task_id,{kind:"controlled-authenticated-completed-snapshot"},signal),state=(await native.entry.sessions.get(id))!;
 generated.production={schema_version:1,recipe:{id:"short-drama",version:"1.0.0"},screenplay,snapshot};generated.revision=0;
 const custom=applyCreationEdit(generated,{type:"set_dialogue_caption",expected_revision:0,shot_id:"S2",utterance_id:"line_B",text:"Custom middle",timing:{start_frame:82,duration_frames:100}});state.document=videoCreationDocumentSchema.parse(custom);for(const operation of state.operations){operation.status="succeeded";operation.outcome={status:"succeeded",artifacts:[]};}state.revision++;await native.entry.sessions.store.save(state,state.revision-1);
 const bundle={admission:native.admission,output:{snapshot},inputs:{...f,task_id:native.admission.task_id,document:generated,screenplay:{value:f.screenplay.value,reference:screenplay},clock:{value:clock,reference:screenplay}}};
 let reads=0,blocked=false;const options={root:native.root,entry:()=>native.entry,artifacts:native.artifacts,evidence:{readProduction:async(task:string)=>{reads++;expect(task).toBe(native.admission.task_id);return bundle as never;}}},owner=new NativeDialogueCaptionRestores(options),intent:DialogueCaptionRestoreIntent={expected_revision:1,shot_id:"S2",utterance_id:"line_B",fields:["text"]},execution={task_session_id:id,action:{event_id:"caption_local_1"},request:{input:intent,command:{id:"creation.caption.restore",version:"1.0.0"}},revalidate:async()=>{if(blocked)throw Error("action_revoked");}} as unknown as CreationResourceExecution;
 return{...native,signal,id,bundle,intent,execution,owner,options,input,manifest:native.options.manifest,getReads:()=>reads,block:()=>{blocked=true;},custom,generated};
}

it("compares authenticated dialogue independently from unchanged custom captions", async () => {
 const f = await fixture(true);
 try {
  const stages = new NativeProductionStageStore({artifacts:f.artifacts, admission:f.admission, originalAdmission:id => f.entry.originalAdmission(id)});
  await stages.retain("screenplay", f.bundle.inputs.screenplay, f.signal);
  const wording = new NativeWordingRevisions({...f.options, resources:f.resources, series:{} as never});
  await wording.revise(f.execution,{changes:[{utterance_id:"line_B",text:"修订后的对白。"}]},f.signal);
  const state = (await f.entry.sessions.get(f.id))!;
  const comparison = await readCreationText({creation_text_comparison:{from_revision:1,to_revision:2}},
    {task_session_id:f.id}, state, {
      root:f.root,store:f.entry.sessions.store,readScreenplay:wording.readForComparison,projectExists:undefined,
    }, f.signal);
  expect(comparison.creation_text_comparison?.changes).toEqual([{kind:"dialogue",shot_id:"S2",source_id:"line_B",
    before:f.bundle.inputs.screenplay.value.scenes[0]!.utterances[1]!.text,after:"修订后的对白。"}]);
  expect(f.calls).toEqual({image:[],speech:[],video:[]});
 } finally { await f.close(); }
},60_000);

it.each(["text","timing"] as const)("restores %s after genuine two-task retained screenplay adoption, authenticates cold replay, and still refuses unmeasured wording",async field=>{
 const f=await fixture(true);try{
  const wording=new NativeWordingRevisions({root:f.root,entry:()=>f.entry,resources:f.resources,artifacts:f.artifacts,evidence:f.options.evidence,series:{} as never});
  await wording.revise({...f.execution,action:{...f.execution.action,event_id:"parent_wording"}},{changes:[{utterance_id:"line_B",text:"修订后的对白。"}]},f.signal);
  const selected=(await f.entry.sessions.get(f.id))!.document;expect(selected.work_kind).toBe("video");if(selected.work_kind!=="video"||!selected.production?.screenplay)throw Error("canonical fixture");
  const staleIntent={...f.intent,expected_revision:selected.revision},staleExecution={...f.execution,request:{...f.execution.request,input:staleIntent}};
  await expect(f.owner.restore(staleExecution,staleIntent,f.signal)).rejects.toThrow("caption_restore_canonical_not_ready");
  const source=structuredClone(f.admission);source.task_id="task_caption_second_generation";source.operation_id="caption_second_generation";source.document=selected;source.input_revision=selected.revision;source.parent_allowance=(await f.entry.sessions.get(f.id))!.parent_allowance!;
  const input=structuredClone(f.input);input.screenplay={kind:"retained",reference:selected.production.screenplay};input.work={id:selected.id,revision:selected.revision,digest:digest(selected)};
  source.request={schema_version:1,pipeline_id:"short-drama",pipeline_version:"1.0.0",input:JSON.parse(JSON.stringify(input))};source.input_digest=digest(source.request);source.workspace_output_owner={schema_version:1,task_session_id:f.id,task_id:f.admission.task_id,original_sha256:f.admission.identity_digest};source.identity_digest=digest(creationAdmissionIdentity(source));
  await f.entry.admissions.save(source);await f.workspaces.create({schema_version:1,task_id:source.task_id,display_title:"Caption regenerated fixture",output_policy:"global",created_at:f.clock.now().toISOString(),updated_at:f.clock.now().toISOString()});
  const run={...f.run,task_id:source.task_id,origin:{kind:"creation" as const,operation_id:source.operation_id,task_session_id:f.id}};await f.tasks.saveRun({...f.run,status:"completed"});await f.tasks.saveRun(run);
  const operations=new CreationOperationService({store:f.entry.sessions.store,clock:f.clock,authorization:{resolve:async()=>({scope:"global",capabilities:["short-drama"],...creationAdmissionAuthorization(source)})},port:{id:"desktop_pipeline",supports_idempotency_lookup:false,submit:async()=>{throw Error("no media dispatch");},lookup:async()=>undefined}});
  let state=(await f.entry.sessions.get(f.id))!;await operations.prepare({task_session_id:f.id,expected_revision:state.revision,operation_id:source.operation_id,stage:state.session.current_stage,document_revision:selected.revision,input_revision:source.input_revision,input_digest:source.input_digest,capability:"short-drama",resource_versions:selected.resource_bindings,estimated_cost:{kind:"unknown"}});
  state=(await f.entry.sessions.get(f.id))!;await operations.markDispatched({task_session_id:f.id,operation_id:source.operation_id,expected_revision:state.revision});await new DesktopCreationTaskInitializer({root:f.root,tasksRoot:f.tasksRoot}).prepare({run,request:source.request});state=(await f.entry.sessions.get(f.id))!;await operations.recordOutcome({task_session_id:f.id,operation_id:source.operation_id,expected_revision:state.revision,outcome:{status:"succeeded",provider_receipt:source.task_id,artifacts:[]}});await f.tasks.saveRun({...run,status:"completed"});
  const authority={resolveProducerOwner:(operation:string,signal:AbortSignal)=>f.authority.resolveProducerOwner(operation,signal,true)},retained=new NativeRetainedScreenplayReader({root:f.root,entry:()=>f.entry,resources:f.resources,authority:()=>authority}),screenplays=new NativeDramaScreenplayOwner({artifacts:f.artifacts,resources:f.resources,manifest:f.manifest,originalAdmission:task=>f.entry.originalAdmission(task),authority,retained});
  const adopted=await screenplays.resolve(source,f.signal);expect(adopted.original).toEqual(selected.production.screenplay);expect(adopted.reference.task_id).toBe(source.task_id);expect(adopted.reference.task_id).not.toBe(selected.production.screenplay.task_id);expect(adopted.value.scenes[0]!.utterances[1]!.text).toBe("修订后的对白。");
  const snapshot=await f.resources.putJson(source.task_id,{kind:"controlled-completed-regeneration",source:source.identity_digest,screenplay:adopted.reference},f.signal),document=videoCreationDocumentSchema.parse({...selected,revision:selected.revision+1,production:{...selected.production,snapshot}}),dialogue=structuredClone(f.bundle.inputs.dialogue);dialogue[1]!.utterance_digest=digest(adopted.value.scenes[0]!.utterances[1]);
  state=(await f.entry.sessions.get(f.id))!;state.document=document;state.revision++;await f.entry.sessions.store.save(state,state.revision-1);
  const bundle={...f.bundle,admission:source,output:{snapshot},inputs:{...f.bundle.inputs,task_id:source.task_id,document:{...document,production:{...document.production!,screenplay:selected.production.screenplay}},screenplay:{reference:adopted.reference,value:adopted.value},dialogue}};
  const options={...f.options,evidence:{readProduction:async(task:string,signal:AbortSignal)=>{expect(task).toBe(source.task_id);const owned=await f.authority.resolveProducerOwner(source.operation_id,signal,true);expect(owned.run.status).toBe("completed");expect(owned.parent).toEqual(source);expect(await screenplays.resolve(source,signal)).toEqual(adopted);return bundle as never;}}},owner=new NativeDialogueCaptionRestores(options),intent:DialogueCaptionRestoreIntent={...f.intent,expected_revision:document.revision,fields:[field]},execution={...f.execution,action:{...f.execution.action,event_id:`regenerated_${field}`},request:{...f.execution.request,input:intent}};
  await owner.restore(execution,intent,f.signal);const restored=(await f.entry.sessions.get(f.id))!,cue=(restored.document as typeof document).shots[1]!.dialogue_captions!.cues[1]!;
  expect(cue).toMatchObject(field==="text"?{text:"修订后的对白。",text_source:"screenplay",start_frame:82,duration_frames:100,timing_source:"custom"}:{text:"Custom middle",text_source:"custom",start_frame:81,duration_frames:108,timing_source:"clock"});
  expect((await f.entry.sessions.store.getDocument(f.id,source.document.revision))!).toEqual(selected);
  await f.entry.sessions.edit({task_session_id:f.id,expected_revision:restored.revision,operation_id:"later_second_task_caption",edit:{type:"set_dialogue_caption",expected_revision:restored.document.revision,shot_id:"S2",utterance_id:"line_A2",text:"Later independent cue"}});
  const current=(await f.entry.sessions.get(f.id))!;expect(await new NativeDialogueCaptionRestores(options).lookup(execution,intent,f.signal)).toMatchObject({status:"succeeded",output:{work_revision:document.revision+1}});expect(await f.entry.sessions.get(f.id)).toEqual(current);
  const measuredReference=bundle.inputs.screenplay.reference;bundle.inputs.screenplay.reference=selected.production.screenplay;
  try{await expect(owner.lookup(execution,intent,f.signal)).rejects.toThrow("caption_restore_canonical_not_ready");}finally{bundle.inputs.screenplay.reference=measuredReference;}
  const laterWording=new NativeWordingRevisions({root:f.root,entry:()=>f.entry,resources:f.resources,artifacts:f.artifacts,evidence:options.evidence,original:async value=>value,series:{} as never});await laterWording.revise({...execution,action:{...execution.action,event_id:"unmeasured_after_regeneration"}},{changes:[{utterance_id:"line_B",text:"尚未重新生成的对白。"}]},f.signal);
  await expect(owner.lookup(execution,intent,f.signal)).rejects.toThrow("caption_restore_canonical_not_ready");const unmeasured=(await f.entry.sessions.get(f.id))!,nextIntent={...intent,fields:["text"] as ("text"|"timing")[],expected_revision:unmeasured.document.revision};await expect(owner.restore({...execution,request:{...execution.request,input:nextIntent}},nextIntent,f.signal)).rejects.toThrow("caption_restore_canonical_not_ready");expect(await f.entry.sessions.get(f.id)).toEqual(unmeasured);expect(f.calls).toEqual({image:[],speech:[],video:[]});
 }finally{await f.close();}
});

it.each(["text","timing"] as const)("restores the middle cue %s only from the native owner and preserves the other custom field",async field=>{
 const f=await fixture();try{const intent={...f.intent,fields:[field]},execution={...f.execution,request:{...f.execution.request,input:intent}};
 await f.owner.restore(execution,intent,f.signal);const state=(await f.entry.sessions.get(f.id))!,cue=(state.document as typeof f.custom).shots[1]!.dialogue_captions!.cues[1]!;
 expect(cue).toMatchObject(field==="text"?{text:"我一直在这里。",text_source:"screenplay",timing_source:"custom",start_frame:82,duration_frames:100}:{text:"Custom middle",text_source:"custom",timing_source:"clock"});
 // 9 lead frames + 115200 / 48000 * 30 first-line frames; B spans 172800 / 48000 * 30 frames.
 if(field==="timing")expect({start_frame:cue.start_frame,duration_frames:cue.duration_frames}).toEqual({start_frame:81,duration_frames:108});
 expect((state.document as typeof f.custom).shots[1]!.dialogue_captions!.cues[0]).toEqual(f.custom.shots[1]!.dialogue_captions!.cues[0]);expect(state.document.revision).toBe(2);expect(state.receipts).toHaveLength(1);expect(f.calls).toEqual({image:[],speech:[],video:[]});expect((await f.artifacts.list(f.admission.task_id)).map(row=>row.kind)).toEqual(["caption-restore"]);
 }finally{await f.close();}
});

it("replays the original immutable result after later unrelated edits, rejects a different payload, and does not restore twice",async()=>{
 const f=await fixture();try{await f.owner.restore(f.execution,f.intent,f.signal);const after=(await f.entry.sessions.get(f.id))!;await f.entry.sessions.edit({task_session_id:f.id,expected_revision:after.revision,operation_id:"later_custom",edit:{type:"set_dialogue_caption",expected_revision:2,shot_id:"S2",utterance_id:"line_B",text:"Later middle"}});
 expect(await new NativeDialogueCaptionRestores(f.options).lookup(f.execution,f.intent,f.signal)).toMatchObject({status:"succeeded",output:{work_revision:2}});expect((await f.entry.sessions.get(f.id))!.document.revision).toBe(3);
 const other:DialogueCaptionRestoreIntent={...f.intent,fields:["timing"]};await expect(f.owner.lookup({...f.execution,request:{...f.execution.request,input:other}},other,f.signal)).rejects.toThrow("caption_restore_original_request");await expect(f.owner.restore(f.execution,f.intent,f.signal)).resolves.toMatchObject({work_revision:2});expect((await f.entry.sessions.get(f.id))!.receipts).toHaveLength(2);
 await expect(f.owner.lookup({...f.execution,action:{...f.execution.action,timestamp:"2026-11-05T00:00:00Z"}},f.intent,f.signal)).rejects.toThrow("caption_restore_original_request");
 const original=f.entry.sessions.store.getDocument.bind(f.entry.sessions.store),missing=vi.spyOn(f.entry.sessions.store,"getDocument").mockImplementation(async(id,revision)=>revision===1?undefined:original(id,revision));try{await expect(f.owner.lookup(f.execution,f.intent,f.signal)).rejects.toThrow("caption_restore_native_receipt");}finally{missing.mockRestore();}
 const corrupted=(await f.entry.sessions.get(f.id))!;corrupted.receipts[0]!.command_identity="f".repeat(64);corrupted.revision++;await f.entry.sessions.store.save(corrupted,corrupted.revision-1);await expect(f.owner.lookup(f.execution,f.intent,f.signal)).rejects.toThrow("caption_restore_native_receipt");
 const current=(await f.entry.sessions.get(f.id))!,selected=structuredClone(current.document);selected.revision++;(selected as typeof f.custom).production!.snapshot={...f.bundle.output.snapshot,digest:"e".repeat(64)};await f.entry.sessions.reviseDocument({task_session_id:f.id,expected_revision:current.revision,operation_id:"changed_snapshot",document:selected});await expect(f.owner.lookup(f.execution,f.intent,f.signal)).rejects.toThrow("caption_restore_current_selection");
 }finally{await f.close();}
});

it.each(["canonical","canonical_current","snapshot","task","missing_source","missing_snapshot","source_scope","clock","bindings","locked","stale","missing_owner","revoked_action"] as const)("rejects %s without changing work or media",async failure=>{
 const f=await fixture();let restoreSource:(()=>void)|undefined;try{let intent=f.intent;
 if(failure==="canonical")f.bundle.inputs.document.production!.screenplay={...f.bundle.inputs.screenplay.reference,digest:"f".repeat(64)};
 if(failure==="snapshot")f.bundle.output.snapshot={...f.bundle.output.snapshot,digest:"f".repeat(64)};
 if(failure==="source_scope")f.bundle.admission={...f.bundle.admission,scope:"project",project_id:"foreign"};
 if(failure==="clock")f.bundle.inputs.clock.value.placements[1]!.offset_frames++;
 if(failure==="bindings")f.bundle.inputs.dialogue.pop();
 if(failure==="missing_source"){const spy=vi.spyOn(f.entry,"originalAdmission").mockResolvedValue(undefined);restoreSource=()=>spy.mockRestore();}
 if(failure==="canonical_current"||failure==="task"||failure==="missing_snapshot"){
  const state=(await f.entry.sessions.get(f.id))!;state.document.revision++;const document=state.document as typeof f.custom;
  if(failure==="canonical_current")document.production!.screenplay={...f.bundle.inputs.screenplay.reference,digest:"f".repeat(64)};
  if(failure==="task")document.production!.snapshot={...f.bundle.output.snapshot,task_id:`task_${"f".repeat(26)}`};
  if(failure==="missing_snapshot")delete document.production!.snapshot;
  state.revision++;await f.entry.sessions.store.save(state,state.revision-1);intent={...intent,expected_revision:state.document.revision};
 }
 if(failure==="locked"){const state=(await f.entry.sessions.get(f.id))!;const locked=structuredClone(state.document);locked.revision++;(locked as typeof f.custom).shots[1]!.locked.caption=true;await f.entry.sessions.reviseDocument({task_session_id:f.id,expected_revision:state.revision,operation_id:"lock",document:locked});intent={...intent,expected_revision:2};}
 if(failure==="stale")intent={...intent,expected_revision:0};
 if(failure==="missing_owner"){const store=new FileWorkspaceOwnerStore(f.root),owner=(await store.get(f.id))!;await store.updateGrant(f.id,owner.revision,{writable_prefixes:[],revoked:true});}
 if(failure==="revoked_action")f.block();
 const errors={canonical:"caption_restore_canonical_not_ready",canonical_current:"caption_restore_canonical_not_ready",snapshot:"caption_restore_current_selection",task:"production_revision_source_scope",missing_source:"production_revision_source_scope",missing_snapshot:"caption_restore_completed_source_required",source_scope:"caption_restore_current_selection",clock:"shot_dialogue_measured_clock_mismatch",bindings:"dialogue_clock_utterance_missing_or_duplicate",locked:"dialogue_caption_restore_locked",stale:"dialogue_caption_restore_stale_revision",missing_owner:"caption_restore_workspace_required",revoked_action:"action_revoked"};
 const before=(await f.entry.sessions.get(f.id))!;await expect(f.owner.restore({...f.execution,request:{...f.execution.request,input:intent}},intent,f.signal)).rejects.toThrow(errors[failure]);expect((await f.entry.sessions.get(f.id))!).toEqual(before);expect(f.calls).toEqual({image:[],speech:[],video:[]});
 if(["task","missing_source","missing_snapshot","stale","missing_owner","revoked_action"].includes(failure))expect(f.getReads()).toBe(0);
 }finally{restoreSource?.();await f.close();}
});

it("revalidates the action at the final native session commit and leaves the original document unchanged when revoked",async()=>{
 const f=await fixture();try{
  const before=(await f.entry.sessions.get(f.id))!,original=f.entry.sessions.reviseDocument.bind(f.entry.sessions),spy=vi.spyOn(f.entry.sessions,"reviseDocument").mockImplementation(async(...args)=>{f.block();return original(...args);});
  try{await expect(f.owner.restore(f.execution,f.intent,f.signal)).rejects.toThrow("action_revoked");}finally{spy.mockRestore();}
  expect(await f.entry.sessions.get(f.id)).toEqual(before);expect(f.calls).toEqual({image:[],speech:[],video:[]});
 }finally{await f.close();}
});
