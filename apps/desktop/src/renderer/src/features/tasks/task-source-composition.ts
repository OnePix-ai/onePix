import {currentTaskAgentCompositionSchema,type CurrentTaskAgentComposition,type ResourceRevisionRef,type TaskSourceSelections,type TaskAgentFileReference} from "@onepix/domain";
import type {AgentModelOverrides} from "@onepix/agent-contracts";
export function buildTaskComposition(selections:TaskSourceSelections,modelOverrides?:AgentModelOverrides,fileReferences?:readonly TaskAgentFileReference[]):CurrentTaskAgentComposition{
 return currentTaskAgentCompositionSchema.parse({schema_version:3,source_selections:selections,...(modelOverrides?{model_overrides:modelOverrides}:{}),...(fileReferences?{file_references:fileReferences}:{})});
}
export function sourceIdentity(ref:ResourceRevisionRef):string{return JSON.stringify([ref.kind,ref.scope.kind,ref.scope.kind==="project"?ref.scope.project_id:null,ref.id,ref.revision,ref.digest]);}
