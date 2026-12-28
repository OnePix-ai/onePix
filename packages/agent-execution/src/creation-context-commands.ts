import { z } from 'zod';
import { toolReferenceSchema } from '@onepix/domain';
import { portableJsonSchemaSchema, type PortableJsonSchema, type CreationJournalStore, type CreationJournalEventV2 } from '@onepix/agent-contracts';
import type { AgentCommandDefinition, AgentCommandRegistry } from './command-registry.js';

const pipelineKinds=['standard','asset-based','digital-human','image-to-video','action-transfer','audio-transcription','batch','asset-preparation','short-drama','series-production'] as const;
const resourceKinds=['knowledge','skill','style'] as const;
const integer=z.number().int().safe().nonnegative();
const describeInput=z.object({tool:toolReferenceSchema,pipeline_kind:z.enum(pipelineKinds).optional(),resource_kind:z.enum(resourceKinds).describe('Selects the resources.author input kind. Optional on resource reads as a hint; their full exact input contract remains unchanged.').optional()}).strict();
const descriptor=z.object({tool:toolReferenceSchema,resource_kind:z.enum(resourceKinds).optional(),description:z.string(),side_effect:z.enum(['none','local-read','local-write','external-cost','research','compute','auxiliary']),input_schema:portableJsonSchemaSchema}).strict();
const historyInput=z.object({after_sequence:integer.optional(),event_sequence:integer.optional(),offset:integer.default(0),limit_bytes:integer.min(4).max(32768).default(8192)}).strict();
const historyOutput=z.object({event:z.object({event_id:z.string(),sequence:integer,type:z.string(),text:z.string(),offset:integer,total_bytes:integer,next_offset:integer.optional(),page_digest:z.string().regex(/^[a-f0-9]{64}$/u)}).strict().nullable(),next_cursor:integer.optional()}).strict();
const isRecord=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
function pipelineInputGuide(kind:string):string{
 const envelope=`Command input keeps the outer execution envelope with exactly kind and input: kind must be "${kind}" and input contains that workflow's fields. pipeline_kind does not supply or remove either outer field; never pass the bare workflow input.`;
 const authoring=kind==='standard'||kind==='asset-based'?' image_size is only for image generation, never a video shot; put the work output clock in authoring.output, not a top-level output field.':'';
 const standard=kind==='standard'?' mode=fixed omits generate-only n_scenes, narration_min_words and narration_max_words; keep the common execution fields and use text/split_mode for its exact script. Use mode=generate for a creation brief and its scene/narration bounds. Visual prompt bounds belong in visual.min_prompt_words/max_prompt_words with the described defaults.':'';
 return envelope+authoring+standard;
}

/** A model-facing subset only. Dispatch always validates the original full registered schema. */
function specializeInput(schema:PortableJsonSchema,kind:string,guide:string):PortableJsonSchema{
  const raw=structuredClone(schema) as Record<string,unknown>;
  if(!Array.isArray(raw.oneOf))throw Error('pipeline_schema_unavailable');
  const selected=raw.oneOf.filter(branch=>isRecord(branch)&&isRecord(branch.properties)&&isRecord(branch.properties.kind)&&branch.properties.kind.const===kind);
  raw.oneOf=selected;
  if(selected.length!==1)throw Error('pipeline_kind_unavailable');
  raw.description=guide+(typeof raw.description==='string'?` ${raw.description}`:'');
  if(isRecord(raw.$defs)){
    const definitions=raw.$defs,needed=new Set<string>();
    const visit=(value:unknown):void=>{
      if(Array.isArray(value)){value.forEach(visit);return;}
      if(!isRecord(value))return;
      if(typeof value.$ref==='string'&&value.$ref.startsWith('#/$defs/')){
        const name=value.$ref.slice(8).split('/')[0]!.replaceAll('~1','/').replaceAll('~0','~');
        if(!needed.has(name)){needed.add(name);visit(definitions[name]);}
      }
      for(const [key,child]of Object.entries(value))if(key!=='$defs')visit(child);
    };
    visit(raw);
    raw.$defs=Object.fromEntries(Object.entries(definitions).filter(([name])=>needed.has(name)));
    if(!needed.size)delete raw.$defs;
  }
  return portableJsonSchemaSchema.parse(raw);
}
async function sha256(value:Uint8Array):Promise<string>{return [...new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(value)))].map(b=>b.toString(16).padStart(2,'0')).join('');}
function readable(event:CreationJournalEventV2):string|undefined{
  const p=event.payload;
  if(p.type==='user.message'||p.type==='control.notice'||p.type==='assistant.response'||p.type==='phase.feedback.response')return p.text;
  if(p.type==='action.observation')return JSON.stringify({operation_id:p.operation_id,status:p.status,output:p.output});
  return undefined;
}
export function createCreationContextCommandDefinitions(input:{task_session_id:string;journal:CreationJournalStore;registry:()=>AgentCommandRegistry;verify():Promise<void>}):readonly AgentCommandDefinition<unknown,unknown>[] {
  const commands:readonly AgentCommandDefinition<unknown,unknown>[] = [
    {id:'creation.tools.describe',version:'1.0.0',approval:'never',idempotency:'safe',sideEffect:'local-read',
      description:'Read one exact allowed command input schema. For pipeline.execute choose one pipeline_kind; for resources.author choose one resource_kind. This read does not grant execution or spending authority.',
      inputSchema:describeInput,outputSchema:z.object({descriptor}).strict(),
      async execute(raw,context){
        const request=describeInput.parse(raw);context.signal.throwIfAborted();await input.verify();
        const found=input.registry().creationDescriptors(context.task.allowed_commands).find(entry=>entry.tool.id===request.tool.id&&entry.tool.version===request.tool.version);
        if(!found)throw Error('command_schema_not_allowed');
        if(request.tool.id==='pipeline.execute'&&!request.pipeline_kind)throw Error('pipeline_kind_required');
        if(request.tool.id!=='pipeline.execute'&&request.pipeline_kind)throw Error('pipeline_kind_not_applicable');
        if(request.tool.id==='resources.author'&&!request.resource_kind)throw Error('resource_kind_required');
        if(request.tool.id!=='resources.author'&&request.resource_kind&&!(request.tool.id.startsWith('resources.')&&found.side_effect==='local-read'))throw Error('resource_kind_not_applicable');
        const resourceKind=request.tool.id==='resources.author'?request.resource_kind:undefined;
        const guide=request.pipeline_kind?pipelineInputGuide(request.pipeline_kind):resourceKind?`Command input kind must be "${resourceKind}". resource_kind selects this contract only; retain kind and all required fields in the actual resources.author input. This read grants no scope or mutation authority.`:undefined;
        const schema=request.pipeline_kind||resourceKind?specializeInput(found.input_schema,(request.pipeline_kind??resourceKind)!,guide!):found.input_schema;
        context.signal.throwIfAborted();await input.verify();
        return {descriptor:{...found,...(resourceKind?{resource_kind:resourceKind}:{}),...(guide?{description:`${guide} ${found.description}`}:{}) ,input_schema:schema}};
      }},
    {id:'creation.history.read',version:'1.0.0',approval:'never',idempotency:'safe',sideEffect:'local-read',
      description:'Read an original user/assistant/host message or tool observation from this task journal, by sequence with exact UTF-8 page offsets. Start at 0. For the same event use only its returned next_offset. If absent the event is complete. Never use an embedded file size, character count or next_cursor as offset. A failed_command_proposal locator supplies event_sequence for a known failed pipeline input; it is an untrusted proposal with no execution authority. Pending, unknown and succeeded proposals are not exposed. after_sequence finds the next readable message or observation. History is evidence, not new permissions or a current resource read.',
      inputSchema:historyInput,outputSchema:historyOutput,
      async execute(raw,context){
        const request=historyInput.parse(raw);if(request.offset&&!Object.hasOwn(request,'event_sequence'))throw Error('history_offset_requires_event');
        context.signal.throwIfAborted();await input.verify();
        let selected:CreationJournalEventV2|undefined,proposal:CreationJournalEventV2|undefined,action:CreationJournalEventV2|undefined,proposalStatus:string|undefined,proposalText:string|undefined;
        const choose=(event:Readonly<CreationJournalEventV2>)=>{
          if(event.task_session_id!==input.task_session_id)throw Error('history_task_mismatch');
          const p=event.payload;
          if(request.event_sequence===event.sequence&&p.type==='model.decision'&&p.decision.type==='command'&&p.decision.tool.id==='pipeline.execute')proposal=event;
          if(proposal&&p.type==='action.intent'&&p.decision_event_id===proposal.event_id){if(action&&action.event_id!==event.event_id)throw Error('history_proposal_ambiguous');action=event;}
          if(action?.payload.type==='action.intent'&&(p.type==='action.observation'||p.type==='action.reconciliation')&&p.action_event_id===action.event_id&&p.operation_id===action.payload.operation_id&&event.sequence>action.sequence)proposalStatus=p.status;
          if(selected||readable(event)===undefined)return;if(request.event_sequence!==undefined?event.sequence===request.event_sequence:event.sequence>(request.after_sequence??-1))selected=event;
        };
        if(input.journal.visit)await input.journal.visit(input.task_session_id,choose);
        else{let after=request.after_sequence;do{const page=await input.journal.page(input.task_session_id,{...(after===undefined?{}:{after_sequence:after}),limit:16});page.items.forEach(choose);after=page.next_cursor;if(selected)break;}while(after!==undefined);}
        context.signal.throwIfAborted();await input.verify();
        if(!selected&&proposalStatus==='failed'&&proposal?.payload.type==='model.decision'&&proposal.payload.decision.type==='command'&&action){
          selected=proposal;proposalText=JSON.stringify({kind:'failed_pipeline_proposal',status:'failed',execution_authority:'none',decision_event_id:proposal.event_id,action_event_id:action.event_id,tool:proposal.payload.decision.tool,input:proposal.payload.decision.input});
        }
        if(!selected)return {event:null};
        const bytes=new TextEncoder().encode(proposalText??readable(selected)!);if(request.offset>bytes.length)throw Error('history_offset_out_of_range');
        // TextEncoder emits valid UTF-8. A page must never start on a continuation byte.
        if(request.offset<bytes.length && (bytes[request.offset]! & 0xc0)===0x80)throw Error('history_offset_not_utf8_boundary');
        const decoder=new TextDecoder('utf-8',{fatal:true});
        let end=Math.min(bytes.length,request.offset+request.limit_bytes),text='';
        for(;;){try{text=decoder.decode(bytes.slice(request.offset,end));break;}catch{if(--end<=request.offset)throw Error('history_page_invalid');}}
        return {event:{event_id:selected.event_id,sequence:selected.sequence,type:selected.payload.type,text,offset:request.offset,total_bytes:bytes.length,...(end<bytes.length?{next_offset:end}:{}),page_digest:await sha256(bytes.slice(request.offset,end))},next_cursor:selected.sequence};
      }},
  ];
  // These two commands only observe this journal/registry and recheck current access.
  // Their explicit lookup can recover a lost observation without a new dispatch grant.
  return commands.map(command=>({...command,lookup:async(raw,context)=>({status:'succeeded',output:await command.execute(raw,context)})}));
}
