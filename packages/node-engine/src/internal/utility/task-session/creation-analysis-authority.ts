import {FileWorkspaceOwnerStore} from "@onepix/persistence";
import {creationAnalysisScopeSchema,type CreationAnalysisScopeV1,type CreationAuthorizationV1} from "@onepix/domain";
import {providerConfigSnapshotSchema} from "@onepix/model-ports";
import {intentDigest,currentCreationIntent} from "./creation-intent.js";
import type {DesktopCreationEntry} from "./creation-entry.js";
/** The human initialization/new-intent owner calls this, never a model command. */
export async function captureCreationAnalysisScope(entry:DesktopCreationEntry,input:{task_session_id:string;work_id:string;scope:CreationAnalysisScopeV1["scope"];authorization:CreationAuthorizationV1|undefined;original?:CreationAnalysisScopeV1}):Promise<CreationAnalysisScopeV1|undefined>{
 const requested=input.authorization?.analysis;if(!requested)return undefined;
 const prior=input.original;
 if(prior&&(prior.task_session_id!==input.task_session_id||prior.work_id!==input.work_id||intentDigest(prior.scope)!==intentDigest(input.scope)))throw Error("creation_analysis_original_scope_changed");
 const raw=prior?.snapshot?.value??(!prior?await entry.dependencies.analysisSnapshot?.():undefined);
 const snapshot=raw?providerConfigSnapshotSchema.parse(raw):undefined;
 if(prior?.snapshot&&(snapshot?.snapshot_id!==prior.snapshot.id||intentDigest(snapshot)!==prior.snapshot.digest))throw Error("creation_analysis_original_snapshot_changed");
 const selections:CreationAnalysisScopeV1["selections"]={};
 for(const capability of ["vision","transcription"] as const){
  if(capability==="vision"?!requested.modes.some(mode=>mode==="vision"||mode==="video"||mode==="document"):!requested.modes.includes("transcription"))continue;
  const selection=prior?.selections[capability]??snapshot?.defaults[capability];
  if(selection&&snapshot?.profiles.some(profile=>profile.enabled&&profile.profile_id===selection.profile_id&&profile.provider_id===selection.provider_id&&profile.models.some(model=>model.model_id===selection.model_id&&model.verified&&model.capabilities.includes(capability))))selections[capability]=selection;
 }
 return creationAnalysisScopeSchema.parse({schema_version:1,task_session_id:input.task_session_id,work_id:input.work_id,scope:input.scope,source_policy:"current-work-committed-snapshots",modes:requested.modes,limits:requested.limits,selections,...(snapshot?{snapshot:{id:snapshot.snapshot_id,digest:intentDigest(snapshot),value:snapshot}}:{})});
}

export async function originalCreationAnalysisScope(entry:DesktopCreationEntry,id:string){
 const intent=await currentCreationIntent(entry,id),original=intent?.grant??await entry.initializations.get(id);if(!original?.analysis_scope)return undefined;
 const {schema_version:_version,identity_digest,created_at:_at,...input}=original;
 const state=await entry.sessions.get(id),owner=await new FileWorkspaceOwnerStore(entry.dependencies.root).get(id);
 if(identity_digest!==intentDigest(input)||!state||!owner||owner.revoked||owner.original_sha256!==(intent?.grant.original_owner.identity_digest??identity_digest)||state.document.id!==original.analysis_scope.work_id||state.session.scope!==original.scope||state.session.project_id!==original.project_id)throw Error("planning_analysis_owner_changed");
 return original.analysis_scope;
}
