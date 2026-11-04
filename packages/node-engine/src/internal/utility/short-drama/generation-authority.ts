import {z} from 'zod';
import {artifactRefSchema,resourceRefSchema,productionIdSchema} from '@onepix/domain';
import {creationAdmissionIdentity,type CreationAdmissionV2} from '@onepix/agent-contracts';
import {dramaVideoNodeId,type ArtifactStore,type PipelineProducedInputEvidence,type PipelineWorkflowCollection} from '@onepix/application';
import type {TaskResourceStore} from '@onepix/persistence';
import type {DesktopCreationEntry} from '../task-session/creation-entry.js';
import type {DesktopCreationCompositionAuthority} from '../media/creation-composition-authority.js';
import type {NativeSeriesChildAuthority} from '../task-session/creation-series-proof.js';
import type {StandardArtifactManifestRegistry} from '../standard/media-service.js';
import {readCreationWaveSpeedPrimaryOutcome,readCreationProducedProviderResult,readCreationWorkflowSubmission} from '../task-session/creation-provider-accounting.js';
import type {NativeVoiceRevisions} from './voice-revision.js';
import type {NativeDramaVideoOptions} from './video-production.js';
import {NativeProductionFiles,productionDigest} from './files.js';
import {NativeProductionStageStore} from './records.js';
import {productionRequestContent} from './call-reuse.js';

export interface NativeDramaGenerationAuthorityOptions {
 requests?:Pick<import("./request-owner.js").NativeProductionRequestOwner,"node">;
 entry:()=>DesktopCreationEntry;artifacts:ArtifactStore;resources:TaskResourceStore;manifest:StandardArtifactManifestRegistry;
 authority:()=>Pick<DesktopCreationCompositionAuthority,'resolveProducerOwner'>;
 revisions?:()=>Pick<NativeVoiceRevisions,'accounting'|'resolve'|'verify'>;
 series?:()=>{authority:Pick<NativeSeriesChildAuthority,'resolve'>;authorize(root:CreationAdmissionV2,signal:AbortSignal,mode:'read'):Promise<unknown>};
}
const same=(a:unknown,b:unknown)=>productionDigest(a)===productionDigest(b),hash=z.string().regex(/^[a-f0-9]{64}$/u);
const reuseProofSchema=z.object({schema_version:z.literal(1),kind:z.literal('production-call-reuse'),admission_digest:hash,node_id:z.string().min(1),capability:z.literal('video'),request_digest:hash,source:z.object({admission_digest:hash,request_digest:hash,provider_result:z.object({reference:resourceRefSchema,call_id:z.string().min(1)}).strict()}).strict(),artifact:artifactRefSchema}).strict();
/** Reads original ledger/result facts. Local generation JSON is never an authority input. */
export class NativeDramaGenerationAuthority {
 readonly options:NativeDramaGenerationAuthorityOptions;
 constructor(options:NativeDramaGenerationAuthorityOptions){this.options=options;}
 private async original(admission:CreationAdmissionV2,signal:AbortSignal){
  signal.throwIfAborted();const original=await this.options.entry().originalAdmission(admission.task_id);
  if(!original||!same(original,admission)||admission.identity_digest!==productionDigest(creationAdmissionIdentity(admission))||admission.input_digest!==productionDigest(admission.request))throw Error('drama_generation_original_admission');
  const owner=await this.options.authority().resolveProducerOwner(admission.operation_id,signal,true);if(!same(owner.parent,admission))throw Error('drama_generation_original_custody');
 }
 private files(admission:CreationAdmissionV2){return new NativeProductionFiles({...this.options,task_id:admission.task_id,admit:async()=>{throw Error('drama_generation_readonly');}});}
 private async accounting(admission:CreationAdmissionV2,request:unknown,signal:AbortSignal,workflow=false){
  await this.original(admission,signal);let owner=admission,revision:Awaited<ReturnType<NativeVoiceRevisions['accounting']>>;
  if(workflow){if(admission.document.work_kind==='video'&&admission.document.production?.snapshot&&admission.document.production.snapshot.task_id!==admission.task_id)throw Error('production_revision_postprocess_reuse_unavailable');}
  else {
   revision=await this.options.revisions?.().accounting(admission,{capability:'video',request},signal);
   if(revision){await revision.verify();owner=revision.owner;}
  }
  if(owner===admission&&admission.series_parent){const series=this.options.series?.();if(!series)throw Error('drama_generation_series_authority_required');owner=await series.authority.resolve(admission,signal);await series.authorize(owner,signal,'read');}
  if(owner!==admission)await this.original(owner,signal);
  const state=await this.options.entry().sessions.get(owner.task_session_id);if(!state)throw Error('drama_generation_original_state');
  if(revision){
   const {correlation_id}=z.object({correlation_id:z.string()}).parse(request),call_id=`provider_${productionDigest({task_id:admission.task_id,capability:'video',correlation_id}).slice(0,48)}`;
   const calls=state.operations.filter(row=>row.id===owner.operation_id).flatMap(row=>row.provider_calls??[]).filter(row=>row.id===call_id);
   if(calls.length!==1||!calls[0]!.production_revision||!same(calls[0]!.production_revision,revision.binding))throw Error('drama_generation_revision_call_binding');
  }
  return {parent:admission,accounting_owner:owner,state,request,resources:this.options.resources};
 }
 async readPrimaryOutcome(admission:CreationAdmissionV2,primary:import("@onepix/application").DramaVideoRequestV1&{readonly shot_id:string},signal:AbortSignal):Promise<import("@onepix/application").DramaVideoPrimaryOutcome>{
  if(primary.kind!=="direct")throw Error("drama_generation_primary_kind");const shotId=productionIdSchema.parse(primary.shot_id);const input=await this.accounting(admission,primary.request,signal),outcome=await readCreationWaveSpeedPrimaryOutcome(input,signal);
  if(outcome.kind!=="absent"){
   if(!this.options.requests)throw Error("drama_generation_request_custody_required");
   const node=await this.options.requests.node(admission,{capability:"video",request:primary.request},signal);if(node.kind!=="shot-video"||node.node_id!==dramaVideoNodeId(shotId,"base"))throw Error("drama_generation_primary_node");
  }
  return outcome;
 }
 async authenticateGeneration(input:Parameters<NativeDramaVideoOptions['authenticateGeneration']>[0],signal:AbortSignal):Promise<PipelineProducedInputEvidence['proof']>{
  const {admission,request,artifact,execution}=input;if(request.task_id!==admission.task_id||artifact.task_id!==admission.task_id||artifact.kind!=='video')throw Error('drama_generation_current_task');await this.original(admission,signal);
  if(execution.kind==='generated'){
   const proof=await readCreationProducedProviderResult({...await this.accounting(admission,request,signal),capability:'video',artifact},signal);
   await this.files(admission).readArtifact(artifact,signal,512*1024*1024);return proof;
  }
  const revisions=this.options.revisions?.();if(!revisions)throw Error('drama_generation_reuse_authority_required');
  const selected=await revisions.resolve(admission,{capability:'video',request},signal);if(selected?.kind!=='reuse')throw Error('drama_generation_original_reuse_required');await revisions.verify(admission,signal);
  const reference=resourceRefSchema.parse(await new NativeProductionStageStore({...this.options,admission,originalAdmission:id=>this.options.entry().originalAdmission(id)}).read(`call_reuse_${productionDigest(request)}`,signal));
  if(!same(reference,execution.proof))throw Error('drama_generation_reuse_receipt');
  const proof=reuseProofSchema.parse(await this.files(admission).readJson(reference,signal)),source=artifactRefSchema.parse(selected.output.artifact);
  if(proof.admission_digest!==admission.identity_digest||proof.node_id!==selected.node_id||proof.request_digest!==productionDigest(request)||proof.source.admission_digest!==selected.source.identity_digest||proof.source.request_digest!==productionDigest(selected.request)||!same(proof.source.provider_result,{reference:selected.result_ref,call_id:selected.call_id})||!same(proof.artifact,artifact)||source.task_id!==selected.source.task_id||source.kind!=='video'||artifact.task_id!==admission.task_id||artifact.kind!=='video'||source.digest!==artifact.digest||!same(productionRequestContent(request),productionRequestContent(selected.request)))throw Error('drama_generation_reuse_binding');
  const original=await readCreationProducedProviderResult({...await this.accounting(selected.source,selected.request,signal),capability:'video',artifact:source},signal);
  if(original.call_id!==selected.call_id||!same(original.result_ref,selected.result_ref))throw Error('drama_generation_reuse_original_result');
  const old=await this.files(selected.source).readArtifact(source,signal,512*1024*1024),copy=await this.files(admission).readArtifact(artifact,signal,512*1024*1024);
  if(old.record.size!==copy.record.size||old.bytes.length!==copy.bytes.length||old.bytes.some((byte,index)=>copy.bytes[index]!==byte))throw Error('drama_generation_reuse_bytes');
  await revisions.verify(admission,signal);return {kind:'source-publication',owner_id:original.call_id,owner_digest:original.request_digest,receipt:reference};
 }
 async workflowSubmission(admission:CreationAdmissionV2,request:unknown,external_task_ref:string,adapter:{id:string;version:string},signal:AbortSignal):Promise<PipelineWorkflowCollection['submit']>{
  return readCreationWorkflowSubmission({...await this.accounting(admission,request,signal,true),external_task_ref,adapter},signal);
 }
}
