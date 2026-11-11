import {z} from "zod";

const count=z.number().int().safe().nonnegative().max(0xffff_ffff);
const tokens=z.object({input_tokens:count,output_tokens:count,total_tokens:count}).strict()
 .refine(value=>value.total_tokens===value.input_tokens+value.output_tokens,"Reported token counts must agree");

/** Content-free observations only. Unknown upstream strings never become metadata. */
export const textGenerationOutputDiagnosticV1Schema=z.object({
 schema_version:z.literal(1),
 boundary:z.enum(["response","content","json","schema"]),
 classification:z.enum(["complete","truncated","refused","empty","invalid_json","schema_rejected","invalid_response","unknown"]),
 completion_reason:z.enum(["stop","length","content_filter","tool_calls","function_call","completed","max_output_tokens","refusal","unknown"]),
 requested_output_tokens:z.number().int().min(1).max(32768),
 response_bytes:count.optional(),content_bytes:count.optional(),reported_tokens:tokens.optional(),
}).strict().refine(value=>value.classification!=="truncated"||value.completion_reason==="length"||value.completion_reason==="max_output_tokens","Truncation needs explicit completion evidence");
export type TextGenerationOutputDiagnosticV1=z.infer<typeof textGenerationOutputDiagnosticV1Schema>;
