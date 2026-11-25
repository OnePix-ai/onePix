import {FileWorkspaceOwnerStore} from "@onepix/persistence";
import {creationAnalysisScopeSchema,type CreationAnalysisScopeV1,type CreationAuthorizationV1} from "@onepix/domain";
import {isModelCapabilityCandidate,providerConfigSnapshotSchema,type ProviderRegistryLease} from "@onepix/model-ports";
import {intentDigest,currentCreationIntent} from "./creation-intent.js";
import type {DesktopCreationEntry} from "./creation-entry.js";

export function captureCreationAnalysisProviderSnapshot(
  lease: Pick<ProviderRegistryLease, "snapshot" | "catalog" | "resolveVision">,
  options: { automaticVision: boolean },
) {
  const snapshot = lease.snapshot;
  if (options.automaticVision && !snapshot.defaults.vision) {
    // The registry catalog is already ordered and scoped for Agent calls.
    for (const { profile_id, model } of lease.catalog) {
      if (!isModelCapabilityCandidate(model, "vision") || !model.input_modalities.includes("image")) continue;
      const selection = { profile_id, provider_id: model.provider_id, model_id: model.model_id };
      try {
        lease.resolveVision(selection);
        return { snapshot, automaticVision: selection };
      } catch {
        // Resolving only checks the adapter and binding. Try the next configured candidate.
      }
    }
  }
  return { snapshot };
}

/** The human initialization/new-intent owner calls this, never a model command. */
export async function captureCreationAnalysisScope(entry:{dependencies:Pick<DesktopCreationEntry["dependencies"],"analysisSnapshot">},input:{task_session_id:string;work_id:string;scope:CreationAnalysisScopeV1["scope"];authorization:CreationAuthorizationV1|undefined;original?:CreationAnalysisScopeV1}):Promise<CreationAnalysisScopeV1|undefined>{
 const requested=input.authorization?.analysis;if(!requested)return undefined;
 const prior=input.original;
 if(prior&&(prior.task_session_id!==input.task_session_id||prior.work_id!==input.work_id||intentDigest(prior.scope)!==intentDigest(input.scope)))throw Error("creation_analysis_original_scope_changed");
 // A new user grant pins today's available models. Exact replay still reads
 // its saved scope, so historical analysis evidence never changes.
 const needsVision=requested.modes.some(mode=>mode==="vision"||mode==="video"||mode==="document");
 const captured=await entry.dependencies.analysisSnapshot?.({automaticVision:needsVision});
 const snapshot=captured?providerConfigSnapshotSchema.parse(captured.snapshot):undefined;
 const selections:CreationAnalysisScopeV1["selections"]={};
 for(const capability of ["vision","transcription"] as const){
  if(capability==="vision"?!needsVision:!requested.modes.includes("transcription"))continue;
  const selection=snapshot?.defaults[capability]??(capability==="vision"?captured?.automaticVision:undefined);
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
