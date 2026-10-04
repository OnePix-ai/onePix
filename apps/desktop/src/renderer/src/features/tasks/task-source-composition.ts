import {currentTaskAgentCompositionSchema,type CurrentTaskAgentComposition,type ResourceRevisionRef,type TaskSourceSelections} from "@onepix/domain";
import type {AgentModelOverrides} from "@onepix/agent-contracts";
export function buildTaskComposition(selections:TaskSourceSelections,modelOverrides?:AgentModelOverrides):CurrentTaskAgentComposition{
 return currentTaskAgentCompositionSchema.parse({schema_version:2,source_selections:selections,...(modelOverrides?{model_overrides:modelOverrides}:{})});
}
export function sourceIdentity(ref:ResourceRevisionRef):string{return JSON.stringify([ref.kind,ref.scope.kind,ref.scope.kind==="project"?ref.scope.project_id:null,ref.id,ref.revision,ref.digest]);}
