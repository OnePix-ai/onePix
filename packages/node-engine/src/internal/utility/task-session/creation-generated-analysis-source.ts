import {createHash} from "node:crypto";
import {creationDocumentSchema,sameResourceScope,type ArtifactRef,type CreationDocumentV2,type ResourceScope} from "@onepix/domain";
import {creationProductionAnalysisSourceSchema,canonicalCreationValue,type ArtifactStore} from "@onepix/application";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b),hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
export interface GeneratedAnalysisSourcePorts {
 artifacts:Pick<ArtifactStore,"list"|"get"|"getVerified">;
 /** Resolves original provider/transformation/adoption proof independently; never echoes the request's proof. */
 readOriginal(artifact:ArtifactRef,document:CreationDocumentV2,signal:AbortSignal):Promise<unknown>;
 current():Promise<{task_session_id:string;scope:ResourceScope;document:CreationDocumentV2|unknown}>;
 readDocument?(revision:number,signal:AbortSignal):Promise<CreationDocumentV2|undefined>;
}
/** Generated/adopted media retains its actual origin. Historical reads grant no new analysis call. */
export class GeneratedAnalysisSourceOwner {
 constructor(private readonly ports:GeneratedAnalysisSourcePorts){}
 async verify(raw:unknown,signal:AbortSignal,mode:"current"|"historical"="current"){
  const source=creationProductionAnalysisSourceSchema.parse(raw);signal.throwIfAborted();const state=await this.ports.current(),current=creationDocumentSchema.parse(state.document),document=mode==="historical"?await this.ports.readDocument?.(source.proof.work.revision,signal):current;
  if(!document||state.task_session_id!==source.proof.task_session_id||!sameResourceScope(state.scope,source.proof.scope)||current.id!==document.id||document.id!==source.proof.work.id||document.revision!==source.proof.work.revision||hash(document)!==source.proof.work.digest)throw Error("generated_analysis_current_work_mismatch");
  const original=creationProductionAnalysisSourceSchema.parse(await this.ports.readOriginal(source.artifact,document,signal));if(!same(original,source))throw Error("generated_analysis_original_proof_mismatch");
  const selected=source.proof.selection;if(selected.status==="selected"){
   if(document.work_kind==="asset_preparation"){if(selected.kind!=="asset-view"||!document.packages.some(ref=>same(ref,selected.selected))||!document.artifacts.some(row=>row.kind!=="text"&&row.id===selected.view_id&&same(row.content,source.artifact)))throw Error("generated_analysis_selection_mismatch");}
   else if(document.work_kind==="video"){
    if(document.production){
     if(selected.kind==="asset-view"&&!same(document.production.assets_manifest,selected.selected)||selected.kind!=="asset-view"&&!same(document.production.snapshot,selected.selected))throw Error("generated_analysis_selection_mismatch");
    }else{
     const shot=document.shots.find(row=>row.id===selected.shot_id),visual=shot?.selected_visual,artifact=visual&&document.artifacts.find(row=>row.id===visual.id&&row.revision===visual.revision);
     if(selected.kind==="asset-view"||!artifact||artifact.kind==="text"||!same(artifact.content,source.artifact))throw Error("generated_analysis_selection_mismatch");
    }
   }
   else throw Error("generated_analysis_work_kind_unavailable");
  }
  const records=(await this.ports.artifacts.list(source.artifact.task_id)).filter(record=>same(record,source.proof.record));if(records.length!==1)throw Error("generated_analysis_original_record_missing");const record=records[0]!,bytes=this.ports.artifacts.getVerified?await this.ports.artifacts.getVerified(record):await this.ports.artifacts.get(source.artifact.task_id,record.path);
  if(!bytes||bytes.byteLength!==record.size||createHash("sha256").update(bytes).digest("hex")!==source.artifact.digest)throw Error("generated_analysis_original_bytes_changed");signal.throwIfAborted();return{source,bytes:new Uint8Array(bytes),mediaType:source.proof.media_type};
 }
}
