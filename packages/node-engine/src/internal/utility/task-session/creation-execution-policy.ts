import {templateBundleRefSchema} from "@onepix/domain";
import type {CapabilitySelection} from "@onepix/application";
import type {CreationExecutionInputsV1,JsonValue} from "@onepix/agent-contracts";
import {CreationExecutionInputFailure,executionInputValidationDiagnostic,AgentExecutionModelUnavailableError,assertExecutionSelectionsMatchPolicy,DeterministicAgentExecutionRequestNormalizer,type AgentExecutionRequestV1,type SeriesAuthoringOwner} from "@onepix/agent-planning";

/** Original retained metadata supplies choices; it never grants spending or execution authority. */
export async function prepareCreationExecutionRequest(raw:JsonValue,inputs:CreationExecutionInputsV1,seriesOwner?:SeriesAuthoringOwner):Promise<AgentExecutionRequestV1>{
 let voiceUnavailable=false;
 const resolveVoice=(selection:CapabilitySelection,requested:string|undefined)=>{
   const row=inputs.capability_catalog.find(row=>row.profile_id===selection.profile_id&&row.provider_id===selection.provider_id&&row.model_id===selection.model_id&&!selection.workflow_id);
   const configuration=row?.speech_configuration;
   const voice=requested===undefined?configuration?.voice_ids?.[0]:configuration&&(configuration.custom_voice_id_allowed||configuration.voice_ids?.includes(requested))?requested:undefined;
   if(voice===undefined)voiceUnavailable=true;
   return voice;
 };
 const normalizer=new DeterministicAgentExecutionRequestNormalizer({
  ...(inputs.authoring_recipes?{listNativeTemplates:async()=>inputs.authoring_recipes!.map(recipe=>recipe.bundle)}:{}),
  async resolveDefaultTemplate(){
   if(inputs.standard_template)return inputs.standard_template;
   const supplied=typeof raw==="object"&&raw!==null&&!Array.isArray(raw)&&typeof raw.input==="object"&&raw.input!==null&&!Array.isArray(raw.input)?raw.input.template:undefined;
   return templateBundleRefSchema.parse(supplied);
  },
  async resolveTemplateCategory(){throw Error("creation_execution_template_category_unavailable");},
  async resolveSpeechVoiceId(selection,requested){return resolveVoice(selection,requested);},
 });
 try{
  const execution=await normalizer.normalizeExecutionRequest(raw,seriesOwner);
  // Typed speech branches that already carry a complete execution input still
  // require the same retained voice catalogue before submission.
  const validateVoice=(speech:{selection:CapabilitySelection;voice_id?:string|undefined;mode?:string|undefined}|null|undefined)=>{
   if(speech&&speech.mode!=="workflow"&&(speech.voice_id===undefined||resolveVoice(speech.selection,speech.voice_id)===undefined))throw Error("creation_speech_voice_unavailable");
  };
  switch(execution.kind){
   case "standard":case "asset-based":case "digital-human":validateVoice(execution.input.speech);break;
   case "batch":validateVoice(execution.input.configuration.speech);break;
   case "short-drama":execution.input.characters.forEach(character=>validateVoice(character.voice));break;
   case "series-production":execution.input.episodes.forEach(episode=>episode.recipe.characters.forEach(character=>validateVoice(character.voice)));break;
  }
  assertExecutionSelectionsMatchPolicy(execution,{capability_catalog:inputs.capability_catalog,...(inputs.resolved_model_policy?{resolved_model_policy:inputs.resolved_model_policy}:{})});
  return execution;
 }catch(error){
  if(voiceUnavailable)throw Error("creation_speech_voice_unavailable");
  if(error instanceof AgentExecutionModelUnavailableError)throw Error(`creation_execution_model_unavailable:${error.capability}`);
  const validation=executionInputValidationDiagnostic(error);if(validation)throw new CreationExecutionInputFailure(validation);
  throw Error("creation_execution_input_invalid");
 }
}
