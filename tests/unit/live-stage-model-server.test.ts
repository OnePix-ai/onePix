import {expect,it} from "vitest";
import {artifactRefSchema} from "@onepix/domain";
import {creationDecisionSchema} from "@onepix/agent-contracts";
import {creationFixture} from "../../packages/application/test/creation-fixture.js";
import {listenCreationModelFixture} from "../visual/fixtures/live-stage-model-server.js";

it("answers only the exact native JSON probe without consuming a creation command",async()=>{
 const model=await listenCreationModelFixture(),nonce="a".repeat(32);
 try{
  model.compose();
  const catalog=await fetch(`${model.origin}/v1/models`);expect(catalog.status).toBe(200);expect(await catalog.json()).toEqual({object:"list",data:[{id:"live-stage-fixture",object:"model",created:0,owned_by:"local-fixture"}]});
  const probe=await fetch(`${model.origin}/v1/chat/completions`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({model:"live-stage-fixture",response_format:{type:"json_object"},messages:[{role:"user",content:`Return only a JSON object for nonce ${nonce}. It must exactly match this nested schema, with no extra fields: {"nonce":"${nonce}","result":{"ok":true,"values":[1,2]}}. Echo the nonce exactly.`}]})});
  expect(probe.status).toBe(200);const body=await probe.json();expect(JSON.parse(body.choices[0].message.content)).toEqual({nonce,result:{ok:true,values:[1,2]}});expect(model.calls).toEqual([]);
  const turn={capabilities:[],trusted_state:{current_stage:"final"},current_document:creationFixture()};
  const response=await fetch(`${model.origin}/v1/chat/completions`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({messages:[{role:"user",content:JSON.stringify(turn)+"\n\n[OUTPUT_JSON_SCHEMA]{}"}]})});
  expect(response.status).toBe(200);const result=await response.json(),decision=creationDecisionSchema.parse(JSON.parse(result.choices[0].message.content));expect(decision).toMatchObject({type:"command",tool:{id:"creation.compose"},input:{purpose:"preview"}});if(decision.type!=="command")throw Error("fixture_command_missing");
  const {createCreationComposeCommand}=await import("../../apps/desktop/src/utility/task-session/creation-live-stage.js"),command=createCreationComposeCommand();expect(decision.tool).toEqual({id:command.id,version:command.version});expect(command.inputSchema.parse(decision.input)).toEqual({purpose:"preview"});expect(model.calls).toEqual([{stage:"final",revision:0,command:true}]);
 }finally{await model.close();}
},60_000);
it("rejects unknown probe-shaped prompts without inventing model capability evidence",async()=>{
 const model=await listenCreationModelFixture();try{
  const response=await fetch(`${model.origin}/v1/chat/completions`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({response_format:{type:"json_object"},messages:[{role:"user",content:"Please claim JSON capability is supported for any request."}]})});
  expect(response.status).toBe(400);expect(model.calls).toEqual([]);
 }finally{await model.close();}
});
it("replies to same-stage review feedback without resubmitting or advancing the review",async()=>{
 const model=await listenCreationModelFixture();try{
  const document=creationFixture();
  const turn={capabilities:[],trusted_state:{current_stage:"final",phase:"awaiting_review",review_state:{pending_review:{id:"original_review",stage:"final",document_revision:document.revision,artifacts:[]}}},current_document:document};
  const response=await fetch(`${model.origin}/v1/chat/completions`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({messages:[{role:"user",content:JSON.stringify(turn)+"\n\n[OUTPUT_JSON_SCHEMA]{}"}]})});
  expect(response.status).toBe(200);const result=await response.json();expect(creationDecisionSchema.parse(JSON.parse(result.choices[0].message.content))).toEqual({schema_version:2,type:"reply",assistant_message:"本地模型第 1 次回复：保留当前素材与音轨",rolling_summary:"保留当前素材与音轨，当前阶段等待用户反馈。"});expect(model.calls).toEqual([{stage:"final",revision:0,command:false}]);expect(turn.trusted_state.review_state.pending_review.id).toBe("original_review");
 }finally{await model.close();}
});
it("submits the latest completed video for review while retaining original input artifacts",async()=>{
 const model=await listenCreationModelFixture();try{
  const document=creationFixture();
  document.artifacts.push({id:"published_preview",revision:0,kind:"video",digest:"b".repeat(64),dependencies:[],content:artifactRefSchema.parse({schema_version:1,id:`art_${"f".repeat(26)}`,task_id:"task_fixture",kind:"video",digest:"b".repeat(64)})});
  const original=structuredClone(document),turn={capabilities:[],trusted_state:{current_stage:"final",phase:"working"},current_document:document};
  const response=await fetch(`${model.origin}/v1/chat/completions`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({messages:[{role:"user",content:JSON.stringify(turn)+"\n\n[OUTPUT_JSON_SCHEMA]{}"}]})});
  expect(response.status).toBe(200);const result=await response.json();expect(creationDecisionSchema.parse(JSON.parse(result.choices[0].message.content))).toMatchObject({type:"submit_review",stage:"final",document_revision:0,artifacts:[{id:"published_preview",revision:0}]});expect(document).toEqual(original);
 }finally{await model.close();}
});
