import { artifactRefSchema, relativeArtifactPathSchema, taskIdSchema } from "@onepix/domain";
import { z } from "zod";
import { mediaJobSchema } from "../contracts/media-job.js";
import { normalizedProbeSchema } from "../contracts/probe.js";
import { compositionEvidenceSchema } from "../contracts/composition.js";

const common = { schema_version:z.literal(1),task_id:taskIdSchema,correlation_id:z.string().regex(/^correlation_[a-z0-9]{26}$/u),output:artifactRefSchema,path:relativeArtifactPathSchema,size:z.number().int().positive().max(512*1024*1024) };
export const verifiedMediaOutputSchema=z.discriminatedUnion("kind",[
 z.object({...common,kind:z.literal("composition"),job:mediaJobSchema.refine(job=>job.kind==="composition"),probe:normalizedProbeSchema,evidence:compositionEvidenceSchema}).strict(),
 z.object({...common,kind:z.literal("thumbnail"),job:mediaJobSchema.refine(job=>job.kind==="compositionThumbnail"),image:z.object({width:z.number().int().positive(),height:z.number().int().positive(),hasAlpha:z.boolean()}).strict()}).strict(),
]);
export type VerifiedMediaOutput=z.infer<typeof verifiedMediaOutputSchema>;
/** Host-only original evidence capture. A failed capture prevents artifact publication. */
export type VerifiedMediaOutputHook=(capture:VerifiedMediaOutput,signal:AbortSignal)=>Promise<void>;
export async function captureVerifiedOutput(hook:VerifiedMediaOutputHook|undefined,raw:unknown,signal:AbortSignal):Promise<void>{
 if(!hook)return;
 const freeze=(value:unknown):void=>{if(value&&typeof value==="object"){Object.values(value).forEach(freeze);Object.freeze(value);}};
 const capture=verifiedMediaOutputSchema.parse(raw);freeze(capture);
 await hook(capture,signal);signal.throwIfAborted();
}
