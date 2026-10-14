import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {it,expect} from "vitest";
import {FilePipelineSourceStore} from "../src/pipeline-source-store.js";
import {collectionFixture} from "./pipeline-workflow-collection-fixture.js";

it("reserves the exact original workflow collection before effects and never invents an unknown output",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-collection-"));try{
 const store=new FilePipelineSourceStore(root) as unknown as {reserveWorkflowCollection:(v:unknown)=>Promise<{created:boolean}>;workflowCollection:(id:string)=>Promise<unknown>;workflowCollectionTerminal:(id:string)=>Promise<unknown>;publishWorkflowCollection:(v:unknown)=>Promise<unknown>};
 expect(store.reserveWorkflowCollection).toBeTypeOf("function");const {owner,result}=collectionFixture();
 const races=await Promise.all([store.reserveWorkflowCollection(owner),store.reserveWorkflowCollection(owner)]);expect(races.filter(r=>r.created)).toHaveLength(1);expect(await store.workflowCollection(owner.id)).toEqual(owner);expect(await store.workflowCollectionTerminal(owner.id)).toBeUndefined();
 for(const changed of [{...owner,id:"another_collection"},{...owner,shot_id:"foreign"},{...owner,provider_request_digest:"f".repeat(64)},{...owner,descriptor_digest:"f".repeat(64)},{...owner,submit:{...owner.submit,external_task_ref:"another"}},{...owner,submit:{...owner.submit,result_ref:{...owner.submit.result_ref,task_id:"task_foreign"}}}])await expect(store.reserveWorkflowCollection(changed)).rejects.toThrow();
 await expect(store.publishWorkflowCollection({...result,owner_digest:"f".repeat(64)})).rejects.toThrow();
 expect(await store.publishWorkflowCollection(result)).toEqual(result);expect(await store.publishWorkflowCollection(result)).toEqual(result);
 await expect(store.publishWorkflowCollection({...result,record:{...result.record,path:"provider/other.mp4"}})).rejects.toThrow(/conflict/);
 }finally{await rm(root,{recursive:true,force:true});}
});
