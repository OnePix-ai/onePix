import {creationExecutionInputsSchema,parseCreationDecision} from "@onepix/agent-contracts";
import {createStandardInput} from "../../../packages/application/src/index.js";
import {agentExecutionRequestSchema} from "../../../packages/agent-planning/src/index.js";
import {videoCreationDocumentSchema} from "@onepix/domain";
/** Controlled model proposal built only from the actual original host input metadata. */
export function originalAgentPipelineProposal(envelope:{execution_inputs?:unknown;current_document?:unknown;evidence?:{observations:{tool:{id:string};status:string}[]};available_tools:{tool:{id:string;version:string}}[]},text:string,perShotRecipe=false){
 const last=envelope.evidence?.observations.at(-1);
 if(last?.tool.id==="pipeline.execute"&&last.status==="failed")return parseCreationDecision({schema_version:2,type:"reply",assistant_message:"The original pipeline failed. Its receipt is retained; no new generation was requested.",rolling_summary:"Retain the original failed pipeline receipt without resubmission."});
 const metadata=creationExecutionInputsSchema.parse(envelope.execution_inputs);
 if(!metadata.standard_template)throw Error("original_kernel_template_unavailable");
 if(!envelope.available_tools.some(row=>row.tool.id==="pipeline.execute"&&row.tool.version==="1.0.0"))throw Error("original_pipeline_tool_not_offered");
 const select=(capability:"text"|"image",provider:string)=>{const row=metadata.capability_catalog.find(row=>row.capabilities.includes(capability)&&row.provider_id===provider&&!row.workflow);if(!row)throw Error(`original_capability_unavailable:${capability}`);return {profile_id:row.profile_id,provider_id:row.provider_id,model_id:row.model_id};};
 const recipe=perShotRecipe?metadata.authoring_recipes?.find(row=>row.policy==="caption-recipe-v1"&&row.parameters.title&&row.parameters.text):undefined;
 if(perShotRecipe&&!recipe)throw Error("original_authoring_recipe_unavailable");
 const document=perShotRecipe&&envelope.current_document!==undefined?videoCreationDocumentSchema.parse(envelope.current_document):undefined;
 const intent=(id:string)=>{const shot=document?.shots.find(shot=>shot.id===id);if(document&&!shot)throw Error("original_approved_shot_missing");return shot?{visual_intent:shot.intent}:{};};
 const input=createStandardInput({schema_version:2,mode:"generate",n_scenes:perShotRecipe?2:1,text,text_selection:select("text","ollama"),speech:null,visual:select("image","openai-image"),authoring:{schema_version:1,narration:false,visual_kind:"image",output:{schema_version:1,width:1080,height:1920,fps:{numerator:30,denominator:1},duration_frames:perShotRecipe?180:90,duration_tolerance_frames:0},shots:[{id:"brand_source",visual_kind:"image",duration_frames:90,...intent("brand_source"),...(recipe?{recipe:{bundle:recipe.bundle,parameters:{title:"Original source",text:"Verify the original source date."}}}:{})},...(perShotRecipe?[{id:"source_followup",visual_kind:"image" as const,duration_frames:90,...intent("source_followup")}]:[])]}},{defaultTemplate:metadata.standard_template});
 return parseCreationDecision({schema_version:2,type:"command",assistant_message:"Execute this original silent portrait request through the offered pipeline command.",tool:{id:"pipeline.execute",version:"1.0.0"},input:agentExecutionRequestSchema.parse({kind:"standard",input})});
}
