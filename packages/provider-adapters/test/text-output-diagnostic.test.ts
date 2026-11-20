import {expect,it} from "vitest";
import {observeChatOutput,observeResponsesOutput} from "../src/core/text-output-diagnostic.js";
import {parseTokenPlanChatResponse} from "../src/token-plan/chat-response.js";
const request={max_output_tokens:128};
const chat=()=>({choices:[{index:0,finish_reason:"length",message:{role:"assistant",content:"{}"}}]});
const responses=()=>({object:"response",model:"fixture",status:"completed",output:[{type:"message",role:"assistant",status:"completed",content:[{type:"refusal",refusal:"private"}]}]});

it.each(["tools","audio","prototype","wrong-role"])("does not treat a structurally rejected chat envelope as termination evidence (%s)",kind=>{
 const wire=chat() as any;
 if(kind==="tools")wire.choices[0].message.tool_calls=[{}];
 if(kind==="audio")wire.choices[0].message.audio={data:"private"};
 if(kind==="prototype")wire.vendor=JSON.parse('{"constructor":{"value":"private"}}');
 if(kind==="wrong-role")wire.choices[0].message.role="user";
 expect(observeChatOutput(request,123,wire)).toMatchObject({classification:"invalid_response",completion_reason:"unknown"});
});
it.each(["none","multiple","wrong-role"])("requires a single assistant message for Responses termination evidence (%s)",kind=>{
 const wire=responses();if(kind==="none")wire.output=[];if(kind==="multiple")wire.output.push(wire.output[0]!);if(kind==="wrong-role")wire.output[0]!.role="user";
 expect(observeResponsesOutput(request,undefined,wire)).toMatchObject({classification:"invalid_response",completion_reason:"unknown"});
});
it("does not evaluate response accessors or custom iterators to project metadata",()=>{
 let calls=0;const wire=chat();Object.defineProperty(wire,"choices",{get(){calls++;throw Error("private getter");}});
 expect(observeChatOutput(request,123,wire).classification).toBe("invalid_response");
 const value=responses();Object.defineProperty(value.output,Symbol.iterator,{value(){calls++;throw Error("private iterator");}});
 expect(()=>observeResponsesOutput(request,undefined,value)).not.toThrow();expect(calls).toBe(0);
 expect(()=>observeChatOutput(request,123,new Proxy({},{getOwnPropertyDescriptor(){throw Error("private trap");}}))).not.toThrow();
});
it("keeps the exported decoder error fixed when response access throws",()=>{
 const response={status:200,headers:{},get body():Uint8Array{throw Error("private path and response");}};
 expect(()=>parseTokenPlanChatResponse({request:{...request,response_format:"json"}} as never,response)).toThrowError(new TypeError("Token Plan Chat response is invalid"));
});
it("recognizes an otherwise valid thinking-only Responses output-limit termination",()=>{
 const wire={object:"response",model:"fixture-model",status:"incomplete",incomplete_details:{reason:"max_output_tokens"},output:[{type:"reasoning"}]};
 expect(observeResponsesOutput(request,undefined,wire)).toMatchObject({classification:"truncated",completion_reason:"max_output_tokens"});
 expect(observeResponsesOutput(request,undefined,{...wire,status:"completed"})).toMatchObject({classification:"invalid_response",completion_reason:"unknown"});
 expect(observeResponsesOutput(request,undefined,{...wire,object:undefined})).toMatchObject({classification:"invalid_response",completion_reason:"unknown"});
 const selected={...request,selection:{model_id:"different-model"}};
 expect(observeResponsesOutput(selected,undefined,wire)).toMatchObject({classification:"truncated",completion_reason:"max_output_tokens"});
});
