import {expect,it} from "vitest";
import {resolveActivatedCreationIntentFromEvents} from "../../../../packages/node-engine/src/internal/creation-intent-authority.js";
import {creationJournalEventSchema} from "@onepix/agent-contracts";
it("selects from the caller's validated projection without replaying the journal",async()=>{
 const entry={root:"unused",journal:{visit:async()=>{throw Error("duplicate journal traversal");}},initializations:{get:async()=>undefined},admissions:{get:async()=>undefined}};
 expect(await resolveActivatedCreationIntentFromEvents(entry,`task_session_${"a".repeat(26)}`,[])).toBeUndefined();
 const event=creationJournalEventSchema.parse({schema_version:2,task_session_id:`task_session_${"a".repeat(26)}`,event_id:"invalid",sequence:0,timestamp:"2026-11-08T00:00:00Z",document_revision:0,stage:"brief",payload:{type:"control.notice",text:"Creation intent grant: invalid"}});
 await expect(resolveActivatedCreationIntentFromEvents(entry,event.task_session_id,[event])).rejects.toThrow("creation_intent_evidence_invalid");
});
