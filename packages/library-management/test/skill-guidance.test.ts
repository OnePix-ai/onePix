import {createHash} from "node:crypto";
import {expect,it} from "vitest";
import {compileSkillBundleV2} from "@onepix/skills";
import {canonicalCreationValue,resourceOwnerResult,type ResourceAccessContext} from "@onepix/application";
import {type ResourceRevisionRef} from "@onepix/domain";
import * as library from "../src/index.js";
import type {SkillEffectiveSource,SkillResourceOwner} from "../src/skill-owner.js";
const access:ResourceAccessContext={actor:"agent",task_scope:{kind:"global"},allow_global:true};
const hash=(value:string|Uint8Array)=>createHash("sha256").update(value).digest("hex");
const ref=(id:string):ResourceRevisionRef=>({kind:"skill",id,scope:{kind:"global"},revision:0,digest:hash(id)});
async function source(id:string,dependencies:ResourceRevisionRef[]=[]):Promise<SkillEffectiveSource>{
 const manifest={schema_version:2 as const,id,version:"1.0.0",description:"Exact guidance",capabilities:["text"],dependencies:{commands:[],skills:dependencies.map(ref=>({id:ref.id,version:"1.0.0"}))},permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]},execution:{worker_role:"editor" as const,max_turns:1,max_retries:0,completion_artifact_kinds:["text"]}};
 const bundle=await compileSkillBundleV2({schema_version:2,manifest,files:[{path:"SKILL.md",media_type:"text/markdown",encoding:"utf8",content:`---\nname: ${id}\ndescription: Exact guidance\n---\nRead the exact source.`}]},{digest:async bytes=>hash(bytes)});
 return {ref:ref(id),resource_dependencies:dependencies,bundle};
}
const read=(...args:Parameters<typeof library.readSkillGuidance>)=>library.readSkillGuidance(...args);
it("builtin integration: guidance reads and rechecks exact dependency closure without runtime grants",async()=>{
 expect(library.readSkillGuidance).toBeTypeOf("function");
 const child=await source("child"),parent=await source("parent",[child.ref]);
 const sources=new Map([child,parent].map(value=>[canonicalCreationValue(value.ref),value]));
 const owner:Pick<SkillResourceOwner,"readEffectiveSource">={readEffectiveSource:async(_context,ref)=>resourceOwnerResult(async()=>sources.get(canonicalCreationValue(ref)))};
 expect((await read(access,[parent.ref],owner)).map(value=>value.ref.id)).toEqual(["child","parent"]);
});
it("builtin integration: guidance rejects more than 32 dependency levels and cross-project sources",async()=>{
 expect(library.readSkillGuidance).toBeTypeOf("function");
 const sources=new Map<string,SkillEffectiveSource>();for(let index=32;index>=0;index--){const value=await source(`method-${index}`,index===32?[]:[ref(`method-${index+1}`)]);sources.set(canonicalCreationValue(value.ref),value);}
 const owner:Pick<SkillResourceOwner,"readEffectiveSource">={readEffectiveSource:async(_context,ref)=>resourceOwnerResult(async()=>sources.get(canonicalCreationValue(ref)))};
 await expect(read(access,[ref("method-0")],owner)).rejects.toThrow("32 levels");
 const privateRef={...ref("private"),scope:{kind:"project" as const,project_id:`project_${"a".repeat(26)}`}};
 await expect(read(access,[privateRef],owner)).rejects.toThrow();
});
it("builtin integration: guidance rejects revoked or changed exact source on final recheck",async()=>{
 expect(library.readSkillGuidance).toBeTypeOf("function");const value=await source("changing");let reads=0;
 const owner:Pick<SkillResourceOwner,"readEffectiveSource">={readEffectiveSource:async()=>resourceOwnerResult(async()=>++reads===1?value:undefined)};
 await expect(read(access,[value.ref],owner)).rejects.toThrow();
});
