import {expect,it} from "vitest";
import {providerFailureSchema,textGenerationResultSchema} from "@onepix/model-ports";

const diagnostic={schema_version:1,boundary:"response",classification:"truncated",completion_reason:"length",requested_output_tokens:32768,response_bytes:256,content_bytes:64,reported_tokens:{input_tokens:20,output_tokens:8,total_tokens:28}};
const failure={adapter:{id:"fixture",version:"1.0.0"},code:"OUTPUT_INVALID",correlation_id:`correlation_${"a".repeat(26)}`,detail:"Provider output was invalid",phase:"decode",provider_id:"fixture",retryable:false};

it("copies finite output diagnostics through the existing provider failure contract",()=>{
 const parsed=providerFailureSchema.parse({...failure,output_diagnostic:diagnostic});
 expect(parsed).toMatchObject({output_diagnostic:diagnostic});
 diagnostic.reported_tokens.output_tokens=9;
 expect(parsed).toMatchObject({output_diagnostic:{reported_tokens:{output_tokens:8}}});
 diagnostic.reported_tokens.output_tokens=8;
});

it("carries the same bounded observation on a valid structured result",()=>{
 const output_diagnostic={...diagnostic,boundary:"json",classification:"complete",completion_reason:"stop"};
 expect(textGenerationResultSchema.parse({adapter:failure.adapter,diagnostics:[],response_format:"json",response:{ok:true},output_diagnostic})).toMatchObject({response:{ok:true},output_diagnostic});
});

it.each([
 {completion_reason:"private upstream completion"},{boundary:"/private/task"},{classification:"provider raw output"},
 {requested_output_tokens:32769},{requested_output_tokens:0},{response_bytes:-1},{response_bytes:2**32},
 {content_bytes:0.5},{reported_tokens:{input_tokens:-1,output_tokens:8,total_tokens:7}},
 {reported_tokens:{input_tokens:20,output_tokens:8,total_tokens:99}},{reported_tokens:{input_tokens:20,output_tokens:8,total_tokens:28,raw:"private"}},
 {raw_response:"private provider response"},{headers:{authorization:"Bearer private"}},
 {classification:"truncated",completion_reason:"unknown"},
])("rejects hostile or unproven output diagnostic metadata %#",patch=>{
 expect(providerFailureSchema.safeParse({...failure,output_diagnostic:{...diagnostic,...patch}}).success).toBe(false);
});
