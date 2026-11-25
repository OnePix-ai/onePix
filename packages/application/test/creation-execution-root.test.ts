import {expect,it} from "vitest";
import {id,now,fixture} from "./creation-execution-root-fixture.js";
it.each(["failed","succeeded"] as const)("retires only a trusted terminal %s phase atomically with a distinct new stage root",async status=>{
 const f=await fixture(status),before=await f.get();let checks=0;
 await f.operations.prepare(f.request,async()=>{checks++;expect(await f.get()).toEqual(before);});const after=await f.get();
 expect(after.production_phase).toBeUndefined();expect(after.revision).toBe(before.revision+1);expect(after.document).toEqual(before.document);expect(after.operations[0]).toEqual(before.operations[0]);expect(after.parent_allowance).toEqual(before.parent_allowance);expect(await f.store.getDocument(id,1)).toEqual(before.document);expect(checks).toBe(1);expect(f.port.submit).not.toHaveBeenCalled();
 const next={...after,production_phase:before.production_phase!,revision:after.revision+1};await f.store.save(next,after.revision);const retained=await f.get();await f.operations.prepare(f.request);expect(await f.get()).toEqual(retained);expect(f.resolve).toHaveBeenCalledTimes(1);
});
it.each(["active","unknown","cancelled","provider_unknown","foreign","same-grant","different-admission","phase-input","local","stale","race"])("does not retire a phase for an unauthorized new stage root: %s",async defect=>{
 const f=await fixture(),state=await f.get();
 if(defect==="active"||defect==="unknown"||defect==="cancelled"){state.operations[0]!.status=defect==="active"?"running":defect==="unknown"?"unknown":"cancelled";state.operations[0]!.outcome={status:defect==="active"?"running":defect==="unknown"?"unknown":"cancelled"};}
 if(defect==="provider_unknown")state.operations[0]!.provider_calls=[{id:"original_video",provider_task_id:"task_old",capability:"video",request_digest:"a".repeat(64),provider_snapshot_digest:"a".repeat(64),estimated_cost:{kind:"known",microunits:0},status:"unknown",created_at:now,updated_at:now}];
 if(defect==="same-grant")state.operations[0]!.authorization.grant_digest="b".repeat(64);
 if(defect==="foreign")f.proof.previous_operation_id="foreign";
 if(defect==="different-admission")f.proof.admission_digest="d".repeat(64);
 if(defect==="phase-input")state.production_phase!.proof.request_digest="f".repeat(64);
 if(defect==="local")f.request.capability="creation.compose";
 state.revision++;await f.store.save(state,state.revision-1);f.request.expected_revision=state.revision;if(defect==="stale")f.request.expected_revision--;
 const before=await f.get();await expect(f.operations.prepare(f.request,defect==="race"?async()=>{const changed=await f.get();changed.revision++;await f.store.save(changed,changed.revision-1);}:undefined)).rejects.toBeDefined();
 const after=await f.get();expect(after.production_phase).toEqual(before.production_phase);expect(after.operations).toEqual(before.operations);expect(f.port.submit).not.toHaveBeenCalled();
});

it("detaches only the current quality selection atomically with a new execution and preserves report history on replay",async()=>{
 const f=await fixture(),state=await f.get(),output=state.document.artifacts.find(row=>row.kind==="video")!.content;
 const publication={report_id:`quality_${"a".repeat(64)}`,report_digest:"a".repeat(64),document_revision:state.document.revision,output};
 state.current_quality=publication as never;state.quality_reports=[publication as never];state.revision++;await f.store.save(state,state.revision-1);f.request.expected_revision=state.revision;
 const before=await f.get();await f.operations.prepare(f.request,async()=>{expect(await f.get()).toEqual(before);});const after=await f.get();
 expect(after.current_quality).toBeUndefined();expect(after.quality_reports).toEqual(before.quality_reports);expect(after.document).toEqual(before.document);expect(after.operations[0]).toEqual(before.operations[0]);expect(after.parent_allowance).toEqual(before.parent_allowance);
 const newer={...after,current_quality:before.current_quality!,revision:after.revision+1};await f.store.save(newer,after.revision);await f.operations.prepare(f.request);expect(await f.get()).toEqual(newer);expect(f.port.submit).not.toHaveBeenCalled();
});

it.each(["remaining","calls-exhausted","legacy-zero-cost","retryable","unknown-provider"] as const)("admits only an exact failed-Continue root within the original remaining call allowance: %s",async mode=>{
 const {CreationOperationService}=await import("../src/creation/index.js"),{oldGrant}=await import("./creation-execution-root-fixture.js");
 const f=await fixture(),state=await f.get();
 if(mode==="calls-exhausted")state.parent_allowance!.max_calls=1;
 if(mode==="legacy-zero-cost"){state.parent_allowance!.max_cost_microunits=0;state.parent_allowance!.cost_policy={kind:"bounded",max_cost_microunits:0};}
 if(mode==="retryable"&&state.operations[0]!.outcome?.status==="failed")state.operations[0]!.outcome.error!.retryable=true;
 if(mode==="unknown-provider")state.operations[0]!.provider_calls=[{id:"unknown_media",provider_task_id:"task_old",capability:"video",request_digest:oldGrant,provider_snapshot_digest:oldGrant,estimated_cost:{kind:"known",microunits:0},status:"unknown",created_at:now,updated_at:now}];
 state.revision++;await f.store.save(state,state.revision-1);f.request.expected_revision=state.revision;
 const before=await f.get(),operations=new CreationOperationService({...f.options,authorization:{resolve:async()=>({scope:"global",capabilities:["standard"],input_revision:1,approved_plan_revision:null,max_calls:10,max_cost_microunits:100,grant_digest:oldGrant})},executionRoot:async()=>({kind:"explicit_failed_continue" as const,previous_operation_id:"old_pipeline",admission_digest:f.proof.admission_digest,grant_digest:oldGrant})});
 if(mode==="remaining"||mode==="legacy-zero-cost"){
  await operations.prepare(f.request,async()=>{expect(await f.get()).toEqual(before);});const after=await f.get();
  expect(after.production_phase).toBeUndefined();expect(after.operations[0]).toEqual(before.operations[0]);expect(after.parent_allowance).toEqual(before.parent_allowance);expect(after.document).toEqual(before.document);expect(after.operations[1]!.authorization.grant_digest).toBe(oldGrant);
 }else{
  if(mode==="calls-exhausted")await expect(operations.prepare(f.request)).rejects.toMatchObject({code:"BUDGET_EXCEEDED"});
  else await expect(operations.prepare(f.request)).rejects.toBeDefined();
  expect(await f.get()).toEqual(before);
 }
 expect(f.port.submit).not.toHaveBeenCalled();
});
