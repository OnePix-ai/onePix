import {screenplaySchema,resourceRefSchema,type ResourceRef} from "@onepix/domain";
import {shortDramaPipelineInputSchema,screenplaySourceMapSchema,mapScreenplaySources} from "@onepix/application";
import {FileWorkspaceOwnerStore,type TaskResourceStore} from "@onepix/persistence";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import type {DesktopCreationEntry} from "../task-session/creation-entry.js";
import type {NativeDramaScreenplayOptions} from "./screenplay-owner.js";
import {productionDigest,productionBytesDigest} from "./files.js";
const same=(a:unknown,b:unknown)=>productionDigest(a)===productionDigest(b);
interface Options {root:string;entry():Pick<DesktopCreationEntry,"originalAdmission">;resources:TaskResourceStore;authority():NativeDramaScreenplayOptions["authority"];}
/** Exact owned resource adoption. Workspace ownership is an independent native grant, never inferred from a JSON pointer. */
export class NativeRetainedScreenplayReader {
 private readonly options:Options;
 constructor(options:Options){this.options=options;}
 private async grant(admission:CreationAdmissionV2,raw:ResourceRef,signal:AbortSignal){
  const reference=resourceRefSchema.parse(raw);if("kind"in admission.request||admission.request.pipeline_id!=="short-drama")throw Error("screenplay_source_original_input");const input=shortDramaPipelineInputSchema.parse(admission.request.input);
  if(input.screenplay.kind!=="retained"||!same(reference,input.screenplay.reference)||!same(await this.options.entry().originalAdmission(admission.task_id),admission))throw Error("screenplay_source_original_input");const owner=await this.options.authority().resolveProducerOwner(admission.operation_id,signal);if(!same(owner.parent,admission))throw Error("screenplay_source_original_owner");
  return async(ref:ResourceRef)=>{signal.throwIfAborted();if(ref.task_id===admission.task_id)return;const proof=admission.workspace_output_owner,current=proof&&await new FileWorkspaceOwnerStore(this.options.root).get(admission.task_session_id);if(!proof||!current||current.revoked||current.source_read_revoked||proof.task_session_id!==admission.task_session_id||proof.task_id!==ref.task_id||current.task_id!==ref.task_id||current.original_sha256!==proof.original_sha256||current.scope.kind!==admission.scope||current.scope.kind==="project"&&current.scope.project_id!==admission.project_id)throw Error("screenplay_source_scope_denied");};
 }
 async adopt(admission:CreationAdmissionV2,raw:ResourceRef,signal:AbortSignal){
  const reference=resourceRefSchema.parse(raw),authorize=await this.grant(admission,reference,signal),admit=async()=>{await this.grant(admission,reference,signal);};
  const read=async(ref:ResourceRef)=>{await authorize(ref);const value=await this.options.resources.resolve(ref,signal);if(value.mediaType!=="application/json"||value.bytes.length>1_000_000||productionBytesDigest(value.bytes)!==ref.digest)throw Error("screenplay_source_bytes");return value;},readJson=async(ref:ResourceRef)=>JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode((await read(ref)).bytes)) as unknown;
  const original=await read(reference),source=screenplaySchema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(original.bytes))),copy=await this.options.resources.putProductionBytes({task_id:admission.task_id,kind:"json",media_type:"application/json",byte_count:original.bytes.length,expected_digest:reference.digest,display_name:"original-screenplay.json",purpose:"adoption",bytes:new Uint8Array(original.bytes),admit},signal);let value=source;
  if(source.source_map){
   const map=screenplaySourceMapSchema.parse(await readJson(source.source_map));if(map.screenplay_id!==source.id||map.screenplay_revision!==source.revision)throw Error("screenplay_source_map_identity");
   const locations=[...map.anchors.map(row=>row.source),...map.utterances.map(row=>row.source)],sources:Array<{id:string;resource:ResourceRef;text:string}>=[],byRef=new Map<string,{id:string;copy:ResourceRef}>();
   for(const location of locations){if(location.basis!=="source-text"||location.extraction_evidence)throw Error("screenplay_extraction_original_reader_required");const key=productionDigest(location.resource);if(byRef.has(key))continue;const source=await read(location.resource),text=new TextDecoder("utf-8",{fatal:true}).decode(source.bytes),id=`source_${sources.length}`,copy=await this.options.resources.putProductionBytes({task_id:admission.task_id,kind:"json",media_type:"application/json",byte_count:source.bytes.length,expected_digest:location.resource.digest,display_name:"screenplay-source.json",purpose:"adoption",bytes:new Uint8Array(source.bytes),admit},signal);sources.push({id,resource:location.resource,text});byRef.set(key,{id,copy});}
   const locate=(row:typeof locations[number])=>{const source=byRef.get(productionDigest(row.resource));if(!source)throw Error("screenplay_source_map_identity");return{source_id:source.id,start:row.start,end:row.end,...(row.page===undefined?{}:{page:row.page}),...(row.paragraph===undefined?{}:{paragraph:row.paragraph})};},verified=mapScreenplaySources({schema_version:1,mode:map.mode,screenplay:source,sources,mappings:map.utterances.map(row=>({utterance_id:row.utterance_id,...locate(row.source)})),anchors:map.anchors.map(row=>({kind:row.kind,target_id:row.target_id,...locate(row.source)}))});
   if(!same(verified.utterances,map.utterances)||verified.complete!==map.complete||!same(verified.unmapped_targets,map.unmapped_targets))throw Error("screenplay_source_map_identity");const remap=(location:typeof locations[number])=>({...location,resource:byRef.get(productionDigest(location.resource))!.copy}),mapped=screenplaySourceMapSchema.parse({...map,anchors:map.anchors.map(row=>({...row,source:remap(row.source)})),utterances:map.utterances.map(row=>({...row,source:remap(row.source)}))}),source_map=await this.options.resources.putJson(admission.task_id,mapped,signal,admit);value=screenplaySchema.parse({...source,source_map});
  }
  await admit();const adopted=await this.options.resources.putJson(admission.task_id,value,signal,admit);signal.throwIfAborted();return{original:{reference,value:source,copy},adopted:{reference:adopted,value}};
 }
}
