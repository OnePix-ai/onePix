import { expect, it } from 'vitest';
import { AgentCommandRegistry, type AgentCommandExecutionContext } from '../src/command-registry.js';
import { createPipelineCommandDefinition } from '../src/pipeline-command.js';
import { createCreationContextCommandDefinitions } from '../src/creation-context-commands.js';
import { creationJournalEventSchema } from '@onepix/agent-contracts';

const pipeline={id:'pipeline.execute',version:'1.0.0'};
function fixture(payload: unknown = {type:'user.message',text:'保留蓝色外套。'.repeat(20)}){
 let registry:AgentCommandRegistry;
 const event=creationJournalEventSchema.parse({schema_version:2,task_session_id:`task_session_${'a'.repeat(26)}`,event_id:'original_user',sequence:0,timestamp:'2026-10-24T00:00:00Z',document_revision:0,stage:'brief',payload});
 const journal={readHead:async()=>undefined,append:async()=>{throw Error('Read only');},page:async()=>({items:[event]}),visit:async(_id:string,visit:(e:typeof event)=>void)=>{visit(event);}};
 const commands=createCreationContextCommandDefinitions({task_session_id:event.task_session_id,journal,registry:()=>registry,verify:async()=>{}});
 registry=new AgentCommandRegistry([createPipelineCommandDefinition({start:async()=>{throw Error('Do not execute');}}),...commands]);
 const context={signal:new AbortController().signal,task:{allowed_commands:[pipeline,...commands.map(({id,version})=>({id,version}))]}} as AgentCommandExecutionContext;
 return {registry,commands,context,event};
}
it('publishes metadata first and retrieves only a requested pipeline schema without weakening dispatch validation',async()=>{
 const {registry,commands,context}=fixture();
 const full=registry.creationDescriptors([pipeline])[0]!;
 const metadata=registry.creationDescriptors([pipeline],{defer_large_schemas:true})[0]!;
 expect(metadata.schema_state).toBe('deferred');
 expect(JSON.stringify(metadata).length).toBeLessThan(4000);
 const describe=commands.find(command=>command.id==='creation.tools.describe')!;
 const result=await describe.execute({tool:pipeline,pipeline_kind:'standard'},context) as {descriptor:{input_schema:{oneOf:{properties:{kind:{const:string}}}[]}}};
 expect(result.descriptor.input_schema.oneOf.map(branch=>branch.properties.kind.const)).toEqual(['standard']);
 expect(JSON.stringify(result).length).toBeLessThan(JSON.stringify(full).length/2);
 expect(()=>registry.validateInput(pipeline,{kind:'standard',input:{}})).toThrow();
 await expect(describe.execute({tool:{id:'secret.command',version:'1.0.0'}},context)).rejects.toThrow();
});
it('reads exact original UTF-8 history pages with source identity and continuation offsets',async()=>{
 const {commands,context,event}=fixture();
 const read=commands.find(command=>command.id==='creation.history.read')!;
 const first=await read.execute({event_sequence:0,limit_bytes:64},context) as {event:{event_id:string;text:string;next_offset:number;total_bytes:number;page_digest:string}};
 expect(first.event.event_id).toBe('original_user');
 expect(first.event.text).toBe('保留蓝色外套。保留蓝色外套。保留蓝色外套。');
 expect(first.event.next_offset).toBe(63);
 const next=await read.execute({event_sequence:0,offset:first.event.next_offset,limit_bytes:64},context) as typeof first;
 expect(next.event.text).toBe(first.event.text);
 expect(first.event.total_bytes).toBe(420);
 expect(first.event.page_digest).toMatch(/^[a-f0-9]{64}$/u);
 expect(event.payload).toMatchObject({text:'保留蓝色外套。'.repeat(20)});
 await expect(read.execute({event_sequence:0,offset:1},context)).rejects.toThrow();
});

it('recovers original stage feedback replies by exact sequence and sequential history reads', async () => {
 const {commands,context,event}=fixture({type:'phase.feedback.response',continuation_id:'run_1',request_event_id:'stage_request',decision_event_id:'stage_decision',text:'Updated the blue-coat shot.',verified_previews:[]});
 const read=commands.find(command=>command.id==='creation.history.read')!;
 for(const input of [{event_sequence:0},{}]){
  const result=await read.execute(input,context) as {event:{event_id:string;sequence:number;type:string;text:string;offset:number;total_bytes:number}};
  expect(result.event).toMatchObject({event_id:event.event_id,sequence:0,type:'phase.feedback.response',text:'Updated the blue-coat shot.',offset:0,total_bytes:27});
 }
});
