import {constants} from "node:fs";
import {createHash} from "node:crypto";
import {lstat,open,opendir,realpath} from "node:fs/promises";
import {join,resolve} from "node:path";
import {Worker} from "node:worker_threads";
import {z} from "zod";
import {documentExtractionRequestSchema,documentExtractionResultSchema,type DocumentExtractionPort,type DocumentExtractionRequest,type DocumentExtractionResult} from "@onepix/application";
const manifestSchema=z.object({schema_version:z.literal(1),target:z.string(),node_major:z.literal(24),packages:z.array(z.object({name:z.string(),version:z.string(),integrity:z.string().regex(/^sha512-/u)}).strict()).length(5),files:z.array(z.object({path:z.string().regex(/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/u).refine(value=>!value.split("/").some(part=>part===".."||part===".")),sha256:z.string().regex(/^[a-f0-9]{64}$/u),bytes:z.number().int().positive().max(100*1024*1024)}).strict()).max(1024)}).strict();
export type DocumentWorkerEvent={event:"launch";thread_id:number}|{event:"exit";thread_id:number;code:number}|{event:"diagnostic";text:string};
const runtimeRootFiles=new Set(["worker.mjs", "style-worker.mjs", "pdf.mjs","pdf.worker.mjs","canvas.node","canvas.cjs","mammoth.cjs","xml.cjs"]);
const runtimeDirectories=new Set(["cmaps","standard_fonts","wasm"]);
const runtimeAssetPath=/^(?:cmaps\/[A-Za-z0-9_.-]+\.bcmap|cmaps\/LICENSE|standard_fonts\/(?:[A-Za-z0-9_.-]+\.(?:pfb|ttf)|LICENSE_[A-Z_]+)|wasm\/(?:[A-Za-z0-9_.-]+\.(?:wasm|js)|LICENSE_[A-Z0-9_]+))$/u;
/** Matches the closed shipping tree; setup is part of the original worker deadline. */
export async function verifyDocumentRuntime(directory:string,signal:AbortSignal,absoluteDeadline=Date.now()+30000){
 const deadline=Math.min(absoluteDeadline,Date.now()+30000);
 const check=()=>{signal.throwIfAborted();if(!Number.isFinite(deadline)||Date.now()>=deadline)throw Error("document_worker_timeout");};
 check();const root=await realpath(directory);check();if(root!==resolve(directory))throw Error("document_runtime_symlink");
 const read=async(path:string,maximum:number,collect=false)=>{
  check();if(await realpath(path)!==path)throw Error("document_runtime_symlink");check();
  const handle=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
  try{
   check();const before=await handle.stat();if(!before.isFile()||before.nlink!==1||before.size<=0||before.size>maximum)throw Error(collect?"document_runtime_manifest_limit":"document_runtime_digest_mismatch");
   const hash=createHash("sha256"),chunks:Buffer[]=[],buffer=Buffer.alloc(Math.min(65536,before.size));let bytes=0;
   while(bytes<before.size){check();const part=await handle.read(buffer,0,Math.min(buffer.length,before.size-bytes),bytes);check();if(!part.bytesRead)throw Error("document_runtime_file_changed");const content=buffer.subarray(0,part.bytesRead);hash.update(content);if(collect)chunks.push(Buffer.from(content));bytes+=part.bytesRead;}
   const after=await handle.stat();check();if(after.dev!==before.dev||after.ino!==before.ino||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs||after.nlink!==1)throw Error("document_runtime_file_changed");
   return {bytes,digest:hash.digest("hex"),data:collect?Buffer.concat(chunks,bytes):undefined};
  }finally{await handle.close();}
 };
 const manifest=manifestSchema.parse(JSON.parse((await read(join(root,"manifest.json"),1048576,true)).data!.toString("utf8")));check();
 if(manifest.target!==`${process.platform}-${process.arch}`||Number(process.versions.node.split(".")[0])<manifest.node_major)throw Error("document_runtime_target_mismatch");
 const nativeName=`@napi-rs/canvas-${process.platform}-${process.arch}${process.platform==="win32"?"-msvc":process.platform==="linux"?"-gnu":""}`;
 const expected={[nativeName]:"1.0.9","pdfjs-dist":"6.3.289",mammoth:"1.13.0","@napi-rs/canvas":"1.0.9","@xmldom/xmldom":"0.8.15"};
 for(const [name,version] of Object.entries(expected))if(manifest.packages.filter(value=>value.name===name&&value.version===version).length!==1)throw Error("document_runtime_package_mismatch");
 const names=new Set<string>();let total=0;
 for(const file of manifest.files){check();if(names.has(file.path)||!runtimeRootFiles.has(file.path)&&!runtimeAssetPath.test(file.path))throw Error("document_runtime_unlisted_asset");names.add(file.path);total+=file.bytes;if(total>256*1024*1024)throw Error("document_runtime_tree_limit");}
 for(const name of runtimeRootFiles)if(!names.has(name))throw Error("document_runtime_asset_missing");
 for(const name of runtimeDirectories)if(![...names].some(path=>path.startsWith(name+"/")))throw Error("document_runtime_asset_missing");
 let entries=0;const found=new Set<string>();
 const scan=async(directory:string,prefix:string):Promise<void>=>{check();for await(const entry of await opendir(directory)){check();if(++entries>1030)throw Error("document_runtime_tree_limit");const name=prefix+entry.name,path=join(directory,entry.name),metadata=await lstat(path);check();if(metadata.isSymbolicLink()||await realpath(path)!==path)throw Error("document_runtime_symlink");check();if(metadata.isDirectory()){if(prefix||!runtimeDirectories.has(name))throw Error("document_runtime_unlisted_asset");await scan(path,name+"/");}else if(name!=="manifest.json"){if(!metadata.isFile()||!names.has(name))throw Error("document_runtime_unlisted_asset");found.add(name);}}};
 await scan(root,"");if(found.size!==names.size)throw Error("document_runtime_asset_missing");
 for(const file of manifest.files){
  const observed=await read(join(root,file.path),file.bytes);
  if(observed.bytes!==file.bytes||observed.digest!==file.sha256)throw Error("document_runtime_digest_mismatch",{cause:{schema_version:1,path:file.path,expected:{bytes:file.bytes,sha256:file.sha256},observed:{bytes:observed.bytes,sha256:observed.digest}}});
 }
 check();return root;
}
export class UtilityDocumentExtraction implements DocumentExtractionPort {
 constructor(readonly runtimeRoot:string,readonly observe?:(event:DocumentWorkerEvent)=>void){}
 async extract(raw:DocumentExtractionRequest,signal:AbortSignal):Promise<DocumentExtractionResult>{
  const request=documentExtractionRequestSchema.parse(raw),started=Date.now(),root=await verifyDocumentRuntime(this.runtimeRoot,signal,started+request.timeout_ms);signal.throwIfAborted();
  const remaining=request.timeout_ms-(Date.now()-started);if(remaining<=0)throw Error("document_worker_timeout");
  return new Promise((resolveResult,reject)=>{
   const worker=new Worker(join(root,"worker.mjs"),{workerData:request,execArgv:[],env:{DISABLE_SYSTEM_FONTS_LOAD:"1"},resourceLimits:{maxOldGenerationSizeMb:256,maxYoungGenerationSizeMb:32,stackSizeMb:4},stdout:true,stderr:true});
   const thread_id=worker.threadId;this.observe?.({event:"launch",thread_id});let output:DocumentExtractionResult|undefined,error:unknown,closed=false,diagnosticBytes=0;
   const stop=(reason:unknown)=>{if(closed)return;error??=reason;void worker.terminate().catch(value=>{error??=value;});};
   const abort=()=>stop(signal.reason??Error("document_worker_cancelled"));signal.addEventListener("abort",abort,{once:true});
   const timer=setTimeout(()=>stop(Error("document_worker_timeout")),remaining);
   for(const stream of [worker.stdout,worker.stderr])stream.on("data",(chunk:Buffer)=>{diagnosticBytes+=chunk.length;if(diagnosticBytes<=65536)this.observe?.({event:"diagnostic",text:chunk.toString("utf8")});else stop(Error("document_worker_diagnostic_limit"));});
   worker.on("message",message=>{if(error||closed)return;try{if(output)throw Error("document_worker_duplicate_result");if(!message?.ok)throw Error(String(message?.error??"document_worker_failed"));output=documentExtractionResultSchema.parse(message.value);if(output.source_digest!==createHash("sha256").update(request.bytes).digest("hex"))throw Error("document_worker_source_mismatch");}catch(value){stop(value);}});
   worker.on("error",value=>{error??=value;});
   worker.once("exit",code=>{closed=true;clearTimeout(timer);signal.removeEventListener("abort",abort);this.observe?.({event:"exit",thread_id,code});if(error)reject(error);else if(code!==0||!output)reject(Error("document_worker_incomplete"));else resolveResult(output);});
   if(signal.aborted)abort();
  });
 }
}
