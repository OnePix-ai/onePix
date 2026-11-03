import {withProductEntryObserver,closeProductEntryServer,type ProductEntryObservationClock} from "./product-entry-observer.cjs";
import {entryResearch} from "./product-entry-research.js";
import {appendJsonl} from "./product-entry-jsonl.cjs";
import {isDeepStrictEqual} from "node:util";
import {createServer} from "node:http";
import {createHash} from "node:crypto";
import {videoCreationDocumentSchema,creationStageSchema,type MemoryMessageEvidence,type ResourceRevisionRef} from "@onepix/domain";
import {source} from "../../../packages/resources/test/style-profile-fixture.js";
import {entryFiles} from "./product-entry-files.js";
import {resourceLifecycle,lifecycleKinds} from "./product-entry-lifecycle.js";
import {entryModelCatalog,entryModelProbeResponse} from "./entry-model-discovery.js";

/** Controlled text endpoint only; requests, work revisions and tool results come from the actual App. */
export async function listenProductEntryModel(log:string, options: {resourceKinds?: readonly typeof lifecycleKinds[number][];originalObservation?:ProductEntryObservationClock} = {}){
 return withProductEntryObserver(log,options.originalObservation,async observer=>{
 const research=["research","files-research"].includes(process.env.ONEPIX_ENTRY_SCENARIO??"")?entryResearch(true):undefined;
 let fail:(error:Error)=>void=()=>{};const failure=new Promise<Error>(resolve=>{fail=resolve;});
 const calls:unknown[]=[],receipts=new Map<string,ResourceRevisionRef>();
 const automaticPages=new Map<string,import("@onepix/domain").CreationResourceSourcePage>();
 const selectedKinds=options.resourceKinds ?? lifecycleKinds.filter(kind=>(process.env.ONEPIX_RESOURCE_KIND??"").split(",").includes(kind)),lifecycles=new Map(selectedKinds.map(kind=>[kind,resourceLifecycle(kind,(process.env.ONEPIX_RESOURCE_GROUP??"publication").split(",").find(value=>value.startsWith(`${kind}:`))?.split(":")[1]==="lifecycle"||process.env.ONEPIX_RESOURCE_GROUP==="lifecycle"?"lifecycle":"publication")])),lifecycle=lifecycles.values().next().value,files=entryFiles(),globalFiles=entryFiles("global",["files","files-research"].includes(process.env.ONEPIX_ENTRY_SCENARIO??""));
 const kinds=["style","knowledge","memory","skill"] as const;
 const fields={name:"Entry resource",summary:"Requested while reviewing the script",applicability:{stages:[],tags:[],languages:[],condition:""}};
 const bodies={
  style:source().body,
  knowledge:{schema_version:1,subtype:"collection",description:"Entry research notes"},
  memory:{schema_version:1,preference_key:"entry.concise",content:"Keep source facts concise",basis:"inferred",evidence:[{kind:"inference",rationale:"User requested concise narration"}],merged_sources:[]},
  skill:{schema_version:1,manifest:{schema_version:2,id:"entry.custom.skill",version:"1.0.0",description:"Keep source facts concise",capabilities:["script.edit"],dependencies:{commands:[],skills:[]},permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]},execution:{worker_role:"editor",max_turns:2,max_retries:0,completion_artifact_kinds:["script"]}},markdown:"---\nname: entry.custom.skill\ndescription: Keep source facts concise\n---\nPreserve exact source facts.",files:[],resource_dependencies:[],examples:[{id:"facts",input:"Shorten one sentence",criteria:[{id:"preserve",instruction:"Preserve the source facts"}]}]},
 };
 const maintenance=new Map<string,{step:number;pending?:{id:string;input:unknown}}>();
 const server=createServer(async(request,response)=>{
  try{
   observer.reserve("controlled");
   const chunks:Buffer[]=[];let size=0;for await(const chunk of request){size+=chunk.length;if(size>4*1024*1024)throw Error("fixture_request_limit");chunks.push(Buffer.from(chunk));}
   const served=research?.serve(request.url,request.method,Buffer.concat(chunks));if(served){appendJsonl(log,{at:new Date().toISOString(),kind:"controlled-research-source",...research!.requests.at(-1)!});response.writeHead(200,{"content-type":served.type});response.end(served.body);return;}
   if(request.method==="GET"&&request.url==="/v1/models"){appendJsonl(log,{at:new Date().toISOString(),operation:"MODEL_CATALOG"});response.writeHead(200,{"content-type":"application/json"});response.end(JSON.stringify(entryModelCatalog()));return;}
   const body=JSON.parse(Buffer.concat(chunks).toString()) as {messages?:{content:string}[]};
   const probe=request.method==="POST"&&request.url==="/v1/chat/completions"?entryModelProbeResponse(body):undefined;
   if(probe){appendJsonl(log,{at:new Date().toISOString(),operation:"MODEL_CAPABILITY_PROBE"});response.writeHead(200,{"content-type":"application/json"});response.end(JSON.stringify(probe));return;}
   const prompt=body.messages?.map(message=>message.content).join("\n")??"",start=prompt.indexOf('{"capabilities"'),end=prompt.indexOf("\n\n[OUTPUT_JSON_SCHEMA]",start);
   if(start<0){
    let content:string;
    if(prompt.startsWith("Perform only the effect-free text method"))content="Library opened in 1998.";
    else if(prompt.startsWith("Judge the exact original input and output")){
     const example=JSON.parse(prompt.slice(prompt.indexOf('\n')+1)) as {input:string;output:string;criteria:{id:string}[]};
     const passed=example.output.includes("1998")&&example.output.toLowerCase().includes("library");
     content=JSON.stringify({checks:example.criteria.map(criterion=>({id:criterion.id,passed,evidence:`Observed exact output: ${example.output}`}))});
    }else throw Error("actual_creation_or_text_skill_envelope_required");
    const record={at:new Date().toISOString(),kind:"skill-evaluation",prompt,content};calls.push(record);appendJsonl(log,record);response.writeHead(200,{"content-type":"application/json"});response.end(JSON.stringify({choices:[{finish_reason:"stop",index:0,message:{role:"assistant",content}}],model:"entry-model",usage:{prompt_tokens:10,completion_tokens:10,total_tokens:20}}));return;
   }
   const envelope=JSON.parse(prompt.slice(start,end<0?undefined:end)) as {trusted_state:{task_session_id:string;current_stage:unknown;phase:string};current_document:unknown;conversation:{role:string;text:string;source_evidence?:MemoryMessageEvidence}[];available_tools:{tool:{id:string;version:string};description:string}[];evidence:{observations:{tool:{id:string};status:string;output:unknown}[]}};
   const document=videoCreationDocumentSchema.parse(envelope.current_document),stage=creationStageSchema.parse(envelope.trusted_state.current_stage),user=envelope.conversation.findLast(item=>item.role==="user")?.text??"";
   let decision:unknown;
   if(envelope.evidence.observations.at(-1)?.status === "failed"&&!research?.acceptsFailure) {
    decision={schema_version:2,type:"reply",assistant_message:"Controlled entry stopped after the original action failed.",rolling_summary:"Inspect the original failed receipt before another trial."};
   }else if(user.startsWith("Remember: I prefer ")){decision={schema_version:2,type:"reply",assistant_message:"Original preference message received; resource validation will verify it independently.",rolling_summary:"Original user preference remains in the current conversation."};
   }else if(user.startsWith("Automatically adopt the exact default ")){
    const kind=lifecycleKinds.find(kind=>user===`Automatically adopt the exact default ${kind} in this fresh task.`);
    const expected=kind&&automaticPages.get(kind);
    const current=envelope as typeof envelope & {applied_resources:Record<string,import("@onepix/domain").CreationResourceSourcePage[]>};
    const applied=Object.values(current.applied_resources).flat().filter(page=>page.ref.kind===kind);
    if(!expected||applied.length!==1||!isDeepStrictEqual(applied[0],expected))throw Error(`exact_automatic_full_source_missing:${kind}`);
    const perceived=applied[0]!,guidance=kind==="skill"?perceived.text:(JSON.parse(perceived.text) as Record<string,string>)[kind==="memory"?"content":"description"];
    decision={schema_version:2,type:"reply",assistant_message:`Automatic ${kind} adoption verified: ${perceived.ref.id} revision ${perceived.ref.revision}. Current guidance: ${guidance}`,rolling_summary:"Actual exact whole source and ref received in this distinct fresh task."};
   }else if(user.includes("Use my current default memory and acknowledge its actual content")){
    const current=envelope as typeof envelope & {applied_resources:{creative_constraints:{ref:ResourceRevisionRef;text:string}[]}};
    const memory=lifecycles.get("memory"),page=current.applied_resources.creative_constraints.find(value=>value.ref.kind==="memory"&&value.ref.id===memory?.ref?.id&&value.ref.digest===memory.ref.digest);
    if(!memory||!page?.text.includes(memory.marker))throw Error("actual_new_task_default_memory_content_missing");
    decision={schema_version:2,type:"reply",assistant_message:`I received this current default memory in the new task context: ${memory.marker}`,rolling_summary:"The actual default memory page is applied only to this new work."};
   }else if(user.includes("Research the original dynamic library source")){if(!research)throw Error("research_fixture_not_configured");decision=research.decide(envelope);
   }else if(user.includes("Exercise the original file lifecycle")){decision=(user.includes("granted global folder")?globalFiles:files).decide(envelope);
   }else if(user.includes("Exercise the complete resource lifecycle")){const kind=lifecycleKinds.find(kind=>user.includes(`for ${kind},`)),current=kind&&lifecycles.get(kind);if(!current)throw Error("exact_lifecycle_kind_required");if(user.includes("Continue cloning the published original"))current.continueClone();decision=current.decide(envelope);
   }else if(user.includes("Create all four entry resources")){
    const key=envelope.trusted_state.task_session_id+":"+user,state=maintenance.get(key)??{step:0};maintenance.set(key,state);
    if(state.pending){
     const last=envelope.evidence.observations.at(-1);
     if(!last||last.tool.id!==state.pending.id||last.status!=="succeeded")throw Error("actual_resource_observation_required");
     const index=Math.floor(state.step/2),kind=kinds[index]!;
     if(state.step%2===0){const output=last.output as {status:string;value:{receipt:{resource_ref:ResourceRevisionRef}}};if(output.status!=="ok"||output.value.receipt.resource_ref.kind!==kind)throw Error("actual_resource_receipt_required");receipts.set(kind,output.value.receipt.resource_ref);}
     if(state.step%2===1){const output=last.output as {text?:string;value?:{text?:string}};if(!JSON.stringify(output).includes(kind==="style"?"Readable independent":kind==="knowledge"?"Entry research":"Keep source facts"))throw Error("actual_full_source_required");}
     state.step++;delete state.pending;
    }
    if(state.step===8)decision={schema_version:2,type:"reply",assistant_message:"Created and read all four entry resources. The current script review is unchanged.",rolling_summary:"Four resource candidates are available in Settings."};
    else{
     const kind=kinds[Math.floor(state.step/2)]!,identity={kind,id:`entry.custom.${kind}`,scope:{kind:"global"}};
     const id=state.step%2===0?`resources.${kind}.mutate`:"resources.read";
     if(!envelope.available_tools.some(item=>item.tool.id===id))throw Error(`tool_not_offered:${id}`);
     const input=state.step%2===0?{schema_version:1,action:"create",identity,fields:{...fields,name:`Entry ${kind}`},body:bodies[kind],reason:"User requested this resource candidate"}:{ref:receipts.get(kind),offset:0,limit:65536};
     state.pending={id,input};decision={schema_version:2,type:"command",assistant_message:`${state.step%2===0?"Create":"Read"} requested ${kind}`,tool:{id,version:"1.0.0"},input};
    }
   }else if(stage==="script"){
    const round=/Revision ([123]): (.+)/u.exec(user),wanted=round?`Revision ${round[1]}: ${round[2]}`:"Opening: onePix keeps the source facts. Ending: make the next step clear.";
    if(!document.artifacts.some(item=>item.kind==="text"&&item.content===wanted)){
     const previous=document.artifacts.findLast(item=>item.id==="entry_script"),revision=(previous?.revision??-1)+1;
     document.revision++;document.brief.title="Entry script review";
     document.artifacts.push({id:"entry_script",revision,kind:"text",content:wanted,digest:createHash("sha256").update(wanted).digest("hex"),dependencies:[]});
     decision={schema_version:2,type:"revise_document",assistant_message:`Script updated: ${wanted}`,document};
    }
   }
   decision??={schema_version:2,type:"submit_review",assistant_message:`Review the current ${stage}`,stage,document_revision:document.revision,artifacts:document.artifacts.map(item=>({id:item.id,revision:item.revision})),summary:`Current ${stage} version`};
   const record={at:new Date().toISOString(),url:request.url,envelope,decision};calls.push(record);appendJsonl(log,record);
   response.writeHead(200,{"content-type":"application/json"});response.end(JSON.stringify({choices:[{finish_reason:"stop",index:0,message:{role:"assistant",content:JSON.stringify(decision)}}],model:"entry-model",usage:{prompt_tokens:10,completion_tokens:10,total_tokens:20}}));
  }catch(error){fail(error instanceof Error?error:new Error(String(error)));appendJsonl(log,{error:String(error)});response.writeHead(400,{"content-type":"application/json"});response.end(JSON.stringify({error:{message:String(error)}}));}
 });
 await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",()=>{observer.record({event:"controlled-server-listening",address:server.address()});resolve();});});
 const address=server.address();if(!address||typeof address==="string")throw Error("fixture_address_missing");
 return {origin:`http://127.0.0.1:${address.port}`,failure,calls,receipts,lifecycle,lifecycles,files,globalFiles,research,automaticPages,close:()=>closeProductEntryServer(server,observer)};
 });
}
