import { expect, it } from 'vitest';
import { creationJournalEventSchema, reduceCreationJournal, type CreationJournalEventV2, type CreationJournalHeadV2 } from '@onepix/agent-contracts';
import { projectCreationContextHistory } from '../src/creation-context-history.js';
const task=`task_session_${'a'.repeat(26)}`;
function fixture(){let head:CreationJournalHeadV2|undefined;const events:CreationJournalEventV2[]=[];return {events,add(payload:unknown){const event=creationJournalEventSchema.parse({schema_version:2,task_session_id:task,event_id:`event_${events.length}`,sequence:events.length,timestamp:'2026-10-24T00:00:00Z',document_revision:0,stage:'brief',payload});head=reduceCreationJournal(head,event);events.push(event);return event;}};}
it('reuses a durable checkpoint for restricted stage feedback and keeps all subsequent user corrections',()=>{
 const s=fixture();s.add({type:'continuation.start',continuation_id:'run_1',model_call_limit:3,tool_call_limit:1});
 for(let n=1;n<=20;n++)s.add({type:'user.message',text:`Note ${n}`});
 const request=s.add({type:'context.compaction.request',continuation_id:'run_1',through_sequence:12,history_digest:'a'.repeat(64),source_count:12});
 s.add({type:'context.compaction.completed',continuation_id:'run_1',request_event_id:request.event_id,checkpoint:{schema_version:1,through_sequence:12,history_digest:'a'.repeat(64),source_count:12,summary:{schema_version:1,goal:'Film',requirements:['Keep blue coat'],decisions:[],open_items:[],next_steps:[]}}});
 const latest=s.add({type:'user.message',text:'Final correction'});
 const projected=projectCreationContextHistory(s.events,latest.sequence);
 expect(projected.context_checkpoint?.summary.requirements).toEqual(['Keep blue coat']);
 expect(projected.messages.map(message=>message.text)).toEqual(['Note 13','Note 14','Note 15','Note 16','Note 17','Note 18','Note 19','Note 20','Final correction']);
});
it('only projects quotes for the explicitly bound feedback event',()=>{
 const s=fixture();
 const quote={task_session_id:task,sequence:0,sha256:'a'.repeat(64),display_title:'First',role:'user',excerpt:'Private reference',turn:1,archived:false};
 s.add({type:'user.message',text:'Older',history_quotes:[quote]});
 const latest=s.add({type:'user.message',text:'New',history_quotes:[{...quote,excerpt:'Current reference'}]});
 const {messages}=projectCreationContextHistory(s.events,latest.sequence);
 expect(messages[0]).not.toHaveProperty('history_quotes');
 expect(messages[1]?.history_quotes).toEqual([{...quote,excerpt:'Current reference'}]);
 expect(projectCreationContextHistory(s.events).messages.every(row=>!row.history_quotes)).toBe(true);
});
it('requires compaction rather than silently losing older user requirements',()=>{
 const s=fixture();for(let n=0;n<65;n++)s.add({type:'user.message',text:`Requirement ${n}`});
 expect(()=>projectCreationContextHistory(s.events)).toThrow('context_compaction_required');
});
it("folds only repeated adjacent notices and preserves repeated user corrections",()=>{
 const s=fixture();
 for(let n=0;n<65;n++)s.add({type:"control.notice",text:"No change"});
 s.add({type:"user.message",text:"Keep the opening"});
 s.add({type:"user.message",text:"Keep the opening"});
 s.add({type:"control.notice",text:"No change"});
 expect(projectCreationContextHistory(s.events).messages.map(row=>row.text)).toEqual(["No change","Keep the opening","Keep the opening","No change"]);
});
