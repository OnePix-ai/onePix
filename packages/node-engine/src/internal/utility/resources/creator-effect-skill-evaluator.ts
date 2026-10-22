import { createHash } from "node:crypto";
import { canonicalCreationValue, unwrapResource } from "@onepix/application";
import { creationResearchOutcomeSchema, creationResearchImportSchema, workspaceCommandSchema, workspaceMutationReceiptSchema, type CreationJournalEventV2 } from "@onepix/agent-contracts";
import { sameResourceRevision } from "@onepix/domain";
import { browserObservationSchema, webSearchResultPageSchema } from "@onepix/research";
import { FileCreationModelPinStore, FileCreationResearchStore, FileSkillEvaluationTrialStore, FileWorkspaceOperationStore, FileWorkspaceOwnerStore, type SkillEvaluationTrialAdmission } from "@onepix/persistence";
import type { SkillEvaluationOutcome, SkillEvaluationRequest } from "@onepix/library-management";
import type { DesktopCreationEntry } from "../task-session/creation-entry.js";
import type { createDesktopCreationResourceSources } from "./sources.js";
import { projectResearchEvidence } from "../task-session/creation-research-observation.js";
import { creationModelIdentitySchema } from "../agent/runtime-factory.js";

const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
const digest=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
type Event=CreationJournalEventV2;
type Sources=Awaited<ReturnType<typeof createDesktopCreationResourceSources>>;
type Pair={request:Event;decision:Event;action:Event;observation:Event};
export interface CreatorEffectEvidencePorts {
 readonly workspaceLookup?: (input:{session_id:string;action_id:string;command:unknown},signal:AbortSignal)=>Promise<unknown>;
 readonly researchLookup?: (input:{schema_version:1;task_session_id:string;action_event_id:string;command:{id:string;version:"1.0.0"};input:unknown},signal:AbortSignal)=>Promise<unknown>;
}
export interface CreatorEffectSkillEvaluationInput extends CreatorEffectEvidencePorts {
 readonly trial_id:string|undefined;
 readonly request:SkillEvaluationRequest;
 readonly entry:DesktopCreationEntry;
 readonly sources:Sources;
 readonly root:string;
 readonly task_session_id:string;
 readonly original_action:Event;
 readonly protected_source?:boolean;
 readonly signal:AbortSignal;
 readonly check:()=>Promise<void>;
 readonly current_availability_digest:string;
 readonly judge?: (trial:SkillEvaluationTrialAdmission,cases:Extract<SkillEvaluationOutcome,{state:"completed"}>["cases"],originalOutputs:readonly {id:string;outputs:readonly unknown[]}[])=>Promise<SkillEvaluationOutcome>;
}
function paired(events:readonly Event[],trial:SkillEvaluationTrialAdmission,after:number):Pair[]{
 const byId=new Map(events.map(event=>[event.event_id,event]));
 const pairs:Pair[]=[];
 for(const action of events){
  if(action.payload.type!=="action.intent"||action.payload.continuation_id!==trial.continuation_id||action.sequence<=after)continue;
  const decision=byId.get(action.payload.decision_event_id);
  if(decision?.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||decision.sequence>=action.sequence)continue;
  const request=byId.get(decision.payload.request_event_id);
  if(request?.payload.type!=="model.request"||request.sequence>=decision.sequence||request.sequence<=after||!request.payload.applied_resources.some(proof=>proof.trial_id===trial.trial_id&&sameResourceRevision(proof.ref,trial.candidate_ref)&&proof.page_digest===trial.page_digest&&proof.source.kind==="skill_file"&&proof.source.path==="SKILL.md"&&proof.offset===0))continue;
  const operation=action.payload.operation_id;
  const observation=events.findLast(event=>event.payload.type==="action.observation"&&event.payload.action_event_id===action.event_id&&event.payload.operation_id===operation);
  if(!observation||observation.sequence<=action.sequence)continue;
  pairs.push({request,decision,action,observation});
 }
 return pairs;
}
const unavailable=(request:SkillEvaluationRequest,issue:string):SkillEvaluationOutcome=>({...request.binding,state:"unavailable",issues:[issue]});
const pending=(request:SkillEvaluationRequest,issue:string):SkillEvaluationOutcome=>({...request.binding,state:"pending",progress:"unknown",issues:[issue]});
/** Read-only reconciliation of original ordinary actions. No command is dispatched here. */
export async function evaluateCreatorEffectSkill(input:CreatorEffectSkillEvaluationInput):Promise<SkillEvaluationOutcome>{
 const {request,entry,signal}=input;
 if(!input.trial_id)return unavailable(request,"trial_context_closed: effect examples require an original creator trial ID");
 await input.check();signal.throwIfAborted();
 const trial=await new FileSkillEvaluationTrialStore(input.root).read(input.trial_id);
 if(!trial||trial.task_session_id!==input.task_session_id||!sameResourceRevision(trial.candidate_ref,request.binding.resource_ref)||trial.bundle_digest!==request.binding.bundle_digest||trial.examples_digest!==request.binding.examples_digest)return unavailable(request,"skill_trial_exact_source_mismatch");
 if(trial.availability_digest!==input.current_availability_digest)return unavailable(request,"grant_revoked: skill trial availability changed");
 const modelPin=await new FileCreationModelPinStore({root:input.root,modelSchema:creationModelIdentitySchema}).get({task_session_id:trial.task_session_id,continuation_id:trial.continuation_id,original_owner_digest:trial.original_owner_digest});
 if(!modelPin||modelPin.model.model_digest!==trial.model_digest)return unavailable(request,"skill_trial_original_model_pin_missing");
 const events:Event[]=[];await entry.journal.visit(trial.task_session_id,event=>events.push(event));
 const access={actor:"agent" as const,task_scope:trial.scope,allow_global:true};
 const validation=input.protected_source?undefined:unwrapResource(await input.sources.ownerDependencies.skill.admissions.readOriginal(access,request.binding.operation_id));
 const stateCommand=validation?.command.primary;
 if(input.protected_source){
  const action=input.original_action.payload,decision=action.type==="action.intent"?events.find(event=>event.event_id===action.decision_event_id):undefined;
  if(action.type!=="action.intent"||decision?.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||decision.payload.decision.tool.id!=="resources.skill.prove"||!same(decision.payload.decision.input,{schema_version:1,ref:trial.candidate_ref,trial_id:trial.trial_id}))return unavailable(request,"skill_trial_protected_proof_action_mismatch");
 }else if(!validation||validation.command.action!=="validate"||validation.admitted_at!==input.original_action.timestamp||stateCommand?.kind!=="state"||!sameResourceRevision(stateCommand.state.ref,trial.candidate_ref))return unavailable(request,"skill_trial_validation_owner_mismatch");
 const candidate=unwrapResource(await input.sources.repositories.skill.get(access,{kind:"skill",id:trial.candidate_ref.id,scope:trial.candidate_ref.scope}));
 if(candidate?.state.status.lifecycle!=="live"||!sameResourceRevision(candidate.state.ref,trial.candidate_ref)||candidate.state.state_revision!==(input.protected_source?trial.candidate_state_revision:stateCommand?.state.state_revision)||!input.protected_source&&candidate.state.status.validation.state!=="pending"||input.protected_source&&candidate.content.metadata.origin!=="system")return unavailable(request,"skill_trial_superseded");
 if(digest(candidate.content.body.resource_dependencies)!==trial.dependency_digest||digest(["creator-effect-trial-v1",candidate.content.body.manifest.effect_requirements])!==trial.policy_digest)return unavailable(request,"skill_trial_dependency_or_policy_changed");
 const byId=new Map(events.map(event=>[event.event_id,event]));
 const admission=byId.get(trial.action_event_id),admissionDecision=admission?.payload.type==="action.intent"?byId.get(admission.payload.decision_event_id):undefined;
 const admissionObservation=events.findLast(event=>event.payload.type==="action.observation"&&event.payload.action_event_id===trial.action_event_id);
 if(admission?.payload.type!=="action.intent"||admission.payload.operation_id!==trial.action_operation_id||admission.payload.continuation_id!==trial.continuation_id||admission.document_revision!==trial.document_revision||admissionDecision?.payload.type!=="model.decision"||admissionDecision.payload.decision.type!=="command"||admissionDecision.payload.decision.tool.id!=="resources.skill.trial"||!same(admissionDecision.payload.decision.input,{schema_version:1,ref:trial.candidate_ref})||admissionObservation?.payload.type!=="action.observation"||admissionObservation.payload.status!=="succeeded"||!same((admissionObservation.payload.output as {trial_id?:unknown}).trial_id,trial.trial_id))return unavailable(request,"skill_trial_original_admission_missing");
 const pairs=paired(events,trial,admissionObservation.sequence);
 const owner=await new FileWorkspaceOwnerStore(input.root).get(trial.task_session_id);
 const outputPrefix=owner?`onepix-output/${owner.task_id}/skill-trials/${trial.trial_id}`:undefined;
 const workspaceEvidence=new FileWorkspaceOperationStore(input.root);
 const used=new Set<string>();
 const cases:Extract<SkillEvaluationOutcome,{state:"completed"}>["cases"]=[];
 const originalOutputs:{id:string;outputs:unknown[]}[]=[];
 for(const example of request.examples){
  if(example.execution?.kind!=="effect")return unavailable(request,"unsupported_permission_projection: effect trial contains a text example");
  const checks:Extract<SkillEvaluationOutcome,{state:"completed"}>["cases"][number]["checks"]=[];
  const outputs:unknown[]=[];
  for(const check of example.execution.checks){
   if(check.kind==="workspace"&&!["read","write","patch","copy"].includes(check.operation))return unavailable(request,`unsupported_owner: workspace.${check.operation} has no supported trial check protocol`);
   const expected=trial.cases.find(item=>item.example_id===example.id&&item.check_id===check.id);
   if(!expected)return unavailable(request,"skill_trial_original_controlled_input_missing");
   const match=pairs.find(pair=>{
    if(used.has(pair.action.event_id)||pair.decision.payload.type!=="model.decision"||pair.decision.payload.decision.type!=="command"||pair.observation.payload.type!=="action.observation")return false;
    if(pair.action.document_revision!==trial.document_revision||pair.action.stage!==admission.stage||pair.action.sequence>=input.original_action.sequence)return false;
    const decision=pair.decision.payload.decision;
    const claim=decision.skill_trial;
    if(!claim||claim.trial_id!==trial.trial_id||claim.example_id!==example.id||claim.check_id!==check.id||claim.input_digest!==expected.input_digest||decision.tool.id!==expected.command.id||decision.tool.version!==expected.command.version)return false;
    if(check.kind==="workspace"){
     if(!outputPrefix||decision.tool.id!==`workspace.${check.operation}`)return false;
     const parsed=workspaceCommandSchema.safeParse(decision.input);
     return parsed.success&&parsed.data.root_id===owner!.root_id&&("destination" in parsed.data?parsed.data.destination:parsed.data.path)===`${outputPrefix}/${check.path}`;
    }
    return check.kind==="research"?decision.tool.id===check.action:decision.tool.id===check.command;
   });
   if(!match)return pending(request,`skill_trial_awaiting_evidence:${example.id}:${check.id}`);
   used.add(match.action.event_id);
   outputs.push(null);
   if(match.observation.payload.type!=="action.observation"||match.observation.payload.status==="unknown"||match.observation.payload.status==="running")return pending(request,`skill_trial_original_outcome_unknown:${example.id}:${check.id}`);
   if(match.observation.payload.status!=="succeeded"){
    checks.push({id:check.id,passed:false,evidence:`Original ${match.action.event_id} action failed`});continue;
   }
   if(check.kind==="workspace"){
    if(!owner||!outputPrefix)return unavailable(request,"unsupported_owner: original workspace owner is unavailable");
    const decision=match.decision.payload;
    if(decision.type!=="model.decision"||decision.decision.type!=="command")throw Error("skill_trial_decision_missing");
    const command=workspaceCommandSchema.parse(decision.decision.input);
    if(command.operation==="write"&&command.expected_sha256!==null)return unavailable(request,"scope_denied: trial write requires a missing destination");
    if(["move","trash","restore","export","import"].includes(command.operation)||command.operation==="copy"&&!command.destination.startsWith(`${outputPrefix}/`))return unavailable(request,"scope_denied: this workspace operation cannot establish a retained trial result");
    const original=await workspaceEvidence.get(digest({task_session_id:trial.task_session_id,operation_id:match.action.payload.type==="action.intent"?match.action.payload.operation_id:""}));
    if(!original||original.action_id!==match.action.event_id||original.session_id!==trial.task_session_id||original.task_id!==owner.task_id||original.root_id!==owner.root_id||original.root_identity!==owner.root_identity||original.root_revision!==owner.root_revision||original.command_sha256!==digest(command))return unavailable(request,"skill_trial_workspace_original_binding_missing");
    if(command.operation==="read"){
     // Main retained the exact operation binding before reading and revalidated
     // it before returning. Its original journal output is the read proof; a
     // read does not create a native mutation receipt and must not be repeated.
     const output=match.observation.payload.output;
     if(typeof output!=="object"||output===null||!("text" in output)||typeof output.text!=="string"||!("sha256" in output)||typeof output.sha256!=="string"||!("byte_length" in output)||typeof output.byte_length!=="number"||!("total_bytes" in output)||typeof output.total_bytes!=="number"||!("offset" in output)||output.offset!==0||command.offset!==0||command.length<output.total_bytes||output.total_bytes!==output.byte_length||Buffer.byteLength(output.text)!==output.total_bytes||createHash("sha256").update(output.text).digest("hex")!==output.sha256)return unavailable(request,"skill_trial_workspace_read_digest_mismatch");
     outputs[outputs.length-1]={check_id:check.id,text:output.text};
     checks.push({id:check.id,passed:true,evidence:`Original workspace read ${original.operation_id} retained ${output.sha256}`});
     await input.check();signal.throwIfAborted();continue;
    }
    if(!input.workspaceLookup)return unavailable(request,"unsupported_owner: original workspace lookup is unavailable");
    const receipt=workspaceMutationReceiptSchema.parse(await input.workspaceLookup({session_id:trial.task_session_id,action_id:match.action.event_id,command},signal));
    if(!same(receipt,match.observation.payload.output)||receipt.operation_id!==original.operation_id||receipt.binding_sha256!==original.binding_sha256||receipt.status!=="committed"||!receipt.sha256)return unavailable(request,"skill_trial_workspace_receipt_mismatch");
    if(check.readback){
     const read=pairs.find(pair=>{
      if(pair.action.sequence<=match.observation.sequence||pair.action.sequence>=input.original_action.sequence||pair.decision.payload.type!=="model.decision"||pair.decision.payload.decision.type!=="command"||pair.decision.payload.decision.tool.id!=="workspace.read"||pair.observation.payload.type!=="action.observation"||pair.observation.payload.status!=="succeeded")return false;
      const source=workspaceCommandSchema.safeParse(pair.decision.payload.decision.input);
      if(!source.success||source.data.operation!=="read"||source.data.root_id!==command.root_id||source.data.path!==(command.operation==="copy"?command.destination:command.path)||source.data.offset!==0||source.data.length<receipt.byte_count)return false;
      const output=pair.observation.payload.output;
      return typeof output==="object"&&output!==null&&(output as {sha256?:unknown}).sha256===receipt.sha256&&(output as {total_bytes?:unknown}).total_bytes===receipt.byte_count&&(output as {byte_length?:unknown}).byte_length===receipt.byte_count&&typeof (output as {text?:unknown}).text==="string"&&Buffer.byteLength((output as {text:string}).text)===receipt.byte_count&&createHash("sha256").update((output as {text:string}).text).digest("hex")===receipt.sha256;
     });
     if(!read)return pending(request,`skill_trial_readback_missing:${example.id}:${check.id}`);
     const readOutput=read.observation.payload.type==="action.observation"?read.observation.payload.output:undefined;
     if(typeof readOutput==="object"&&readOutput!==null&&typeof (readOutput as {text?:unknown}).text==="string")outputs[outputs.length-1]={check_id:check.id,text:(readOutput as {text:string}).text};
    }
    checks.push({id:check.id,passed:true,evidence:`Original workspace receipt ${receipt.operation_id} committed ${receipt.sha256}`});
   }else if(check.kind==="research"){
    if(!input.researchLookup)return unavailable(request,"unsupported_owner: original research lookup is unavailable");
    const decision=match.decision.payload;if(decision.type!=="model.decision"||decision.decision.type!=="command")throw Error("skill_trial_decision_missing");
    const original=creationResearchOutcomeSchema.safeParse(await input.researchLookup({schema_version:1,task_session_id:trial.task_session_id,action_event_id:match.action.event_id,command:{id:decision.decision.tool.id,version:"1.0.0"},input:decision.decision.input},signal));
    if(!original.success||original.data.status!=="succeeded")return unavailable(request,"skill_trial_research_receipt_mismatch");
    const output=original.data.output,projected=projectResearchEvidence(output);
    if(!same(projected,match.observation.payload.output))return unavailable(request,"skill_trial_research_receipt_mismatch");
    const search=webSearchResultPageSchema.safeParse(output),browser=browserObservationSchema.safeParse(output);
    const imported=creationResearchImportSchema.safeParse(typeof output==="object"&&output!==null&&"imported" in output?output.imported:output);
    if(imported.success){
     const retained=await new FileCreationResearchStore(input.root,{now:()=>new Date()}).getImport(imported.data.task_id,imported.data.id);
     if(!retained||!same(retained,imported.data)||retained.task_session_id!==trial.task_session_id||retained.source.content_digest!==retained.resource.digest)return unavailable(request,"skill_trial_research_import_provenance_mismatch");
    }
    const count=search.success?search.data.results.length:browser.success||imported.success?1:0;
    if(count<check.min_sources)return unavailable(request,"skill_trial_research_provenance_missing");
    // Provenance uses the retained original; semantic judging sees only the safe journal view.
    const safeBrowser=browserObservationSchema.safeParse(projected),safeSearch=webSearchResultPageSchema.safeParse(projected);
    if(safeBrowser.success&&safeBrowser.data.page.text.trim())outputs[outputs.length-1]={check_id:check.id,text:safeBrowser.data.page.text,source:safeBrowser.data.page.canonical_url};
    else if(safeSearch.success){const snippets=safeSearch.data.results.map(result=>result.snippet).filter((value):value is string=>typeof value==="string"&&!!value.trim());if(snippets.length)outputs[outputs.length-1]={check_id:check.id,text:snippets.join("\n")};}
    checks.push({id:check.id,passed:true,evidence:`Original research action ${match.action.event_id} retained ${count} source(s)`});
   }else{
    if(match.action.payload.type!=="action.intent")throw Error("skill_trial_media_action_missing");
    const admission=await entry.admissions.get(match.action.payload.operation_id);
    if(!admission||admission.source.kind!=="stage"||admission.task_session_id!==trial.task_session_id||admission.document.revision!==trial.document_revision||admission.source.action_event_id!==match.action.event_id)return unavailable(request,"skill_trial_media_stage_admission_missing");
    const outcome=await entry.lookup(admission);
    if(typeof outcome!=="object"||outcome===null||(outcome as {status?:unknown}).status!=="succeeded"||!same(outcome,match.observation.payload.output))return unavailable(request,"skill_trial_media_original_outcome_missing");
    const refs=(outcome as {artifacts?:unknown[]}).artifacts??[];
    const valid=[];for(const ref of refs)if(typeof ref==="object"&&ref!==null&&(ref as {kind?:unknown}).kind===check.artifact_kind&&await entry.verifyOriginalFinalArtifact(ref as Parameters<typeof entry.verifyOriginalFinalArtifact>[0]))valid.push(ref);
    if(!valid.length)return unavailable(request,"skill_trial_media_artifact_unverified");
    checks.push({id:check.id,passed:true,evidence:`Original kernel operation ${match.action.payload.operation_id} retained verified video`});
   }
   await input.check();signal.throwIfAborted();
  }
  cases.push({id:example.id,checks});
  originalOutputs.push({id:example.id,outputs});
 }
 // Quality judgment cannot repair a failed original effect or spend its model
 // allowance before every deterministic owner check succeeds.
 if(cases.some(example=>example.checks.some(check=>!check.passed)))return {...request.binding,state:"completed",cases};
 if(request.examples.some(example=>example.criteria.some(criterion=>criterion.assessment==="semantic"))){
  for(const example of request.examples){
   if(!example.criteria.some(criterion=>criterion.assessment==="semantic"))continue;
   const observed=originalOutputs.find(item=>item.id===example.id)?.outputs??[];
   for(const criterion of example.criteria){
    if(criterion.assessment!=="semantic")continue;
    if(criterion.evidence_modality!=="text")return unavailable(request,`skill_trial_semantic_modality_unavailable:${example.id}:${criterion.id}`);
    if(!observed.some(value=>typeof value==="object"&&value!==null&&(value as {check_id?:unknown}).check_id===criterion.id&&typeof (value as {text?:unknown}).text==="string"&&!!(value as {text:string}).text.trim()))return unavailable(request,`skill_trial_semantic_text_unavailable:${example.id}:${criterion.id}`);
   }
  }
  if(!input.judge)return unavailable(request,"skill_trial_semantic_judgment_required: original validation model judgment is not available");
  const judged=await input.judge(trial,cases,originalOutputs);
  if(judged.state!=="completed")return judged;
  if(!same(judged.operation_id,request.binding.operation_id)||!sameResourceRevision(judged.resource_ref,request.binding.resource_ref)||judged.bundle_digest!==request.binding.bundle_digest||judged.examples_digest!==request.binding.examples_digest)return unavailable(request,"skill_trial_semantic_binding_mismatch");
  for(const example of request.examples){
   const semantic=example.criteria.filter(criterion=>criterion.assessment==="semantic");
   if(!semantic.length)continue;
   const found=judged.cases.find(item=>item.id===example.id),target=cases.find(item=>item.id===example.id);
   if(!found||!target||found.checks.length!==semantic.length||semantic.some(criterion=>!found.checks.some(check=>check.id===criterion.id&&check.evidence.trim().length)))return unavailable(request,"skill_trial_semantic_checks_missing");
  }
  return {...request.binding,state:"completed",cases:cases.map(item=>{
   const semantic=request.examples.find(example=>example.id===item.id)!.criteria.filter(criterion=>criterion.assessment==="semantic");
   const found=judged.cases.find(entry=>entry.id===item.id);
   return {...item,checks:item.checks.map(check=>semantic.some(criterion=>criterion.id===check.id)?found!.checks.find(entry=>entry.id===check.id)!:check)};
  })};
 }
 return {...request.binding,state:"completed",cases};
}
