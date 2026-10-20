import {z} from "zod";
import {dialogueUtteranceSchema,characterBindingSchema,dialogueAudioBindingSchema,taskIdSchema,productionRevisionRefSchema,type DialogueAudioBindingV1,type CharacterBindingV1,type ArtifactRef,type ResourceRef} from "@onepix/domain";
import {canonicalCreationValue} from "./canonical-value.js";
export const dialogueProductionInputSchema=z.object({schema_version:z.literal(1),task_id:taskIdSchema,operation_id:z.string().min(1).max(128),work:productionRevisionRefSchema,utterance:dialogueUtteranceSchema,character:characterBindingSchema}).strict();
export type DialogueProductionInputV1=z.input<typeof dialogueProductionInputSchema>;
export interface DialogueProductionPort {synthesize(input:DialogueProductionInputV1,signal:AbortSignal):Promise<DialogueAudioBindingV1>;}
export interface DialogueProductionPorts {
 digest(value:unknown):string;
 assertCurrent(input:DialogueProductionInputV1,signal:AbortSignal):Promise<void>;
 read(key:string,signal:AbortSignal):Promise<DialogueAudioBindingV1|undefined>;
 synthesize(input:DialogueProductionInputV1&{text:string;voice:NonNullable<CharacterBindingV1["voice"]>;emotion_guidance:string},signal:AbortSignal):Promise<{artifact:ArtifactRef;receipt:ResourceRef}>;
 measure(artifact:ArtifactRef,signal:AbortSignal):Promise<DialogueAudioBindingV1["measurement"]>;
 retain(key:string,binding:DialogueAudioBindingV1):Promise<void>;
}
export function assertDistinctProductionVoices(characters:readonly CharacterBindingV1[]){
 const identities=characters.map(raw=>{const role=characterBindingSchema.parse(raw);if(!role.voice)throw Error("dialogue_voice_missing");return canonicalCreationValue({selection:{provider_id:role.voice.selection.provider_id,model_id:role.voice.selection.model_id,workflow_id:role.voice.selection.workflow_id},voice_id:role.voice.voice_id,reference_digest:role.voice.reference_audio?.digest??null});});if(new Set(identities).size!==identities.length)throw Error("dialogue_voice_identity_conflict");
}
export class DialogueProductionService implements DialogueProductionPort {
 private readonly ports:DialogueProductionPorts;

 constructor(ports:DialogueProductionPorts){this.ports=ports;}
 async synthesize(raw:unknown,signal:AbortSignal){
  const input=dialogueProductionInputSchema.parse(raw),voice=input.character.voice;signal.throwIfAborted();if(input.utterance.role_id!==input.character.role_id)throw Error("dialogue_role_mismatch");if(!voice||voice.reference_audio&&voice.reference_audio.task_id!==input.task_id)throw Error("dialogue_voice_missing_or_foreign");await this.ports.assertCurrent(input,signal);
  const utterance_digest=this.ports.digest(input.utterance),character_binding_digest=this.ports.digest(input.character),key=`dialogue_${this.ports.digest(input)}`,cached=await this.ports.read(key,signal);
  const verify=(rawBinding:DialogueAudioBindingV1)=>{const value=dialogueAudioBindingSchema.parse(rawBinding);if(value.utterance_id!==input.utterance.utterance_id||value.utterance_digest!==utterance_digest||value.character_binding_digest!==character_binding_digest||canonicalCreationValue(value.voice)!==canonicalCreationValue(voice)||value.canonical_audio.task_id!==input.task_id||value.generation_receipt.task_id!==input.task_id)throw Error("dialogue_original_binding_mismatch");return value;};
  if(cached){const result=verify(cached);if(canonicalCreationValue(await this.ports.measure(result.canonical_audio,signal))!==canonicalCreationValue(result.measurement))throw Error("dialogue_measurement_changed");await this.ports.assertCurrent(input,signal);return result;}
  const generated=await this.ports.synthesize({...input,text:input.utterance.text,voice,emotion_guidance:input.utterance.emotion},signal),measurement=await this.ports.measure(generated.artifact,signal.aborted?new AbortController().signal:signal);
  const result=verify(dialogueAudioBindingSchema.parse({schema_version:1,utterance_id:input.utterance.utterance_id,utterance_digest,character_binding_digest,voice,canonical_audio:generated.artifact,generation_receipt:generated.receipt,measurement}));
  await this.ports.retain(key,result);signal.throwIfAborted();await this.ports.assertCurrent(input,signal);return result;
 }
}
