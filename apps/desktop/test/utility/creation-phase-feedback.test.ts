import {requireVideoCreationDocument} from "@onepix/domain";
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
 const service=new CreationTaskSessionService({metadata:{get:async()=>({kind:"agent",task_session_id:id,output_policy:"global",run_task_ids:[]})},entry:{sessions:{get:async()=>({document,operations:[],session:{task_session_id:id,scope:"global"}}),store:{getDocument:async()=>document}},dependencies:{phasePreview:async(session:string,revision:number,artifact:unknown)=>{expect([session,revision,artifact]).toEqual([id,0,ref]);checks++;return true;}}},preview:async()=>{previews++;throw Error("verified_phase_preview_reader_reached");}} as never);
 await expect(service.get({schema_version:1,task_session_id:id,creation_preview:{document_revision:0,artifact:ref}})).rejects.toThrow("verified_phase_preview_reader_reached");expect(checks).toBe(1);expect(previews).toBe(1);
});

it("refuses live production without an actual sealed original phase before any publication read",async()=>{
 let publications=0;const host=new DesktopCreationPhaseFeedback({phase:{sessions:{get:async()=>undefined},composition:{readStoryboardPublication:async()=>{publications++;}}}} as never);
 expect(host.verifyProduction).toBeTypeOf("function");await expect(host.verifyProduction({task_session_id:"task_session_aaaaaaaaaaaaaaaaaaaaaaaaaa",task_id:"task_original"} as never,{} as never,"live",new AbortController().signal)).rejects.toThrow("production_phase_current_state_missing");expect(publications).toBe(0);
});

it.each(["none","observation","response"] as const)("reconciles only the exact deterministic pre-effect rejection with crash-safe journal receipts: %s",async crash=>{
 const {phaseFeedbackFixture}=await import("./phase-feedback-fixture.js"),{compositionDigest:digest}=await import("../../src/utility/media/creation-composition-authority.js"),{reduceCreationJournal}=await import("@onepix/agent-contracts");
 const h=phaseFeedbackFixture(),event=h.events.find(row=>row.payload.type==="phase.feedback.decision")!;
 if(event.payload.type!=="phase.feedback.decision"||event.payload.decision.type!=="revise_document")throw Error("fixture decision");
 const proposed=requireVideoCreationDocument(event.payload.decision.document);for(const shot of proposed.shots){shot.candidates=[];delete shot.selected_visual;delete shot.visual_motion;}proposed.timeline.clips=[];h.proof.proposed.digest=digest(event.payload.decision.document);h.proof.decision.digest=digest(event);
 h.append({type:"phase.feedback.unknown",continuation_id:"continuation",request_event_id:h.proof.request_event_id,message:"Original local result unknown"});
 let head=h.head(),fail=crash!=="none",renders=0;
 const journal={...h.authority.options.journal,readHead:async()=>head,append:async(event:Parameters<typeof reduceCreationJournal>[1],expected:number|null)=>{expect(expected).toBe(head.revision);head=reduceCreationJournal(head,event);h.events.push(event);if(fail&&event.payload.type===`phase.feedback.${crash}`){fail=false;throw Error("receipt ACK interrupted");}return {appended:true,event,head};}};
 h.authority.options.journal.readHead=async()=>head;
 const host=new DesktopCreationPhaseFeedback({phase:{sessions:h.authority.options.sessions,creationAuthority:h.authority.options.creationAuthority,clock:{now:()=>new Date("2026-10-01T00:00:00Z")}},journal,authority:h.authority,storyboards:{render:async()=>{renders++;throw Error("Never render");},lookup:async()=>{renders++;throw Error("Never lookup mutable renderer");}}} as never);
 const before=JSON.stringify(h.state),signal=new AbortController().signal;
 if(crash!=="none")await expect(host.reconcileRejected(h.parent.task_session_id,signal)).rejects.toThrow("ACK interrupted");
 await host.reconcileRejected(h.parent.task_session_id,signal);
 expect(JSON.stringify(h.state)).toBe(before);expect(renders).toBe(0);expect(head.continuation!.phase_feedback).toBeUndefined();
 expect(h.events.filter(row=>row.payload.type==="phase.feedback.observation")).toMatchObject([{payload:{status:"failed",operation_id:h.proof.application.operation_id}}]);
 expect(h.events.filter(row=>row.payload.type==="phase.feedback.response")).toHaveLength(1);
 const count=h.events.length;expect(await host.reconcileRejected(h.parent.task_session_id,signal)).toBe(false);expect(h.events).toHaveLength(count);
});

it.each(["ordinary_error","owner_changed","cancelled","document_changed"] as const)("preserves UNKNOWN when original rejection authority is not proven: %s",async fault=>{
 const {phaseFeedbackFixture}=await import("./phase-feedback-fixture.js"),{compositionDigest:digest}=await import("../../src/utility/media/creation-composition-authority.js");
 const h=phaseFeedbackFixture(),event=h.events.find(row=>row.payload.type==="phase.feedback.decision")!;
 if(event.payload.type!=="phase.feedback.decision"||event.payload.decision.type!=="revise_document")throw Error("fixture decision");
 const proposed=requireVideoCreationDocument(event.payload.decision.document);for(const shot of proposed.shots){shot.candidates=[];delete shot.selected_visual;delete shot.visual_motion;}proposed.timeline.clips=[];
 h.proof.proposed.digest=digest(proposed);h.proof.decision.digest=digest(event);
 h.append({type:"phase.feedback.unknown",continuation_id:"continuation",request_event_id:h.proof.request_event_id,message:"Original local result unknown"});
 const count=h.events.length;
 if(fault==="ordinary_error")h.authority.verify=async()=>{throw Error("production_plan_candidate_pins_changed");};
 if(fault==="owner_changed")h.owner.document_digest="f".repeat(64);
 if(fault==="cancelled")h.append({type:"continuation.cancel",continuation_id:"continuation",reason:"cancelled"});
 if(fault==="document_changed")h.state.document.revision++;
 const journal={...h.authority.options.journal,append:async()=>{throw Error("Unknown authority cannot append");}};
 const host=new DesktopCreationPhaseFeedback({phase:{sessions:h.authority.options.sessions,creationAuthority:h.authority.options.creationAuthority,clock:{now:()=>new Date("2026-10-01T00:00:00Z")}},journal,authority:h.authority} as never);
 expect(await host.reconcileRejected(h.parent.task_session_id,new AbortController().signal)).toBe(false);
 expect(h.events).toHaveLength(count+Number(fault==="cancelled"));
 expect(h.head().continuation!.phase_feedback?.status).toBe("unknown");
});


it.each(["none","failure","response"] as const)("closes only an authenticated decided preflight and its matching generated notice with crash recovery: %s",async crash=>{
 const {phaseFeedbackFixture}=await import("./phase-feedback-fixture.js"),{reduceCreationJournal}=await import("@onepix/agent-contracts");
 const h=phaseFeedbackFixture();h.events.pop();
 const decision=h.events.at(-1)!;if(decision.payload.type!=="phase.feedback.decision"||decision.payload.decision.type!=="revise_document")throw Error("fixture");
 requireVideoCreationDocument(decision.payload.decision.document).timeline.clips[0]!.id="unadmitted_clip";
 let head=h.events.reduce((current,event)=>reduceCreationJournal(current,event),undefined as ReturnType<typeof h.head>|undefined)!,fail=crash!=="none",effects=0;
 const notice={...decision,event_id:"preflight_notice",sequence:head.event_count,payload:{type:"control.notice" as const,text:"Creation capability unavailable: production_plan_target_expansion_denied"}};
 head=reduceCreationJournal(head,notice);h.events.push(notice);
 const journal={...h.authority.options.journal,readHead:async()=>head,append:async(event:Parameters<typeof reduceCreationJournal>[1],expected:number|null)=>{expect(expected).toBe(head.revision);head=reduceCreationJournal(head,event);h.events.push(event);if(fail&&event.payload.type===`phase.feedback.${crash}`){fail=false;throw Error("preflight ACK interrupted");}return {appended:true,event,head};}};
 h.authority.options.journal.readHead=async()=>head;
 const host=new DesktopCreationPhaseFeedback({phase:{sessions:h.authority.options.sessions,creationAuthority:h.authority.options.creationAuthority,clock:{now:()=>new Date("2026-10-01T00:00:00Z")}},journal,authority:h.authority,storyboards:{render:async()=>{effects++;throw Error("No effect");},lookup:async()=>{effects++;throw Error("No lookup");}}} as never);
 const before=JSON.stringify(h.state),time=structuredClone(head.continuation!.execution_time),calls={model:head.continuation!.model_calls,tool:head.continuation!.tool_calls};
 if(crash!=="none")await expect(host.reconcileRejected(h.parent.task_session_id,new AbortController().signal)).rejects.toThrow("ACK interrupted");
 await host.reconcileRejected(h.parent.task_session_id,new AbortController().signal);
 expect(head.continuation!.phase_feedback).toBeUndefined();expect(JSON.stringify(h.state)).toBe(before);expect(head.continuation!.execution_time).toEqual(time);expect({model:head.continuation!.model_calls,tool:head.continuation!.tool_calls}).toEqual(calls);expect(effects).toBe(0);
 expect(h.events.filter(event=>event.payload.type==="phase.feedback.application")).toHaveLength(0);expect(h.events.filter(event=>event.payload.type==="phase.feedback.failure")).toHaveLength(1);expect(h.events.filter(event=>event.payload.type==="phase.feedback.response")).toHaveLength(1);
 expect(await host.reconcileRejected(h.parent.task_session_id,new AbortController().signal)).toBe(false);
});

it.each(["foreign_notice","new_user","ordinary_error","owner_changed"] as const)("retains decided preflight without exact original rejection proof: %s",async fault=>{
 const {phaseFeedbackFixture}=await import("./phase-feedback-fixture.js"),{reduceCreationJournal}=await import("@onepix/agent-contracts");
 const h=phaseFeedbackFixture();h.events.pop();const decision=h.events.at(-1)!;if(decision.payload.type!=="phase.feedback.decision"||decision.payload.decision.type!=="revise_document")throw Error("fixture");requireVideoCreationDocument(decision.payload.decision.document).timeline.clips[0]!.id="unadmitted_clip";
 let head=h.events.reduce((current,event)=>reduceCreationJournal(current,event),undefined as ReturnType<typeof h.head>|undefined)!;
 const event={...decision,event_id:"later",sequence:head.event_count,payload:fault==="new_user"?{type:"user.message" as const,text:"New intent"}:{type:"control.notice" as const,text:fault==="foreign_notice"?"Changed selections":"Creation capability unavailable: production_plan_target_expansion_denied"}};head=reduceCreationJournal(head,event);h.events.push(event);h.authority.options.journal.readHead=async()=>head;
 if(fault==="owner_changed")h.owner.document_digest="f".repeat(64);
 if(fault==="ordinary_error")Object.assign(h.authority,{verifyPreflight:async()=>{throw Error("production_plan_target_expansion_denied");}});
 const count=h.events.length,host=new DesktopCreationPhaseFeedback({phase:{sessions:h.authority.options.sessions,creationAuthority:h.authority.options.creationAuthority,clock:{now:()=>new Date("2026-10-01T00:00:00Z")}},journal:{...h.authority.options.journal,append:async()=>{throw Error("No rejection authority");}},authority:h.authority} as never);
 expect(await host.reconcileRejected(h.parent.task_session_id,new AbortController().signal)).toBe(false);expect(h.events).toHaveLength(count);expect(head.continuation!.phase_feedback?.status).toBe("decided");
});
