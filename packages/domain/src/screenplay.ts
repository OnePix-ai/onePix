import {z} from "zod";
import {productionIdSchema} from "./production-assets.js";
import {resourceRefSchema} from "./media-ref.js";
export const dialogueUtteranceSchema=z.object({utterance_id:productionIdSchema,role_id:productionIdSchema,text:z.string().min(1).max(4096),emotion:z.string().max(1024),locked:z.boolean()}).strict();
export type DialogueUtteranceV1=z.infer<typeof dialogueUtteranceSchema>;
export const screenplaySchema=z.object({schema_version:z.literal(1),id:productionIdSchema,revision:z.number().int().safe().nonnegative(),language:z.string().min(2).max(64),roles:z.array(z.object({role_id:productionIdSchema,name:z.string().min(1).max(256)}).strict()).max(64),scenes:z.array(z.object({scene_id:productionIdSchema,heading:z.string().min(1).max(1024),action:z.string().max(8192),utterances:z.array(dialogueUtteranceSchema).max(256)}).strict()).min(1).max(128),source_map:resourceRefSchema.optional()}).strict().superRefine((value,ctx)=>{
 const roles=new Set(value.roles.map(role=>role.role_id)),utterances=value.scenes.flatMap(scene=>scene.utterances);
 if(roles.size!==value.roles.length||new Set(value.scenes.map(scene=>scene.scene_id)).size!==value.scenes.length||new Set(utterances.map(line=>line.utterance_id)).size!==utterances.length||utterances.some(line=>!roles.has(line.role_id))||utterances.length>1024)ctx.addIssue({code:"custom",message:"screenplay_identity_conflict"});
});
export type ScreenplayV1=z.infer<typeof screenplaySchema>;
