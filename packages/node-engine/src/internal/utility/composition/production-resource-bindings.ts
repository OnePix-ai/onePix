import {canonicalCreationValue,type PipelineRunCompositionRecord} from "@onepix/application";
import {resourceRevisionRefSchema,type CreationDocumentV1,type ResourceRevisionRef} from "@onepix/domain";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** Only the original prepared global style may augment the admitted work's pins. */
export async function verifyProductionResourceBindings(owner:PipelineRunCompositionRecord,original:CreationDocumentV1,verifyChoice:((style:ResourceRevisionRef,signal:AbortSignal)=>Promise<void>)|undefined,signal:AbortSignal){
 signal.throwIfAborted();const expected=[...original.resource_bindings],raw=owner.checkpoint.context.prepared_style;
 if(raw!==undefined){
  const style=resourceRevisionRefSchema.parse(raw),existing=expected.find(binding=>binding.ref.kind==="style"&&binding.target_shot_id===undefined);
  if(style.kind!=="style"||existing&&!same(existing.ref,style))throw Error("production_phase_original_resource_pin_changed");
  if(!existing)expected.push({ref:style});
 }
 if(!same(expected,owner.document.resource_bindings))throw Error("production_phase_resource_binding_expansion");
 if(raw!==undefined){if(!verifyChoice)throw Error("production_phase_style_choice_authority_missing");await verifyChoice(resourceRevisionRefSchema.parse(raw),signal);}
}
