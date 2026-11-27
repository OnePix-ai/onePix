import {assertProductionPhaseIntent} from "../../../../packages/node-engine/src/internal/utility/composition/production-phase-intent.js";
import {expect,it} from "vitest";
import {creationFixture} from "../../../../packages/domain/test/creation-fixture.js";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {creationDocumentSchema,videoCreationQualityReportSchema,artifactRefSchema} from "@onepix/domain";
import {FileCreationJournalStore} from "@onepix/persistence";
import {NativeProductionAssessments} from "../../../../packages/node-engine/src/internal/utility/short-drama/assessments.js";
import {productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import type {DesktopCreationEntry} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-entry.js";
import {shortDramaPipelineInputSchema,seriesProductionInputSchema} from "@onepix/application";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import {productionAuthoringFixture} from "../../../../packages/application/test/production-authoring-fixture.js";
import {seriesProductionFixture} from "../../../../packages/application/test/series-production-fixture.js";
it("retains genuine native user records separately from model quality and stales a changed output without writing on reads",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-human-assessment-")),id=`task_session_${"a".repeat(26)}`,task=`task_${"a".repeat(26)}`,output=artifactRefSchema.parse({schema_version:1,task_id:task,id:`art_${"a".repeat(26)}`,kind:"video",digest:"a".repeat(64)}),document=creationDocumentSchema.parse(creationFixture());let revision=0,current=true;
 let report=videoCreationQualityReportSchema.parse({schema_version:2,subject:"video",id:"quality_pilot",task_session_id:id,work:{id:document.id,revision:0,digest:productionDigest(document),render_input_digest:"b".repeat(64)},stage:"final",policy_version:"quality-v2",created_at:"2026-10-21T00:00:00Z",origin:{operation_id:"single",admission_digest:"c".repeat(64),receipt:{schema_version:1,task_id:task,id:`res_${"a".repeat(26)}`,digest:"d".repeat(64)}},artifacts:[output],findings:[{id:"media",category:"capability",source:"hard-check",status:"pass",targets:[{kind:"work",id:document.id}],evidence:[output],coverage:{kind:"authored-text",expected_ids:[document.id],examined_ids:[document.id]},uncertainty:"none",explanation:"Native exact output verified",remedies:[]}]});
 const journal=new FileCreationJournalStore(root),entry={journal,sessions:{get:async()=>({revision,document,session:{task_session_id:id,current_stage:"final",phase:"completed"}})},dependencies:{clock:{now:()=>new Date("2026-10-21T00:00:00Z")},quality:{current:async()=>({status:current?"current":"stale",report,publication:{output}})}}} as unknown as DesktopCreationEntry;
 try{const owner=new NativeProductionAssessments({entry:()=>entry});expect((await owner.current(id,new AbortController().signal))?.assessment.human.status).toBe("not-assessed");expect(await journal.readHead(id)).toBeUndefined();const request={task_session_id:id,operation_id:"assessment_click",expected_revision:0,document_revision:0,report_id:report.id,subject_digest:productionDigest({kind:"video",render_input_digest:report.work.render_input_digest,output}),verdict:"pass" as const};const accepted=await owner.record(request,new AbortController().signal);expect(accepted.assessment.human.status).toBe("pass");const records:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await journal.visit(id,event=>records.push(event));const parent={task_session_id:id,source:{kind:"direct"},operation_id:"single",intent_journal_revision:null};const assessmentHead=(await journal.readHead(id))!;expect(()=>assertProductionPhaseIntent(parent as never,{operations:[{id:"single",status:"succeeded"}]} as never,records,assessmentHead)).not.toThrow();expect(()=>assertProductionPhaseIntent(parent as never,{operations:[{id:"single",status:"running"}]} as never,records,assessmentHead)).toThrow("production_phase_unconsumed_intent");expect(()=>assertProductionPhaseIntent(parent as never,{operations:[{id:"single",status:"succeeded"}]} as never,[{...records[0]!,payload:{type:"user.message",text:"Change the film"}}],assessmentHead)).toThrow("production_phase_unconsumed_intent");expect((await journal.readHead(id))?.event_count).toBe(1);await owner.record(request,new AbortController().signal);expect((await journal.readHead(id))?.event_count).toBe(1);expect((await owner.current(id,new AbortController().signal))?.current).toBe(true);report={...report,id:"quality_new_observation"};const refreshed=await owner.current(id,new AbortController().signal);expect(refreshed?.assessment.human.status).toBe("pass");expect(refreshed?.assessment.quality.id).toBe(report.id);current=false;expect((await owner.current(id,new AbortController().signal))?.current).toBe(false);expect((await journal.readHead(id))?.event_count).toBe(1);revision=1;await expect(owner.record({...request,operation_id:"stale_click"},new AbortController().signal)).rejects.toThrow();}finally{await rm(root,{recursive:true,force:true});}
});
it("discovers only genuine current standalone pilot acceptance in the actor project with bounded pagination",async()=>{
 const id=`task_session_${"a".repeat(26)}`,other=`task_session_${"b".repeat(26)}`,project=`project_${"p".repeat(26)}`,record={task_session_id:other,event_id:"human_original",digest:"d".repeat(64)},state={session:{scope:"project",project_id:project},document:{id:"current"}},metadata={list:async(query:unknown)=>{expect(query).toMatchObject({project_id:project,limit:12});return{items:[{task_session_id:other}],next_cursor:other};}},entry={sessions:{get:async()=>state},dependencies:{metadata},originalAdmission:async()=>({task_id:"task_original",project_id:project,request:{pipeline_id:"short-drama",input:{}}}),lookup:async()=>({status:"succeeded"})};
 const owner=new NativeProductionAssessments({entry:()=>entry as never});let genuine=true;
 Object.assign(owner,{current:async()=>genuine?{current:true,assessment:{subject:{kind:"video",output:{task_id:"task_original"}},deterministic:{status:"pass"},human:{status:"pass",record}}}:undefined});
 Object.assign(owner,{assertAcceptedPilot:async()=>{if(!genuine)throw Error("stale");return record;}});
 expect(await owner.discover(id,undefined,new AbortController().signal)).toMatchObject({items:[{acceptance:record}],next_cursor:other});genuine=false;expect((await owner.discover(id,other,new AbortController().signal)).items).toEqual([]);
});

it("does not require a reviewed standalone sample for a series request that omits the optional acceptance",async()=>{
 const {input}=await seriesProductionFixture();
 const owner=new NativeProductionAssessments({entry:()=>{throw Error("No sample should be read or created");}});
 expect(input.single_episode_acceptance).toBeUndefined();
 await expect(owner.assertSingleAccepted({project_id:input.manifest.project_id,request:{input}} as unknown as CreationAdmissionV2,new AbortController().signal)).resolves.toBeUndefined();
});

async function acceptedSeriesSampleFixture(verdict:"pass"|"fail"="pass",sceneCount:1|2=1){
 const root=await mkdtemp(join(tmpdir(),"onepix-series-optional-sample-"));
 try{
  const id=`task_session_${"a".repeat(26)}`,task=`task_${"a".repeat(26)}`,project=`project_${"p".repeat(26)}`,signal=new AbortController().signal;
  const source=productionAuthoringFixture();let single=shortDramaPipelineInputSchema.parse({
   ...source,characters:source.characters.slice(0,1),instances:source.instances.slice(0,1),
   asset_preparation:{...source.asset_preparation,plan:{...source.asset_preparation.plan,assets:source.asset_preparation.plan.assets.filter(row=>row.definition.asset_id!=="B")}},
   screenplay:{kind:"inline",value:{...source.screenplay.value,roles:source.screenplay.value.roles.slice(0,1),scenes:source.screenplay.value.scenes.map(row=>({...row,utterances:row.utterances.filter(line=>line.role_id==="A")}))}},
   layouts:source.layouts.map(row=>({...row,initial_states:row.initial_states.filter(state=>state.instance_id==="person_A")})),
   shots:Array.from({length:5},(_,index)=>({...source.shots[1]!,shot_id:`S${index+1}`,dialogue_cues:index?[]:source.shots[1]!.dialogue_cues,speaker_targets:index?[]:source.shots[1]!.speaker_targets})),
  });
  if(sceneCount===2){
   const asset=structuredClone(single.asset_preparation.plan.assets.find(row=>row.definition.category==="scene")!);asset.definition.asset_id="garden";asset.nodes=asset.nodes.map(node=>({...node,id:`${node.id}_garden`,depends_on:node.depends_on.map(id=>`${id}_garden`)}));single.asset_preparation.plan.assets.push(asset);
   single.layouts.push({...structuredClone(single.layouts[0]!),id:"garden_layout",scene:{asset_id:"garden",angle:"front"}});single.shots[4]!.layout_id="garden_layout";
   if(single.screenplay.kind!=="inline")throw Error("Expected inline fixture");single.screenplay.value.scenes.push({scene_id:"garden_scene",heading:"花园",action:"走到花园",utterances:[]});
   single=shortDramaPipelineInputSchema.parse(single);
  }
  const document=creationDocumentSchema.parse(creationFixture()),output=artifactRefSchema.parse({schema_version:1,task_id:task,id:`art_${"a".repeat(26)}`,kind:"video",digest:"a".repeat(64)});
  const controls={current:true,status:"succeeded",sessionProject:project,original:{task_id:task,project_id:project,request:{pipeline_id:"short-drama",input:single}} as {task_id:string;project_id:string;series_parent?:{task_id:string};request:{pipeline_id:string;input:unknown}}|undefined,
   report:videoCreationQualityReportSchema.parse({schema_version:2,subject:"video",id:"quality_sample",task_session_id:id,work:{id:document.id,revision:0,digest:productionDigest(document),render_input_digest:"b".repeat(64)},stage:"final",policy_version:"quality-v2",created_at:"2026-10-21T00:00:00Z",origin:{operation_id:"single",admission_digest:"c".repeat(64),receipt:{schema_version:1,task_id:task,id:`res_${"a".repeat(26)}`,digest:"d".repeat(64)}},artifacts:[output],findings:[{id:"media",category:"capability",source:"hard-check",status:"pass",targets:[{kind:"work",id:document.id}],evidence:[output],coverage:{kind:"authored-text",expected_ids:[document.id],examined_ids:[document.id]},uncertainty:"none",explanation:"Native exact output verified",remedies:[]}]}),
  };
  const journal=new FileCreationJournalStore(root),entry={journal,sessions:{get:async()=>({revision:0,document,session:{task_session_id:id,scope:"project",project_id:controls.sessionProject,current_stage:"final",phase:"completed"}})},originalAdmission:async()=>controls.original,lookup:async()=>({status:controls.status}),dependencies:{clock:{now:()=>new Date("2026-10-21T00:00:00Z")},quality:{current:async()=>({status:controls.current?"current":"stale",report:controls.report,publication:{output}})},metadata:{list:async()=>({items:[{task_session_id:id}]})}}} as unknown as DesktopCreationEntry;
  const owner=new NativeProductionAssessments({entry:()=>entry}),accepted=await owner.record({task_session_id:id,operation_id:"sample_click",expected_revision:0,document_revision:0,report_id:controls.report.id,subject_digest:productionDigest({kind:"video",render_input_digest:controls.report.work.render_input_digest,output}),verdict},signal);
  if(accepted.assessment.human.status==="not-assessed")throw Error("Expected original native human record");
  const locator=accepted.assessment.human.record,{input}=await seriesProductionFixture(),series=seriesProductionInputSchema.parse({...input,single_episode_acceptance:locator});
  const admission={project_id:project,request:{input:series}} as unknown as CreationAdmissionV2;
  return{owner,controls,id,project,single,series,locator,admission,journal,signal,close:()=>rm(root,{recursive:true,force:true})};
 }catch(error){await rm(root,{recursive:true,force:true});throw error;}
}

it("accepts a genuine one-character five-shot standalone sample without imposing development dimensions",async()=>{
 const f=await acceptedSeriesSampleFixture();
 try{
  expect(f.single.characters).toHaveLength(1);expect(f.single.shots).toHaveLength(5);
  await expect(f.owner.assertSingleAccepted(f.admission,f.signal)).resolves.toBeUndefined();
  expect((await f.journal.readHead(f.id))?.event_count).toBe(1);
 }finally{await f.close();}
});

it.each([1,2] as const)("discovers a genuine one-character five-shot standalone sample with %i scene assets",async(sceneCount)=>{
 const f=await acceptedSeriesSampleFixture("pass",sceneCount);
 try{
  expect(new Set(f.single.layouts.map(row=>row.scene.asset_id)).size).toBe(sceneCount);
  await expect(f.owner.assertAcceptedPilot(f.id,f.project,f.signal)).resolves.toEqual(f.locator);
  expect((await f.owner.discover(f.id,undefined,f.signal)).items).toEqual([{task_session_id:f.id,acceptance:f.locator}]);
  await expect(f.owner.assertSingleAccepted(f.admission,f.signal)).resolves.toBeUndefined();
  expect((await f.journal.readHead(f.id))?.event_count).toBe(1);
 }finally{await f.close();}
});

it.each([
 ["forged record digest","series_single_episode_acceptance_required"],
 ["missing original event","series_single_episode_acceptance_required"],
 ["stale output","series_single_episode_acceptance_stale"],
 ["changed output selection","series_single_episode_acceptance_stale"],
 ["failed deterministic quality","series_single_episode_acceptance_stale"],
 ["wrong assessment project","series_single_episode_acceptance_stale"],
 ["wrong original project","series_original_single_episode_required"],
 ["missing original admission","series_original_single_episode_required"],
 ["series child","series_original_single_episode_required"],
 ["different pipeline","series_original_single_episode_required"],
 ["unsuccessful original run","series_original_single_episode_required"],
] as const)("rejects explicit optional sample acceptance with %s",async(kind,reason)=>{
 const f=await acceptedSeriesSampleFixture();
 try{
  const input=f.series;
  switch(kind){
   case "forged record digest":input.single_episode_acceptance={...f.locator,digest:"e".repeat(64)};break;
   case "missing original event":input.single_episode_acceptance={...f.locator,event_id:"human_missing"};break;
   case "stale output":f.controls.current=false;break;
   case "changed output selection":f.controls.report.artifacts[0]={...f.controls.report.artifacts[0]!,digest:"e".repeat(64)};break;
   case "failed deterministic quality":f.controls.report.findings[0]!.status="fail";break;
   case "wrong assessment project":f.controls.sessionProject=`project_${"q".repeat(26)}`;break;
   case "wrong original project":f.controls.original!.project_id=`project_${"q".repeat(26)}`;break;
   case "missing original admission":f.controls.original=undefined;break;
   case "series child":f.controls.original!.series_parent={task_id:`task_${"r".repeat(26)}`};break;
   case "different pipeline":f.controls.original!.request.pipeline_id="asset-preparation";break;
   case "unsuccessful original run":f.controls.status="failed";break;
  }
  await expect(f.owner.assertSingleAccepted(f.admission,f.signal)).rejects.toThrow(reason);
  if(kind!=="forged record digest"&&kind!=="missing original event"){
   await expect(f.owner.assertAcceptedPilot(f.id,f.project,f.signal)).rejects.toThrow();
   expect((await f.owner.discover(f.id,undefined,f.signal)).items).toEqual([]);
  }
 }finally{await f.close();}
});

it("validates the original standalone input even when an explicit native sample acceptance exists",async()=>{
 const f=await acceptedSeriesSampleFixture();
 try{
  f.controls.original!.request.input={};
  await expect(f.owner.assertSingleAccepted(f.admission,f.signal)).rejects.toThrow();
  await expect(f.owner.assertAcceptedPilot(f.id,f.project,f.signal)).rejects.toThrow();
 }finally{await f.close();}
});

it("rejects an explicit sample whose genuine native user verdict failed",async()=>{
 const f=await acceptedSeriesSampleFixture("fail");
 try{await expect(f.owner.assertSingleAccepted(f.admission,f.signal)).rejects.toThrow("series_single_episode_acceptance_required");}
 finally{await f.close();}
});
