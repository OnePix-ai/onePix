import { frameCutInputSchema, type FrameCutInput, type JsonObject, type PipelineDefinition } from "@onepix/application";
import { artifactRefSchema, sha256Schema, taskIdSchema } from "@onepix/domain";
import { normalizedProbeSchema } from "@onepix/media";
import { z } from "zod";

export const frameCutOutputSchema = z.object({
  schema_version:z.literal(1), task_id:taskIdSchema, kind:z.literal("frame_cuts"),
  pipeline:z.object({id:z.literal("creation.compose"),version:z.literal("1.0.0")}).strict(),
  final_video:artifactRefSchema.refine(r=>r.kind==="video"),
  probe:normalizedProbeSchema, input_digest:sha256Schema, evidence_digest:sha256Schema,
  duration_frames:z.number().int().positive(), byte_count:z.number().int().positive(),
}).strict().refine(v=>v.task_id===v.final_video.task_id);
export type FrameCutOutput = z.infer<typeof frameCutOutputSchema>;
const state = z.object({
  schema_version:z.literal(1),task_id:taskIdSchema,input:frameCutInputSchema,
  admitted:z.boolean(),output:frameCutOutputSchema.nullable(),
}).strict();
type Context=z.infer<typeof state>&JsonObject;
type Output=FrameCutOutput&JsonObject;
interface FrameCutServices {
  admit(task:string,input:FrameCutInput,signal:AbortSignal):Promise<void>;
  compose(task:string,input:FrameCutInput,signal:AbortSignal):Promise<FrameCutOutput>;
  finalize(task:string,input:FrameCutInput,result:FrameCutOutput,signal:AbortSignal):Promise<void>;
}
const parse=(value:unknown)=>state.parse(value) as Context;

/** The original admission selects this definition only for a direct cut sheet.
 * Stage-owned publications retain their own receipt/authorization protocol. */
export function createFrameCutDefinition():PipelineDefinition<FrameCutInput,Context,Output,FrameCutServices>{
  const retryPolicy={decide:()=>({retry:false as const})};
  return {
    id:"creation.compose", version:"1.0.0", inputSchema:frameCutInputSchema, contextSchema:{parse},
    outputSchema:{parse:v=>frameCutOutputSchema.parse(v) as Output},
    createContext:async(input,runtime)=>parse({schema_version:1,task_id:runtime.taskId,input,admitted:false,output:null}),
    buildResult:async ctx=>frameCutOutputSchema.parse(ctx.output) as Output,
    steps:[
      { id:"setup_environment",version:"1.0.0",retryPolicy,execute:async(ctx,services,signal)=>{
        await services.admit(ctx.task_id,ctx.input,signal);
        return parse({...ctx,admitted:true});
      }},
      { id:"post_production",version:"1.0.0",retryPolicy,execute:async(ctx,services,signal)=>{
        if(!ctx.admitted||ctx.output)throw Error("frame_cut_admission_missing");
        return parse({...ctx,output:await services.compose(ctx.task_id,ctx.input,signal)});
      }},
      { id:"finalize",version:"1.0.0",retryPolicy,execute:async(ctx,services,signal)=>{
        if(!ctx.admitted||!ctx.output)throw Error("frame_cut_output_missing");
        await services.finalize(ctx.task_id,ctx.input,ctx.output,signal);
        return ctx;
      }},
    ],
  };
}
