import {afterEach,expect,it} from "vitest";
import {mkdtemp,mkdir,readdir,readFile,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {FileSkillEvaluationAttemptStore,FileSkillEvaluationTrialStore} from "../src/skill-evaluation-attempt-store.js";
import {FileCreationSourceAdoptionStore} from "../src/creation-source-adoption-store.js";
import {recordFileName} from "../src/agent-record-file.js";
const roots:string[]=[];afterEach(async()=>{await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
const sources=[
 {name:"source adoption",namespace:"creation-source-adoptions-v1",id:`adoption_${"a".repeat(26)}`,read:(root:string,id:string)=>new FileCreationSourceAdoptionStore(root).get(id)},
 {name:"skill model attempt",namespace:"skill-evaluation-attempts-v1",id:"resource_operation_original",read:(root:string,id:string)=>new FileSkillEvaluationAttemptStore(root,()=>"2026-11-01T00:00:00Z").findAdmission(id)},
 {name:"skill trial",namespace:"skill-evaluation-attempts-v1",id:"trial_original",read:(root:string,id:string)=>new FileSkillEvaluationTrialStore(root).read(id)},
];
it.each(sources)("$name lookup preserves absent namespaces and corrupt original evidence",async source=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-tool-evidence-"));roots.push(root);
 expect(await source.read(root,source.id)).toBeUndefined();expect(await readdir(root)).toEqual([]);
 const directory=join(root,source.namespace);await mkdir(directory);const file=join(directory,recordFileName(source.id));await writeFile(file,"corrupt original");
 await expect(source.read(root,source.id)).rejects.toThrow();await expect(source.read(root,source.id)).rejects.toThrow();
 expect(await readFile(file,"utf8")).toBe("corrupt original");expect(await readdir(directory)).toEqual([recordFileName(source.id)]);
});
it("trial discovery and semantic-reference lookup never initialize missing stores",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-trial-readonly-"));roots.push(root);const store=new FileSkillEvaluationTrialStore(root);
 expect(await store.listForCandidate({kind:"skill",id:"example",scope:{kind:"global"},revision:0,digest:"a".repeat(64)},{kind:"global"})).toEqual([]);
 expect(await store.readSemanticReference("trial_original")).toBeUndefined();expect(await readdir(root)).toEqual([]);
});
