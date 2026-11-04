import {z} from "zod";
import {artifactRecordSchema,resourceRefSchema} from "@onepix/domain";
import {dialogueCaptionRestoreSchema,restoreAutomaticDialogueCaption,shortDramaPipelineInputSchema,canonicalCreationValue,type DialogueCaptionRestoreIntent,type DialogueCaptionAuthority,type ArtifactStore,type CreationStateV2} from "@onepix/application";
import {FileWorkspaceOwnerStore} from "@onepix/persistence";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import type {DesktopCreationEntry} from "../task-session/creation-entry.js";
import type {CreationResourceExecution} from "../task-session/creation-runner-factory.js";
import type {NativeDramaEvidenceReaders} from "./evidence-readers.js";
import {assertOwnedProductionMetadata} from "./production-custody.js";
import {productionBytesDigest,productionDigest} from "./files.js";
export interface NativeDialogueCaptionRestoreOptions {root:string;entry():DesktopCreationEntry;artifacts:ArtifactStore;evidence:Pick<NativeDramaEvidenceReaders,"readProduction">;}
const hash=z.string().regex(/^[a-f0-9]{64}$/u);
const proofSchema=z.object({
 schema_version:z.literal(1),kind:z.literal("dialogue-caption-restore"),session_id:z.string(),work_id:z.string(),operation_id:z.string(),
 action_digest:hash,request_digest:hash,owner_digest:hash,intent:dialogueCaptionRestoreSchema,
 source_task_id:z.string(),source_admission_digest:hash,source_snapshot:resourceRefSchema,screenplay:resourceRefSchema,authority_digest:hash,
 before_document_digest:hash,after_document_digest:hash,
}).strict();
type Proof=z.infer<typeof proofSchema>;
const same=(a:unknown,b:unknown)=>productionDigest(a)===productionDigest(b);
/** Native caption-only write. Authenticated production evidence supplies every automatic value. */
export class NativeDialogueCaptionRestores {
 constructor(private readonly options:NativeDialogueCaptionRestoreOptions){}
 private operation(execution:CreationResourceExecution){return `caption_restore_${productionDigest([execution.task_session_id,execution.action.event_id])}`;}
 private path(operation:string){return `production/caption-restores/${operation}.json`;}
 private input(execution:CreationResourceExecution,raw:DialogueCaptionRestoreIntent){
  const intent=dialogueCaptionRestoreSchema.parse(raw);
  if(execution.request.command.id!=="creation.caption.restore"||execution.request.command.version!=="1.0.0"||!same(dialogueCaptionRestoreSchema.parse(execution.request.input),intent))throw Error("caption_restore_request_mismatch");
  return intent;
 }
 private async owner(state:CreationStateV2){
  const owner=await new FileWorkspaceOwnerStore(this.options.root).get(state.session.task_session_id);
  if(!owner||owner.revoked||owner.source_read_revoked||owner.scope.kind!==state.session.scope||owner.scope.kind==="project"&&owner.scope.project_id!==state.session.project_id)throw Error("caption_restore_workspace_required");
  return owner;
 }
 private async source(state:CreationStateV2,execution:CreationResourceExecution,signal:AbortSignal){
  const before=state.document,entry=this.options.entry();
  if(before.work_kind!=="video"||!before.production?.snapshot||!before.production.screenplay)throw Error("caption_restore_completed_source_required");
  const source=await assertOwnedProductionMetadata(entry,{task_session_id:state.session.task_session_id,work_id:before.id,scope:state.session.scope,project_id:state.session.project_id},before.production.snapshot.task_id);
  await execution.revalidate();signal.throwIfAborted();const bundle=await this.options.evidence.readProduction(source.task_id,signal);
  if(!same(bundle.admission,source)||!same(bundle.output.snapshot,before.production.snapshot)||bundle.inputs.task_id!==source.task_id||bundle.inputs.document.id!==before.id)throw Error("caption_restore_current_selection");
  const input=shortDramaPipelineInputSchema.parse("kind"in source.request?undefined:source.request.input),mode=input.video.dialogue_route,canonical=before.production.screenplay,measured=bundle.inputs.screenplay.reference;
  // The completed snapshot retains the work's canonical selection. Native readProduction
  // authenticates the task-local screenplay adoption (original selection and source copy),
  // whose locator can differ while its canonical content supplies the measured authority.
  if(measured.task_id!==source.task_id||!same(bundle.inputs.document.production?.screenplay??measured,canonical)||!same(measured,canonical)&&(
   source.document.work_kind!=="video"||!same(source.document.production?.screenplay??null,canonical)||input.screenplay.kind!=="retained"||!same(input.screenplay.reference,canonical)
  ))throw Error("caption_restore_canonical_not_ready");
  if(bundle.inputs.dialogue_mode!==(mode==="voiceover"?"voiceover":undefined))throw Error("caption_restore_dialogue_mode");
  const authority:DialogueCaptionAuthority={screenplay:bundle.inputs.screenplay.value,characters:bundle.inputs.characters,mode,clock:bundle.inputs.clock.value,dialogue:bundle.inputs.dialogue};
  return{source,authority,snapshot:before.production.snapshot,screenplay:before.production.screenplay};
 }
 private async readProof(source:CreationAdmissionV2,operation:string,signal:AbortSignal){
  signal.throwIfAborted();const path=this.path(operation),rows=(await this.options.artifacts.list(source.task_id)).filter(row=>row.path===path);
  if(!rows.length)return undefined;if(rows.length!==1)throw Error("caption_restore_proof_ambiguous");
  const record=artifactRecordSchema.parse(rows[0]);if(record.task_id!==source.task_id||record.kind!=="caption-restore"||record.size>100_000)throw Error("caption_restore_proof_invalid");
  const bytes=this.options.artifacts.getVerified?await this.options.artifacts.getVerified(record):await this.options.artifacts.get(source.task_id,path);
  if(!bytes||bytes.length!==record.size||productionBytesDigest(bytes)!==record.sha256)throw Error("caption_restore_proof_invalid");
  signal.throwIfAborted();return proofSchema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)));
 }
 private output(proof:Proof){return{schema_version:1,shot_id:proof.intent.shot_id,utterance_id:proof.intent.utterance_id,fields:proof.intent.fields,work_revision:proof.intent.expected_revision+1};}
 async restore(execution:CreationResourceExecution,raw:DialogueCaptionRestoreIntent,signal:AbortSignal){
  const intent=this.input(execution,raw);signal.throwIfAborted();await execution.revalidate();
  const replay=await this.lookup(execution,intent,signal);if(replay)return replay.output;
  const entry=this.options.entry(),state=await entry.sessions.get(execution.task_session_id);
  if(!state||state.document.work_kind!=="video")throw Error("caption_restore_owner_missing");
  if(state.document.revision!==intent.expected_revision)throw Error("dialogue_caption_restore_stale_revision");
  const owner=await this.owner(state),{source,authority,snapshot,screenplay}=await this.source(state,execution,signal),before=state.document;
  const document=await restoreAutomaticDialogueCaption(before,intent,authority),operation=this.operation(execution);
  const check=async()=>{
   signal.throwIfAborted();await execution.revalidate();const current=await entry.sessions.get(execution.task_session_id);
   if(!current||current.revision!==state.revision||!same(current.document,before)||!same(await this.owner(current),owner))throw Error("caption_restore_current_selection");
   if(!same(await assertOwnedProductionMetadata(entry,{task_session_id:execution.task_session_id,work_id:before.id,scope:state.session.scope,project_id:state.session.project_id},source.task_id),source))throw Error("caption_restore_source_changed");
  };
  const proof=proofSchema.parse({schema_version:1,kind:"dialogue-caption-restore",session_id:execution.task_session_id,work_id:before.id,operation_id:operation,action_digest:productionDigest(execution.action),request_digest:productionDigest(execution.request),owner_digest:productionDigest(owner),intent,source_task_id:source.task_id,source_admission_digest:source.identity_digest,source_snapshot:snapshot,screenplay,authority_digest:productionDigest(authority),before_document_digest:productionDigest(before),after_document_digest:productionDigest(document)});
  await check();const prior=await this.readProof(source,operation,signal);if(prior&&!same(prior,proof))throw Error("caption_restore_original_request");
  await this.options.artifacts.put({task_id:source.task_id,path:this.path(operation),kind:"caption-restore",bytes:new TextEncoder().encode(canonicalCreationValue(proof)),admit:check});
  await entry.sessions.reviseDocument({task_session_id:execution.task_session_id,expected_revision:state.revision,operation_id:operation,document},check);
  return this.output(proof);
 }
 async lookup(execution:CreationResourceExecution,raw:DialogueCaptionRestoreIntent,signal:AbortSignal){
  const intent=this.input(execution,raw);signal.throwIfAborted();await execution.revalidate();
  const entry=this.options.entry(),state=await entry.sessions.get(execution.task_session_id),operation=this.operation(execution),receipt=state?.receipts.find(row=>row.operation_id===operation);
  if(!state||!receipt)return undefined;
  const owner=await this.owner(state),{source,authority,snapshot,screenplay}=await this.source(state,execution,signal),proof=await this.readProof(source,operation,signal);
  if(!proof||proof.session_id!==execution.task_session_id||proof.work_id!==state.document.id||proof.operation_id!==operation||proof.action_digest!==productionDigest(execution.action)||proof.request_digest!==productionDigest(execution.request)||proof.owner_digest!==productionDigest(owner)||!same(proof.intent,intent)||proof.source_task_id!==source.task_id||proof.source_admission_digest!==source.identity_digest||!same(proof.source_snapshot,snapshot)||!same(proof.screenplay,screenplay)||proof.authority_digest!==productionDigest(authority))throw Error("caption_restore_original_request");
  const before=await entry.sessions.store.getDocument(execution.task_session_id,intent.expected_revision),after=await entry.sessions.store.getDocument(execution.task_session_id,intent.expected_revision+1);
  if(before?.work_kind!=="video"||after?.work_kind!=="video"||proof.before_document_digest!==productionDigest(before)||proof.after_document_digest!==productionDigest(after)||!same(before.production?.snapshot,snapshot)||!same(before.production?.screenplay,screenplay)||!same(after,await restoreAutomaticDialogueCaption(before,intent,authority))||receipt.document_revision!==after.revision||receipt.command_identity!==productionDigest({kind:"revise_document",task_session_id:execution.task_session_id,operation_id:operation,document:after}))throw Error("caption_restore_native_receipt");
  signal.throwIfAborted();await execution.revalidate();const current=await entry.sessions.get(execution.task_session_id);
  if(!current||current.revision!==state.revision||!same(current.document,state.document)||!same(await this.owner(current),owner))throw Error("caption_restore_current_selection");
  return{status:"succeeded" as const,output:this.output(proof)};
 }
}
