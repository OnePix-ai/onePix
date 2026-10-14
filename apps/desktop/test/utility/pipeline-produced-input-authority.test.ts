import {mkdtemp,mkdir,lstat,realpath,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {afterEach,expect,it,vi} from "vitest";
import {pipelineNativeSourceFixture} from "../../../../packages/persistence/test/pipeline-native-source-fixture.js";
import {compositionDigest} from "../../src/utility/media/creation-composition-authority.js";
import * as plans from "../../../../packages/node-engine/src/internal/utility/composition/production-plan-owner.js";
import {readProducedInputAuthority} from "../../src/utility/composition/pipeline-produced-input-authority.js";
afterEach(()=>vi.restoreAllMocks());
it.each(["exact","not-running","foreign-snapshot","changed-plan","foreign-workspace","cancelled"])("checks %s current produced source against the original sealed authority",async mode=>{
 const tasksRoot=await mkdtemp(join(tmpdir(),"onepix-produced-authority-"));try{
 const {value}=pipelineNativeSourceFixture(),path=join(await realpath(tasksRoot),value.run.task_id);await mkdir(path,{mode:0o700});const stat=await lstat(path),snapshot={snapshot_id:`provider_snapshot_${"a".repeat(64)}`},workspace={task_id:value.run.task_id,output_policy:"global"};
 const run={...value.run,status:mode==="not-running"?"failed":"running"};const owner={id:value.storyboard_owner.id,run:value.run,request:value.request,request_digest:value.request_digest,workspace,workspace_root_digest:compositionDigest({path,dev:stat.dev,ino:stat.ino}),snapshots:{provider:{id:snapshot.snapshot_id,digest:"a".repeat(64)}}};
 const sealed={run,owner,plan:mode==="changed-plan"?{...value.plan,work:{...value.plan.work,digest:"f".repeat(64)}}:value.plan,checkpoint:value.checkpoint,creation:undefined};vi.spyOn(plans,"readSealedProductionPlan").mockResolvedValue(sealed as never);
 const options={tasksRoot,tasks:{loadRun:async()=>run},workspaces:{load:async()=>mode==="foreign-workspace"?{...workspace,project_id:"foreign"}:workspace}},signal=new AbortController();if(mode==="cancelled")signal.abort();
 const call=()=>readProducedInputAuthority(options as never,value.run.task_id,mode==="foreign-snapshot"?{snapshot_id:`provider_snapshot_${"b".repeat(64)}`} as never:snapshot as never,signal.signal);
 if(mode==="exact")expect((await call()).plan).toEqual(value.plan);else await expect(call()).rejects.toThrow();
 }finally{await rm(tasksRoot,{recursive:true,force:true});}
});
it("requires the current creation work and original journal intent before permitting a produced input",async()=>{
 const tasksRoot=await mkdtemp(join(tmpdir(),"onepix-produced-creation-"));try{
 const {value}=pipelineNativeSourceFixture(),path=join(await realpath(tasksRoot),value.run.task_id);await mkdir(path,{mode:0o700});const stat=await lstat(path),origin={kind:"creation",operation_id:"operation_original",task_session_id:"session_original"},identity={...value.run,origin},run={...identity,status:"running"},workspace={task_id:value.run.task_id,output_policy:"global"};
 const parent={task_id:value.run.task_id,operation_id:origin.operation_id,task_session_id:origin.task_session_id,request:value.request},state={session:{task_session_id:origin.task_session_id},document:value.plan.document,production_phase:{proof:{pipeline_operation_id:origin.operation_id}}};
 const owner={id:value.storyboard_owner.id,run:identity,request:value.request,request_digest:value.request_digest,workspace,workspace_root_digest:compositionDigest({path,dev:stat.dev,ino:stat.ino})};
 const sealed={run,owner,plan:value.plan,checkpoint:value.checkpoint,creation:{state,phase:state.production_phase}};vi.spyOn(plans,"readSealedProductionPlan").mockResolvedValue(sealed as never);
 const verifyProducerPhaseIntent=vi.fn(async()=>{throw Error("actual_current_intent_changed");}),options={tasksRoot,tasks:{loadRun:async()=>run},workspaces:{load:async()=>workspace},creationAuthority:{resolveProducerOwner:async()=>({parent,run}),verifyProducerPhaseIntent}};
 await expect(readProducedInputAuthority(options as never,value.run.task_id,undefined,new AbortController().signal)).rejects.toThrow("actual_current_intent_changed");expect(verifyProducerPhaseIntent).toHaveBeenCalledWith(parent,state,expect.any(AbortSignal));
 }finally{await rm(tasksRoot,{recursive:true,force:true});}
});
