import type {VideoCreationDocumentV2} from "@onepix/domain";
import {pipelineAuthoringSchema,pipelineVisualIntentSchema,type PipelineAuthoring} from "./pipeline-authoring.js";
type Source={readonly id:string;readonly intent?:string|undefined;readonly visual_intent?:string|undefined;readonly visual_requirement?:VideoCreationDocumentV2["shots"][number]["visual_requirement"]};
/** Join only per-shot visual prose; delivery briefs and narration never enter this field. */
export function creationShotVisualIntent(source:Source):string|undefined{
 const parts=[source.visual_intent??source.intent,source.visual_requirement?.description].flatMap(value=>value?.trim()?[value.trim()]:[]);
 const unique=parts.filter((value,index)=>!parts.some((other,otherIndex)=>otherIndex!==index&&(other.includes(value)&&(other!==value||otherIndex<index))));
 return unique.length?pipelineVisualIntentSchema.parse(unique.join("\n")):undefined;
}
/** Caller authenticates the work snapshot. Stable IDs select missing defaults only. */
export function inheritPipelineVisualIntent(authoring:PipelineAuthoring|undefined,sources:readonly Source[]):PipelineAuthoring|undefined{
 if(!authoring?.shots)return authoring;
 return pipelineAuthoringSchema.parse({...authoring,shots:authoring.shots.map(shot=>{
  const source=sources.find(source=>source.id===shot.id);if(!source)return shot;
  if(source.visual_requirement?.motion==="required"&&shot.visual_requirement?.motion==="optional")throw Error("creation_visual_requirement_downgrade");
  const visual_intent=shot.visual_intent??creationShotVisualIntent(source),visual_requirement=shot.visual_requirement??source.visual_requirement;
  return {...shot,...(visual_intent?{visual_intent}:{}),...(visual_requirement?{visual_requirement}:{})};
 })});
}
