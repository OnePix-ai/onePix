import {videoCreationDocumentSchema,type VideoCreationDocumentV2} from "@onepix/domain";
import {canonicalCreationValue,type ShortDramaPipelineInputV1} from "@onepix/application";
import {shortDramaPresentationSchema} from "@onepix/pipelines";
/** Only original shared preparation facts are passed here; canonical dialogue/captions remain untouched. */
export function applyNativeDramaPresentation(document:VideoCreationDocumentV2,input:ShortDramaPipelineInputV1,raw:unknown){
 const value=shortDramaPresentationSchema.parse(raw),same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b),pin=document.resource_bindings.find(row=>row.ref.kind==="style"&&row.target_shot_id===undefined);
 if(pin&&!same(pin.ref,value.prepared_style))throw Error("drama_presentation_original_style");
 if(value.prepared_recipes.length!==1||value.prepared_recipes[0]!.target_shot_id!==null||!same(value.prepared_recipes[0]!.recipe.bundle,input.template))throw Error("drama_presentation_original_recipe");
 return videoCreationDocumentSchema.parse({...document,resource_bindings:pin?document.resource_bindings:[...document.resource_bindings,{ref:value.prepared_style}],shots:document.shots.map(shot=>({...shot,recipe:value.prepared_recipes[0]!.recipe}))});
}
