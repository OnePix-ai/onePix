import {toolReferenceSchema,resourceKindSchema} from "@onepix/domain";
import type {CreationTurnV2} from "@onepix/agent-contracts";
const object=(value:unknown):Record<string,unknown>|undefined=>value!==null&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
/** Bounded original observations needed to use a just-read contract or source handle. */
export class CreationContextReads {
 readonly #recent=new Map<string,CreationTurnV2["observations"][number]>();
 clear():void{this.#recent.clear();}
 accept(observation:CreationTurnV2["observations"][number]):void{
  if(observation.status!=="succeeded")return;
  const output=object(observation.output);let key:string|undefined;
  if(observation.tool.id==="creation.tools.describe"){
   const descriptor=object(output?.descriptor),ref=toolReferenceSchema.safeParse(descriptor?.tool);
   if(ref.success&&object(descriptor?.input_schema)){
    const kind=ref.data.id==="resources.author"&&descriptor?.resource_kind!==undefined?resourceKindSchema.safeParse(descriptor.resource_kind):undefined;
    if(kind&&!kind.success)return;
    key=`schema:${ref.data.id}@${ref.data.version}${kind?.success?`:${kind.data}`:""}`;
   }
  }else if(observation.tool.id==="resources.author.sources"&&Array.isArray(output?.items)){
   const first=object(output.items[0])?.handle;
   if(typeof first==="string"&&/^source_[a-f0-9]{64}$/u.test(first))key=`sources:${first}`;
  }
  if(key===undefined)return;
  this.#recent.delete(key);this.#recent.set(key,structuredClone(observation));
  if(this.#recent.size>8)this.#recent.delete(this.#recent.keys().next().value!);
 }
 operations():readonly string[]{return [...this.#recent.values()].map(value=>value.operation_id);}
 observations():CreationTurnV2["observations"]{return structuredClone([...this.#recent.values()]);}
}
