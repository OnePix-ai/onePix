import {seriesScriptModelInputSchema,seriesScriptModelResultSchema,type SeriesScriptModelInputV1} from "@onepix/agent-contracts";
import {textGenerationRequestSchema,textGenerationResultSchema,type TextGenerationPort,type TextGenerationRequest,type TextReasoningMode} from "@onepix/model-ports";
const digest=async(text:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text)))).map(byte=>byte.toString(16).padStart(2,"0")).join("");
/** The original accounted text port receives exactly the admitted UTF-8 body; no creation conversation or SDK envelope is appended. */
export class BoundedSeriesScriptAdapter {
 private readonly options:{task_id:string;selection:TextGenerationRequest["selection"];max_output_tokens:number;reasoning_mode?:TextReasoningMode;text:TextGenerationPort};
 constructor(options:BoundedSeriesScriptAdapter["options"]){this.options=options;}
 async prepare(raw:SeriesScriptModelInputV1,signal:AbortSignal){
  const input=seriesScriptModelInputSchema.parse(raw);signal.throwIfAborted();if(new TextEncoder().encode(input.body).length>input.max_input_bytes||await digest(input.body)!==input.body_digest)throw Error("series_script_body_digest");
  const request=textGenerationRequestSchema.parse({task_id:this.options.task_id,selection:this.options.selection,correlation_id:`correlation_${(await digest(JSON.stringify([input.input_digest,input.episode_id,input.body_digest]))).slice(0,26)}`,prompt:input.body,max_output_tokens:this.options.max_output_tokens,response_format:"json",temperature:0,reasoning:{schema_version:1,mode:this.options.reasoning_mode??"auto",effort:"high"}}),result=textGenerationResultSchema.parse(await this.options.text.generate(request,signal));signal.throwIfAborted();if(result.response_format!=="json")throw Error("series_script_json_required");return seriesScriptModelResultSchema.parse(result.response);
 }
}
