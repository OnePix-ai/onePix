import {memoryMessageEvidenceSchema,type MemoryMessageEvidence,resourceCatalogPageSchema,resourceCommitReceiptSchema,resourceDefaultBindingSchema,resourceRevisionRefSchema,type ResourceRevisionRef} from "@onepix/domain";
import {resourceMutationOutcomeSchema,resourceReadPageSchema} from "../../../packages/library-management/src/index.js";
import {source} from "../../../packages/resources/test/style-profile-fixture.js";

export const lifecycleKinds=["style","knowledge","memory","skill"] as const;
type Kind=typeof lifecycleKinds[number];
type Envelope={conversation:{role:string;text:string;source_evidence?:MemoryMessageEvidence}[];available_tools:{tool:{id:string;version:string}}[];evidence:{observations:{tool:{id:string};status:string;output:unknown}[]}};
/** A bounded controlled model script which advances only from actual owner observations. */
export function resourceLifecycle(kind:Kind,group:"publication"|"lifecycle"="publication"){
 const scope={kind:"global" as const},identity={kind,id:`entry.lifecycle.${kind}`,scope},clone={...identity,id:`entry.clone.${kind}`};
 const marker=kind==="memory"?"I prefer verifying the original fact before shortening it.":`Latest permitted ${kind} source: verify the original fact before shortening it.`;
 let memoryEvidence:MemoryMessageEvidence|undefined;
 const fields={name:`Entry ${kind}`,summary:marker,applicability:{stages:[],tags:[],languages:[],condition:""}};
 const body=(updated:boolean):unknown=>kind==="style"?{...source().body,description:updated?marker:source().body.description}:kind==="knowledge"?{schema_version:1,subtype:"collection",description:updated?marker:"Original source collection"}:kind==="memory"?{schema_version:1,preference_key:updated?"entry.source":"entry.source.initial",content:marker,basis:"explicit",evidence:[memoryEvidence],merged_sources:[]}:{schema_version:1,manifest:{schema_version:2,id:identity.id,version:"1.0.0",description:marker,capabilities:["text"],dependencies:{commands:[],skills:[]},permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]},execution:{worker_role:"editor",max_turns:2,max_retries:0,completion_artifact_kinds:["text"]}},markdown:`---\nname: ${identity.id}\ndescription: ${JSON.stringify(marker)}\n---\n${updated?marker:"Keep the original source fact"}`,files:[],resource_dependencies:[],examples:[{id:"facts",execution:{kind:"text"},input:"The library opened in 1998. Shorten this without changing its date.",criteria:[{id:"preserve",instruction:"Output retains library and the exact opening year 1998."}]}]};
 let cloneExisting=false;
 let step=0,pending:ReturnType<typeof command>|undefined,ref:ResourceRevisionRef|undefined,cloneRef:ResourceRevisionRef|undefined,stateRevision=0,cloneState=0,defaultRevision:number|null=null;
 const observed:unknown[]=[];
 const command=(id:string,input:unknown)=>({schema_version:2,type:"command",assistant_message:`Maintain requested ${kind}: step ${step+1}`,tool:{id,version:"1.0.0"},input});
 const mutate=(action:string,extra:Record<string,unknown>={},cloned=false)=>command(`resources.${kind}.mutate`,{schema_version:1,action,identity:cloned?clone:identity,reason:"User authorized this exact lifecycle check",...extra});
 const state=(action:string,extra:Record<string,unknown>={},cloned=false)=>mutate(action,{expected_revision:(cloned?cloneRef:ref)!.revision,expected_state_revision:cloned?cloneState:stateRevision,...extra},cloned);
 const actions=()=>group==="publication"&&!cloneExisting?[
  ()=>command("resources.list",{scope,kinds:[kind],query:"",lifecycle:"all",defaults_only:false,limit:64}),
  ()=>mutate("create",{fields,body:body(false)}),
  ()=>mutate("update",{expected_revision:ref!.revision,fields,body:body(true)}),
  ()=>command("resources.read",{ref,offset:0,limit:65536}),
  ()=>state("validate"),
  ...(kind==="style"?[()=>state("rebuild_projection")]:[]),
  ()=>command("resources.get-default",{scope,kind,purpose:"creation"}),
  ()=>command(`resources.${kind}.mutate`,{schema_version:1,action:"set_default",change:{slot:{scope,kind,purpose:"creation"},expected_revision:defaultRevision,target:ref},reason:"Use the validated current resource for future creation context"}),
  ()=>command("resources.resolve",{kind:"default",resource_kind:kind,purpose:"creation"}),
  ()=>command("resources.list",{scope,kinds:[kind],query:"Entry",lifecycle:"live",defaults_only:false,limit:64}),
 ]:[
  ...(!cloneExisting?[()=>mutate("create",{fields,body:body(true)})]:[]),
  ()=>mutate("clone",{source:ref},true),
  ()=>state("trash",{},true),
  ()=>state("restore",{},true),
  ()=>command("resources.read",{ref:cloneRef,offset:0,limit:65536}),
  ()=>command("resources.list",{scope,kinds:[kind],query:"Entry",lifecycle:"live",defaults_only:false,limit:64}),
 ];
 return {marker,group,observed,get ref(){return ref;},continueClone(){if(cloneExisting)return;if(group!=="publication"||step!==actions().length||pending||!ref)throw Error("original_publication_not_complete");cloneExisting=true;step=0;},decide(envelope:Envelope):unknown{
  if(kind==="memory"){const message=envelope.conversation.find(item=>item.role==="user"&&item.text===`Remember: ${marker}`);memoryEvidence=memoryMessageEvidenceSchema.parse(message?.source_evidence);}
  if(pending){
   const last=envelope.evidence.observations.at(-1);if(!last||last.tool.id!==pending.tool.id||last.status!=="succeeded")throw Error("original_lifecycle_observation_required");
   const result=last.output as {status:string;value:unknown;error?:{code:string}};observed.push({step,command:pending,output:last.output});
   {
    if(result.status!=="ok")throw Error(`actual_lifecycle_failed:${JSON.stringify(result)}`);
    if(pending.tool.id.endsWith(".mutate")){
     const outcome=resourceMutationOutcomeSchema.parse(result.value),receipt=resourceCommitReceiptSchema.parse(outcome.completion_receipt??outcome.receipt);
     if(outcome.settlement==="pending"||outcome.settlement==="superseded")throw Error("original_lifecycle_not_settled");
     if(receipt.resource_ref){if(receipt.resource_ref.id===identity.id){ref=receipt.resource_ref;stateRevision=receipt.state_revision!;}else{cloneRef=receipt.resource_ref;cloneState=receipt.state_revision!;}}
    }else if(pending.tool.id==="resources.read"){
     const read=resourceReadPageSchema.parse(result.value);if(read.next_offset!==undefined)throw Error("full_read_required");
     if(!read.text.includes(marker))throw Error("latest_body_not_read_by_following_model");
    }else if(pending.tool.id==="resources.get-default")defaultRevision=result.value===null?null:resourceDefaultBindingSchema.parse(result.value).revision;
    else if(pending.tool.id==="resources.resolve"){const selected=resourceRevisionRefSchema.parse((result.value as {ref:unknown}).ref);if(JSON.stringify(selected)!==JSON.stringify(ref))throw Error("default_did_not_resolve_latest_validated_ref");}
    else if(pending.tool.id==="resources.list"){const page=resourceCatalogPageSchema.parse(result.value);if(page.next_cursor)throw Error("catalog_requires_next_page");if(step>0&&group==="publication"&&!cloneExisting){const current=page.items.find(item=>item.ref.id===identity.id);if(!current?.status.effective_ref||current.status.effective_ref.revision!==1||!current.default_bindings.length)throw Error("current_resource_not_available_as_default");}}
   }
   step++;pending=undefined;
  }
  if(kind==="skill"&&group==="publication"&&!cloneExisting&&step===4&&envelope.conversation.findLast(row=>row.role==="user")?.text.includes("Prepare publication only"))return {schema_version:2,type:"reply",assistant_message:`Prepared skill source. I fully read: ${marker} Validation and publication await your next request; the current work and review are unchanged.`,rolling_summary:"Original Skill source saved and fully read; validation is not yet requested."};
  const next=actions()[step];if(!next)return {schema_version:2,type:"reply",assistant_message:`Lifecycle complete. I read and will use this permitted content: ${marker} The confirmed work pins and pending review are unchanged.`,rolling_summary:group==="publication"?`Validated ${kind} revision 1 is the future creation default; prior work pins stay exact.`:`Original ${kind} and its restored clone retain their actual read content; prior work pins stay exact.`};
  pending=next();if(!envelope.available_tools.some(row=>row.tool.id===pending!.tool.id))throw Error(`actual_lifecycle_tool_unavailable:${pending.tool.id}`);return pending;
 }};
}
