import { z } from 'zod';
import { taskSessionIdSchema } from '@onepix/domain';

const integer=z.number().int().safe().nonnegative();
const id=z.string().min(1).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/u);
const text=(max:number)=>z.string().max(max).refine(value=>new TextEncoder().encode(value).byteLength<=max,'Context text exceeds UTF-8 budget');
export const creationContextSummarySchema=z.object({
  schema_version:z.literal(1),goal:text(2048),requirements:z.array(text(1024)).max(64),
  decisions:z.array(text(1024)).max(32),open_items:z.array(text(1024)).max(32),next_steps:z.array(text(1024)).max(16),
}).strict().refine(value=>new TextEncoder().encode(JSON.stringify(value)).byteLength<=16*1024,'Summary exceeds aggregate budget');
export const creationContextCheckpointSchema=z.object({
  schema_version:z.literal(1),through_sequence:integer,history_digest:z.string().regex(/^[a-f0-9]{64}$/u),
  source_count:integer.min(1),summary:creationContextSummarySchema,
  quoted_constraints:z.array(z.object({event_id:id,sequence:integer,offset:integer,text:text(8192)}).strict()).max(512).optional(),
}).strict().superRefine((value,context)=>{
  const quotes=value.quoted_constraints??[];
  if(quotes.some(quote=>quote.sequence>value.through_sequence)||new TextEncoder().encode(JSON.stringify(quotes)).byteLength>32*1024)context.addIssue({code:'custom',message:'Quoted constraints exceed checkpoint scope or budget'});
});
export const creationContextSourceSchema=z.object({event_id:id,sequence:integer,role:z.enum(['user','assistant','control']),text:text(256*1024)}).strict();
export const creationContextCompactionInputSchema=z.object({
  schema_version:z.literal(1),task_session_id:taskSessionIdSchema,previous_checkpoint:creationContextCheckpointSchema.optional(),
  entries:z.array(creationContextSourceSchema).min(1).max(128),
}).strict().superRefine((value,context)=>{
  if(value.entries.some((entry,index)=>entry.sequence<=(index?value.entries[index-1]!.sequence:value.previous_checkpoint?.through_sequence??-1))||new Set(value.entries.map(e=>e.event_id)).size!==value.entries.length)context.addIssue({code:'custom',message:'Context sources must be unique and ordered after the checkpoint'});
  if(new TextEncoder().encode(JSON.stringify(value)).byteLength>192*1024)context.addIssue({code:'custom',message:'Compaction input exceeds aggregate budget'});
});
export type CreationContextSummaryV1=z.infer<typeof creationContextSummarySchema>;
export type CreationContextCheckpointV1=z.infer<typeof creationContextCheckpointSchema>;
export type CreationContextCompactionInputV1=z.infer<typeof creationContextCompactionInputSchema>;
