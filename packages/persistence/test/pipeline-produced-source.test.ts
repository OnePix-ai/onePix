import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {expect,it} from "vitest";
import {canonicalCreationValue,pipelineSourceMaterializationSchema} from "@onepix/application";
import {pipelineNativeSourceFixture} from "./pipeline-native-source-fixture.js";
import {pipelineProductionFixture} from "./pipeline-production-fixture.js";
import {FilePipelineSourceStore} from "../src/pipeline-source-store.js";
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
it("seals a current produced generation source and its same-task copied resource in the original source store",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-produced-source-"));try{
 const {value,terminal}=pipelineNativeSourceFixture(),{owner:phase}=pipelineProductionFixture(),store=new FilePipelineSourceStore(root);
 const selection={kind:"current-produced",artifact:terminal.artifact,proof:{kind:"native-terminal",id:value.id,terminal_digest:hash(terminal)},target:{frame_index:0,shot_id:value.shot_id,input_role:"first_frame"}};
 const raw={schema_version:1,id:"source_original_produced",phase:"production",run:value.run,request:value.request,request_digest:value.request_digest,checkpoint:value.checkpoint,checkpoint_digest:value.checkpoint_digest,production_plan:value.plan,workspace:phase.workspace,workspace_root_digest:phase.workspace_root_digest,selection,source:{...selection,record:terminal.record},intended:{artifact:terminal.artifact,path:terminal.record.path}};
 const owner=pipelineSourceMaterializationSchema.parse(raw);
 expect((await store.admit(owner)).created).toBe(true);expect((await store.admit(owner)).created).toBe(false);
 const receipt={schema_version:1,id:`res_${"a".repeat(26)}`,task_id:value.run.task_id,digest:"a".repeat(64)},resource={...receipt,id:`res_${"d".repeat(26)}`,digest:terminal.artifact.digest};
 const publication={schema_version:1,id:owner.id,owner_digest:hash(owner),artifact:terminal.artifact,record:terminal.record,source_receipt:receipt,generation_resource:resource,probe:null};
 expect(await store.publish(publication as never)).toEqual(publication);
 for(const altered of [{...publication,generation_resource:undefined},{...publication,generation_resource:{...resource,task_id:"task_foreign"}}])await expect(store.publish(altered as never)).rejects.toThrow();
 for(const altered of [{...raw,production_plan:undefined},{...raw,phase:"storyboard"},{...raw,selection:{...selection,target:{...selection.target,input_role:"driving_audio"}}},{...raw,selection:{...selection,target:{...selection.target,shot_id:"foreign"}}}])expect(()=>pipelineSourceMaterializationSchema.parse(altered)).toThrow();
 }finally{await rm(root,{recursive:true,force:true});}
});
