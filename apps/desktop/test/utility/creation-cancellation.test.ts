import { expect, it } from "vitest";
import { assertCreationAdmissionNotCancelled } from "../../src/utility/task-session/creation-cancellation.js";
import type { CreationAdmissionV1, CreationJournalEventV1 } from "@onepix/agent-contracts";
it("keeps cancellation effective for the old grant and permits only a later explicit grant",async()=>{
 const events=[
  {sequence:1,payload:{type:"control.notice",text:"The user cancelled future progression."}},
  {sequence:2,payload:{type:"user.message",text:"New edit"}},
  {sequence:3,payload:{type:"control.notice",text:`Creation intent grant: new_grant ${"b".repeat(64)}`}},
 ] as CreationJournalEventV1[];
 const journal={visit:async(_id:string,visit:(event:CreationJournalEventV1)=>void)=>{for(const event of events)visit(event);}};
 const admission={task_session_id:`task_session_${"a".repeat(26)}`,source:{kind:"stage",authorization:{kind:"intent",operation_id:"new_grant",identity_digest:"b".repeat(64)}}} as CreationAdmissionV1;
 await expect(assertCreationAdmissionNotCancelled(admission,journal)).resolves.toBeUndefined();
 await expect(assertCreationAdmissionNotCancelled({...admission,source:{...admission.source,authorization:{kind:"initialization"}}} as CreationAdmissionV1,journal)).rejects.toThrow("creation_original_cancelled");
 events.push({sequence:4,payload:{type:"control.notice",text:"The user cancelled future progression."}} as CreationJournalEventV1);
 await expect(assertCreationAdmissionNotCancelled(admission,journal)).rejects.toThrow("creation_original_cancelled");
});
