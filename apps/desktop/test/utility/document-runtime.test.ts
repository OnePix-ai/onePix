import {freshOutputRoot} from "../../../../tests/support/invocation-output.js";
import {textPdf,docx} from "./document-fixtures.js";
import {mkdtemp,realpath,writeFile,readFile,mkdir,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {createHash} from "node:crypto";
import {buildDocumentRuntime} from "../../src/build/document-runtime.js";
import type {DocumentWorkerEvent} from "../../src/utility/document-runtime.js";
let runtime:string;
let events:DocumentWorkerEvent[]=[];
afterEach(async()=>{await writeFile(join(packet,`document-worker-events-${Date.now()}.json`),JSON.stringify({runtime,events},null,2));events=[];});
const extractor=()=>new UtilityDocumentExtraction(runtime,event=>events.push(event));
const packet=freshOutputRoot("document-runtime");
beforeAll(async()=>{runtime=await realpath(await mkdtemp(join(tmpdir(),"onepix-document-runtime-")));await writeFile(join(packet,`document-runtime-fixture-${Date.now()}.json`),JSON.stringify({runtime}));const manifest=await buildDocumentRuntime(runtime);await writeFile(join(packet,`document-runtime-${Date.now()}.json`),JSON.stringify({runtime,manifest},null,2));},120_000);
import {afterEach,beforeAll,expect,it} from "vitest";
import {UtilityDocumentExtraction,verifyDocumentRuntime} from "../../src/utility/document-runtime.js";
const request={schema_version:1 as const,media_type:"application/pdf" as const,max_pages:100,max_visual_pages:12,max_text_bytes:262144,timeout_ms:30000};
it("extracts actual PDF text through a bounded document worker",async()=>{
 const output=await extractor().extract({...request,bytes:textPdf()},new AbortController().signal);
 expect(output.text).toContain("onePix local document");expect(output.page_count).toBe(1);expect(events.filter(event=>event.event==="exit")).toHaveLength(1);
});

it("rasters a scanned PDF through the shipped canvas backend without repository modules",async()=>{
 const output=await extractor().extract({...request,bytes:textPdf(true)},new AbortController().signal);
 expect(output.text.trim()).toBe("");expect(output.coverage).toBe("visual-unobserved");expect(output.pages[0]!.raster?.bytes.byteLength).toBeGreaterThan(100);
 expect(output.pages[0]!.raster).toMatchObject({width:400,height:200});expect(events.filter(event=>event.event==="exit")).toHaveLength(1);
});
it("rejects PDF active content and bounded text output",async()=>{
 await expect(extractor().extract({...request,bytes:textPdf(false,true)},new AbortController().signal)).rejects.toThrow(/active/);
 await expect(extractor().extract({...request,bytes:textPdf(),max_text_bytes:4},new AbortController().signal)).rejects.toThrow("document_text_limit");
 expect(events.filter(event=>event.event==="launch")).toHaveLength(2);expect(events.filter(event=>event.event==="exit")).toHaveLength(2);
});
it("waits for the actual worker exit when cancelled after launch",async()=>{
 const controller=new AbortController();const port=new UtilityDocumentExtraction(runtime,event=>{events.push(event);if(event.event==="launch")queueMicrotask(()=>controller.abort(Error("held-worker-cancel")));});
 await expect(port.extract({...request,bytes:textPdf()},controller.signal)).rejects.toThrow("held-worker-cancel");
 expect(events.filter(event=>event.event==="launch")).toHaveLength(1);expect(events.filter(event=>event.event==="exit")).toHaveLength(1);
});
it("enforces elapsed deadline and observes termination before rejecting",async()=>{
 await expect(extractor().extract({...request,bytes:textPdf(),timeout_ms:300},new AbortController().signal)).rejects.toThrow("document_worker_timeout");
 // Verification shares the deadline; an expired setup may correctly avoid launching a worker.
 expect(events.filter(event=>event.event==="exit")).toHaveLength(events.filter(event=>event.event==="launch").length);
});

it("extracts real DOCX paragraphs through pinned Mammoth and XML runtime",async()=>{
 const output=await extractor().extract({...request,media_type:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",bytes:await docx()},new AbortController().signal);
 expect(output.text).toContain("onePix document source");expect(output.coverage).toBe("unpaginated-text");expect(output.page_count).toBe(null);expect(output.source_digest).toMatch(/^[a-f0-9]{64}$/);expect(output.paragraphs).toEqual([{index:1,start:0,end:24,text:"onePix document source\n\n"}]);expect(events.filter(event=>event.event==="exit")).toHaveLength(1);
});
it.each(["external","doctype","bomb"])("refuses hostile DOCX %s before extraction",async kind=>{
 await expect(extractor().extract({...request,media_type:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",bytes:await docx(kind)},new AbortController().signal)).rejects.toThrow(/document_(active_content|zip_limit)/);
 expect(events.filter(event=>event.event==="exit")).toHaveLength(1);
});

it.each(["attachment","form","page-action"] as const)("refuses real PDF %s collections",async kind=>{
 await expect(extractor().extract({...request,bytes:textPdf(false,kind)},new AbortController().signal)).rejects.toThrow(/document_active/);
 expect(events.filter(event=>event.event==="exit")).toHaveLength(1);
});

it("explicitly refuses a real encrypted PDF and waits for worker exit",async()=>{await expect(extractor().extract({...request,bytes:textPdf(false,"encrypted")},new AbortController().signal)).rejects.toThrow("document_encrypted_unsupported");expect(events.filter(event=>event.event==="exit")).toHaveLength(1);});

it("bounds manifest bytes before parsing runtime setup",async()=>{
 const path=join(runtime,"manifest.json"),original=await readFile(path);try{await writeFile(path,Buffer.concat([original,Buffer.alloc(1048576,32)]));await expect(verifyDocumentRuntime(runtime,new AbortController().signal)).rejects.toThrow("document_runtime_manifest_limit");}finally{await writeFile(path,original);}expect(events).toEqual([]);
});
it.each(["digest","bytes"] as const)("retains exact rejected runtime %s evidence without launching a document worker",async field=>{
 const manifestPath=join(runtime,"manifest.json"),originalManifest=await readFile(manifestPath),manifest=JSON.parse(originalManifest.toString("utf8")),path="worker.mjs",filePath=join(runtime,path),original=await readFile(filePath),file=manifest.files.find((file:{path:string})=>file.path===path)!;
 const changed=Buffer.from(original);if(field==="digest")changed[0]=changed[0]!^1;else file.bytes++;
 try{
  if(field==="digest")await writeFile(filePath,changed);else await writeFile(manifestPath,JSON.stringify(manifest));
  let failure:unknown;try{await verifyDocumentRuntime(runtime,new AbortController().signal);}catch(error){failure=error;}
  expect(failure).toBeInstanceOf(Error);
  expect(failure).toMatchObject({message:"document_runtime_digest_mismatch",cause:{schema_version:1,path,expected:{bytes:file.bytes,sha256:file.sha256},observed:{bytes:changed.length,sha256:createHash("sha256").update(changed).digest("hex")}}});
  expect(events).toEqual([]);
 }finally{await writeFile(filePath,original);await writeFile(manifestPath,originalManifest);}
});
it("refuses unlisted runtime directories without recursively walking them",async()=>{
 const path=join(runtime,"unexpected");await mkdir(path);try{await expect(verifyDocumentRuntime(runtime,new AbortController().signal)).rejects.toThrow("document_runtime_unlisted_asset");}finally{await rm(path,{recursive:true});}expect(events).toEqual([]);
});
it("applies the original absolute deadline throughout runtime setup",async()=>{
 await expect(Reflect.apply(verifyDocumentRuntime,undefined,[runtime,new AbortController().signal,Date.now()-1])).rejects.toThrow("document_worker_timeout");expect(events).toEqual([]);
});

it("rejects aggregate declared runtime bytes before opening payload files",async()=>{
 const path=join(runtime,"manifest.json"),original=await readFile(path,"utf8"),manifest=JSON.parse(original);for(const file of manifest.files.slice(0,3))file.bytes=100*1024*1024;
 try{await writeFile(path,JSON.stringify(manifest));await expect(verifyDocumentRuntime(runtime,new AbortController().signal)).rejects.toThrow("document_runtime_tree_limit");}finally{await writeFile(path,original);}expect(events).toEqual([]);
});
