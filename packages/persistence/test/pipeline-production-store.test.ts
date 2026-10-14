import {createHash} from "node:crypto";
import {mkdtemp,rm,writeFile,mkdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {canonicalCreationValue} from "@onepix/application";
import {pipelineProductionFixture as fixture} from "./pipeline-production-fixture.js";
import {FilePipelineRunCompositionStore} from "../src/pipeline-run-composition-store.js";
import {recordFileName} from "../src/agent-record-file.js";
const digest=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");

it("creates one immutable production child under its original standalone owner and reloads the exact full checkpoint",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-production-child-"));try{
 const {owner,record}=fixture(),store=new FilePipelineRunCompositionStore(root);await store.admit(owner);
 const api=store as unknown as {sealProduction:(input:unknown)=>Promise<unknown>;getProduction:(id:string)=>Promise<unknown>};expect(api.sealProduction).toBeTypeOf("function");
 const results=await Promise.all([api.sealProduction(record),api.sealProduction(record)]);expect(results).toEqual([record,record]);expect(await api.getProduction(owner.id)).toEqual(record);
 const other={...record,plan:{...record.plan,parent_allowance_digest:"f".repeat(64)}};other.plan_digest=digest(other.plan);await expect(api.sealProduction(other)).rejects.toThrow();
 await expect(api.sealProduction({...record,owner_id:"foreign"})).rejects.toThrow(/owner/u);await expect(api.sealProduction({...record,checkpoint_digest:"c".repeat(64)})).rejects.toThrow(/checkpoint/u);
 expect(await store.get(owner.id)).toEqual(owner);
 }finally{await rm(root,{recursive:true,force:true});}
});
it("refuses a quarantined production child instead of silently admitting a replacement",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-production-quarantine-"));try{
 const {owner,record}=fixture(),store=new FilePipelineRunCompositionStore(root);await store.admit(owner);
 const directory=join(root,"pipeline-run-compositions-v1");await mkdir(directory,{recursive:true});await writeFile(join(directory,`${recordFileName(`production:${owner.id}`)}.fixture.bad`),"retained bad original");
 const api=store as unknown as {sealProduction:(input:unknown)=>Promise<unknown>};expect(api.sealProduction).toBeTypeOf("function");await expect(api.sealProduction(record)).rejects.toThrow(/quarantined/u);
 }finally{await rm(root,{recursive:true,force:true});}
});

it("quarantines corrupt child bytes and refuses same-call replacement",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-production-corrupt-"));try{
 const {owner,record}=fixture(),store=new FilePipelineRunCompositionStore(root);await store.admit(owner);
 await writeFile(join(root,"pipeline-run-compositions-v1",recordFileName(`production:${owner.id}`)),"{ broken original");
 await expect(store.sealProduction(record as never)).rejects.toThrow(/quarantined/u);await expect(store.getProduction(owner.id)).rejects.toThrow(/quarantined/u);
 }finally{await rm(root,{recursive:true,force:true});}
});
