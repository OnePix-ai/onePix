import {it,expect} from "vitest";
import {mkdtemp,realpath,readFile,readdir,rename,writeFile,chmod} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {FsProjectOutputIntentStore,MAX_PUBLICATION_OBSERVATIONS,type ProjectOutputIntentPreparation} from "../src/project-output-intent-store.js";
const binding:ProjectOutputIntentPreparation={schema_version:1,protocol_version:"2.0",artifact_count:1,attempt_id:"original",expected_project_revision:0,expected_root_identity:"nfi1:windows:ffffffffffffffff:fedcba98765432100123456789abcdef",manifest_sha256:"a".repeat(64),output_owner_task_id:"owner_original",project_id:"project_01k00000000000000000000000",slot:0,task_id:"task_original",total_bytes:5};
it("later public retained observations supersede prior reconciliation without changing original bytes",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-later-retained-"))),directory=join(root,binding.task_id);
 const store=new FsProjectOutputIntentStore(root,{now:()=>new Date("2026-10-04T00:00:00.000Z")});
 await store.prepare(binding);await store.markRetained(binding);await store.markReconciled(binding);
 const originals=new Map(await Promise.all((await readdir(directory)).filter(name=>name.endsWith(".json")).map(async name=>[name,await readFile(join(directory,name))] as const)));
 for(let index=0;index<2;index++){
  expect((await store.markRetained(binding)).state).toBe("retained");expect((await store.load(binding.task_id))?.state).toBe("retained");
  expect((await store.markReconciled(binding)).state).toBe("committed");expect((await store.load(binding.task_id))?.state).toBe("committed");
 }
 for(const [name,bytes] of originals)expect(await readFile(join(directory,name))).toEqual(bytes);
});

it("reserved uncertainty survives restart and stale original completion cannot clear a later observation",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-observation-reserved-"))),store=new FsProjectOutputIntentStore(root,{now:()=>new Date("2026-10-04T00:00:00Z")});
 await store.prepare(binding);const first=await store.beginObservation(binding);
 expect((await new FsProjectOutputIntentStore(root,{now:()=>new Date("2026-10-04T00:00:00Z")}).load(binding.task_id))?.state).toBe("retained");
 await expect(store.markReconciled(binding)).rejects.toThrow();
 const second=await store.beginObservation(binding);await expect(store.markCommitted(binding,first)).rejects.toThrow();
 expect((await store.load(binding.task_id))?.state).toBe("retained");
 expect((await store.markReconciled(binding,second)).state).toBe("committed");
 await expect(store.markReconciled(binding,second)).rejects.toThrow();
});
it.each(["gap","predecessor","binding","out-of-range"])("rejects %s observation evidence without promoting old completion",async fault=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-observation-corruption-"))),store=new FsProjectOutputIntentStore(root,{now:()=>new Date("2026-10-04T00:00:00Z")});
 await store.prepare(binding);await store.markCommitted(binding);const token=await store.beginObservation(binding);await store.markReconciled(binding,token);
 const directory=join(root,binding.task_id),path=join(directory,"project-output-intent.observation-0001.json");
 if(fault==="gap")await rename(path,join(directory,"removed-original-evidence"));
 else if(fault==="out-of-range")await writeFile(join(directory,`project-output-intent.observation-${String(MAX_PUBLICATION_OBSERVATIONS+1).padStart(4,"0")}.json`),"{}");
 else {const value=JSON.parse(await readFile(path,"utf8"));if(fault==="predecessor")value.observation.previous_sha256="b".repeat(64);else value.attempt_id="foreign";await chmod(path,0o600);await writeFile(path,JSON.stringify(value));}
 await expect(store.load(binding.task_id)).rejects.toThrow();await expect(store.beginObservation(binding)).rejects.toThrow();
});
