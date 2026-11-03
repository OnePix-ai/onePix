import {afterEach,expect,it,vi} from "vitest";
import {FileWorkspaceOwnerStore} from "@onepix/persistence";
import {cancelledUnadmittedPipeline} from "../../../../packages/node-engine/src/internal/utility/task-session/cancelled-pipeline-recovery.js";
import {intentDigest} from "../../src/utility/task-session/creation-intent.js";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
afterEach(()=>vi.restoreAllMocks());
function fixture(defect="",project=false){
 const project_id=`project_${"p".repeat(26)}`,binding=project?{project_id}:{};
 const id=`task_session_${"a".repeat(26)}`,document=creationFixture(),scope=project?"project":"global",initialInput={operation_id:"initial",task_session_id:id,scope,...binding,document},initial={...initialInput,schema_version:2,created_at:"2026-10-26T00:00:00Z",identity_digest:intentDigest(initialInput)};
 const run={continuation_id:"original"},base={task_session_id:id,document_revision:0,stage:"brief"},events=[
  {...base,event_id:"request",sequence:0,payload:{type:"model.request",...run}},
  {...base,event_id:"decision",sequence:1,payload:{type:"model.decision",...run,request_event_id:"request",decision:{type:"command",tool:{id:"pipeline.execute",version:"1.0.0"}}}},
  {...base,event_id:"action",sequence:2,payload:{type:"action.intent",...run,decision_event_id:"decision",operation_id:"never_admitted"}},
  {...base,event_id:"cancel_notice",sequence:3,payload:{type:"control.notice",text:"The user cancelled future progression."}},
  {...base,event_id:"cancel",sequence:4,payload:{type:"continuation.cancel",...run,reason:"user_cancelled"}},
 ];
 const state={revision:2,document,session:{task_session_id:id,scope,...binding,current_stage:"brief"},operations:[],receipts:[]},head={revision:5,event_count:5,continuation:{...run,status:defect==="live"?"active":"cancelled"}},metadata={task_session_id:id,...binding,output_policy:"global",run_task_ids:[]};
 const owner={session_id:id,scope:{kind:scope,...binding},original_sha256:initial.identity_digest,source:"initialization",source_operation_id:initial.operation_id,revoked:false};
 if(defect==="foreign-owner")owner.original_sha256="0".repeat(64);
 if(defect==="scope")owner.scope.kind="project";
 if(defect==="wrong-document")events[2]!.document_revision=1;
 if(defect==="foreign-request")events[1]!.payload={type:"model.decision",...run,request_event_id:"foreign",decision:{type:"command",tool:{id:"pipeline.execute",version:"1.0.0"}}};
 if(defect==="different-tool")events[1]!.payload={type:"model.decision",...run,request_event_id:"request",decision:{type:"command",tool:{id:"media.video.generate",version:"1.0.0"}}};
 if(defect==="later-user")events.push({...base,event_id:"later",sequence:5,payload:{type:"user.message",text:"new"}});
 if(defect==="nested")Object.assign(events[2]!.payload,{conversation_id:"nested"});
 vi.spyOn(FileWorkspaceOwnerStore.prototype,"get").mockResolvedValue(owner as never);
 let reads=0;
 const entry={dependencies:{root:"/private/tmp/onepix-unit-unadmitted",metadata:{get:async()=>metadata},workspaces:{load:async()=>undefined},tasks:{loadRun:async()=>undefined,loadMetadata:async()=>undefined},artifacts:{list:async()=>defect==="artifact"?[{}]:[]}},sessions:{get:async()=>state},initializations:{get:async()=>initial},admissions:{get:async()=>undefined,getForTask:async()=>defect==="task-index"?{}:undefined},journal:{readHead:async()=>defect==="changed-head"&&reads++?{...head,revision:6}:head,visit:async(_id:string,visit:(event:unknown)=>void)=>events.forEach(visit)}};
 return{entry,id,state};
}
it("recognizes only the original cancelled pipeline action before durable native admission",async()=>{const f=fixture(),result=await cancelledUnadmittedPipeline(f.entry as never,f.id);expect(result?.action.event_id).toBe("action");expect(result?.task_id).toMatch(/^task_[a-f0-9]{26}$/u);});
it.each(["live","foreign-owner","scope","wrong-document","foreign-request","different-tool","later-user","nested","artifact","task-index","changed-head"])("leaves uncertain or foreign evidence blocked (%s)",async defect=>{const f=fixture(defect);expect(await cancelledUnadmittedPipeline(f.entry as never,f.id)).toBeUndefined();});

it("reconciles the original cancelled project action with global output",async()=>{const f=fixture("",true);expect((await cancelledUnadmittedPipeline(f.entry as never,f.id))?.action.event_id).toBe("action");});
