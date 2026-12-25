import {withProductEntryObserver,closeProductEntryServer} from "./product-entry-observer.cjs";
import {videoCreationDocumentSchema} from "@onepix/domain";
import {roughCutMaintenance} from "./product-entry-roughcut.js";
import {entryResearch} from "./product-entry-research.js";
import {originalAgentPipelineProposal} from "./product-entry-agent-command.js";
import {entryFiles} from "./product-entry-files.js";
import {appendJsonl} from "./product-entry-jsonl.cjs";
import {createServer} from "node:http";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {dirname,join,resolve} from "node:path";
import {agentPlanCandidateV2Schema, type AgentPlanRequestV2, type AgentContextV2} from "@onepix/agent-contracts";

export function encodeControlledImageResponse(image: Uint8Array, created: number): string {
 return JSON.stringify({created,data:[{b64_json:Buffer.from(image).toString("base64")}]});
}

export function controlledVisualPrompts(interactive: boolean): string[] {
 return ["A quiet library table in morning light with an open notebook and a clear handwritten source note beside a cup of tea, warm natural colors, detailed realistic photographic composition, no typography", ...(interactive ? ["A bright reading room with a large wooden desk and preserved library records beside a sunlit window, soft afternoon shadows across carefully arranged archival folders, natural daylight, detailed realistic photographic composition, no typography"] : [])];
}

export function controlledInteractiveScriptRevision(raw: unknown) {
 const document=videoCreationDocumentSchema.parse(raw),script="Keep the original source date and offer a concrete source-checking next step.";
 if(document.shots.length||document.continuity)throw Error("controlled_interactive_script_requires_empty_draft");
 // This fixed fixture depicts distinct archive scenes, with no shared subject.
 // Declare that graph explicitly instead of bypassing production continuity admission.
 document.brief.output.duration_frames=180;document.brief.output.duration_tolerance_frames=0;
 document.shots=[{id:"brand_source",intent:"Original library source record",duration_frames:90,candidates:[],locked:{visual:false,duration:false,caption:false}},{id:"source_followup",intent:"Independent reading room source-checking next step",duration_frames:90,candidates:[],locked:{visual:false,duration:false,caption:false}}];
 document.continuity={schema_version:1,requirements:[],visual_pins:[],voice_pins:[]};
 document.revision++;document.artifacts.push({id:"entry_script",revision:0,kind:"text",content:script,digest:createHash("sha256").update(script).digest("hex"),dependencies:[]});
 return {script,document:videoCreationDocumentSchema.parse(document)};
}

/** Controlled external responses; keep the same endpoint and actual request ledger across App restarts. */
export async function listenProductEntryPipelineModel(log:string, options: {failCreation?: boolean; holdPlanDraft?: Promise<void>} = {}){
 return withProductEntryObserver(log,undefined,async observer=>{
 const calls:{operation:string;prompt:string;content:string}[]=[];const files=entryFiles(),roughcut=roughCutMaintenance(),research=process.env.ONEPIX_PIPELINE_ENTRY==="interactive"?entryResearch():undefined;
 const interactive=process.env.ONEPIX_PIPELINE_ENTRY==="interactive";
 const source = "resources/brand/onepix-icon-1024.png";
 const sourceBytes = readFileSync(source);
 const sourceDigest = createHash("sha256").update(sourceBytes).digest("hex");
 const ffmpeg = resolve(".cache/ffmpeg", `${process.platform}-${process.arch}`, "ffmpeg");
 const ffmpegDigest = createHash("sha256").update(readFileSync(ffmpeg)).digest("hex");
 const scaledWidths = interactive ? [1088, 864] : [1088];
 const controlledImages:{image:Buffer;sourceProof:{source:string;source_bytes:number;source_sha256:string;transformed:string;bytes:number;sha256:string;width:number;height:number;ffmpeg:{path:string;sha256:string;args:string[]}}}[]=[];
 for (const [index, scaledWidth] of scaledWidths.entries()) {
  const suffix = index === 0 ? "" : `-${index}`;
  const transformed = join(dirname(log), `controlled-provider${suffix}-1088x1920.png`);
  const filter = `scale=${scaledWidth}:1920:force_original_aspect_ratio=decrease,pad=1088:1920:(ow-iw)/2:(oh-ih)/2:color=white`;
  const args = ["-nostdin", "-v", "error", "-i", resolve(source), "-vf", filter, "-frames:v", "1", transformed];
  await promisify(execFile)(ffmpeg, args, { timeout: 20000, maxBuffer: 1024 * 1024 });
  const image = readFileSync(transformed);
  const sourceProof = {
   source,
   source_bytes: sourceBytes.length,
   source_sha256: sourceDigest,
   transformed,
   bytes: image.length,
   sha256: createHash("sha256").update(image).digest("hex"),
   width: 1088,
   height: 1920,
   ffmpeg: { path: ffmpeg, sha256: ffmpegDigest, args },
  };
  controlledImages.push({ image, sourceProof });
  appendJsonl(log, { at: new Date().toISOString(), event: "controlled-image-source", ...sourceProof });
 }
 let requestSequence = 0;
 const server=createServer(async(request,response)=>{
  const requestId = requestSequence++;
  try{
   observer.reserve("controlled");let bytes=0;const chunks:Buffer[]=[];
   for await(const chunk of request){bytes+=chunk.length;if(bytes>4*1024*1024)throw Error("request_limit");chunks.push(Buffer.from(chunk));}
   const served=research?.serve(request.url,request.method,Buffer.concat(chunks));if(served){appendJsonl(log,{at:new Date().toISOString(),kind:"controlled-research-source",...research!.requests.at(-1)!});response.writeHead(200,{"content-type":served.type});response.end(served.body);return;}
   if(request.method==="GET"&&request.url==="/v1/models"){
    response.writeHead(200,{"content-type":"application/json"});response.end(JSON.stringify({object:"list",data:[{id:"entry-model",object:"model",created:1,owned_by:"controlled-local"}]}));appendJsonl(log,{at:new Date().toISOString(),operation:"MODEL_CATALOG",method:request.method,url:request.url});return;
   }
   if(request.method==="POST"&&request.url==="/v1/images/generations"){
    const prompt=Buffer.concat(chunks).toString("utf8"),parsed=JSON.parse(prompt);if(parsed.size!=="1088x1920")throw Error("controlled_image_original_size_mismatch");
    const source=controlledImages[calls.filter(row=>row.operation==="OPENAI_IMAGE_GENERATE").length];if(!source)throw Error("original_controlled_image_allowance_exhausted");
    const {image,sourceProof}=source;
    calls.push({operation:"OPENAI_IMAGE_GENERATE",prompt,content:JSON.stringify(sourceProof)});
    const responseBody=encodeControlledImageResponse(image,Math.floor(Date.now()/1000));
    appendJsonl(log,{at:new Date().toISOString(),url:request.url,...calls.at(-1),response:{body_utf8:responseBody,byte_count:Buffer.byteLength(responseBody),sha256:createHash("sha256").update(responseBody).digest("hex")}});
    response.writeHead(200,{"content-type":"application/json"});response.end(responseBody);return;
   }
   if(request.method!=="POST"||request.url!=="/v1/chat/completions")throw Error("controlled_route_denied");
   const body=JSON.parse(Buffer.concat(chunks).toString("utf8")) as {messages?:{content:string}[]};
   const prompt=body.messages?.map(value=>value.content).join("\n")??"";
   let operation=["STANDARD_NARRATIONS_V1","STANDARD_TITLE_V1","STANDARD_VISUAL_PROMPTS_V1","DIGITAL_HUMAN_PRODUCT_SCRIPT_V1"].find(value=>prompt.includes(value)),content:string;
   const probe=prompt.match(/^Return only a JSON object for nonce ([a-f0-9]{32})\. It must exactly match this nested schema, with no extra fields: /u);
   if(probe){operation="MODEL_CAPABILITY_PROBE";content=JSON.stringify({nonce:probe[1],result:{ok:true,values:[1,2]}});}
   else if(prompt.includes("[TRUSTED_PLANNING_REQUEST]")){
    operation="EXACT_PLAN";
    const section=(tag:string)=>{const start=prompt.indexOf(`[${tag}]\n`)+tag.length+3,end=prompt.indexOf(`\n[/${tag}]`,start);return JSON.parse(prompt.slice(start,end));};
    const request=section("TRUSTED_PLANNING_REQUEST") as AgentPlanRequestV2,context=section("TRUSTED_REGISTRY_SNAPSHOT") as Pick<AgentContextV2,"available_skills"|"available_tools"|"skill_manifests"|"capability_catalog">;
    const skill=context.available_skills.find(value=>value.id==="script-to-video"),manifest=context.skill_manifests.find(value=>value.id===skill?.id&&value.version===skill.version),tool=manifest?.allowed_tools.find(value=>value.id==="media.render"&&context.available_tools.some(offered=>offered.id===value.id&&offered.version===value.version));
    const select=(capability:"text"|"speech"|"image",provider:string)=>{const row=context.capability_catalog.find(value=>value.capabilities.includes(capability)&&value.provider_id===provider&&value.workflow===undefined);if(!row)throw Error(`actual_capability_missing:${capability}`);return {profile_id:row.profile_id,provider_id:row.provider_id,model_id:row.model_id};};
    if(!skill||!tool)throw Error("actual_registered_plan_tool_missing");
    content=JSON.stringify(agentPlanCandidateV2Schema.parse({schema_version:2,citations:[],model_digest:createHash("sha256").update(prompt).digest("hex"),skill,execution_request:{kind:"standard",input:{schema_version:2,mode:"generate",n_scenes:1,text:request.goal,text_selection:select("text","ollama"),speech:null,authoring:{schema_version:1,narration:false,visual_kind:"image",output:{schema_version:1,width:1080,height:1920,fps:{numerator:30,denominator:1},duration_frames:90,duration_tolerance_frames:0},shots:[{id:"brand_source",visual_kind:"image",duration_frames:90}]},visual:select("image","openai-image")}},plan:{schema_version:1,approval_points:[{checkpoint_id:"review-render",description:"Approve this exact video request",stage:"finalize"}],budget:request.budget,capability_requirements:request.capability_requirements,constraints:request.constraints,estimates:{approval_points:1,cost_microunits:0,time_ms:30000,tool_calls:1},max_steps:1,pipeline:request.pipeline,steps:[{description:`Render the current request: ${request.goal}`,id:"render-video",stage:"finalize",tools:[tool],version:"1.0.0"}],target_artifacts:request.target_artifacts}}));
   }else if(prompt.includes('{"capabilities"')){
    if (options.failCreation) {
      appendJsonl(log, { at: new Date().toISOString(), event: "controlled-creation-model-failure",
        request_id: requestId, method: request.method, url: request.url, prompt });
      throw Error("controlled_original_creation_model_failure");
    }
    const start=prompt.indexOf('{"capabilities"'),end=prompt.indexOf("\n\n[OUTPUT_JSON_SCHEMA]",start),envelope=JSON.parse(prompt.slice(start,end<0?undefined:end));
    // The latest user message may only contain a text_ref in conversation.
    const user=envelope.current_user_request?.text??envelope.conversation.findLast((message:{role:string})=>message.role==="user")?.text??"";
    // On delegated launches this controlled model selects plan review in its first draft.
    const delegated=envelope.trusted_state.execution_selection==="agent";
    if(user.includes("Exercise the original file lifecycle")){operation="COMPLETED_FILE_CONVERSATION";content=JSON.stringify(files.decide(envelope));}
    else if(user.includes("Maintain the source resource and file during this rough-cut")){operation="ROUGH_CUT_MAINTENANCE";content=JSON.stringify(roughcut.decide(envelope));}
    else if(user.includes("Research the original dynamic library source")){if(!research)throw Error("Original research fixture unavailable");operation="ROUGH_CUT_RESEARCH";content=JSON.stringify(research.decide(envelope));}
    else if(envelope.trusted_state.execution_policy.mode==="interactive"){
     operation="INTERACTIVE_CONVERSATION";const document=videoCreationDocumentSchema.parse(envelope.current_document),stage=envelope.trusted_state.current_stage;
     if(stage==="script"&&!document.artifacts.some(row=>row.id==="entry_script")){
      const revision=controlledInteractiveScriptRevision(document);content=JSON.stringify({schema_version:2,type:"revise_document",assistant_message:revision.script,document:revision.document});
     }else if(["brief","research","script"].includes(stage))content=JSON.stringify({schema_version:2,type:"submit_review",assistant_message:`Review the original ${stage}`,stage,document_revision:document.revision,artifacts:document.artifacts.map(row=>({id:row.id,revision:row.revision})),summary:`Current ${stage} version`});
     else content=JSON.stringify(originalAgentPipelineProposal(envelope,"A silent portrait source-preserving video with two distinct scenes. Use the discovered caption recipe on the source scene and automatic Style layout for the next step.",true));
    }
    else if(envelope.trusted_state.execution_policy.mode==="direct"&&!delegated){
     operation="AGENT_DIRECT_CONVERSATION";
     if(envelope.evidence.observations.some((row:{tool:{id:string}})=>row.tool.id==="pipeline.execute"))content=JSON.stringify({schema_version:2,type:"reply",assistant_message:"The original pipeline result is recorded.",rolling_summary:"Retain the original pipeline operation and media."});
     else content=JSON.stringify(originalAgentPipelineProposal(envelope,user));
    }else{
     const document=videoCreationDocumentSchema.parse(envelope.current_document);
     if(!document.shots.length){
      operation="PLAN_DRAFT";document.revision++;document.brief.output.duration_frames=90;document.brief.output.duration_tolerance_frames=0;
      document.shots=[{id:"brand_source",intent:user,duration_frames:90,candidates:[],locked:{visual:false,duration:false,caption:false}}];
      content=JSON.stringify({schema_version:2,type:"revise_document",...(delegated?{execution_mode:"plan_review"}:{}),assistant_message:"Draft the original single-scene launch video before its exact plan review.",document});
     }else{operation="PLAN_CONVERSATION";content=JSON.stringify({schema_version:2,type:"reply",planning_intent:"ready",assistant_message:"The creation request is recorded for the exact plan review.",rolling_summary:"Prepare a plan from this concrete request."});}
    }
   }else{
    if(!operation)throw Error("unexpected_original_model_operation");
    content=operation==="DIGITAL_HUMAN_PRODUCT_SCRIPT_V1"?"onePix source camera keeps the original record clear. Verify the source before sharing your next story.":operation==="STANDARD_NARRATIONS_V1"?JSON.stringify(["A clear source fact leads to a useful next step.",...(interactive?["Compare the preserved original date before sharing the source."]:[])]):operation==="STANDARD_TITLE_V1"?"Source facts in onePix":JSON.stringify(controlledVisualPrompts(interactive));
   }
   calls.push({operation,prompt,content});appendJsonl(log,{at:new Date().toISOString(),url:request.url,...calls.at(-1)});
   if(operation==="PLAN_DRAFT" && options.holdPlanDraft) await options.holdPlanDraft;
   response.writeHead(200,{"content-type":"application/json"});response.end(JSON.stringify({choices:[{finish_reason:"stop",index:0,message:{role:"assistant",content}}],model:"entry-model",usage:{prompt_tokens:10,completion_tokens:10,total_tokens:20}}));
  }catch(error){response.writeHead(400,{"content-type":"application/json"});response.end(JSON.stringify({error:{message:String(error)}}));appendJsonl(log,{at:new Date().toISOString(),request_id:requestId,method:request.method,url:request.url,response_status:response.statusCode,error:String(error)});}
 });
 await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",()=>{observer.record({event:"controlled-server-listening",address:server.address()});resolve();});});
 const address=server.address();if(!address||typeof address==="string")throw Error("address_missing");
 return {origin:`http://127.0.0.1:${address.port}`,calls,files,roughcut,research,close:()=>closeProductEntryServer(server,observer)};
 });
}
