import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {FilePipelineRunCompositionStore} from "@onepix/persistence";
import {pipelineProductionFixture} from "../../../../packages/persistence/test/pipeline-production-fixture.js";
import {expect,it} from "vitest";
import * as owner from "../../src/utility/composition/production-plan-owner.js";
it("refuses a missing original run before reading a supposedly sealed production plan",async()=>{
 const api=owner as unknown as {readSealedProductionPlan:(options:unknown,id:string,signal:AbortSignal)=>Promise<unknown>};expect(api.readSealedProductionPlan).toBeTypeOf("function");
 await expect(api.readSealedProductionPlan({tasks:{loadRun:async()=>undefined}},"task_missing",new AbortController().signal)).rejects.toThrow(/original_run/u);
});

it("reads the same standalone sealed plan and full prepare checkpoint after the live run advances",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-sealed-production-read-"));try{
 const fixture=pipelineProductionFixture(),store=new FilePipelineRunCompositionStore(root);await store.admit(fixture.owner);await store.sealProduction(fixture.record as never);
 const options={root,tasks:{loadRun:async()=>({...fixture.owner.run,status:"running",current_stage:"post_production"})}};
 const read=await owner.readSealedProductionPlan(options as never,fixture.owner.run.task_id,new AbortController().signal);expect(read.plan).toEqual(fixture.record.plan);expect(read.checkpoint).toEqual(fixture.record.checkpoint);expect(read.creation).toBeUndefined();
 const forged={...options,tasks:{loadRun:async()=>({...fixture.owner.run,created_at:"2026-10-01T00:00:00Z",status:"running"})}};
 await expect(owner.readSealedProductionPlan(forged as never,fixture.owner.run.task_id,new AbortController().signal)).rejects.toThrow(/owner/u);
 }finally{await rm(root,{recursive:true,force:true});}
});
