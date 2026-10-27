import { NativeRootAcquisitionUnavailable, nativeFileIdentitySchema, type NativeFileIdentity } from "@onepix/domain";
import { constants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { z } from "zod";
import type { NativeFsGuardResolver, ResolvedNativeFsGuardChild } from "./resolver.js";
const observation = z.object({schema_version:z.literal(2),type:z.enum(["opened","verified"]),root_identity:nativeFileIdentitySchema,identity:nativeFileIdentitySchema,byte_count:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),sha256:z.string().regex(/^[a-f0-9]{64}$/u).nullable()}).strict();
const entryObservation=z.object({schema_version:z.literal(2),type:z.literal("entry"),name:z.string().min(1).max(255),entry_kind:z.enum(["file","directory"]),identity:nativeFileIdentitySchema,byte_count:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)}).strict();
const frameSchema=z.union([observation,entryObservation,z.object({schema_version:z.literal(2),type:z.literal("continuity"),root_identity:nativeFileIdentitySchema,digest:z.string().regex(/^[a-f0-9]{64}$/u)}).strict(),z.object({schema_version:z.literal(2),type:z.literal("chunk"),offset:z.number().int().nonnegative(),data_base64:z.string().max(349528)}).strict(),z.object({schema_version:z.literal(2),type:z.literal("released")}).strict(),z.object({schema_version:z.literal(2),type:z.literal("error"),code:z.string().max(64)}).strict()]);
type Frame=z.infer<typeof frameSchema>;
type Observation=z.infer<typeof observation>;
export interface NativeSourceReader {
 readonly identity:NativeFileIdentity; readonly rootIdentity:NativeFileIdentity; readonly size:number; readonly sha256:string;
 read(buffer:Uint8Array,offset:number,length:number,position:number):Promise<{bytesRead:number}>;
 stat():Promise<{identity:NativeFileIdentity;nlink:1;size:number;isFile():true}>;
 verify():Promise<void>;
}
export interface NativeSourceOpenRequest {root:string;rootIdentity:NativeFileIdentity;relativePath:string;original:FileHandle;maxBytes:number;signal?:AbortSignal}
/** Main/shared host only. All callbacks finish before the original child and original FileHandle close. */
export class NativeSourceClient {
 readonly #identity=Object.freeze({});
 readonly #starts=new Set<Promise<unknown>>();
 readonly #sessions=new Set<SourceSession>();
 #closing=false;
 #dispose:Promise<void>|undefined;
 dispose():Promise<void>{
  if(this.#dispose)return this.#dispose;
  this.#closing=true;
  const closes=Promise.allSettled([...this.#sessions].map(session=>session.close()));
  this.#dispose=(async()=>{
   await Promise.allSettled([...this.#starts]);
   const results=[...await closes,...await Promise.allSettled([...this.#sessions].map(session=>session.close()))];
   const errors=results.flatMap(result=>result.status==="rejected"?[result.reason]:[]);
   if(errors.length)throw new AggregateError(errors,"source_cleanup_failed");
  })();
  return this.#dispose;
 }
 constructor(private readonly resolver:Pick<NativeFsGuardResolver,"resolveForClient"|"launchForClient">){}
 async root(path:string,expected?:NativeFileIdentity):Promise<NativeFileIdentity>{
  let handle:FileHandle;
  try{handle=await open(path,constants.O_RDONLY|(constants.O_DIRECTORY??0)|(constants.O_NOFOLLOW??0));}
  catch(error){if(expected!==undefined&&(error as NodeJS.ErrnoException)?.code==="ENOENT")throw new NativeRootAcquisitionUnavailable("missing");throw error;}
  try{return await this.#withSession(path,handle,undefined,expected,0,new AbortController().signal,async(_session,opened)=>opened.identity);}
  catch(error){
   if(expected!==undefined&&error instanceof NativeSourceReplyError){
    if(error.code==="source_identity_changed")throw new NativeRootAcquisitionUnavailable("identity-changed");
    if(error.code==="source_root_missing")throw new NativeRootAcquisitionUnavailable("missing");
   }throw error;
  }finally{await handle.close();}
 }
 /** Read-only continuity evidence; the caller must first pin the current native root. */
 async rootContinuity(path:string,expected:NativeFileIdentity):Promise<string|undefined>{
  const handle=await open(path,constants.O_RDONLY|(constants.O_DIRECTORY??0)|(constants.O_NOFOLLOW??0));
  try{return await this.#withSession(path,handle,undefined,expected,0,new AbortController().signal,async session=>{
   const frame=await session.exchange({schema_version:2,type:"continuity"});
   if(frame.type!=="continuity"||frame.root_identity!==expected)throw Error("source_protocol_invalid");
   return frame.digest;
  });}catch(error){
   if(error instanceof NativeSourceReplyError&&error.code==="source_continuity_unavailable")return undefined;
   throw error;
  }finally{await handle.close();}
 }
 async inspect(request:Omit<NativeSourceOpenRequest,"maxBytes"|"relativePath">&{relativePath?:string;kind:"file"|"directory"}):Promise<NativeFileIdentity>{
  const reader=await this.openMetadata(request);try{await reader.verify();return reader.identity;}finally{await reader.close();}
 }
 async openMetadata(request:Omit<NativeSourceOpenRequest,"maxBytes"|"relativePath">&{relativePath?:string;kind:"file"|"directory"}):Promise<{identity:NativeFileIdentity;entry(name:string,kind:"file"|"directory"):Promise<{identity:NativeFileIdentity;size:number}>;verify():Promise<void>;close():Promise<void>}>{
  const {session,opened}=await this.#start(request.root,request.original,request.relativePath,request.rootIdentity,0,request.signal??new AbortController().signal,{metadata_only:true,entry_kind:request.kind});
  return {identity:opened.identity,entry:async(name,kind)=>{
   if(request.kind!=="directory"||name.includes("/")||name.includes("\\"))throw Error("source_authority_invalid");
   const entry=await session.exchange({schema_version:2,type:"entry",name,entry_kind:kind});if(entry.type!=="entry"||entry.name!==name||entry.entry_kind!==kind)throw Error("source_protocol_invalid");return{identity:entry.identity,size:entry.byte_count};
  },verify:async()=>{const final=await session.exchange({schema_version:2,type:"verify"});if(final.type!=="verified"||final.identity!==opened.identity||final.root_identity!==opened.root_identity||final.byte_count!==opened.byte_count||final.sha256!==null)throw Error("source_identity_changed");},close:()=>session.close()};
 }
 async withFile<T>(request:NativeSourceOpenRequest,operation:(reader:NativeSourceReader)=>Promise<T>):Promise<T>{
  const reader=await this.openFile(request);try{const result=await operation(reader);await reader.verify();return result;}finally{await reader.close();}
 }
 async openFile(request:NativeSourceOpenRequest):Promise<NativeSourceReader & {close():Promise<void>}>{
  const {session,opened}=await this.#start(request.root,request.original,request.relativePath,request.rootIdentity,request.maxBytes,request.signal??new AbortController().signal);
  try {
   if(opened.sha256===null)throw Error("source_protocol_invalid");
   const verify=async()=>{const current=await session.exchange({schema_version:2,type:"verify"});if(current.type!=="verified"||current.identity!==opened.identity||current.root_identity!==opened.root_identity||current.byte_count!==opened.byte_count||current.sha256!==opened.sha256)throw Error("source_identity_changed");};
   return {identity:opened.identity,rootIdentity:opened.root_identity,size:opened.byte_count,sha256:opened.sha256,
    async read(buffer,offset,length,position){
     if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(length)||length<0||offset+length>buffer.byteLength||!Number.isSafeInteger(position)||position<0||position>opened.byte_count)throw Error("source_read_invalid");
     const count=Math.min(length,opened.byte_count-position,262144);if(count===0)return{bytesRead:0};
     const reply=await session.exchange({schema_version:2,type:"read",offset:position,length:count});
     if(reply.type!=="chunk"||reply.offset!==position)throw Error("source_protocol_invalid");
     const bytes=Buffer.from(reply.data_base64,"base64");if(bytes.length!==count||bytes.toString("base64")!==reply.data_base64)throw Error("source_protocol_invalid");buffer.set(bytes,offset);return{bytesRead:count};
    },async stat(){return{identity:opened.identity,nlink:1,size:opened.byte_count,isFile:()=>true};},verify,close:()=>session.close()};
  }catch(error){await session.close();throw error;}
 }
 async #withSession<T>(root:string,original:FileHandle,path:string|undefined,expected:NativeFileIdentity|undefined,maxBytes:number,signal:AbortSignal,operation:(session:SourceSession,opened:Observation)=>Promise<T>):Promise<T>{
  const {session,opened}=await this.#start(root,original,path,expected,maxBytes,signal);
  try{return await operation(session,opened);}finally{await session.close();}
 }
 #start(root:string,original:FileHandle,path:string|undefined,expected:NativeFileIdentity|undefined,maxBytes:number,signal:AbortSignal,metadata?:{metadata_only:true;entry_kind:"file"|"directory"}):Promise<{session:SourceSession;opened:Observation}>{
  if(this.#closing)return Promise.reject(Error("source_closed"));
  const pending=this.#acquire(root,original,path,expected,maxBytes,signal,metadata);
  this.#starts.add(pending);
  void pending.then(()=>this.#starts.delete(pending),()=>this.#starts.delete(pending));
  return pending;
 }
 async #acquire(root:string,original:FileHandle,path:string|undefined,expected:NativeFileIdentity|undefined,maxBytes:number,signal:AbortSignal,metadata?:{metadata_only:true;entry_kind:"file"|"directory"}):Promise<{session:SourceSession;opened:Observation}>{
  signal.throwIfAborted();if(!isAbsolute(root)||!Number.isSafeInteger(maxBytes)||maxBytes<0||maxBytes>1073741824)throw Error("source_authority_invalid");
  if(expected!==undefined)nativeFileIdentitySchema.parse(expected);
  const authority=await this.resolver.resolveForClient(this.#identity);
  if(this.#closing)throw Error("source_closed");
  signal.throwIfAborted();
  const child=await this.resolver.launchForClient(authority,this.#identity,{argv:["source","--lease-root",dirname(root),"--project-root",root],originalHandle:original,options:{detached:false,env:{LANG:"C.UTF-8",LC_ALL:"C.UTF-8"},shell:false,stdio:["pipe","pipe","pipe"],windowsHide:true}});
  const session=new SourceSession(child,signal,()=>this.#sessions.delete(session));
  this.#sessions.add(session);
  try{if(this.#closing)throw Error("source_closed");const frame=await session.exchange({schema_version:2,type:"open",root_identity:expected??null,path:path??null,max_bytes:maxBytes,...metadata});if(frame.type!=="opened"||(expected!==undefined&&frame.root_identity!==expected))throw Error("source_protocol_invalid");return {session,opened:frame};}
  catch(error){await session.close();throw error;}
 }
}
class NativeSourceReplyError extends Error {readonly code:string;constructor(code:string){super(code);this.code=code;this.name="NativeSourceReplyError";}}
class SourceSession {
 #buffer=Buffer.alloc(0);#error:Error|undefined;#waiter:{resolve:(frame:Frame)=>void;reject:(error:Error)=>void}|undefined;#closed=false;#close:Promise<void>|undefined;
 readonly #heartbeat:ReturnType<typeof setInterval>;readonly #deadline:ReturnType<typeof setTimeout>;readonly #abort:()=>void;
 constructor(private readonly child:ResolvedNativeFsGuardChild,private readonly signal:AbortSignal,private readonly onClose:()=>void){
  this.#abort=()=>this.#fail(Error("source_cancelled"));signal.addEventListener("abort",this.#abort,{once:true});
  this.#deadline=setTimeout(()=>this.#fail(Error("source_timeout")),600000);
  this.#heartbeat=setInterval(()=>{if(!this.#closed&&!this.#error)this.child.input.write('{"schema_version":2,"type":"keepalive"}\n');},500);this.#heartbeat.unref();
  child.output.on("data",(bytes:Buffer)=>{this.#buffer=Buffer.concat([this.#buffer,bytes]);if(this.#buffer.length>400000){this.#fail(Error("source_output_limit"));return;}let end:number;while((end=this.#buffer.indexOf(10))>=0){const line=this.#buffer.subarray(0,end);this.#buffer=this.#buffer.subarray(end+1);try{const frame=frameSchema.parse(JSON.parse(line.toString("utf8")));if(frame.type==="error")throw new NativeSourceReplyError(frame.code);const waiter=this.#waiter;if(!waiter)throw Error("source_protocol_invalid");this.#waiter=undefined;waiter.resolve(frame);}catch(error){this.#fail(error instanceof Error?error:Error("source_protocol_invalid"));}}});
  child.input.on("error",()=>this.#fail(Error("source_helper_lost")));child.output.on("error",()=>this.#fail(Error("source_helper_lost")));child.output.on("end",()=>{if(!this.#closed)this.#fail(Error("source_helper_lost"));});
  let stderr=0;child.stderr.on("data",(bytes:Buffer)=>{stderr+=bytes.length;if(stderr>65536)this.#fail(Error("source_output_limit"));});
 }
 #fail(error:Error){this.#error??=error;clearInterval(this.#heartbeat);this.#waiter?.reject(this.#error);this.#waiter=undefined;this.child.kill("SIGTERM");}
 exchange(value:unknown):Promise<Frame>{this.signal.throwIfAborted();if(this.#error)throw this.#error;if(this.#closed||this.#waiter)throw Error("source_protocol_invalid");const wire=JSON.stringify(value)+"\n";if(Buffer.byteLength(wire)>65536)throw Error("source_input_limit");return new Promise((resolve,reject)=>{this.#waiter={resolve,reject};this.child.input.write(wire);});}
 close():Promise<void>{this.#close??=this.#join();return this.#close;}
 async #join(){this.#closed=true;clearInterval(this.#heartbeat);clearTimeout(this.#deadline);this.signal.removeEventListener("abort",this.#abort);this.#waiter?.reject(Error("source_closed"));this.#waiter=undefined;this.child.input.end();const timer=setTimeout(()=>this.child.kill("SIGKILL"),1000);try{await this.child.waitForClose();}finally{clearTimeout(timer);this.onClose();}}
}
