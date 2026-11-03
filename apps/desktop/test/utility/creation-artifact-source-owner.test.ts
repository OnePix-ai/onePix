import {creationArtifactSourceSelectionSchema} from "@onepix/application";
import {expect,it} from "vitest";
import {DesktopPipelineSourceOwner} from "../../src/utility/composition/pipeline-source-owner.js";
const digest="a".repeat(64),signal=new AbortController().signal;
const source=creationArtifactSourceSelectionSchema.parse({kind:"creation-artifact" as const,parent_operation_id:"original",admission_digest:digest,work:{id:"work",revision:0,digest},original:{id:"image",revision:0},artifact:{schema_version:1 as const,id:`art_${"a".repeat(26)}`,task_id:`task_${"a".repeat(26)}`,kind:"image" as const,digest},target:{role:"visual" as const,shot_id:"shot_1"},origin:{artifact:{id:"image",revision:0},producer_operation_id:"producer",checkpoint_digest:digest}});
it("refuses original creation content in a foreign run before any store or copy effects",async()=>{
 for(const origin of [{kind:"standalone"},{kind:"creation",operation_id:"foreign",task_session_id:`task_session_${"a".repeat(26)}`}]){
 let effects=0;const owner=new DesktopPipelineSourceOwner({root:"/dev/null",tasks:{loadRun:async()=>({task_id:source.artifact.task_id,pipeline_id:"standard",pipeline_version:"1.0.0",created_at:"2026-10-01T00:00:00Z",provider_invocation_scope:"direct",status:"running",origin})},artifacts:{put:async()=>{effects++;throw Error("unexpected_copy");}}} as never);
 await expect(owner.materialize({task_id:source.artifact.task_id,pipeline_id:"standard",context:{},phase:"storyboard",kind:"image",source},signal)).rejects.toThrow("pipeline_source_creation_origin_mismatch");expect(effects).toBe(0);
 }
});

it("refuses a locked original visual generation conflict before source or provider effects",async()=>{
 const {creationFixture}=await import("../../../../packages/application/test/creation-fixture.js"),document=creationFixture();document.shots[0]!.locked.visual=true;document.continuity={schema_version:1,requirements:[],visual_pins:[],voice_pins:[]};
 const {createStandardInput}=await import("@onepix/application"),{templateBundleRefSchema,pipelineRequestSchema}=await import("@onepix/domain");
 const input=createStandardInput({schema_version:2,mode:"fixed",text:"Original",visual:{mode:"none"},text_selection:{provider_id:"fixture",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"text"},authoring:{schema_version:1,narration:false,visual_kind:"image",shots:[{id:document.shots[0]!.id,visual_kind:"image"}]}},{defaultTemplate:templateBundleRefSchema.parse({id:"onepix.1080x1920.fixture",version:"1.0.0",digest})});
 const request=pipelineRequestSchema.parse({schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input}),task_id=source.artifact.task_id;let reads=0;
 const owner=new DesktopPipelineSourceOwner({root:"/dev/null",tasks:{loadRun:async()=>({task_id,pipeline_id:"standard",pipeline_version:"1.0.0",status:"running",origin:{kind:"creation",operation_id:"original",task_session_id:`task_session_${"a".repeat(26)}`}})},workspaces:{load:async()=>({task_id})},creationAuthority:{resolveProducerOwner:async()=>({parent:{task_id,request,document}})},resources:{resolve:async()=>{reads++;throw Error("unexpected_read");}}} as never);
 await expect(owner.preflight(task_id,request,signal)).rejects.toThrow("locked_source_strategy_conflict");expect(reads).toBe(0);
});

it("requires exact fresh feedback authority for an awaiting original without changing run status",async()=>{
 const {feedbackStoryboardProofFixture}=await import("../../../../packages/application/test/phase-feedback-storyboard-fixture.js");
 let checks=0,effects=0;
 const options={root:"/dev/null",tasks:{loadRun:async()=>({task_id:source.artifact.task_id,pipeline_id:"standard",pipeline_version:"1.0.0",status:"awaiting_review",origin:{kind:"creation",operation_id:"original",task_session_id:`task_session_${"a".repeat(26)}`}})},artifacts:{put:async()=>{effects++;throw Error("unexpected_copy");}},feedbackAuthority:{verify:async()=>{checks++;throw Error("phase_feedback_fresh_application_required");}}};
 const owner=new DesktopPipelineSourceOwner(options as never);
 const request={task_id:source.artifact.task_id,pipeline_id:"standard" as const,context:{},phase:"storyboard" as const,kind:"image" as const,source};
 await expect(owner.materialize(request,signal)).rejects.toThrow("original_run_missing");expect(checks).toBe(0);
 await expect(owner.materialize({...request,feedback_derivation:feedbackStoryboardProofFixture() as never},signal)).rejects.toThrow("fresh_application_required");expect(checks).toBe(1);expect(effects).toBe(0);
});
