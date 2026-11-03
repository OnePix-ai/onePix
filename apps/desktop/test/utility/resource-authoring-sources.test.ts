import {createHash} from "node:crypto";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,expect,it,vi} from "vitest";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import {creationFixture} from "../../../../packages/domain/test/creation-fixture.js";
import type {DesktopCreationEntry} from "../../src/utility/task-session/creation-entry.js";
import type {CreationResourceExecution} from "../../src/utility/task-session/creation-runner-factory.js";
import type {ProductionViewOptions} from "../../../../packages/node-engine/src/internal/utility/short-drama/work-view.js";
import {NativeProductionAnalysisSources} from "../../../../packages/node-engine/src/internal/utility/short-drama/analysis-sources.js";
import {creationResourceAuthorSources} from "../../../../packages/node-engine/src/internal/utility/resources/resource-authoring-sources.js";
const session=`task_session_${"b".repeat(26)}`,project=`project_${"c".repeat(26)}`,task=`task_${"a".repeat(26)}`,signal=new AbortController().signal,roots:string[]=[];
afterEach(async()=>{await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
function fixture(pipeline="standard"){
 const document=creationFixture();document.revision=4;document.artifacts=document.artifacts.map((row,i)=>row.kind==="text"?row:({...row,content:{...row.content,task_id:task,id:`art_${i.toString(16).padStart(26,"d")}`}}));
 const state={document,session:{task_session_id:session,scope:"project",project_id:project,phase:"awaiting_review",current_stage:"final"}},admission={task_id:task,task_session_id:session,scope:"project",project_id:project,document,request:{schema_version:1,pipeline_id:pipeline}} as unknown as CreationAdmissionV2;
 const read=vi.fn(async()=>{throw Error("unowned producer must not read native stage records");});
 const options={state:async()=>state,originalAdmission:async()=>admission,artifacts:{list:read,get:read}} as unknown as ProductionViewOptions;
 return{state,document,admission,read,options,reader:new NativeProductionAnalysisSources(options),artifact:document.artifacts[0]!.content as import("@onepix/domain").ArtifactRef};
}
it.each(["standard","asset-based","image-to-video"])("declines %s artifacts so other authorized source readers can handle them",async pipeline=>{
 const f=fixture(pipeline);expect(await f.reader.source(session,f.artifact,signal)).toBeUndefined();expect(f.read).not.toHaveBeenCalled();
});
it("declines local composition artifacts without misclassifying them as short-drama sources",async()=>{
 const f=fixture();f.admission.request={kind:"composition"} as unknown as CreationAdmissionV2["request"];expect(await f.reader.source(session,f.artifact,signal)).toBeUndefined();expect(f.read).not.toHaveBeenCalled();
});
it.each(["session","project","document"])("still rejects a supported producer with mismatched %s ownership",async mismatch=>{
 const f=fixture("short-drama");if(mismatch==="session")f.admission.task_session_id=`task_session_${"f".repeat(26)}`;if(mismatch==="project")f.admission.project_id=`project_${"f".repeat(26)}`;if(mismatch==="document")f.admission.document={...f.document,id:"foreign-work"};
 await expect(f.reader.source(session,f.artifact,signal)).rejects.toThrow("production_analysis_original_scope");expect(f.read).not.toHaveBeenCalled();
});
it("lists conversation, current work and verified standard output while the final video awaits review",async()=>{
 const f=fixture(),root=await mkdtemp(join(tmpdir(),"resource-author-sources-"));roots.push(root);
 const bytes=Buffer.from("verified standard output"),digest=createHash("sha256").update(bytes).digest("hex");f.document.artifacts=f.document.artifacts.map(row=>row.kind==="text"?row:({...row,digest,content:{...row.content,digest}}));
 const events=[{sequence:1,event_id:"request",payload:{type:"user.message",text:"把本次流程保存为技能，把角色调研保存为知识"}},{sequence:2,event_id:"reply",payload:{type:"assistant.response",text:"已调研角色外观，并完成分镜和视频制作。"}}];
 const entry={dependencies:{root,workspaces:{load:async()=>({project_id:project})},artifacts:{list:async()=>f.document.artifacts.map(row=>({task_id:task,path:`${row.id}.${row.kind==="image"?"png":"mp4"}`,kind:row.kind,sha256:digest,size:bytes.length})),get:async()=>bytes},analysis:{source:f.reader.source.bind(f.reader)}},journal:{visit:async(_id:string,visit:(event:unknown)=>void)=>events.forEach(visit)},sessions:{get:async()=>f.state,store:{get:async()=>f.state}},verifyOriginalFinalArtifact:async(ref:import("@onepix/domain").ArtifactRef)=>ref.kind==="video"} as unknown as DesktopCreationEntry;
 const execution={task_session_id:session,access:{actor:"agent",task_scope:{kind:"project",project_id:project}},decision:{sequence:3},revalidate:async()=>{}} as unknown as CreationResourceExecution;
 const sources=await creationResourceAuthorSources(entry,execution,signal);expect(sources.map(source=>source.kind)).toEqual(["work","generated_artifact","assistant","user"]);expect(sources[2]!.excerpt).toContain("调研角色");expect(sources[1]!.digest).toBe(digest);expect(f.read).not.toHaveBeenCalled();
 events.push({sequence:3,event_id:"retry",payload:{type:"user.message",text:"继续保存"}},{sequence:4,event_id:"later",payload:{type:"assistant.response",text:"继续读取来源"}});
 const later=await creationResourceAuthorSources(entry,{...execution,decision:{sequence:5}} as CreationResourceExecution,signal);
 expect(later.slice(0,2).map(source=>source.handle)).toEqual(sources.slice(0,2).map(source=>source.handle));expect(later[2]!.provenance).toContain("later");
 const selected=await creationResourceAuthorSources(entry,execution,signal,[sources[2]!.handle]);expect(selected).toHaveLength(1);expect(Buffer.from(selected[0]!.base64,"base64").toString()).toContain("调研角色");
 const unrelated=vi.fn(async()=>{throw Error("unrelated history or media must not be read");});
 const workOnly={...entry,journal:{visit:unrelated},dependencies:{...entry.dependencies,workspaces:{load:unrelated}}} as unknown as DesktopCreationEntry;
 expect(await creationResourceAuthorSources(workOnly,execution,signal,[sources[0]!.handle])).toMatchObject([{kind:"work",handle:sources[0]!.handle}]);
 expect(await creationResourceAuthorSources(workOnly,execution,signal,[])).toEqual([]);expect(unrelated).not.toHaveBeenCalled();
});
