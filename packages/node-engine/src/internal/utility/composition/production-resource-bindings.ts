import {canonicalCreationValue,resolvedStylePlanSchema,resolvedStyleResourceBindings,pinnedStyleSelection,type PipelineRunCompositionRecord} from "@onepix/application";
import {compositionDigest} from "../media/creation-composition-authority.js";
import {resourceRevisionRefSchema,type VideoCreationDocumentV2,type ResourceRevisionRef} from "@onepix/domain";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** Only the original prepared global style may augment the admitted work's pins. */
export async function verifyProductionResourceBindings(owner:PipelineRunCompositionRecord,original:VideoCreationDocumentV2,verifyChoice:((style:ResourceRevisionRef,signal:AbortSignal)=>Promise<void>)|undefined,signal:AbortSignal){
 signal.throwIfAborted();let expected=[...original.resource_bindings];const raw=owner.checkpoint.context.prepared_style;
 if(raw!==undefined){
  const style=resourceRevisionRefSchema.parse(raw),existing=expected.find(binding=>binding.ref.kind==="style"&&binding.target_shot_id===undefined);
  if(style.kind!=="style"||existing&&!same(existing.ref,style))throw Error("production_phase_original_resource_pin_changed");
  if(!existing)expected.push({ref:style});
 }
 const stylePlan=owner.checkpoint.context.resolved_style_plan;
 if(stylePlan!==undefined){
  const plan=resolvedStylePlanSchema.parse(stylePlan),{digest,...body}=plan;
  if(digest!==compositionDigest(body)||plan.request_digest!==owner.request_digest||plan.task_id!==owner.run.task_id||!same(plan.root,raw)||!same(owner.document.style_selection,pinnedStyleSelection(plan)))throw Error("production_phase_original_style_plan_mismatch");
  expected=resolvedStyleResourceBindings(expected,plan);
 }
 if(!same(expected,owner.document.resource_bindings))throw Error("production_phase_resource_binding_expansion");
 if(raw!==undefined){if(!verifyChoice)throw Error("production_phase_style_choice_authority_missing");await verifyChoice(resourceRevisionRefSchema.parse(raw),signal);}
}
