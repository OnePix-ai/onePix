import type {AdoptedImageReference,AdoptedImageSource} from "../assets/adopted-image-sources.js";
import {createHash} from "node:crypto";
import {z} from "zod";
import {assetAdoptionReceiptSchema,assetPublicationSchema,assetSourceBindingSchema,artifactRefSchema,resourceRefSchema,type AssetAdoptionReceiptV1,type ResourceRef} from "@onepix/domain";
import {canonicalCreationValue,type ArtifactStore,type CreationStateV2,type CreationSessionStore} from "@onepix/application";
import {assetWorkspaceCommandSchema,isSecretBearingString,preflightSafeJsonValue,type CreationJournalEventV2,type CreationTurnV2} from "@onepix/agent-contracts";
import {FileAssetAdoptionStore,FileAssetPublicationStore,FileCreationResearchStore,FileWorkspaceOwnerStore} from "@onepix/persistence";
import {resolveCreationResearchArtifact} from "./creation-research-artifacts.js";
import {projectResearchEvidence} from "./creation-research-observation.js";
export interface CreationDurableActionEvidence {items:CreationTurnV2["observations"];truncated:boolean;}
export interface CreationDurableActionEvidenceOptions {root:string;state:CreationStateV2;events:readonly CreationJournalEventV2[];sessions:CreationSessionStore;artifacts:Pick<ArtifactStore,"get">&Partial<Pick<ArtifactStore,"list">>;verifyResource?(ref:ResourceRef):Promise<void>;verifyAdoptedImage?(ref:ReturnType<typeof artifactRefSchema.parse>,expected?:AdoptedImageReference):Promise<AdoptedImageSource|undefined>;}
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const FACT_LIMIT=32,BYTE_LIMIT=16*1024-512;
/** Whole verified facts only. Space is reserved for the runner's explicit truncation notice. */
export function boundCreationDurableObservations(items:CreationTurnV2["observations"],truncated=false):CreationDurableActionEvidence {
 const retained:CreationTurnV2["observations"]=[];
 for(const item of items){
  const checked=preflightSafeJsonValue(item,{maxSerializedBytes:BYTE_LIMIT,maxStringBytes:BYTE_LIMIT,maxArrayItems:128,maxObjectKeys:128,maxNodes:1024,maxDepth:16});
  if(retained.length>=FACT_LIMIT||!checked.ok||Buffer.byteLength(JSON.stringify({items:[...retained,item],truncated:true}))>BYTE_LIMIT){truncated=true;continue;}
  retained.push(item);
 }
 return {items:retained,truncated};
}
// Candidate shapes are locators only. The retained original owner records below establish facts.
const importLocator=z.object({id:z.string().regex(/^import_[a-f0-9]{26}$/u),task_id:z.string(),resource:resourceRefSchema,source:z.object({kind:z.enum(["download","screenshot"]),rights:z.literal("unknown"),source_url:z.string().max(8192),content_digest:z.string().regex(/^[a-f0-9]{64}$/u)}).passthrough(),media:z.object({artifact:artifactRefSchema}).passthrough().optional()}).passthrough();
const publicationOutput=z.object({publication:assetPublicationSchema}).passthrough();
type Original={event:CreationJournalEventV2;action:CreationJournalEventV2;tool:CreationTurnV2["observations"][number]["tool"];input:unknown};
type Candidate=Original&({kind:"import";locator:z.infer<typeof importLocator>}|{kind:"publication";publication:z.infer<typeof assetPublicationSchema>}|{kind:"adoption";receipt:AssetAdoptionReceiptV1;asset_package?:ResourceRef;adopted_images?:AdoptedImageReference[]});
/** Reconstruct bounded successful work evidence. No network, command recovery, writes or cached authority. */
export async function creationDurableActionEvidence(options:CreationDurableActionEvidenceOptions):Promise<CreationDurableActionEvidence>{
 const {root,state,events}=options,task=state.session.task_session_id,byId=new Map(events.map(event=>[event.event_id,event])),unique=new Map<string,Candidate>();
 for(const event of events){
  const observed=event.payload;
  if(event.task_session_id!==task||(observed.type!=="action.observation"&&observed.type!=="action.reconciliation")||observed.status!=="succeeded")continue;
  const action=byId.get(observed.action_event_id);if(!action||action.payload.type!=="action.intent")continue;
  const decision=byId.get(action.payload.decision_event_id);if(!decision||decision.payload.type!=="model.decision"||decision.payload.decision.type!=="command")continue;
  if(action.task_session_id!==task||decision.task_session_id!==task||action.payload.operation_id!==observed.operation_id||action.payload.continuation_id!==observed.continuation_id||decision.payload.continuation_id!==observed.continuation_id||decision.sequence>=action.sequence||action.sequence>=event.sequence||action.document_revision!==decision.document_revision||event.document_revision!==action.document_revision||event.stage!==action.stage||action.stage!==decision.stage)continue;
  const command=decision.payload.decision;
  if(command.tool.id==="assets.adopt"){
   if(!observed.output||typeof observed.output!=="object"||Array.isArray(observed.output))continue;
   const {asset_package,adopted_images,...raw}=observed.output,parsed=assetAdoptionReceiptSchema.safeParse(raw);if(!parsed.success)continue;
   const receipt=parsed.data,key=`adoption:${hash({version:receipt.version,work:receipt.target_work.id,scope:receipt.target_scope})}`;
   const pkg=asset_package===undefined?undefined:resourceRefSchema.safeParse(asset_package);if(pkg&&!pkg.success)continue;
   const images=adopted_images===undefined?undefined:z.array(z.object({entry_id:z.string().min(1).max(128),artifact:artifactRefSchema,binding:assetSourceBindingSchema.optional()}).strict()).max(128).safeParse(adopted_images);if(images&&!images.success)continue;
   if(!unique.has(key))unique.set(key,{event,action,tool:command.tool,input:command.input,kind:"adoption",receipt,...(images?.success?{adopted_images:images.data}:{}),...(pkg?.success?{asset_package:pkg.data}:{})});
  }else if(command.tool.id==="browser.download"||command.tool.id==="browser.screenshot"){
   const output=z.object({imported:importLocator}).passthrough().safeParse(observed.output);if(!output.success)continue;
   const locator=output.data.imported,key=`import:${hash({content_digest:locator.source.content_digest,source_url:locator.source.source_url,source_kind:locator.source.kind,rights:locator.source.rights,work_id:state.document.id,scope:state.session.scope,project_id:state.session.project_id??null,...(locator.source.source_url==="[redacted]"?{locator:locator.id}:{})})}`;
   if(!unique.has(key))unique.set(key,{event,action,tool:command.tool,input:command.input,kind:"import",locator});
  }else if(command.tool.id.startsWith("assets.")){
   const output=publicationOutput.safeParse(observed.output);if(!output.success)continue;
   const publication=output.data.publication,key=`publication:${hash(publication.version)}`;
   if(!unique.has(key))unique.set(key,{event,action,tool:command.tool,input:command.input,kind:"publication",publication});
  }
 }
 if(!unique.size)return {items:[],truncated:false};
 const owner=await new FileWorkspaceOwnerStore(root).get(task);
 const scope=state.session.project_id?{kind:"project",project_id:state.session.project_id}:{kind:"global"};
 if(!owner||owner.revoked||owner.source_read_revoked||hash(owner.scope)!==hash(scope))return {items:[],truncated:true};
 const research=new FileCreationResearchStore(root,{now:()=>new Date()}),publications=new FileAssetPublicationStore(root),adoptions=new FileAssetAdoptionStore(root),items:CreationTurnV2["observations"]=[],verifiedImports=new Set<string>();let truncated=unique.size>FACT_LIMIT;
 for(const candidate of [...unique.values()].slice(0,FACT_LIMIT)){
  try{
   if(candidate.action.payload.type!=="action.intent")continue;
   const action=candidate.action.payload,observed=candidate.event.payload;
   if(observed.type!=="action.observation"&&observed.type!=="action.reconciliation")continue;
   let output:CreationTurnV2["observations"][number]["output"];
   if(candidate.kind==="adoption"){
    const agentTask=`agtask_${hash(task).slice(0,32)}`,key=hash({task_session_id:task,operation_id:action.operation_id}),operationId=`asset_adopt_${hash({task:agentTask,key}).slice(0,40)}`;
    const saved=await adoptions.load(operationId),receipt=saved?.receipt,command=assetWorkspaceCommandSchema.parse(candidate.input);
    if(!receipt||command.operation!=="adopt"||hash(receipt)!==hash(candidate.receipt)||hash(command.version)!==hash(receipt.version)||receipt.target_task_id!==owner.task_id||receipt.target_work.id!==state.document.id||receipt.target_work.revision!==candidate.action.document_revision||receipt.target_work.revision>state.document.revision||hash(receipt.target_scope)!==hash(scope)||saved.admission.request_digest!==hash(saved.admission.request))throw Error("durable_adoption_owner_mismatch");
    for(const entry of receipt.entries){
     if("kind"in entry.target){
      const ref=entry.target,expected=`art_${hash({adoption:receipt.id,entry:entry.entry_id,taskId:receipt.target_task_id}).slice(0,26)}`;
      const records=(await options.artifacts.list?.(ref.task_id)??[]).filter(record=>record.path.startsWith(`asset-adoptions/${receipt.id}/${entry.entry_id}.`)&&record.sha256===ref.digest&&record.kind===ref.kind);
      if(ref.id!==expected||records.length!==1)throw Error("durable_adoption_artifact_missing");
      const bytes=await options.artifacts.get(ref.task_id,records[0]!.path);if(!bytes||createHash("sha256").update(bytes).digest("hex")!==ref.digest)throw Error("durable_adoption_bytes_mismatch");
     }else{if(!options.verifyResource)throw Error("durable_adoption_bytes_unavailable");await options.verifyResource(entry.target);}
    }
    if(candidate.asset_package){if(!saved.hydration||hash(candidate.asset_package)!==hash(saved.hydration.package)||!options.verifyResource)throw Error("durable_adoption_package_mismatch");await options.verifyResource(candidate.asset_package);}
    for(const image of candidate.adopted_images??[]){const source=await options.verifyAdoptedImage?.(image.artifact,image);if(!source||source.adoption_id!==receipt.id||source.entry_id!==image.entry_id||source.receipt_digest!==hash(receipt)||hash(source.binding??null)!==hash(image.binding??null))throw Error("durable_adoption_image_mismatch");}
    output=z.json().parse({kind:"asset_adoption",status:"adopted",version:receipt.version,adoption_id:receipt.id,entries:receipt.entries.map(({entry_id,target})=>({entry_id,target})),...(candidate.asset_package?{asset_package:candidate.asset_package}:{}),...(candidate.adopted_images?{adopted_images:candidate.adopted_images}:{}),receipt_digest:hash(receipt)});
   }else if(candidate.kind==="import"){
    const saved=await research.getImport(candidate.locator.task_id,candidate.locator.id);if(!saved||saved.task_session_id!==task||saved.task_id!==owner.task_id||saved.work_id!==state.document.id||saved.scope!==state.session.scope||saved.project_id!==state.session.project_id||saved.operation_id!==hash({task,action:candidate.action.event_id,operation:action.operation_id})||candidate.tool.id!==`browser.${saved.source.kind}`)throw Error("durable_import_owner_mismatch");
    const projected=projectResearchEvidence(JSON.parse(JSON.stringify(saved))),original=z.object({imported:z.unknown()}).passthrough().parse(observed.output);
    if(hash(projected)!==hash(original.imported))throw Error("durable_import_observation_mismatch");
    const ledger=await research.get(saved.grant_id),operation=ledger?.operations.find(value=>value.operation_id===saved.operation_id);
    if(!ledger||!operation||ledger.grant.task_session_id!==task||ledger.grant.work_id!==state.document.id||ledger.grant.scope!==state.session.scope||ledger.grant.project_id!==state.session.project_id||operation.action_id!==candidate.action.event_id||operation.tool_id!==candidate.tool.id||operation.input_digest!==saved.input_digest||saved.input_digest!==hash({command:candidate.tool,input:candidate.input,model_digest:ledger.grant.model_digest}))throw Error("durable_import_action_mismatch");
    const sourceKey=hash({content_digest:saved.source.content_digest,source_url:saved.source.source_url,source_kind:saved.source.kind,rights:saved.source.rights,work_id:saved.work_id,scope:saved.scope,project_id:saved.project_id??null});
    // Redacted URLs need their original locator read before distinct sources can be compared.
    if(verifiedImports.has(sourceKey))continue;
    if(saved.media){const verified=await resolveCreationResearchArtifact(options,task,saved.media.artifact);if(!verified||hash(verified)!==hash(saved))throw Error("durable_import_bytes_mismatch");}
    else {if(!options.verifyResource)throw Error("durable_import_bytes_unavailable");await options.verifyResource(saved.resource);}
    output={kind:"research_import",status:"imported",resource:saved.resource,...(saved.media?{artifact:saved.media.artifact}:{}),source_kind:saved.source.kind,...(!isSecretBearingString(saved.source.source_url)?{source_url:saved.source.source_url}:{source_url_digest:hash(saved.source.source_url)}),content_digest:saved.source.content_digest,byte_count:saved.byte_count,rights:saved.source.rights,import_id:saved.id,research_operation_id:saved.operation_id,receipt_digest:hash(saved)};
    verifiedImports.add(sourceKey);
   }else{
    const operationId=`asset_command_${hash({session:task,action:candidate.action.event_id}).slice(0,40)}`,saved=await publications.load(operationId),command=assetWorkspaceCommandSchema.parse(candidate.input);
    if(!saved?.receipt||saved.intent.source_authorization_digest!==hash(candidate.action)||saved.receipt.source_task_id!==owner.task_id||saved.receipt.source_work.id!==state.document.id||saved.receipt.source_work.revision!==candidate.action.document_revision||saved.receipt.source_work.revision>state.document.revision||candidate.tool.id!==`assets.${command.operation}`||hash(saved.receipt)!==hash(candidate.publication))throw Error("durable_publication_owner_mismatch");
    const retained=await publications.commandEvidence(hash({task:owner.task_id,path:`asset-commands/${operationId}.receipt.json`})),proof=z.object({command:assetWorkspaceCommandSchema,action_digest:z.string(),output:z.unknown()}).strict().parse(retained);
    if(proof.action_digest!==hash(candidate.action)||hash(proof.command)!==hash(command)||hash(publicationOutput.parse(proof.output).publication)!==hash(saved.receipt))throw Error("durable_publication_action_mismatch");
    output={status:"published",version:saved.receipt.version,publication_operation_id:operationId,source_work:{id:saved.receipt.source_work.id,revision:saved.receipt.source_work.revision},receipt_digest:hash(saved.receipt)};
   }
   items.push({operation_id:action.operation_id,tool:candidate.tool,status:"succeeded",output});
  }catch{truncated=true;}
 }
 const latestOwner=await new FileWorkspaceOwnerStore(root).get(task);if(hash(latestOwner)!==hash(owner))throw Error("durable_evidence_authority_changed");
 return boundCreationDurableObservations(items,truncated);
}
