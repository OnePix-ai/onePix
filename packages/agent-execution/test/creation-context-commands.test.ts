import { expect, it } from 'vitest';
import { AgentCommandRegistry, type AgentCommandExecutionContext } from '../src/command-registry.js';
import { createPipelineCommandDefinition } from '../src/pipeline-command.js';
import { createCreationContextCommandDefinitions } from '../src/creation-context-commands.js';
import { creationJournalEventSchema, preflightSafeJsonValue } from '@onepix/agent-contracts';
import {createStandardInput,createAssetBasedInput} from '@onepix/application';
import {templateBundleRefSchema} from '@onepix/domain';

const pipeline={id:'pipeline.execute',version:'1.0.0'};
function fixture(payload: unknown = {type:'user.message',text:'保留蓝色外套。'.repeat(20)}){
 let registry:AgentCommandRegistry;
 const event=creationJournalEventSchema.parse({schema_version:2,task_session_id:`task_session_${'a'.repeat(26)}`,event_id:'original_user',sequence:0,timestamp:'2026-10-24T00:00:00Z',document_revision:0,stage:'brief',payload});
 const events=[event];
 const journal={readHead:async()=>undefined,append:async()=>{throw Error('Read only');},page:async()=>({items:events}),visit:async(_id:string,visit:(e:typeof event)=>void)=>{events.forEach(visit);}};
 const commands=createCreationContextCommandDefinitions({task_session_id:event.task_session_id,journal,registry:()=>registry,verify:async()=>{}});
 registry=new AgentCommandRegistry([createPipelineCommandDefinition({start:async()=>{throw Error('Do not execute');}}),...commands]);
 const context={signal:new AbortController().signal,task:{allowed_commands:[pipeline,...commands.map(({id,version})=>({id,version}))]}} as AgentCommandExecutionContext;
 return {registry,commands,context,event,events};
}
it('keeps the exact series contract safe to publish as a durable tool observation',async()=>{
 const {commands,context,event}=fixture(),describe=commands.find(command=>command.id==='creation.tools.describe')!;
 const output=await describe.execute({tool:pipeline,pipeline_kind:'series-production'},context);
 const snapshot=preflightSafeJsonValue(output,{maxSerializedBytes:256*1024,maxArrayItems:4096,maxDepth:64,maxNodes:65536,maxObjectKeys:2048,maxStringBytes:256*1024});
 expect(snapshot.ok,snapshot.ok?'':JSON.stringify(snapshot.issues)).toBe(true);
 expect(creationJournalEventSchema.parse({...event,payload:{type:'action.observation',continuation_id:'series_contract',action_event_id:'describe_action',operation_id:'describe_operation',status:'succeeded',output}}).payload).toMatchObject({status:'succeeded'});
});
it('exposes an explicit read-only history lookup that rechecks current access',async()=>{
 const f=fixture();let allowed=true,checks=0;
 const definitions=createCreationContextCommandDefinitions({task_session_id:f.event.task_session_id,journal:{readHead:async()=>undefined,append:async()=>{throw Error('read only');},page:async()=>({items:[f.event]})},registry:()=>f.registry,verify:async()=>{checks++;if(!allowed)throw Error('read_access_revoked');}});
 const read=definitions.find(command=>command.id==='creation.history.read')!;
 expect(read.lookup).toBeDefined();expect(await read.lookup!({event_sequence:0,offset:0,limit_bytes:4096},f.context)).toMatchObject({status:'succeeded',output:{event:{event_id:f.event.event_id}}});expect(checks).toBeGreaterThan(0);
 allowed=false;await expect(read.lookup!({event_sequence:0,offset:0,limit_bytes:4096},f.context)).rejects.toThrow('read_access_revoked');
});
it('publishes metadata first and retrieves only a requested pipeline schema without weakening dispatch validation',async()=>{
 const {registry,commands,context}=fixture();
 const full=registry.creationDescriptors([pipeline])[0]!;
 const metadata=registry.creationDescriptors(context.task.allowed_commands,{defer_large_schemas:true,inline_schema_budget_bytes:0}).find(row=>row.tool.id===pipeline.id)!;
 expect(metadata.schema_state).toBe('deferred');
 expect(JSON.stringify(metadata).length).toBeLessThan(4000);
 const describe=commands.find(command=>command.id==='creation.tools.describe')!;
 const result=await describe.execute({tool:pipeline,pipeline_kind:'standard'},context) as {descriptor:{input_schema:{oneOf:{properties:{kind:{const:string}}}[]}}};
 expect(result.descriptor.input_schema.oneOf.map(branch=>branch.properties.kind.const)).toEqual(['standard']);
 expect(registry.creationDescriptors([pipeline])[0]).toEqual(full);
 expect(JSON.stringify(result).length).toBeLessThan(JSON.stringify(full).length/2);
 expect(()=>registry.validateInput(pipeline,{kind:'standard',input:{}})).toThrow();
 await expect(describe.execute({tool:{id:'secret.command',version:'1.0.0'}},context)).rejects.toThrow();
});
it.each(['standard','asset-based'] as const)('keeps the %s describe envelope explicit and rejects the bare workflow input',async kind=>{
 const {registry,commands,context}=fixture(),describe=commands.find(command=>command.id==='creation.tools.describe')!;
 const result=await describe.execute({tool:pipeline,pipeline_kind:kind},context) as {descriptor:{description:string;input_schema:{description:string;oneOf:{required:string[];properties:{kind:{const:string};input:unknown}}[]}}};
 expect(result.descriptor.description).toContain('outer execution envelope');
 expect(result.descriptor.description).toContain(`kind must be "${kind}"`);
 expect(result.descriptor.input_schema.description).toContain('pipeline_kind does not supply or remove');
 expect(result.descriptor.description).toContain('image_size is only for image generation');
 expect(result.descriptor.description).toContain('authoring.output');
 if(kind==='standard')expect(result.descriptor.description).toContain('fixed omits generate-only n_scenes, narration_min_words and narration_max_words');
 expect(result.descriptor.input_schema.oneOf[0]!.required).toEqual(expect.arrayContaining(['kind','input']));
 expect(result.descriptor.input_schema.oneOf[0]!.properties.kind.const).toBe(kind);
 const selection={profile_id:`provider_profile_${'a'.repeat(26)}`,provider_id:'fixture-provider',model_id:'fixture-model'},template=templateBundleRefSchema.parse({id:'onepix.640x360.envelope-test',version:'1.0.0',digest:'f'.repeat(64)});
 const common={schema_version:2 as const,text_selection:selection,authoring:{schema_version:1 as const,narration:false,visual_kind:'image' as const}};
 const input=kind==='standard'?createStandardInput({...common,mode:'fixed',text:'A real creation brief',visual:selection},{defaultTemplate:template}):createAssetBasedInput({...common,analysis_selection:selection,assets:[{display_name:'reference.png',kind:'image',resource:{schema_version:1,id:`res_${'a'.repeat(26)}`,task_id:'task_envelope',digest:'a'.repeat(64)}}]},{defaultTemplate:template});
 expect(registry.validateInput(pipeline,{kind,input})).toEqual({kind,input});
 expect(()=>registry.validateInput(pipeline,input)).toThrow();
 expect(()=>registry.validateInput(pipeline,{kind,...input})).toThrow();
 if(kind==='standard')expect(()=>registry.validateInput(pipeline,{kind,input:{...input,n_scenes:1,narration_min_words:5,narration_max_words:10}})).toThrow();
 expect(()=>registry.validateInput(pipeline,{kind,input:{...input,authoring:{...input.authoring,visual_kind:'video',shots:[{id:'video_shot',visual_kind:'video',image_size:{width:640,height:360}}]}}})).toThrow();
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
 const complete=await read.execute({event_sequence:0,limit_bytes:1024},context);
 expect(complete).not.toHaveProperty('event.next_offset');
 expect(read.description).toContain('next_offset');
 await expect(read.execute({event_sequence:0,offset:1},context)).rejects.toThrow('history_offset_not_utf8_boundary');
 await expect(read.execute({event_sequence:0,offset:64},context)).rejects.toThrow('history_offset_not_utf8_boundary');
 await expect(read.execute({event_sequence:0,offset:421},context)).rejects.toThrow('history_offset_out_of_range');
});

it('recovers original stage feedback replies by exact sequence and sequential history reads', async () => {
 const {commands,context,event}=fixture({type:'phase.feedback.response',continuation_id:'run_1',request_event_id:'stage_request',decision_event_id:'stage_decision',text:'Updated the blue-coat shot.',verified_previews:[]});
 const read=commands.find(command=>command.id==='creation.history.read')!;
 for(const input of [{event_sequence:0},{}]){
  const result=await read.execute(input,context) as {event:{event_id:string;sequence:number;type:string;text:string;offset:number;total_bytes:number}};
  expect(result.event).toMatchObject({event_id:event.event_id,sequence:0,type:'phase.feedback.response',text:'Updated the blue-coat shot.',offset:0,total_bytes:27});
 }
});

it.each(['failed','unknown','running','succeeded'] as const)('pages only a known failed original pipeline proposal, outcome=%s',async status=>{
 const {commands,context,event,events}=fixture(),original={kind:'short-drama',input:{invariants:'保留完整原文。'.repeat(1000)}},run={continuation_id:'original-run'};
 const add=(sequence:number,payload:unknown)=>events.push(creationJournalEventSchema.parse({...event,event_id:`event:${sequence}`,sequence,payload}));
 add(1,{type:'model.decision',...run,request_event_id:'request-original',decision:{schema_version:2,type:'command',assistant_message:'Prepare original assets',tool:pipeline,input:original}});
 add(2,{type:'action.intent',...run,decision_event_id:'event:1',operation_id:'original-operation'});
 const read=commands.find(command=>command.id==='creation.history.read')!;
 expect(await read.execute({event_sequence:1},context)).toEqual({event:null});
 add(3,{type:'action.observation',...run,action_event_id:'event:2',operation_id:'original-operation',status,output:{reason:'creation_continuity_native:invariants_missing'}});
 const first=await read.execute({event_sequence:1,limit_bytes:64},context) as {event:null|{text:string;offset:number;next_offset?:number;total_bytes:number;page_digest:string};next_cursor?:number};
 if(status!=='failed'){expect(first).toEqual({event:null});return;}
 expect(first.event).not.toBeNull();let text='',page=first.event!;
 for(;;){text+=page.text;expect(page.page_digest).toMatch(/^[a-f0-9]{64}$/u);if(page.next_offset===undefined)break;page=(await read.execute({event_sequence:1,offset:page.next_offset,limit_bytes:32768},context) as typeof first).event!;}
 expect(JSON.parse(text)).toEqual({kind:'failed_pipeline_proposal',status:'failed',execution_authority:'none',decision_event_id:'event:1',action_event_id:'event:2',tool:pipeline,input:original});
 expect(first.next_cursor).toBe(1);expect(events).toHaveLength(4);
 // A different action's failure cannot authenticate this proposal.
 events[3]=creationJournalEventSchema.parse({...events[3],payload:{...events[3]!.payload,action_event_id:'another-action'}});
 expect(await read.execute({event_sequence:1},context)).toEqual({event:null});
});
