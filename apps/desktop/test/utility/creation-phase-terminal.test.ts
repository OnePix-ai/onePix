import { requireVideoCreationDocument } from "@onepix/domain";
import {expect,it,vi} from "vitest";
import {CreationController} from "@onepix/agent-execution";
import {DesktopCreationEntry} from "../../src/utility/task-session/creation-entry.js";
import {phaseFeedbackFixture} from "./phase-feedback-fixture.js";
import {compositionDigest} from "../../src/utility/media/creation-composition-authority.js";
import type {ProductionPlan,CreationStateV2,CreationOperationV1} from "@onepix/application";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
function fixture(){
 const h=phaseFeedbackFixture(),parent=h.parent as CreationAdmissionV2,operation={id:parent.operation_id,document_revision:0,status:"succeeded",authorization:{input_revision:0,approved_plan_revision:null,max_calls:3,max_cost_microunits:0},outcome:{status:"succeeded",artifacts:[h.owner.document.artifacts[0]!.content]}} as CreationOperationV1;
 const document={...h.proposed,revision:3},plan={document,work:{id:document.id,revision:3,digest:compositionDigest(document)},phase_id:h.proof.original.phase_id} as ProductionPlan;
 const state={...h.state,revision:4,document,operations:[operation],production_phase:{...h.state.production_phase,production:plan}} as unknown as CreationStateV2;
 return {h,parent,operation,plan,state};
}
it("routes the current sealed phase through trusted authority and terminal CAS without rewriting the original operation",async()=>{
 const h=fixture(),checks:string[]=[],next={...h.state.document,revision:4};let adopted=0;
 const controller=new CreationController({clock:{now:()=>new Date()},sessions:{get:async()=>h.state,adoptCompletedDocument:async(input:unknown,before:()=>Promise<void>,verify:(s:CreationStateV2,o:CreationOperationV1)=>Promise<ProductionPlan>)=>{expect(input).toMatchObject({pipeline_operation_id:h.parent.operation_id,document:next});expect(await verify(h.state,h.operation)).toEqual(h.plan);await before();adopted++;},reviseDocument:async()=>{throw Error("phase must use terminal adoption");}},journal:{readHead:async()=>h.h.head(),visit:async(_id:unknown,visit:(e:unknown)=>void)=>h.h.events.forEach(visit)},adoption:{verifyPhase:async(_a:unknown,_o:unknown,state:unknown)=>{expect(state).toEqual(h.state);checks.push("verified");return h.plan;},resolve:async(_a:unknown,_o:unknown,plan:unknown)=>{expect(plan).toEqual(h.plan);checks.push("resolved");return next;}}} as never);
 const adopt=(controller as unknown as {adopt:(a:CreationAdmissionV2,o:CreationOperationV1)=>Promise<CreationOperationV1>}).adopt.bind(controller);
 await adopt(h.parent,h.operation);expect(adopted).toBe(1);expect(checks[0]).toBe("verified");expect(checks.at(-1)).toBe("verified");expect(h.operation.document_revision).toBe(0);
 h.state.receipts=[{operation_id:`adopt_${compositionDigest(h.operation.id)}`} as never];await adopt(h.parent,h.operation);expect(adopted).toBe(1);
});
it("uses authenticated completed authored work for phase adoption, retaining current feedback and original candidates",async()=>{
 const h=fixture(),entry=new DesktopCreationEntry({root:"/private/tmp/onepix-quality-constructor-only",clock:{now:()=>new Date()},completedWork:async()=>({...h.state.document,revision:4})} as never),ref={schema_version:1 as const,id:`art_${"f".repeat(26)}`,task_id:h.parent.task_id,kind:"video" as const,digest:"a".repeat(64)},probe={format:{format_name:"mp4",duration:20},streams:[{codec_type:"video",codec_name:"h264",width:1080,height:1920,r_frame_rate:"30/1"}]};
 vi.spyOn(entry as unknown as {completedVideo:()=>Promise<unknown>},"completedVideo").mockResolvedValue({ref,probe} as never);vi.spyOn(entry as unknown as {completedArtifacts:()=>Promise<unknown>},"completedArtifacts").mockResolvedValue([ref]);
 const resolve=entry.controller.dependencies.adoption!.resolve as (a:CreationAdmissionV2,o:CreationOperationV1,p:ProductionPlan)=>Promise<import("@onepix/domain").VideoCreationDocumentV2>;
 const result=await resolve(h.parent,h.operation,h.plan);expect(result.revision).toBe(4);expect(result.shots).toEqual(requireVideoCreationDocument(h.state.document).shots);expect(result.shots[0]!.selected_visual).toEqual({id:"image_b",revision:0});expect(result.artifacts.some(a=>a.id==="image_a")).toBe(true);expect(result.artifacts.some(a=>typeof a.content!=="string"&&a.content.id===ref.id)).toBe(true);
});
