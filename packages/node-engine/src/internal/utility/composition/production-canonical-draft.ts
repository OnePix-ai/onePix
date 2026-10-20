import type {PipelineRunCompositionRecord} from "@onepix/application";
import {pipelineProductionDraft,standardContextSchema,assetBasedContextSchema} from "@onepix/pipelines";
import type {NativeDramaPhaseSources} from "../short-drama/phase-sources.js";
/** Each real recipe supplies its own original authoring projection; no short-drama-to-Standard conversion. */
export async function readProductionCanonicalDraft(owner:PipelineRunCompositionRecord,drama:Pick<NativeDramaPhaseSources,"read">|undefined,signal:AbortSignal){
 if(owner.run.pipeline_id==="short-drama"){if(!drama)throw Error("production_phase_drama_host_required");return(await drama.read(owner.checkpoint,signal)).draft;}
 return pipelineProductionDraft(owner.run.pipeline_id,owner.run.pipeline_id==="standard"?standardContextSchema.parse(owner.checkpoint.context):assetBasedContextSchema.parse(owner.checkpoint.context));
}
