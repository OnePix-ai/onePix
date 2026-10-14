import { z } from "zod";
import { creationQualityTargetSchema, sha256Schema } from "@onepix/domain";
import { capabilitySelectionSchema } from "../capability.js";

export const productionPhasePolicySchema=z.object({
 schema_version:z.literal(1),policy_version:z.literal("production-phase-v1"),storyboard_proxy:z.literal(true),final_generation:z.literal(true),
 assessment:z.discriminatedUnion("mode",[
  z.object({mode:z.literal("local")}).strict(),
  z.object({mode:z.literal("admitted-provider"),selections:z.array(capabilitySelectionSchema).min(1).max(8)}).strict(),
 ]),
 automatic_repair:z.object({max_attempts_per_input:z.number().int().min(0).max(1),remedies:z.array(z.enum(["text","source-selection","trim","timing","mix"])).max(5),target_selector:z.object({kind:z.literal("original-canonical-shot-set")}).strict()}).strict(),
 regeneration:z.array(z.object({target:creationQualityTargetSchema,selection:capabilitySelectionSchema}).strict()).max(64),
}).strict().superRefine((value,ctx)=>{
 if(new Set(value.automatic_repair.remedies).size!==value.automatic_repair.remedies.length)ctx.addIssue({code:"custom",message:"Remedy classes must be unique"});
});
export type ProductionPhasePolicy=z.infer<typeof productionPhasePolicySchema>;
export function defaultProductionPhasePolicy():ProductionPhasePolicy {
 return productionPhasePolicySchema.parse({schema_version:1,policy_version:"production-phase-v1",storyboard_proxy:true,assessment:{mode:"local"},final_generation:true,automatic_repair:{max_attempts_per_input:1,remedies:["text","source-selection","trim","timing","mix"],target_selector:{kind:"original-canonical-shot-set"}},regeneration:[]});
}
/** Sealed once from the original canonical draft, never reconstructed from current mutable targets. */
export const productionPhaseTargetSealSchema=z.object({
 schema_version:z.literal(1),selector:z.object({kind:z.literal("original-canonical-shot-set")}).strict(),
 request_digest:sha256Schema,policy_digest:sha256Schema,draft_digest:sha256Schema,
 targets:z.array(creationQualityTargetSchema).min(1).max(1024),
}).strict().superRefine((value,ctx)=>{
 if(new Set(value.targets.map(target=>`${target.kind}:${target.id}`)).size!==value.targets.length)ctx.addIssue({code:"custom",message:"Canonical phase targets must be unique"});
});
export type ProductionPhaseTargetSeal=z.infer<typeof productionPhaseTargetSealSchema>;
