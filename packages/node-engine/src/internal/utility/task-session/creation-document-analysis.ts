import {createHash} from "node:crypto";
import {z} from "zod";
import {canonicalCreationValue,creationAssetAnalysisEvidenceSchema,creationMaterializationProofSchema,documentExtractionResultSchema,type CreationAssetAnalysisInput,type CreationMaterializationProof,type CreationAssetAnalysisEvidence,type DocumentExtractionPort} from "@onepix/application";
import {resourceRefSchema,taskIdSchema,type ResourceRef} from "@onepix/domain";
import {visionAnalysisRequestSchema,visionAnalysisResultSchema,type ProviderRegistryLease} from "@onepix/model-ports";
import type {TaskResourceStore} from "@onepix/persistence";
import type {CreationAdmissionV1} from "@onepix/agent-contracts";
import type {DesktopCreationEntry} from "./creation-entry.js";
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
const pageSchema=z.object({page:z.number().int().positive().max(100),text:z.string().max(262144),raster:z.object({resource:resourceRefSchema,width:z.number().int().positive(),height:z.number().int().positive()}).strict().refine(value=>value.width*value.height<=4000000).optional()}).strict();
const extractionSchema=z.object({schema_version:z.literal(1),task_id:taskIdSchema,input_digest:z.string(),source:creationMaterializationProofSchema,result:z.object({...documentExtractionResultSchema.shape,pages:z.array(pageSchema).max(100)}).strict()}).strict();
interface Options {entry:()=>DesktopCreationEntry;resources:TaskResourceStore;documents?:DocumentExtractionPort;}
function visualRequest(taskId:string,input:CreationAssetAnalysisInput,page:z.infer<typeof pageSchema>){
 if(!page.raster||!input.selection)throw Error("document_visual_unavailable");
 return visionAnalysisRequestSchema.parse({task_id:taskId,correlation_id:`correlation_${hash({taskId,input,page:page.page,raster:page.raster.resource}).slice(0,26)}`,selection:input.selection,inputs:[{kind:"image",resource:page.raster.resource}],prompt:`Page ${page.page}. ${input.question}`,max_output_tokens:input.limits.max_output_tokens,response_format:"text",temperature:0});
}
async function visualResults(options:Options,admission:CreationAdmissionV1,input:CreationAssetAnalysisInput,extraction:z.infer<typeof extractionSchema>,signal:AbortSignal){
 const state=await options.entry().sessions.get(admission.task_session_id),operation=state?.operations.find(value=>value.id===admission.operation_id),observations:Array<{page:number;text:string;ref:ResourceRef}>=[];
 for(const page of extraction.result.pages){
  if(!page.raster)continue;
  const actual=await options.resources.resolve(page.raster.resource,signal),bytes=Buffer.from(actual.bytes);
  if(page.raster.resource.task_id!==admission.task_id||actual.mediaType!=="image/png"||bytes.length<24||bytes.readUInt32BE(16)!==page.raster.width||bytes.readUInt32BE(20)!==page.raster.height)throw Error("document_raster_proof_mismatch");
  if(!input.selection)continue;
  const request=visualRequest(admission.task_id,input,page),call=operation?.provider_calls?.find(value=>value.request_digest===hash(request)&&value.provider_task_id===admission.task_id&&value.capability==="vision");
  if(!call||call.status!=="succeeded"||!call.result_ref)throw Error("document_visual_result_unproven");
  const proof=JSON.parse(new TextDecoder().decode((await options.resources.resolve(call.result_ref,signal)).bytes));
  if(proof.call_id!==call.id||proof.request_digest!==call.request_digest||proof.provider_task_id!==admission.task_id)throw Error("document_visual_result_mismatch");
  const result=visionAnalysisResultSchema.parse(proof.output);if(typeof result.response!=="string")throw Error("document_visual_result_invalid");observations.push({page:page.page,text:result.response,ref:call.result_ref});
 }
 return observations;
}
async function derive(options:Options,admission:CreationAdmissionV1,input:CreationAssetAnalysisInput,extractionRef:ResourceRef,extraction:z.infer<typeof extractionSchema>,signal:AbortSignal){
 if(extraction.task_id!==admission.task_id||extraction.input_digest!==hash(input)||extraction.result.source_digest!==extraction.source.target.digest||!same(extraction.source.source,input.source))throw Error("document_extraction_proof_mismatch");
 const result=extraction.result;
 for(const [index,paragraph] of result.paragraphs.entries())if(paragraph.index!==index+1||result.text.slice(paragraph.start,paragraph.end)!==paragraph.text)throw Error("document_paragraph_proof_mismatch");
 const observations=await visualResults(options,admission,input,extraction,signal);
 const text=result.text+observations.map(value=>`\n[Page ${value.page} visual observation]\n${value.text}`).join("");
 if(Buffer.byteLength(text)>input.limits.max_text_bytes)throw Error("analysis_text_limit");
 const pages=result.pages.map(page=>({page:page.page,text_extracted:!!page.text.trim(),visual:page.text.trim()?"not-needed" as const:observations.some(value=>value.page===page.page)?"observed" as const:"unobserved" as const,...(page.raster?{raster:page.raster.resource}:{})}));
 return creationAssetAnalysisEvidenceSchema.parse({schema_version:1,task_id:admission.task_id,input_digest:hash(input),source:extraction.source,mode:"document",text,description:text.slice(0,16384),basis:observations.length?"model-derived":"deterministic-extraction",confidence:"unknown",provider_result_refs:observations.map(value=>value.ref),coverage:{kind:result.page_count===null?"document-paragraphs":"document-pages",...(result.page_count===null?{}:{pages:pages.map(page=>page.page)}),complete:result.page_count===null||pages.length===result.page_count&&pages.every(page=>page.visual!=="unobserved")},document:{extraction_ref:extractionRef,source_digest:result.source_digest,page_count:result.page_count,paragraphs:result.paragraphs.map(({index,start,end})=>({index,start,end})),pages},diagnostics:[...result.diagnostics,...(pages.some(page=>page.visual==="unobserved")?["Some pages have no extracted text and have not been visually observed."]:[])].slice(0,32),adapter:result.adapter});
}
export async function analyzeCreationDocument(options:Options,lease:ProviderRegistryLease,admission:CreationAdmissionV1,input:CreationAssetAnalysisInput,source:CreationMaterializationProof,admit:()=>Promise<void>,signal:AbortSignal){
 if(!options.documents||input.source.kind!=="workspace-document"||input.source.proof.media_type!==source.media_type)throw Error("document_adapter_unavailable");
 await admit();const bytes=await options.resources.resolve(source.target,signal);
 const result=await options.documents.extract({schema_version:1,bytes:new Uint8Array(bytes.bytes),media_type:input.source.proof.media_type,max_pages:input.limits.max_pages,max_visual_pages:input.limits.max_pages,max_text_bytes:input.limits.max_text_bytes,timeout_ms:Math.min(input.limits.max_duration_ms,30000)},signal);
 const pages:Array<z.infer<typeof pageSchema>>=[];
 for(const page of result.pages){let raster:z.infer<typeof pageSchema>["raster"];if(page.raster){await admit();const resource=await options.resources.putDerivedMedia(admission.task_id,{bytes:page.raster.bytes,mediaType:"image/png",displayName:`page-${page.page}.png`},admit,signal);raster={resource,width:page.raster.width,height:page.raster.height};}pages.push({page:page.page,text:page.text,...(raster?{raster}:{})});}
 const extraction=extractionSchema.parse({schema_version:1,task_id:admission.task_id,input_digest:hash(input),source,result:{...result,pages}});
 const extractionRef=await options.resources.putJson(admission.task_id,extraction,signal,admit);
 const visual=pages.filter(page=>page.raster);if(input.selection){if(visual.length>input.limits.max_provider_calls)throw Error("document_visual_call_limit");for(const page of visual){await admit();const request=visualRequest(admission.task_id,input,page);await lease.resolveVision(input.selection).analyze(request,signal);}}
 return derive(options,admission,input,extractionRef,extraction,signal);
}
export async function verifyCreationDocumentEvidence(options:Options,admission:CreationAdmissionV1,input:CreationAssetAnalysisInput,evidence:CreationAssetAnalysisEvidence,signal:AbortSignal){
 const reference=evidence.document?.extraction_ref;if(!reference||reference.task_id!==admission.task_id)throw Error("document_extraction_reference_missing");
 const extraction=extractionSchema.parse(JSON.parse(new TextDecoder().decode((await options.resources.resolve(reference,signal)).bytes)));
 const expected=await derive(options,admission,input,reference,extraction,signal);if(!same(expected,evidence))throw Error("document_evidence_changed");return evidence;
}
