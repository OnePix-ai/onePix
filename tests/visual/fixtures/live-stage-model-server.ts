import {createServer} from "node:http";
import {videoCreationDocumentSchema,creationStageSchema,type ArtifactRef} from "@onepix/domain";

/** Local deterministic text-provider boundary; all ownership and execution stay in the App. */
export async function listenCreationModelFixture() {
  const calls: {stage:string;revision:number;command:boolean}[]=[];
  const reviews:{stage:string;revision:number;artifact:{id:string;revision:number};content:ArtifactRef}[]=[];
  let composeNext=false;
  const server=createServer(async(request,response)=>{
    try {
      if(request.method==="GET"&&request.url==="/v1/models"){
        response.writeHead(200,{"content-type":"application/json"});
        response.end(JSON.stringify({object:"list",data:[{id:"live-stage-fixture",object:"model",created:0,owned_by:"local-fixture"}]}));return;
      }
      const chunks:Buffer[]=[];
      for await(const chunk of request)chunks.push(Buffer.from(chunk));
      const body=JSON.parse(Buffer.concat(chunks).toString("utf8")) as {model?:string;response_format?:{type:string};messages?:{role?:string;content:string}[]};
      const prompt=body.messages?.map(message=>message.content).join("\n")??"";
      const nonce=/^Return only a JSON object for nonce ([a-f0-9]{32})\./u.exec(prompt)?.[1];
      if(nonce&&body.model==="live-stage-fixture"&&body.response_format?.type==="json_object"&&body.messages?.length===1&&body.messages[0]!.role==="user"&&
        prompt===`Return only a JSON object for nonce ${nonce}. It must exactly match this nested schema, with no extra fields: {"nonce":"${nonce}","result":{"ok":true,"values":[1,2]}}. Echo the nonce exactly.`){
        response.writeHead(200,{"content-type":"application/json"});response.end(JSON.stringify({choices:[{finish_reason:"stop",index:0,message:{role:"assistant",content:JSON.stringify({nonce,result:{ok:true,values:[1,2]}})}}],model:"live-stage-fixture"}));return;
      }
      const start=prompt.indexOf('{"capabilities"');
      const end=prompt.indexOf("\n\n[OUTPUT_JSON_SCHEMA]",start);
      const envelope=JSON.parse(prompt.slice(start,end<0?undefined:end)) as {trusted_state:{current_stage:unknown;phase?:unknown};current_document:unknown};
      const document=videoCreationDocumentSchema.parse(envelope.current_document);
      const stage=creationStageSchema.parse(envelope.trusted_state.current_stage);
      const command=composeNext;composeNext=false;
      const reviewing=!command&&envelope.trusted_state.phase!=="awaiting_review";
      const review=reviewing?document.artifacts.findLast(artifact=>artifact.kind==="video"):undefined;
      if(reviewing&&!review)throw Error("fixture_review_video_missing");
      calls.push({stage,revision:document.revision,command});
      if(review)reviews.push({stage,revision:document.revision,artifact:{id:review.id,revision:review.revision},content:review.content});
      const decision=command?{
        schema_version:2,type:"command",assistant_message:"按新授权合成当前作品",tool:{id:"creation.compose",version:"1.0.0"},input:{purpose:"preview"},
      }:envelope.trusted_state.phase==="awaiting_review"?{schema_version:2,type:"reply",assistant_message:`本地模型第 ${calls.length} 次回复：保留当前素材与音轨`,rolling_summary:"保留当前素材与音轨，当前阶段等待用户反馈。"}:{schema_version:2,type:"submit_review",assistant_message:`本地模型第 ${calls.length} 次回复：保留当前素材与音轨`,stage,document_revision:document.revision,artifacts:[{id:review!.id,revision:review!.revision}],summary:"等待本阶段反馈"};
      response.writeHead(200,{"content-type":"application/json"});
      response.end(JSON.stringify({choices:[{finish_reason:"stop",index:0,message:{role:"assistant",content:JSON.stringify(decision)}}],model:"live-stage-fixture",usage:{prompt_tokens:10,completion_tokens:10,total_tokens:20}}));
    }catch(error){response.writeHead(400,{"content-type":"application/json"});response.end(JSON.stringify({error:{message:String(error)}}));}
  });
  await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(Number(process.env.ONEPIX_LIVE_STAGE_MODEL_PORT??0),"127.0.0.1",resolve);});
  const address=server.address();if(!address||typeof address==="string")throw Error("fixture_address_missing");
  return {origin:`http://127.0.0.1:${address.port}`,calls,reviews,compose(){composeNext=true;},close:()=>new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))};
}
