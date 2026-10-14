import {expect,it} from "vitest";
import {DesktopCreationPhaseFeedback} from "../../src/utility/task-session/creation-phase-feedback.js";
it("does not create a restricted phase turn for direct work without a waiting original phase",async()=>{
 let reads=0;
 const host=new DesktopCreationPhaseFeedback({journal:{visit:async()=>{reads++;}}} as never);
 const port=host.forRunner({modelDigest:"a".repeat(64),verify:async()=>{},resources:async()=>{reads++;return {};}} as never);
 expect(await port.prepare({state:{session:{phase:"working"}},action:{},decision:{},feedback:{},signal:new AbortController().signal} as never)).toBeUndefined();expect(reads).toBe(0);
});

it("authenticates an exact phase proxy by its producing revision without inserting timeline media",async()=>{
 const {phaseFeedbackFixture}=await import("./phase-feedback-fixture.js"),{compositionDigest:digest}=await import("../../src/utility/media/creation-composition-authority.js"),h=phaseFeedbackFixture();
 const {artifactRefSchema}=await import("@onepix/domain"),ref=artifactRefSchema.parse({schema_version:1,id:`art_${"p".repeat(26)}`,task_id:h.owner.run.task_id,kind:"video",digest:"a".repeat(64)}),resource={schema_version:1,id:`res_${"a".repeat(26)}`,task_id:ref.task_id,digest:ref.digest};
 const result={schema_version:1,status:"ready",phase_id:"phase_original",request_digest:h.owner.request_digest,draft:h.owner.document,draft_ref:resource,assessment_ref:resource,proxy:ref,receipt_ref:resource,owner_id:h.owner.id};
 const checkpoint={...h.state.production_phase.checkpoint,context:{...h.state.production_phase.checkpoint.context,production_preparation:result}};
 const phase={...h.state.production_phase,checkpoint,proof:{...h.state.production_phase.proof,checkpoint_digest:digest(checkpoint)}};
 let verified=0;const host=new DesktopCreationPhaseFeedback({phase:{sessions:{get:async()=>({...h.state,production_phase:phase}),getDocument:async()=>h.owner.document},composition:{readStoryboardPublication:async(id:string)=>{expect(id).toBe(h.owner.id);verified++;return {artifact:ref,receipt_ref:resource};}}},authority:h.authority} as never);
 expect(host.verifyPreview).toBeTypeOf("function");
 expect(await host.verifyPreview(h.parent.task_session_id,1,ref,new AbortController().signal)).toBe(true);expect(verified).toBe(1);
 expect(await host.verifyPreview(h.parent.task_session_id,2,ref,new AbortController().signal)).toBe(false);
 expect(await host.verifyPreview(h.parent.task_session_id,1,{...ref,digest:"b".repeat(64)},new AbortController().signal)).toBe(false);expect(verified).toBe(1);
 expect(h.owner.document.artifacts.some(artifact=>typeof artifact.content!=="string"&&artifact.content.id===ref.id)).toBe(false);
});

it("routes the existing preview request through exact phase publication authority",async()=>{
 const {CreationTaskSessionService}=await import("../../src/utility/task-session/creation-service.js"),{creationFixture}=await import("../../../../packages/application/test/creation-fixture.js"),{artifactRefSchema}=await import("@onepix/domain");
 const id=`task_session_${"a".repeat(26)}`,document=creationFixture(),ref=artifactRefSchema.parse({schema_version:1,id:`art_${"p".repeat(26)}`,task_id:`task_${"p".repeat(26)}`,kind:"video",digest:"a".repeat(64)});let checks=0,previews=0;
 const service=new CreationTaskSessionService({metadata:{get:async()=>({kind:"agent"})},entry:{sessions:{get:async()=>({document,operations:[]}),store:{getDocument:async()=>document}},dependencies:{phasePreview:async(session:string,revision:number,artifact:unknown)=>{expect([session,revision,artifact]).toEqual([id,0,ref]);checks++;return true;}}},preview:async()=>{previews++;throw Error("verified_phase_preview_reader_reached");}} as never);
 await expect(service.get({schema_version:1,task_session_id:id,creation_preview:{document_revision:0,artifact:ref}})).rejects.toThrow("verified_phase_preview_reader_reached");expect(checks).toBe(1);expect(previews).toBe(1);
});

it("refuses live production without an actual sealed original phase before any publication read",async()=>{
 let publications=0;const host=new DesktopCreationPhaseFeedback({phase:{sessions:{get:async()=>undefined},composition:{readStoryboardPublication:async()=>{publications++;}}}} as never);
 expect(host.verifyProduction).toBeTypeOf("function");await expect(host.verifyProduction({task_session_id:"task_session_aaaaaaaaaaaaaaaaaaaaaaaaaa",task_id:"task_original"} as never,{} as never,"live",new AbortController().signal)).rejects.toThrow("production_phase_current_state_missing");expect(publications).toBe(0);
});
