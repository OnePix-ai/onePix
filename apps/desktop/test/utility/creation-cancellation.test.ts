import { expect, it } from "vitest";
import { assertCreationAdmissionNotCancelled } from "../../src/utility/task-session/creation-cancellation.js";
import type { CreationAdmissionV2, CreationJournalEventV2 } from "@onepix/agent-contracts";
it("permits a newly admitted direct request after cancellation without reviving the old direct request",async()=>{
 const events=[{sequence:0,payload:{type:"control.notice",text:"The user cancelled future progression."}},{sequence:1,payload:{type:"user.message",text:"An ordinary later message"}}] as CreationJournalEventV2[];
 const journal={visit:async(_id:string,visit:(event:CreationJournalEventV2)=>void)=>{for(const event of events)visit(event);}};
 const old={task_session_id:`task_session_${"a".repeat(26)}`,source:{kind:"direct"},intent_journal_revision:null} as CreationAdmissionV2;
 const fresh={...old,intent_journal_revision:2};
 await expect(assertCreationAdmissionNotCancelled(fresh,journal)).resolves.toBeUndefined();
 await expect(assertCreationAdmissionNotCancelled(old,journal)).rejects.toThrow("creation_original_cancelled");
 events.push({sequence:2,payload:{type:"control.notice",text:"The user cancelled future progression."}} as CreationJournalEventV2);
 await expect(assertCreationAdmissionNotCancelled(fresh,journal)).rejects.toThrow("creation_original_cancelled");
});
it("does not treat an approved-plan-derived batch child as a new direct user grant",async()=>{
 const events=[{sequence:0,payload:{type:"control.notice",text:"The user cancelled future progression."}}] as CreationJournalEventV2[];
 const journal={visit:async(_id:string,visit:(event:CreationJournalEventV2)=>void)=>{for(const event of events)visit(event);}};
 const child={task_session_id:`task_session_${"a".repeat(26)}`,source:{kind:"direct"},intent_journal_revision:1,batch_parent:{operation_id:"original_plan",task_id:"task_original_plan",bundle_digest:"b".repeat(64),child_index:0}} as CreationAdmissionV2;
 await expect(assertCreationAdmissionNotCancelled(child,journal)).rejects.toThrow("creation_original_cancelled");
});
it("keeps cancellation effective for the old grant and permits only a later explicit grant",async()=>{
 const events=[
  {sequence:1,payload:{type:"control.notice",text:"The user cancelled future progression."}},
  {sequence:2,payload:{type:"user.message",text:"New edit"}},
  {sequence:3,payload:{type:"control.notice",text:`Creation intent grant: new_grant ${"b".repeat(64)}`}},
 ] as CreationJournalEventV2[];
 const journal={visit:async(_id:string,visit:(event:CreationJournalEventV2)=>void)=>{for(const event of events)visit(event);}};
 const admission={task_session_id:`task_session_${"a".repeat(26)}`,source:{kind:"stage",authorization:{kind:"intent",operation_id:"new_grant",identity_digest:"b".repeat(64)}}} as CreationAdmissionV2;
 await expect(assertCreationAdmissionNotCancelled(admission,journal)).resolves.toBeUndefined();
 await expect(assertCreationAdmissionNotCancelled({...admission,source:{...admission.source,authorization:{kind:"initialization"}}} as CreationAdmissionV2,journal)).rejects.toThrow("creation_original_cancelled");
 events.push({sequence:4,payload:{type:"control.notice",text:"The user cancelled future progression."}} as CreationJournalEventV2);
 await expect(assertCreationAdmissionNotCancelled(admission,journal)).rejects.toThrow("creation_original_cancelled");
});


it("permits only the explicit root plan approval after prior cancellation and retains later cancellation",async()=>{
 const task_session_id=`task_session_${"a".repeat(26)}`;
 const events=[{sequence:161,payload:{type:"control.notice",text:"The user cancelled future progression."}},{sequence:272,payload:{type:"control.notice",text:"The user cancelled future progression."}},{sequence:311,payload:{type:"continuation.yield"}}] as CreationJournalEventV2[];
 const journal={visit:async(_id:string,visit:(event:CreationJournalEventV2)=>void)=>{for(const event of events)visit(event);}};
 const old={task_session_id,source:{kind:"approved_plan"},intent_journal_revision:100} as CreationAdmissionV2;
 const approved={...old,intent_journal_revision:312};
 await expect(assertCreationAdmissionNotCancelled(approved,journal)).resolves.toBeUndefined();
 await expect(assertCreationAdmissionNotCancelled(old,journal)).rejects.toThrow("creation_original_cancelled");
 await expect(assertCreationAdmissionNotCancelled({...approved,intent_journal_revision:null},journal)).rejects.toThrow("creation_original_cancelled");
 events.push({sequence:312,payload:{type:"control.notice",text:"The user cancelled future progression."}} as CreationJournalEventV2);
 await expect(assertCreationAdmissionNotCancelled(approved,journal)).rejects.toThrow("creation_original_cancelled");
});

it("does not let a derived approved-plan batch child grant new progression after cancellation",async()=>{
 const journal={visit:async(_id:string,visit:(event:CreationJournalEventV2)=>void)=>visit({sequence:0,payload:{type:"control.notice",text:"The user cancelled future progression."}} as CreationJournalEventV2)};
 const child={task_session_id:`task_session_${"a".repeat(26)}`,source:{kind:"approved_plan"},intent_journal_revision:1,batch_parent:{operation_id:"original_plan",task_id:"task_original_plan",bundle_digest:"b".repeat(64),child_index:0}} as CreationAdmissionV2;
 await expect(assertCreationAdmissionNotCancelled(child,journal)).rejects.toThrow("creation_original_cancelled");
});
