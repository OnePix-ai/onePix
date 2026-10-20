import {createServer} from "node:http";
import {videoCreationDocumentSchema,creationStageSchema} from "@onepix/domain";

/** Local deterministic text-provider boundary; all ownership and execution stay in the App. */
export async function listenCreationModelFixture() {
  const calls: {stage:string;revision:number;command:boolean}[]=[];
  let composeNext=false;
  const server=createServer(async(request,response)=>{
    try {
      const chunks:Buffer[]=[];
      for await(const chunk of request)chunks.push(Buffer.from(chunk));
      const body=JSON.parse(Buffer.concat(chunks).toString("utf8")) as {messages?:{content:string}[]};
      const prompt=body.messages?.map(message=>message.content).join("\n")??"";
      const start=prompt.indexOf('{"capabilities"');
      const end=prompt.indexOf("\n\n[OUTPUT_JSON_SCHEMA]",start);
      const envelope=JSON.parse(prompt.slice(start,end<0?undefined:end)) as {trusted_state:{current_stage:unknown};current_document:unknown};
      const document=videoCreationDocumentSchema.parse(envelope.current_document);
      const stage=creationStageSchema.parse(envelope.trusted_state.current_stage);
      const command=composeNext;composeNext=false;
      calls.push({stage,revision:document.revision,command});
      const decision=command?{
        schema_version:2,type:"command",assistant_message:"按新授权合成当前作品",tool:{id:"creation.compose",version:"1.0.0"},input:{purpose:"preview"},
      }:{schema_version:2,type:"submit_review",assistant_message:`本地模型第 ${calls.length} 次回复：保留当前素材与音轨`,stage,document_revision:document.revision,artifacts:document.artifacts.map(a=>({id:a.id,revision:a.revision})),summary:"等待本阶段反馈"};
      response.writeHead(200,{"content-type":"application/json"});
      response.end(JSON.stringify({choices:[{finish_reason:"stop",index:0,message:{role:"assistant",content:JSON.stringify(decision)}}],model:"live-stage-fixture",usage:{prompt_tokens:10,completion_tokens:10,total_tokens:20}}));
    }catch(error){response.writeHead(400,{"content-type":"application/json"});response.end(JSON.stringify({error:{message:String(error)}}));}
  });
  await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(Number(process.env.ONEPIX_LIVE_STAGE_MODEL_PORT??0),"127.0.0.1",resolve);});
  const address=server.address();if(!address||typeof address==="string")throw Error("fixture_address_missing");
  return {origin:`http://127.0.0.1:${address.port}`,calls,compose(){composeNext=true;},close:()=>new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))};
}
