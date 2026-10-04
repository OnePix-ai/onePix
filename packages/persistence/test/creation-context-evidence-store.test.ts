import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { creationAdmissionSchema, creationInitializationSchema, creationAppliedResourceProof } from "@onepix/agent-contracts";
import { sourcePage } from "../../agent-contracts/test/creation-source-fixture.js";
import { creationFixture } from "../../application/test/creation-fixture.js";
import { FileCreationAdmissionStore } from "../src/creation-admission-store.js";
import { FileCreationInitializationStore } from "../src/creation-initialization-store.js";
import { writeAgentRecord, recordFileName } from "../src/agent-record-file.js";
const task=`task_session_${"a".repeat(26)}`;
const common={schema_version:1,operation_id:"original",task_session_id:task,scope:"global",document:creationFixture(),resource_catalog_revision:0,resources:[creationAppliedResourceProof(sourcePage())],models:[],budget:{max_calls:1,max_cost_microunits:0},identity_digest:"a".repeat(64)};
const admission=()=>creationAdmissionSchema.parse({...common,task_id:`task_${"a".repeat(26)}`,input_revision:0,request:{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{topic:"Film"}},estimated_cost:{kind:"unknown"},intent_journal_revision:null,input_digest:"b".repeat(64),admitted_at:"2026-09-10T00:00:00Z",source:{kind:"direct"}});
const initialization=()=>creationInitializationSchema.parse({...common,kind:"agent",display_title:"Film",output_policy:"global",execution_policy:{schema_version:1,mode:"interactive"},created_at:"2026-09-10T00:00:00Z"});
it.each(["admission","initialization"] as const)("preserves incompatible %s context evidence across repeated reads and refuses fresh authorization",async(kind)=>{
 const root=await mkdtemp(join(tmpdir(),"creator-context-evidence-"));
 try {
  const value=kind==="admission"?admission():initialization();
  const namespace=kind==="admission"?"creation-admissions-v1":"creation-initializations-v1";
  const id=kind==="admission"?value.operation_id:task;
  const old={...value,resources:[{id:"old",kind:"skill",version:"1",digest:"a".repeat(64)}]};
  await writeAgentRecord(root,namespace,id,old);
  const directory=join(root,namespace),name=recordFileName(id),originalBytes=await readFile(join(directory,name));
  const read=()=>kind==="admission"?new FileCreationAdmissionStore(root).get(id):new FileCreationInitializationStore(root).get(id);
  await expect(read()).rejects.toThrow(/quarantined/);
  await expect(read()).rejects.toThrow(/quarantined/);
  const save=()=>kind==="admission"?new FileCreationAdmissionStore(root).save(admission()):new FileCreationInitializationStore(root).save(initialization());
  await expect(save()).rejects.toThrow(/quarantined/);
  const files=await readdir(directory),bad=files.find(file=>file.startsWith(`${name}.`)&&file.endsWith(".bad"))!;
  expect(await readFile(join(directory,bad))).toEqual(originalBytes);expect(files).not.toContain(name);
  if(kind==="admission") {const fresh={...admission(),operation_id:"unrelated"};expect(await new FileCreationAdmissionStore(root).save(fresh)).toEqual(fresh);}
  else {const fresh={...initialization(),task_session_id:`task_session_${"b".repeat(26)}`};expect(await new FileCreationInitializationStore(root).save(fresh)).toEqual(fresh);}
 } finally {await rm(root,{recursive:true,force:true});}
});
