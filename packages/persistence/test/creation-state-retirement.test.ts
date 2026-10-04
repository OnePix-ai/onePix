import {mkdtemp,readFile,readdir,writeFile,mkdir,realpath} from "node:fs/promises";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {expect,it,afterEach} from "vitest";
import {tmpdir} from "node:os";
const roots:string[]=[];
async function rootFor(label:string){const root=await realpath(await mkdtemp(join(tmpdir(),label)));roots.push(root);return root;}
afterEach(()=>{roots.splice(0);});
import {canonicalAgentJson,recordFileName,writeAgentRecord,readSourceAgentRecord} from "../src/agent-record-file.js";
import {creationFixture} from "../../application/test/creation-fixture.js";
const id=`task_session_${"a".repeat(26)}`;
function old(){const input={operation_id:"original",task_session_id:id,scope:"global",kind:"agent",display_title:"Retained",output_policy:"global",document:creationFixture(),execution_policy:{schema_version:1,mode:"interactive"},resource_catalog_revision:0,resources:[{id:"old",kind:"skill",version:"1",digest:"a".repeat(64)}],models:[],budget:{max_calls:1,max_cost_microunits:0}};return{...input,schema_version:1,created_at:"2026-09-10T00:00:00Z",identity_digest:createHash("sha256").update(canonicalAgentJson(input)).digest("hex")};}
it("archives exact recognized bytes, fences their original identity and preserves source/media",async()=>{
 const {retireKnownCreationState,isCreationStateRetired}=await import("../src/creation-state-retirement.js");
 const root=await rootFor("onepix-cli-retirement-");
 await writeAgentRecord(root,"creation-initializations-v1",id,old());
 const path=join(root,"creation-initializations-v1",recordFileName(id)),before=await readFile(path);
 await mkdir(join(root,"retained-media"));await writeFile(join(root,"retained-media","source.mp4"),Buffer.from([0,1,2,3]));
 const report=await retireKnownCreationState(root);
 expect(report.items).toEqual(expect.arrayContaining([expect.objectContaining({classification:"retired",task_session_id:id})]));
 const retired=report.items.find(item=>item.classification==="retired")!;
 expect(await readFile(join(root,retired.archive_path!))).toEqual(before);
 expect(await readFile(path)).toEqual(before);expect(await readFile(join(root,"retained-media","source.mp4"))).toEqual(Buffer.from([0,1,2,3]));
 expect(await isCreationStateRetired(root,id)).toBe(true);
 const {FileCreationInitializationStore}=await import("../src/creation-initialization-store.js");
 await expect(new FileCreationInitializationStore(root).get(id)).rejects.toThrow("creation_state_retired");
 expect((await retireKnownCreationState(root)).items.filter(item=>item.classification==="retired")).toHaveLength(1);
});
it("keeps corrupt/unknown bytes distinct from missing and never fabricates a fence",async()=>{
 const {retireKnownCreationState,isCreationStateRetired}=await import("../src/creation-state-retirement.js");
 const root=await rootFor("onepix-cli-retirement-corrupt-");
 expect((await retireKnownCreationState(root)).items).toEqual([]);
 const directory=join(root,"creation-initializations-v1");await mkdir(directory,{recursive:true});
 const name=recordFileName(id);await writeFile(join(directory,name),'{broken');
 await expect(retireKnownCreationState(root)).rejects.toThrow("native_workspace_retirement_unresolved");
 expect(await readFile(join(directory,name),"utf8")).toBe('{broken');expect(await isCreationStateRetired(root,id)).toBe(false);
 expect((await readdir(directory)).sort()).toEqual([name,"record-namespace.lock"].sort());
});

it("reconciles concurrent startup owners and refuses a tampered durable archive path",async()=>{
 const {retireKnownCreationState}=await import("../src/creation-state-retirement.js");
 const root=await rootFor("retirement-race-");
 await writeAgentRecord(root,"creation-initializations-v1",id,old());
 const results=await Promise.all([retireKnownCreationState(root),retireKnownCreationState(root)]);
 expect(results.map(result=>result.items[0]?.sha256)).toEqual([results[0]?.items[0]?.sha256,results[0]?.items[0]?.sha256]);
 const key=`source:creation-initializations-v1:${recordFileName(id)}`;
 const previous=await readSourceAgentRecord(root,"creation-state-retirements-v1",key,value=>value as Record<string,unknown>,value=>String(value.record_id));
 await writeAgentRecord(root,"creation-state-retirements-v1",key,{...previous,archive_path:"../outside.json"});
 await expect(retireKnownCreationState(root)).rejects.toThrow();
 expect(await readFile(join(root,"creation-initializations-v1",recordFileName(id)))).toBeDefined();
});
