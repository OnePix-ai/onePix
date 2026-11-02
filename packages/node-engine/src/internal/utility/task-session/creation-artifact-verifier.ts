import {resolveCreationFileArtifact} from "./creation-file-references.js";
import type {ArtifactStore} from "@onepix/application";
import type {ArtifactRef,TaskSessionId} from "@onepix/domain";
import type {TaskWorkspaceStore} from "@onepix/persistence";
import type {DesktopCreationEntry} from "./creation-entry.js";
import type {StandardArtifactManifestRegistry} from "../standard/media-service.js";
/** Shared runner preview boundary: durable phase publications survive registry loss/restart. */
export function createCreationArtifactVerifier(options:{entry:DesktopCreationEntry;workspaces:Pick<TaskWorkspaceStore,"load">;artifacts:Pick<ArtifactStore,"get">;manifest:Pick<StandardArtifactManifestRegistry,"resolve">;workspace(id:TaskSessionId,ref:ArtifactRef):Promise<unknown>;research(id:TaskSessionId,ref:ArtifactRef):Promise<unknown>;retainedAsset?(id:TaskSessionId,ref:ArtifactRef,documentRevision:number,signal:AbortSignal):Promise<boolean>;retainedStoryboard?(id:TaskSessionId,ref:ArtifactRef,signal:AbortSignal):Promise<boolean>}){
 return async(id:TaskSessionId,ref:ArtifactRef,documentRevision?:number)=>{
  const state=await options.entry.sessions.get(id),producer=await options.workspaces.load(ref.task_id);
  if(!state||!producer||producer.project_id!==state.session.project_id)throw Error("creation_artifact_scope_mismatch");
  if(options.entry.dependencies.sourceTasksRoot&&await resolveCreationFileArtifact({root:options.entry.dependencies.root,tasksRoot:options.entry.dependencies.sourceTasksRoot,sessions:options.entry.sessions.store,artifacts:options.entry.dependencies.artifacts},id,ref)||await options.workspace(id,ref)||await options.research(id,ref))return ref;
  if(await options.entry.dependencies.phasePreview?.(id,documentRevision??state.document.revision,ref,new AbortController().signal))return ref;
  if(await options.retainedStoryboard?.(id,ref,new AbortController().signal))return ref;
  if(await options.retainedAsset?.(id,ref,documentRevision??state.document.revision,new AbortController().signal))return ref;
  const record=options.manifest.resolve(ref);
  if(record?!await options.artifacts.get(record.task_id,record.path):!await options.entry.verifyOriginalFinalArtifact(ref))throw Error("creation_artifact_unavailable");
  return ref;
 };
}
