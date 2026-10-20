import {it,expect} from "vitest";
import {createHash} from "node:crypto";
import {mkdtemp} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {creationAdmissionAuthorization} from "@onepix/agent-contracts";
import {DEFAULT_CREATION_ANALYSIS_LIMITS} from "@onepix/domain";
import {creationAssetAnalysisInputSchema} from "@onepix/application";
import {FileWorkspaceOwnerStore,FsTaskWorkspaceStore,TaskResourceStore} from "@onepix/persistence";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import {compositionDigest as hash} from "../../src/utility/media/creation-composition-authority.js";
import {createUtilityAssetAnalysisTaskServiceFactory} from "../../src/utility/task-session/creation-asset-analysis.js";
const now="2026-10-02T00:00:00Z",id=`task_session_${"a".repeat(26)}`,taskId="task_analysis",clock={now:()=>new Date(now)},signal=new AbortController().signal;
async function fixture(mode:"video"|"transcription"="video"){
 const root=await mkdtemp(join(tmpdir(),"quality-analysis-source-")),tasksRoot=join(root,"tasks"),workspaces=new FsTaskWorkspaceStore(tasksRoot),resources=new TaskResourceStore(tasksRoot),document=creationFixture();
 await workspaces.create({schema_version:1,task_id:taskId,created_at:now,updated_at:now,display_title:"Actual analysis copy control",output_policy:"global"});
 await new FileWorkspaceOwnerStore(root).create({schema_version:2,session_id:id,original_sha256:hash("original"),source:"initialization",source_operation_id:"original",task_id:"task_workspace",root_id:"root_global",root_identity:"nfi1:windows:0000000000000001:00000000000000000000000000000002",root_revision:0,scope:{kind:"global"},created_at:now,writable_prefixes:[],revision:0,revoked:false});
 const bytes=new TextEncoder().encode("exact controlled published bytes"),sha=createHash("sha256").update(bytes).digest("hex"),artifact={schema_version:1,id:`art_${"a".repeat(26)}`,task_id:"task_producer",kind:"video",digest:sha};
 const source={kind:"composition-publication",artifact,proof:{schema_version:1,task_session_id:id,scope:{kind:"global"},work:{id:document.id,revision:0,digest:hash(document),render_input_digest:hash(document)},publication:{kind:"pipeline-run",owner_id:"owner",owner_digest:hash("owner"),parent_operation_id:"producer",admission_digest:hash("producer"),receipt:{schema_version:1,id:`res_${"r".repeat(26)}`,task_id:"task_producer",digest:hash("receipt")}},record:{schema_version:1,task_id:"task_producer",kind:"video",path:"original.mp4",sha256:sha,size:bytes.length,created_at:now}}};
 const selection={model_id:"vision",profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"provider"},scope={task_session_id:id,work_id:document.id,modes:[mode],limits:DEFAULT_CREATION_ANALYSIS_LIMITS,selections:{vision:selection,transcription:selection}};
 const input=creationAssetAnalysisInputSchema.parse({comparisons:[],schema_version:2,source,mode,question:"Review exact samples",selection,authorization_digest:hash(scope),limits:scope.limits,deadline:"2026-10-02T00:01:00Z"});
 const admission={task_id:taskId,task_session_id:id,operation_id:"analysis",source:{kind:"direct"},scope:"global",document,request:{pipeline_id:"asset.analysis",input},analysis_scope:scope,workspace_output_owner:{original_sha256:hash("original")},input_digest:hash({pipeline_id:"asset.analysis",input}),identity_digest:hash("admission"),input_revision:0,budget:{max_calls:1,max_cost_microunits:0}};
 let allowed=true;const operation={id:"analysis",status:"running",dispatched_at:now,input_digest:admission.input_digest,authorization:creationAdmissionAuthorization(admission as never)},state={document,session:{scope:"global"},operations:[operation]};
 // Current entry/admission/publication readers are controlled boundaries here; copy uses the actual guarded store.
 const entry={dependencies:{root,clock,workspaces,tasks:{loadRun:async()=>({status:"running",origin:{kind:"creation",operation_id:"analysis",task_session_id:id},created_at:now}),loadMetadata:async()=>({input,created_at:now})},quality:{verifyAnalysisSource:async(actual:unknown,work:unknown)=>{if(!allowed)throw Error("publication_revoked");expect(actual).toEqual(input.source);expect(work).toEqual(document);return {source:input.source,bytes,mediaType:"video/mp4"};}}},originalAdmission:async()=>admission,sessions:{get:async()=>state},journal:{visit:async()=>{}}};
 const factory=createUtilityAssetAnalysisTaskServiceFactory({entry:()=>entry as never,resources}),analysis=factory.create({} as never).services.analysis;
 return {root,resources,input,analysis,bytes,operation,revoke:()=>allowed=false};
}
it("copies exact composition bytes into the actual analysis task and refuses a video transcription",async()=>{
 const h=await fixture(),proof=await h.analysis.materialize(taskId,h.input,signal);
 expect(proof.source.kind).toBe("composition-publication");expect(proof.target.task_id).toBe(taskId);expect(proof.target.id).toMatch(/^res_/);expect(proof.role).toBe("analysis-input");expect((await h.resources.resolve(proof.target,signal)).bytes).toEqual(h.bytes);
 h.revoke();await expect(h.analysis.materialize(taskId,h.input,signal)).rejects.toThrow("publication_revoked");
 const audio=await fixture("transcription");await expect(audio.analysis.materialize(taskId,audio.input,signal)).rejects.toThrow(/mode/);
});
it("refuses a cancelled original analysis before publication",async()=>{
 const h=await fixture();Object.assign(h.operation,{cancel_requested_at:now});await expect(h.analysis.materialize(taskId,h.input,signal)).rejects.toThrow(/not_live/);
});
