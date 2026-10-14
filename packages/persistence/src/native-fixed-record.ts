import {AsyncLocalStorage} from "node:async_hooks";
import {DirectoryGuard,type TaskDirectoryReference} from "./atomic-json.js";
import {acquireFixedRecordLease} from "./agent-record-lease.js";
type FixedMode={readonly kind:"publication";readonly taskId:string}|{readonly kind:"project-index"};
interface Writer{write(name:string,value:unknown,createOnly:boolean):Promise<void>}
const context=new AsyncLocalStorage<{key:string;writer:Writer;active:boolean}>();
export function canonicalFixedJson(value:unknown):string{
 if(value===null||typeof value!=="object")return JSON.stringify(value);
 if(Array.isArray(value))return `[${value.map(canonicalFixedJson).join(",")}]`;
 return `{${Object.keys(value).sort().map(key=>`${JSON.stringify(key)}:${canonicalFixedJson((value as Record<string,unknown>)[key])}`).join(",")}}`;
}
/** The original opened directory outlives native's actual close, including failed writes. */
export async function withFixedNativeRecord<T>(root:string,directory:TaskDirectoryReference,mode:FixedMode,operation:(writer:Writer)=>Promise<T>):Promise<T>{
 const key=`${root}\0${directory.path}\0${mode.kind}`;const existing=context.getStore();
 if(existing?.key===key){if(!existing.active)throw Error("record_lease_expired");return operation(existing.writer);}
 const original=await DirectoryGuard.tryOpen(directory.path,directory.identity);if(!original)throw Error("record_identity_changed");
 try{
  const native=await acquireFixedRecordLease({root,namespace:mode.kind==="publication"?"project-output-intents-v2":"project-index-v2",...(mode.kind==="publication"?{taskId:mode.taskId}:{}),directory:original.identityToken(),originalHandle:original.nativeOriginalHandle()});
  const writer:Writer={write:async(name,value,createOnly)=>{
   const allowed=mode.kind==="project-index"?name==="projects.json":(["prepared","committed","retained","reconciled"].some(state=>name===`project-output-intent.${state}.json`)||/^project-output-intent\.observation-00(?:0[1-9]|[1-5][0-9]|6[0-4])\.json$/.test(name))&&createOnly;
   if(!allowed)throw Error("record_authority_invalid");await original.assertStable(true);
   await native.write({name,bytes:Buffer.from(canonicalFixedJson(value)+"\n"),createOnly});await original.assertStable(true);
  }};
  const held={key,writer,active:true};
  try{return await context.run(held,()=>operation(writer));}finally{held.active=false;await native.close();}
 }finally{await original.close();}
}
export async function writeFixedNativeRecord(root:string,directory:TaskDirectoryReference,mode:FixedMode,name:string,value:unknown,createOnly:boolean):Promise<{status:"created"}>{
 await withFixedNativeRecord(root,directory,mode,writer=>writer.write(name,value,createOnly));return {status:"created"};
}
