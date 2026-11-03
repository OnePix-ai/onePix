import {createServer} from "node:http";
import {createHash} from "node:crypto";
import {videoCreationDocumentSchema,artifactRefSchema,type ArtifactRef} from "@onepix/domain";
import {appendJsonl} from "./product-entry-jsonl.cjs";
import {withProductEntryObserver,closeProductEntryServer,type ProductEntryObservationClock} from "./product-entry-observer.cjs";
import {entryModelCatalog,entryModelProbeResponse} from "./entry-model-discovery.js";

type Envelope={trusted_state:{task_session_id:string};current_document:unknown;conversation:{role:string;text:string}[];available_tools:{tool:{id:string}}[];evidence:{observations:{operation_id:string;tool:{id:string};status:string;output:unknown}[]}};
/** Local model fixture advances only from actual workspace import/adoption observations. */
export async function listenWholeUpgradeMixedModel(log:string,inputs:Record<string,Buffer>,originalObservation?:ProductEntryObservationClock,options?:{admissionOnly?:true}){
 const shotFrames=options?.admissionOnly?1:600,totalFrames=shotFrames*3;
 return withProductEntryObserver(log,originalObservation,async observer=>{
 const calls:unknown[]=[],imports=new Map<string,string>(),adopted=new Map<string,ArtifactRef>();let rootId:string|undefined,briefRead:{text:string;sha256:string}|undefined;
 let failed:(error:Error)=>void=()=>{};const failure=new Promise<Error>(resolve=>{failed=resolve;});
 const actions=["brief.txt","brand.png","motion.mp4","voice.wav"] as const;let step=0,pending:{tool:string;name:string}|undefined;
 const seen=new Set<string>();
 const server=createServer(async(request,response)=>{try{
  observer.reserve("controlled");const chunks:Buffer[]=[];let bytes=0;for await(const chunk of request){bytes+=chunk.length;if(bytes>4*1024*1024)throw Error("fixture_request_limit");chunks.push(Buffer.from(chunk));}
  if(request.method==="GET"&&request.url==="/v1/models"){appendJsonl(log,{at:new Date().toISOString(),operation:"MODEL_CATALOG"});response.writeHead(200,{"content-type":"application/json"});response.end(JSON.stringify(entryModelCatalog()));return;}
  const raw=JSON.parse(Buffer.concat(chunks).toString()) as {messages:{content:string}[]};
  const probe=request.method==="POST"&&request.url==="/v1/chat/completions"?entryModelProbeResponse(raw):undefined;
  if(probe){appendJsonl(log,{at:new Date().toISOString(),operation:"MODEL_CAPABILITY_PROBE"});response.writeHead(200,{"content-type":"application/json"});response.end(JSON.stringify(probe));return;}
  const prompt=raw.messages.map(value=>value.content).join("\n"),start=prompt.indexOf('{"capabilities"'),end=prompt.indexOf("\n\n[OUTPUT_JSON_SCHEMA]",start);if(start<0)throw Error("Actual creation envelope required");const envelope=JSON.parse(prompt.slice(start,end<0?undefined:end)) as Envelope;
  const document=videoCreationDocumentSchema.parse(envelope.current_document);if(!rootId)throw Error("Actual project grant required before first model request");
  if(pending){const last=envelope.evidence.observations.at(-1);if(!last||last.tool.id!==pending.tool||last.status!=="succeeded"&&!(pending.tool==="creation.compose"&&last.status==="running")||seen.has(last.operation_id))throw Error(`Original observation missing: ${pending.tool}`);seen.add(last.operation_id);const output=last.output as Record<string,unknown>;
   if(pending.tool==="workspace.read"){if(output.text!==inputs["brief.txt"]!.toString()||output.sha256!==sha(inputs["brief.txt"]!))throw Error("Original full brief bytes missing");briefRead={text:output.text as string,sha256:output.sha256 as string};}
   if(pending.tool==="workspace.import"){if(output.status!=="committed"||typeof output.operation_id!=="string"||(output.resource as {digest:string}).digest!==sha(inputs[pending.name]!))throw Error("Original import receipt missing");imports.set(pending.name,output.operation_id);}
   if(pending.tool==="creation.source.adopt"){const ref=artifactRefSchema.parse(output.artifact);if(ref.digest!==sha(inputs[pending.name]!))throw Error("Original adopted snapshot differs");adopted.set(pending.name,ref);}
   step++;pending=undefined;
  }
  let decision:unknown;const command=(tool:string,input:unknown,name:string)=>{if(!envelope.available_tools.some(item=>item.tool.id===tool))throw Error(`Actual tool not offered:${tool}`);pending={tool,name};return {schema_version:2,type:"command",tool:{id:tool,version:"1.0.0"},input,assistant_message:`Use the actual authorized ${name} source`};};
  if(step===0)decision=command("workspace.read",{schema_version:1,root_id:rootId,operation:"read",path:actions[0],offset:0,length:262144},actions[0]);
  else if(step<=6){const name=actions[Math.ceil(step/2)]!;decision=step%2===1?command("workspace.import",{schema_version:1,root_id:rootId,operation:"import",path:name,expected_sha256:sha(inputs[name]!)},name):command("creation.source.adopt",{schema_version:1,import_operation_id:imports.get(name)},name);}
  else if(!document.shots.length){
   document.revision++;document.brief={title:"onePix mixed project",objective:briefRead!.text,language:"en",output:{schema_version:1,width:1080,height:1920,fps:{numerator:30,denominator:1},duration_frames:totalFrames,duration_tolerance_frames:0}};
   // The requested image, native-video and locked-audio sources form an independent shot graph.
   document.continuity??={schema_version:1,requirements:[],visual_pins:[],voice_pins:[]};
   document.artifacts=["brand.png","motion.mp4","voice.wav"].map((name,index)=>{const ref=adopted.get(name);if(!ref)throw Error("Actual adopted artifact required");return {id:`mixed_source_${index}`,revision:0,kind:ref.kind,digest:ref.digest,dependencies:[],content:ref};});
   document.artifacts.push({id:"mixed_brief",revision:0,kind:"text",content:briefRead!.text,digest:briefRead!.sha256,dependencies:[]});
   document.shots=[0,1,2].map(index=>({id:`mixed_shot_${index}`,intent:index===1?"Use the original native motion":"Use the original brand image",duration_frames:shotFrames,candidates:[{id:`mixed_source_${index===1?1:0}`,revision:0}],selected_visual:{id:`mixed_source_${index===1?1:0}`,revision:0},caption:index===0?briefRead!.text.split("\n")[0]!:index===1?"Original project motion":"Original project audio retained",locked:{visual:true,duration:true,caption:true},visual_motion:index===1?{kind:"native_video" as const}:{kind:"still" as const}}));
   document.timeline={clips:document.shots.map((shot,index)=>({id:`mixed_clip_${index}`,shot_id:shot.id,artifact:shot.selected_visual!,start_frame:index*shotFrames,duration_frames:shotFrames,source_in_frame:0}))};document.audio_tracks=[{id:"original_voice",role:"source",locked:true,clips:[{id:"original_voice_clip",artifact:{id:"mixed_source_2",revision:0},start_frame:0,duration_frames:totalFrames,source_in_frame:0,gain:1,fade_in_frames:0,fade_out_frames:0}]}];
   decision={schema_version:2,type:"revise_document",assistant_message:options?.admissionOnly?"Use the actual project text, image, video and locked audio for this admitted-setup diagnostic.":"Use the actual project text, image, video and locked audio for the requested one-minute output.",document};
  }else if(step===7)decision=command("creation.compose",{purpose:"export"},options?.admissionOnly?"admitted setup diagnostic":"one-minute final");
  else decision={schema_version:2,type:"reply",assistant_message:"The actual project composition was dispatched; final completion belongs to its original media operation.",rolling_summary:"Preserve original imported source identities and await the actual deterministic media outcome."};
  const record={at:new Date().toISOString(),envelope,decision};calls.push(record);appendJsonl(log,record);response.writeHead(200,{"content-type":"application/json"});response.end(JSON.stringify({choices:[{finish_reason:"stop",index:0,message:{role:"assistant",content:JSON.stringify(decision)}}],model:"entry-model",usage:{prompt_tokens:10,completion_tokens:10,total_tokens:20}}));
 }catch(error){const value=error instanceof Error?error:Error(String(error));failed(value);appendJsonl(log,{error:value.message,stack:value.stack});response.writeHead(400,{"content-type":"application/json"});response.end(JSON.stringify({error:{message:value.message}}));}});
 await new Promise<void>((done,fail)=>{server.once("error",fail);server.listen(0,"127.0.0.1",()=>{observer.record({event:"controlled-server-listening",address:server.address()});done();});});const address=server.address();if(!address||typeof address==="string")throw Error("Local fixture address missing");
 return {origin:`http://127.0.0.1:${address.port}`,failure,calls,adopted,imports,setRoot(id:string){rootId=id;},close:()=>closeProductEntryServer(server,observer)};
 });
}
const sha=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");
