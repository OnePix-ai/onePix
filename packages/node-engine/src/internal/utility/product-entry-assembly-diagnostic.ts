import {existsSync,realpathSync} from "node:fs";
import {join,sep} from "node:path";
import type {UtilityExecutionMode} from "../utility-execution-mode.js";
export type ProductEntryAssemblyStage="workspace.describe"|"runtime.ffmpeg"|"resources.host"|"commands"|"registry.snapshot"|"planner.approve"|"authorization.context"|"resources.resolve"|"render.pool"|"composition.admit"|"composition.reconcile"|"completion.owner"|"completion.delivery"|"completion.observe"|"composition.verify"|"checkpoint.save";
export interface ProductEntryRenderIdentity {readonly request_id:string;readonly correlation_id:string;readonly task_id:string;}
export interface ProductEntryCompositionIdentity {readonly task_id:string;}
export interface ProductEntryAssemblyDiagnostic {run<T>(stage:ProductEntryAssemblyStage,operation:()=>Promise<T>|T,identity?:ProductEntryRenderIdentity|ProductEntryCompositionIdentity):Promise<T>;}
const nativeErrnos=new Set(["EACCES","ENOENT","ESTALE","EIO","EINVAL","ENOTDIR","EXDEV","PROTOCOL"]);
const nativeGuards=new Set(["NATIVE_FS_GUARD_ACKNOWLEDGMENT_FAILED","NATIVE_FS_GUARD_AUTHORITY_INVALID","NATIVE_FS_GUARD_BUSY","NATIVE_FS_GUARD_FAILED","NATIVE_FS_GUARD_RETAINED"]);
const completedChecks=["JSON reference","original parent","prepared input","original origin","original child request","original child parent","original work and pins","common owner/work/output","media budget parent","original media allowance","original thumbnail policy","scene index parent","original granted refs","metadata input","metadata terminal","terminal publication","terminal owner after verification","metadata after verification","source evidence","original source JSON","unstyled scene","unstyled receipt","scene manifest reference","historical scene binding","original measurement","text work/style/content","text timing","original measurement host identity","original render identity","original host capture","original raster publication","original measured bounds"];
const knownGuards=new Map([
 ["Creation composition host assembly is unavailable","host_unavailable"],["composition_operation_authority_mismatch","operation_authority_mismatch"],
 ...["producer_checkpoint_publication_mismatch","producer_checkpoint_runtime_owner_mismatch","producer_checkpoint_origin_missing","composition_parent_missing","composition_parent_identity_mismatch","composition_original_origin_mismatch","composition_original_journal_missing","composition_workspace_scope_mismatch"].map(value=>[value,value] as const),
 ...["execution_owner_expired","execution_owner_unavailable","execution_root_changed","source_adoption_identity_mismatch","source_adoption_work_access_denied","source_adoption_import_mismatch","source_adoption_action_mismatch","source_adoption_snapshot_corrupt","source_adoption_artifact_mismatch","source_adoption_task_store_missing","source_adoption_task_owner_mismatch","source_adoption_original_missing","source_adoption_resource_corrupt"].map(value=>[value,value] as const),
 ...completedChecks.map(value=>[`Completed composition ${value} differs`,`completed_${value.replaceAll(/[^a-zA-Z0-9]+/gu,"_").toLowerCase()}_differs`] as const),
 ...["original run missing","JSON bytes differ","media budget differs","original style inventory differs","original scoped style differs","original metadata missing","source inventory differs","workspace origin differs","workspace publication differs","research origin differs","research publication differs","original source provenance differs","producer inventory missing","source record differs","original source receipt missing","scene inventory differs","scene shot differs","text has no historical style","scene manifest missing","scene source missing","original text planes differ","text proof missing","original render record missing","protected render attempt missing","original text layout missing","has unselected scene manifests","producing scene policy differs"].map(value=>[`Completed composition ${value}`,`completed_${value.replaceAll(" ","_")}`] as const),
 ...["Composition publication belongs to another task","Composition execution binding conflict","Composition publication is pending","Composition immutable work differs","Composition numeric job differs","Composition publication receipt differs","Original kernel capture differs from reserved execution","Committed composition output is missing","Composition output record is ambiguous","Published composition record differs from original capture","Published composition bytes differ from original capture","Composition terminal receipt differs","Execution JSON byte identity differs"].map(value=>[value,value.replaceAll(" ","_").toLowerCase()] as const),
]);
/** Explicit test-only diagnostics: no original messages, arbitrary paths or provider payloads. */
export function createProductEntryAssemblyDiagnostic(input:{executionMode:UtilityExecutionMode;e2eTest:string|undefined;enabled:string|undefined;admitOnly?:string|undefined;repositoryRoot:string;role?:"main";write:(value:unknown)=>void}):ProductEntryAssemblyDiagnostic|undefined {
 if(input.executionMode!=="development"||input.e2eTest!=="1"||input.enabled!=="1")return undefined;
 let count=0;const admitted=new Set<string>();
 return {async run(stage,operation,identity){
  const composition=stage==="composition.admit"||stage==="composition.reconcile";
  const completion=stage==="completion.owner"||stage==="completion.delivery"||stage==="completion.observe"||stage==="composition.verify"||stage==="checkpoint.save";
  const proof=composition||completion;
  const taskId=identity&&/^task_[a-z0-9_]{1,64}$/u.test(identity.task_id)?identity.task_id:undefined;
  const render=identity&&"request_id" in identity&&/^render_[a-z0-9_]{1,64}$/u.test(identity.request_id)&&/^correlation_[a-z0-9_]{1,64}$/u.test(identity.correlation_id)&&taskId?{request_id:identity.request_id,correlation_id:identity.correlation_id,task_id:taskId}:{};
  const scope={...(input.role?{role:input.role}:{}),...(proof&&taskId?{task_id:taskId}:render)};
  const write=(value:unknown)=>{if(count++>=32)return;if(proof){try{if(Buffer.byteLength(JSON.stringify(value),"utf8")<=4096)input.write(value);}catch{/* Observation cannot replace an owner result or rejection. */}}else input.write(value);};
  if(proof)write({...scope,stage,status:"started"});
  let intentional=false;
  try{
   if(stage==="composition.reconcile"&&input.admitOnly==="1"&&taskId&&admitted.has(taskId)){intentional=true;throw Error("controlled_composition_admitted_setup_boundary");}
   const result=await operation();
   if(stage==="composition.admit"&&taskId&&admitted.size<32)admitted.add(taskId);
   write({...scope,stage,status:"completed"});return result;
  }catch(error){
   if(count<32)try{
   const type=error instanceof Error&&["Error","TypeError","RangeError","ZodError","UtilityProviderHostError",...(completion?["NativeFsGuardClientError","StorageFailure"]:[])].includes(error.name)?error.name:"Other";
   const frames:string[]=[];
   if(error instanceof Error)for(const line of (error.stack??"").split("\n").slice(1,17)){
    const at=line.indexOf(input.repositoryRoot+"/");if(at<0)continue;
    const candidate=line.slice(at+input.repositoryRoot.length+1);
    const frame=candidate.match(proof?/^(?:packages\/(?:node-engine|persistence|application)\/src\/[A-Za-z0-9_./-]+\.ts|apps\/desktop\/out\/[A-Za-z0-9_./-]+\.js|apps\/desktop\/src\/main\/[A-Za-z0-9_./-]+\.ts):[0-9]{1,8}:[0-9]{1,8}/:/^(?:packages\/node-engine\/src\/internal\/utility\/[A-Za-z0-9_./-]+\.ts|apps\/desktop\/out\/[A-Za-z0-9_./-]+\.js|apps\/desktop\/src\/main\/[A-Za-z0-9_./-]+\.ts):[0-9]{1,8}:[0-9]{1,8}/)?.[0];
    if(frame&&frame.length<=512&&!/(?:^|\/)\.\.?(?:\/|$)/u.test(frame)){
     const path=join(input.repositoryRoot,frame.replace(/:[0-9]+:[0-9]+$/u,""));
     if(existsSync(path)&&(!proof||realpathSync(path).startsWith(realpathSync(input.repositoryRoot)+sep)))frames.push(frame);
    }
   }
   const code=error instanceof Error&&"code" in error&&typeof error.code==="string"&&nativeErrnos.has(error.code)?error.code:undefined;
   const guard=error instanceof Error?knownGuards.get(error.message):undefined;
   const nativeGuard=error instanceof Error&&"code" in error&&typeof error.code==="string"&&nativeGuards.has(error.code)?error.code:undefined;
   write({...scope,stage,status:"failed",error_type:type,frames:frames.slice(0,6),...(proof&&code?{errno:code}:{}),...(proof&&guard?{guard}:{}),...(completion&&nativeGuard?{native_guard:nativeGuard}:{}),...(intentional?{intentional_test_stop:true}:{})});
   }catch{/* Diagnostic generation and frame resolution cannot replace the original rejection. */}
   throw error;
  }
 }};
}
