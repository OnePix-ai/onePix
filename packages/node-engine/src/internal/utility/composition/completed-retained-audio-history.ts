import {z} from "zod";
import {creationAdmissionIdentity,creationAdmissionSchema} from "@onepix/agent-contracts";
import {canonicalCreationValue,pipelineRunCompositionIdentitySchema,compositionSourcePinSchema,compositionAdmissionSchema,type CreationCompositionSourcePin} from "@onepix/application";
import {resourceRefSchema,videoCreationDocumentSchema,artifactRefSchema,artifactRecordSchema,sha256Schema} from "@onepix/domain";
import {FileCreationAdmissionStore,FilePipelineRunCompositionStore,FileCompositionExecutionStore,FilePipelineSourceStore,FsTaskStore,type TaskResourceStore} from "@onepix/persistence";
import {compositionDigest} from "../media/creation-composition-authority.js";
import {completedRetainedAudioSource,assertRetainedAudioSourceProofs} from "./retained-audio-sources.js";
import {readCompletedSourceReceiptProof,readCompositionProofJson} from "./completed-source-proof.js";
import type {CompletedCompositionRetainedAudioRequest} from "./completed-publication.js";

const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
const requireSame=(a:unknown,b:unknown)=>{if(!same(a,b))throw Error("composition_retained_audio_history_mismatch");};
const capturedComposition=z.object({owner_id:z.string(),document:videoCreationDocumentSchema,receipt_ref:resourceRefSchema,work_ref:resourceRefSchema});
const terminalProof=z.object({schema_version:z.literal(1),execution_id:z.string(),binding_digest:sha256Schema,stage:z.enum(["composition","thumbnail"]),capture_ref:resourceRefSchema,artifact:artifactRefSchema,record:artifactRecordSchema,parent_receipt:resourceRefSchema.optional()}).strict();
/** Authenticate an already consumed source from retained control/JSON evidence.
 * This does not need its original media bytes, workspace, latest publication,
 * current defaults or any live execution/source authority. The child still
 * verifies its own copied sources and terminal media after this read. */
export async function readCompletedRetainedAudioHistory(options:{root:string;tasksRoot:string;resources:Pick<TaskResourceStore,"resolve">},input:CompletedCompositionRetainedAudioRequest,signal:AbortSignal){
 signal.throwIfAborted();
 const parent=creationAdmissionSchema.parse(input.parent),document=videoCreationDocumentSchema.parse(input.document),pin:CreationCompositionSourcePin=compositionSourcePinSchema.parse(input.pin),provenance=compositionAdmissionSchema.shape.provenance.element.parse(input.provenance);
 const admissions=new FileCreationAdmissionStore(options.root),tasks=new FsTaskStore(options.tasksRoot),owners=new FilePipelineRunCompositionStore(options.root),executions=new FileCompositionExecutionStore(options.root),sources=new FilePipelineSourceStore(options.root);
 const rawProducer=await admissions.get(provenance.operation_id),run=rawProducer&&await tasks.loadRun(rawProducer.task_id);
 if(!rawProducer||!run||run.status!=="completed")throw Error("composition_retained_audio_history_missing");
 const producer=creationAdmissionSchema.parse(rawProducer),identity=pipelineRunCompositionIdentitySchema.parse({task_id:run.task_id,created_at:run.created_at,pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version,provider_invocation_scope:run.provider_invocation_scope,origin:run.origin});
 if(provenance.operation_id!==pin.producer_operation_id||producer.operation_id!==provenance.operation_id||provenance.admission_digest!==compositionDigest(producer)||provenance.checkpoint_digest!==compositionDigest(provenance.checkpoint)||producer.input_digest!==compositionDigest(producer.request)||producer.identity_digest!==compositionDigest(creationAdmissionIdentity(producer)))throw Error("composition_retained_audio_history_mismatch");
 const owner=await owners.get(`pipeline_${compositionDigest(identity)}`);
 if(!owner)throw Error("composition_retained_audio_history_missing");
 const artifact=document.artifacts.find(artifact=>artifact.id===pin.original.id&&artifact.revision===pin.original.revision);
 if(!artifact||artifact.kind!=="video"||!same(artifact.content,pin.source)||artifact.digest!==pin.original.digest)throw Error("composition_retained_audio_history_mismatch");
 const source=completedRetainedAudioSource({parent,producer,run,checkpoint:provenance.checkpoint,artifact,document},owner);
 requireSame(source.record,pin.record);
 const captured=capturedComposition.parse(provenance.checkpoint.context.composition);
 requireSame(captured.owner_id,owner.id);requireSame(captured.document,owner.document);
 const storyId=`pipeline_${compositionDigest(identity)}_storyboard`,storyboard=await owners.get(storyId),sealed=await owners.getProduction(storyId);
 if(!storyboard||storyboard.phase.kind!=="storyboard"||storyboard.phase.feedback_derivation||!sealed?.creation_seal)throw Error("composition_retained_audio_history_missing");
 requireSame([storyboard.run,storyboard.scope,storyboard.workspace,storyboard.workspace_root_digest,storyboard.snapshots.creation],[owner.run,owner.scope,owner.workspace,owner.workspace_root_digest,owner.snapshots.creation]);
 requireSame([sealed.owner_id,sealed.owner_digest,sealed.plan_digest,sealed.checkpoint_digest],[storyboard.id,compositionDigest(storyboard),compositionDigest(sealed.plan),compositionDigest(sealed.checkpoint)]);
 requireSame(sealed.plan,owner.checkpoint.context.production_plan);requireSame(sealed.plan,provenance.checkpoint.context.production_plan);
 const proofs=[];
 for(const ref of source.materializations??[]){
  const proof=await readCompletedSourceReceiptProof({resources:options.resources,store:sources},ref,owner.run,signal);
  requireSame(proof.owner.creation_proof,{operation_id:producer.operation_id,admission_digest:compositionDigest(producer)});
  requireSame([proof.publication.artifact,proof.publication.record],[source.artifact,source.record]);proofs.push(proof);
 }
 assertRetainedAudioSourceProofs(owner.document,artifact,storyboard,source,proofs.map(proof=>proof.owner));
 // The capture selects its original receipt, never a later repaired publication.
 const intent={execution_id:owner.execution_id,owner:{kind:"pipeline-run" as const,admission_id:owner.id,task_id:owner.run.task_id,run_created_at:owner.run.created_at,request_digest:owner.request_digest}},journal=await executions.lookup(intent);
 if(!journal?.attempts.composition?.terminal_ref||!journal.attempts.thumbnail?.terminal_ref)throw Error("composition_retained_audio_history_missing");
 const binding=journal.binding;
 requireSame([binding.intent,binding.owner_digest,binding.task_id,binding.scope,binding.document,binding.document_digest,binding.variant,binding.budget,binding.styles],[intent,compositionDigest(owner),owner.run.task_id,owner.scope,owner.document,owner.document_digest,owner.variant,owner.budget,owner.styles]);
 requireSame(binding.sources,owner.sources.map(source=>({original:source.original,artifact:source.artifact,evidence:source.evidence})));
 requireSame(captured.work_ref,binding.work_ref);
 requireSame(await readCompositionProofJson(options.resources,binding.work_ref,owner.run.task_id,signal),owner.document);
 if(binding.source_receipts.length!==owner.sources.length)throw Error("composition_retained_audio_history_mismatch");
 for(const [index,ref] of binding.source_receipts.entries())requireSame(await readCompositionProofJson(options.resources,ref,owner.run.task_id,signal),{schema_version:1,owner_id:owner.id,owner_digest:compositionDigest(owner),source:owner.sources[index]});
 requireSame(await readCompositionProofJson(options.resources,captured.receipt_ref,owner.run.task_id,signal),{schema_version:1,execution_id:binding.intent.execution_id,binding_digest:compositionDigest(binding),video_receipt:journal.attempts.composition.terminal_ref,thumbnail_receipt:journal.attempts.thumbnail.terminal_ref});
 for(const stage of ["composition","thumbnail"] as const){
  const attempt=journal.attempts[stage]!,terminal=terminalProof.parse(await readCompositionProofJson(options.resources,attempt.terminal_ref!,owner.run.task_id,signal));
  const {digest,...artifact}=terminal.artifact;
  requireSame([terminal.execution_id,terminal.binding_digest,terminal.stage,terminal.capture_ref,artifact,terminal.parent_receipt??null],
   [binding.intent.execution_id,compositionDigest(binding),stage,attempt.capture_ref,stage==="composition"?binding.output:binding.thumbnail.output,stage==="composition"?null:journal.attempts.composition.terminal_ref]);
  if(terminal.record.task_id!==binding.task_id||terminal.record.kind!==terminal.artifact.kind||terminal.record.sha256!==digest||terminal.record.path!==(stage==="composition"?binding.output_path:binding.thumbnail_path)||terminal.record.size>binding.budget[stage].max_output_bytes)throw Error("composition_retained_audio_history_mismatch");
 }
 // Re-read all protected controls after asynchronous proof IO; no namespace repair.
 requireSame(await owners.get(owner.id),owner);requireSame(await owners.get(storyboard.id),storyboard);requireSame(await owners.getProduction(storyId),sealed);requireSame(await executions.lookup(intent),journal);requireSame(await admissions.get(producer.operation_id),producer);
 const latestRun=await tasks.loadRun(producer.task_id);
 if(!latestRun||latestRun.status!=="completed")throw Error("composition_retained_audio_history_mismatch");
 requireSame(pipelineRunCompositionIdentitySchema.parse({task_id:latestRun.task_id,created_at:latestRun.created_at,pipeline_id:latestRun.pipeline_id,pipeline_version:latestRun.pipeline_version,provider_invocation_scope:latestRun.provider_invocation_scope,origin:latestRun.origin}),identity);
 for(const [index,ref] of (source.materializations??[]).entries())requireSame(await readCompletedSourceReceiptProof({resources:options.resources,store:sources},ref,owner.run,signal),proofs[index]);
 signal.throwIfAborted();return source.record;
}
