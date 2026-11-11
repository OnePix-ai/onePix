import {z} from "zod";
import {resourceDefaultBindingSchema,resourceDefaultSlotSchema,resourceKindSchema,resourceRevisionRefSchema,resourceIdSchema,sameResourceRevision,styleSelectionSchema} from "@onepix/domain";
const request=z.discriminatedUnion("kind",[z.object({kind:z.literal("exact"),ref:resourceRevisionRefSchema}).strict(),z.object({kind:z.literal("default"),resource_kind:resourceKindSchema,purpose:resourceIdSchema}).strict()]);
const selection=z.object({ref:resourceRevisionRefSchema,from:z.discriminatedUnion("kind",[z.object({kind:z.literal("exact")}).strict(),z.object({kind:z.literal("default"),binding:resourceDefaultBindingSchema}).strict()])}).strict().refine(value=>value.from.kind==="exact"||value.from.binding.target!==null&&sameResourceRevision(value.ref,value.from.binding.target));
const choiceSchema=z.object({request,observation:z.object({selection:selection.optional(),observations:z.array(z.object({slot:resourceDefaultSlotSchema,binding:resourceDefaultBindingSchema.optional()}).strict()).max(2),automatic_context_suppressed:z.boolean()}).strict()}).strict();
const retiredSlot=resourceDefaultSlotSchema.extend({kind:z.literal("memory")});
const retiredBinding=z.object({...resourceDefaultBindingSchema.shape,kind:z.literal("memory"),target:z.null()}).strict();
// Original task identity hashes include unused default observations. Keep those
// bytes verifiable without admitting a retired selection or resource reference.
const retiredChoice=z.object({
 request:z.object({kind:z.literal("default"),resource_kind:z.literal("memory"),purpose:resourceIdSchema}).strict(),
 observation:z.object({
  observations:z.array(z.object({slot:retiredSlot,binding:retiredBinding.optional()}).strict()).max(2),
  automatic_context_suppressed:z.boolean(),
 }).strict(),
}).strict();
/** Original desired references and observed slots; preparing does not select new defaults. */
const selectionIntent=z.object({schema_version:z.literal(1),style_selection:styleSelectionSchema.optional(),style_root:resourceRevisionRefSchema.refine(ref=>ref.kind==="style").optional(),style_pins:z.array(resourceRevisionRefSchema.refine(ref=>ref.kind==="style")).min(1).max(64).refine(refs=>refs.every((ref,index)=>!refs.slice(0,index).some(previous=>sameResourceRevision(previous,ref)))).optional(),rendering_fallback:resourceRevisionRefSchema.refine(ref=>ref.kind==="style").nullable()}).strict().superRefine((value,context)=>{
 if(value.style_pins&&(!value.style_root||!value.style_pins.some(ref=>sameResourceRevision(ref,value.style_root!))))context.addIssue({code:"custom",path:["style_pins"],message:"Style closure must contain its original root"});
});
export const creationResourceSelectionIntentSchema=selectionIntent.safeExtend({choices:z.array(z.union([choiceSchema,retiredChoice])).max(64)});
export type CreationResourceSelectionIntent=z.infer<typeof creationResourceSelectionIntentSchema>;

export function currentCreationResourceChoices(intent: CreationResourceSelectionIntent | undefined): readonly z.infer<typeof choiceSchema>[] {
 return intent?.choices.filter((choice):choice is z.infer<typeof choiceSchema>=>choice.request.kind!=="default"||choice.request.resource_kind!=="memory")??[];
}

/** Read-only original planner selection proof. It grants no resource adoption or invocation. */
export const planningSkillSelectionSchema = selectionIntent.safeExtend({choices:z.array(choiceSchema).max(64)}).superRefine((value, context) => {
  if(value.style_root||value.style_selection||value.style_pins)context.addIssue({code:"custom",message:"Planning Skill selection cannot contain Style bindings"});
  if (value.rendering_fallback !== null) {
    context.addIssue({ code: "custom", message: "Planning Skill selection cannot contain a rendering fallback" });
  }
  for (const choice of value.choices) {
    const request = choice.request;
    if (request.kind === "exact") {
      if (request.ref.kind !== "skill" || !choice.observation.selection ||
          choice.observation.selection.from.kind !== "exact" ||
          !sameResourceRevision(request.ref, choice.observation.selection.ref) ||
          choice.observation.observations.length !== 0 || choice.observation.automatic_context_suppressed) {
        context.addIssue({ code: "custom", message: "Planning exact Skill selection differs from its original request" });
      }
    } else if (request.resource_kind !== "skill" || request.purpose !== "creation" ||
        choice.observation.selection?.from.kind === "exact" ||
        choice.observation.observations.length === 0) {
      context.addIssue({ code: "custom", message: "Planning default Skill selection requires original creation observations" });
    }
    if (choice.observation.selection && choice.observation.selection.ref.kind !== "skill" ||
        choice.observation.observations.some(entry => entry.slot.kind !== "skill" || entry.slot.purpose !== "creation")) {
      context.addIssue({ code: "custom", message: "Planning Skill selection contains another resource kind or purpose" });
    }
  }
});
export type PlanningSkillSelectionV1 = z.infer<typeof planningSkillSelectionSchema>;
