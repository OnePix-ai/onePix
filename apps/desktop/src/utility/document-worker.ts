import {createHash} from "node:crypto";
import {parentPort,workerData} from "node:worker_threads";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {readFile} from "node:fs/promises";
import {crc32,inflateRawSync} from "node:zlib";
import {documentExtractionRequestSchema,documentExtractionResultSchema,type DocumentExtractionResult} from "@onepix/application";
// Worker receives bytes and limits, never task paths, credentials or storage handles.
const require=createRequire(import.meta.url);
const local=(name:string)=>new URL(name,import.meta.url);
function docxPreflight(bytes:Uint8Array){
 const data=Buffer.from(bytes);let end=-1;
 for(let at=data.length-22;at>=Math.max(0,data.length-65557);at--)if(data.readUInt32LE(at)===0x06054b50){end=at;break;}
 if(end<0||data.readUInt16LE(end+4)||data.readUInt16LE(end+6)||data.readUInt16LE(end+8)!==data.readUInt16LE(end+10)||end+22+data.readUInt16LE(end+20)!==data.length)throw Error("document_zip_invalid");
 const count=data.readUInt16LE(end+10),size=data.readUInt32LE(end+12),offset=data.readUInt32LE(end+16);if(count>2048||offset+size!==end)throw Error("document_zip_limit");
 let at=offset,total=0;const names=new Set<string>(),ranges:Array<[number,number]>=[];
 const {DOMParser}=require("./xml.cjs") as {DOMParser:new(options:unknown)=>{parseFromString(source:string,type:string):Document}};
 for(let i=0;i<count;i++){
  if(at+46>end||data.readUInt32LE(at)!==0x02014b50)throw Error("document_zip_invalid");
  const flags=data.readUInt16LE(at+8),method=data.readUInt16LE(at+10),compressed=data.readUInt32LE(at+20),expanded=data.readUInt32LE(at+24),n=data.readUInt16LE(at+28),extra=data.readUInt16LE(at+30),comment=data.readUInt16LE(at+32),start=data.readUInt32LE(at+42);total+=expanded;
  if(flags&1||![0,8].includes(method)||expanded>16*1024*1024||total>64*1024*1024||expanded>Math.max(1024*1024,compressed*200)||at+46+n+extra+comment>end)throw Error("document_zip_limit");
  const name=data.toString("utf8",at+46,at+46+n);
  if(!name||name.includes("\\")||name.startsWith("/")||name.split("/").some(part=>part==="..")||names.has(name)||/vbaProject|activeX|embeddings|customUI/iu.test(name))throw Error("document_active_content");names.add(name);
  if(start+30>offset||data.readUInt32LE(start)!==0x04034b50||data.readUInt16LE(start+6)!==flags||data.readUInt16LE(start+8)!==method)throw Error("document_zip_invalid");
  const length=data.readUInt16LE(start+26),dataStart=start+30+length+data.readUInt16LE(start+28);if(dataStart+compressed>offset||data.toString("utf8",start+30,start+30+length)!==name)throw Error("document_zip_invalid");
  if(ranges.some(([begin,end])=>start<end&&dataStart+compressed>begin))throw Error("document_zip_overlap");ranges.push([start,dataStart+compressed]);
  const packed=data.subarray(dataStart,dataStart+compressed),unpacked=method===0?packed:inflateRawSync(packed,{maxOutputLength:Math.max(1,expanded)});if(unpacked.length!==expanded||crc32(unpacked)!==data.readUInt32LE(at+16))throw Error("document_zip_size_mismatch");
  if(/\.(xml|rels)$/iu.test(name)){const text=unpacked.toString("utf8");if(text.includes("\0"))throw Error("document_xml_encoding_unsupported");if(/<!DOCTYPE|<!ENTITY|TargetMode\s*=\s*["']External|<[^>]*(?:altChunk|object|OLEObject)\b|macroEnabled/iu.test(text))throw Error("document_active_content");
   const fail=()=>{throw Error("document_xml_invalid");},document=new DOMParser({errorHandler:{warning:fail,error:fail,fatalError:fail}}).parseFromString(text,"application/xml");
   for(const element of Array.from(document.getElementsByTagName("*"))){if(["altChunk","object","OLEObject"].includes(element.localName??element.nodeName))throw Error("document_active_content");for(const attribute of Array.from(element.attributes)){if(attribute.localName==="TargetMode"&&attribute.value.toLowerCase()==="external"||attribute.value.includes("macroEnabled"))throw Error("document_active_content");}}
  }
  at+=46+n+extra+comment;
 }
 if(at!==end||!names.has("word/document.xml")||!names.has("[Content_Types].xml"))throw Error("document_docx_invalid");
}
async function extract(){
 const request=documentExtractionRequestSchema.parse(workerData),diagnostics:string[]=[],source_digest=createHash("sha256").update(request.bytes).digest("hex");
 if(request.media_type!=="application/pdf"){
  docxPreflight(request.bytes);
  const mammoth=require("./mammoth.cjs") as {extractRawText(input:{buffer:Buffer}):Promise<{value:string;paragraphs:DocumentExtractionResult["paragraphs"];messages:Array<{message:string}>}>};
  const result=await mammoth.extractRawText({buffer:Buffer.from(request.bytes)});if(Buffer.byteLength(result.value)>request.max_text_bytes)throw Error("document_text_limit");
  return documentExtractionResultSchema.parse({schema_version:1,source_digest,paragraphs:result.paragraphs,adapter:{id:"mammoth",version:"1.13.0"},text:result.value,pages:[],page_count:null,coverage:"unpaginated-text",diagnostics:result.messages.map(value=>value.message.slice(0,1024)).slice(0,32)});
 }
 if(Buffer.from(request.bytes.subarray(0,5)).toString()!=="%PDF-")throw Error("document_pdf_signature");
 process.env.DISABLE_SYSTEM_FONTS_LOAD="1";
 const canvas=require("./canvas.cjs");
 Object.assign(globalThis,{DOMMatrix:canvas.DOMMatrix,Path2D:canvas.Path2D,ImageData:canvas.ImageData});
 // @ts-expect-error Generated sibling PDF module is supplied by the closed document runtime tree.
 const pdf=await import("./pdf.mjs");
 pdf.GlobalWorkerOptions.workerSrc=local("pdf.worker.mjs").href;
 class CanvasFactory {create(width:number,height:number){if(width*height>4000000)throw Error("document_raster_limit");const element=canvas.createCanvas(width,height);return {canvas:element,context:element.getContext("2d")};}reset(value:any,width:number,height:number){if(width*height>4000000)throw Error("document_raster_limit");value.canvas.width=width;value.canvas.height=height;}destroy(value:any){value.canvas.width=0;value.canvas.height=0;value.canvas=null;value.context=null;}}
 class BinaryDataFactory {async fetch({filename}: {filename:string}){if(!/^[a-zA-Z0-9_.-]+$/u.test(filename))throw Error("document_asset_name");const folder=filename.endsWith(".bcmap")?"cmaps":filename.endsWith(".wasm")?"wasm":"standard_fonts";return new Uint8Array(await readFile(local(`${folder}/${filename}`)));}}
 const loading=pdf.getDocument({data:request.bytes,isEvalSupported:false,useSystemFonts:false,disableFontFace:true,useWasm:true,enableXfa:false,CanvasFactory,BinaryDataFactory,cMapUrl:fileURLToPath(local("cmaps/")),standardFontDataUrl:fileURLToPath(local("standard_fonts/")),wasmUrl:fileURLToPath(local("wasm/")),useWorkerFetch:false});
 let passwordRequired=false;loading.onPassword=()=>{passwordRequired=true;void loading.destroy();};
 const nonempty=(value:unknown)=>value instanceof Map?value.size>0:typeof value==="object"&&value!==null&&Object.keys(value).length>0;
 let document:any;
 try{
  try{document=await loading.promise;}catch(error){if(passwordRequired)throw Error("document_encrypted_unsupported");throw error;}
  if(document.numPages>100||document.isPureXfa||await document.hasJSActions()||nonempty(await document.getAttachments())||nonempty(await document.getFieldObjects())||nonempty(await document.getJSActions()))throw Error("document_active_or_page_limit");
  const pages:DocumentExtractionResult["pages"]=[];let text="",visual=0;
  for(let pageNumber=1;pageNumber<=Math.min(document.numPages,request.max_pages);pageNumber++){
   const page=await document.getPage(pageNumber);
   if(nonempty(await page.getJSActions())||(await page.getAnnotations()).some((value:any)=>value.url||value.unsafeUrl||value.action||value.actions||value.file))throw Error("document_active_content");
   const content=await page.getTextContent(),pageText=content.items.map((item:any)=>typeof item.str==="string"?item.str:"").join(" ");text+=(text?"\n":"")+pageText;
   if(Buffer.byteLength(text)>request.max_text_bytes)throw Error("document_text_limit");
   let raster:DocumentExtractionResult["pages"][number]["raster"];
   if(!pageText.trim()&&visual<request.max_visual_pages){const raw=page.getViewport({scale:1}),scale=Math.min(2,Math.sqrt(4000000/(raw.width*raw.height))),viewport=page.getViewport({scale}),factory=new CanvasFactory(),value=factory.create(Math.max(1,Math.floor(viewport.width)),Math.max(1,Math.floor(viewport.height)));try{await page.render({canvasContext:value.context,viewport}).promise;const bytes=new Uint8Array(value.canvas.toBuffer("image/png"));raster={bytes,width:value.canvas.width,height:value.canvas.height};visual++;}finally{factory.destroy(value);}}
   pages.push({page:pageNumber,text:pageText,...(raster?{raster}:{})});page.cleanup();
  }
  return documentExtractionResultSchema.parse({schema_version:1,source_digest,paragraphs:[],adapter:{id:"pdfjs-dist",version:pdf.version},text,pages,page_count:document.numPages,coverage:pages.length!==document.numPages?"partial-pages":pages.some(page=>!page.text.trim())?"visual-unobserved":"text-extracted",diagnostics});
 }finally{await loading.destroy();}
}
try {const value=await extract();parentPort!.postMessage({ok:true,value});}catch(error){parentPort!.postMessage({ok:false,error:error instanceof Error?error.message:String(error)});}finally{parentPort!.close();}
