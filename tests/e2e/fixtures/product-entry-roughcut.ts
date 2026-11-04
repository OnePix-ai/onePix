import {createHash} from "node:crypto";
import {resourceRevisionRefSchema} from "@onepix/domain";
import {resourceMutationOutcomeSchema,resourceReadPageSchema} from "../../../packages/library-management/src/index.js";
import {workspaceCommandSchema,workspaceMutationReceiptSchema} from "@onepix/agent-contracts";
type Envelope={available_tools:{tool:{id:string;version:string};description:string}[];evidence:{observations:{tool:{id:string};status:string;output:unknown}[]}};
export const roughCutMaintenanceMessage="Create a global knowledge note containing the original library opening date, read it fully, write and fully read the same source fact in this task output folder. Maintain the source resource and file during this rough-cut. Preserve the exact current pipeline operation, work pins and review; do not revise or approve the film.";
export function roughCutMaintenance(){
 const text="The original library record dates its opening to 1998.\n",digest=createHash("sha256").update(text).digest("hex"),observed:unknown[]=[];
 let step=0,pending:string|undefined,ref:ReturnType<typeof resourceRevisionRefSchema.parse>|undefined,path="",root="";
 return {observed,text,get path(){return path;},decide(envelope:Envelope):unknown{
  if(!root){const match=/Root ID: ([a-z0-9_]+)\. Default output directory: ([^ ]+)\//u.exec(envelope.available_tools.find(row=>row.tool.id==="workspace.write")?.description??"");if(!match)throw Error("original_roughcut_workspace_missing");root=match[1]!;path=match[2]+"/rough-cut-source.txt";}
  if(pending){const last=envelope.evidence.observations.at(-1);if(last?.tool.id!==pending||last.status!=="succeeded")throw Error("original_roughcut_observation_missing");observed.push(last);
   if(step===0){const result=last.output as {status:string;value:unknown};if(result.status!=="ok")throw Error("roughcut_resource_create_failed");ref=resourceRevisionRefSchema.parse(resourceMutationOutcomeSchema.parse(result.value).receipt.resource_ref);}
   if(step===1){const result=last.output as {status:string;value:unknown};const read=resourceReadPageSchema.parse(result.value);if(result.status!=="ok"||read.next_offset!==undefined||!read.text.includes(text.trim()))throw Error("roughcut_full_resource_read_failed");}
   if(step===2&&workspaceMutationReceiptSchema.parse(last.output).status!=="committed")throw Error("roughcut_original_write_failed");
   if(step===3){const read=last.output as {text:string;sha256:string};if(read.text!==text||read.sha256!==digest)throw Error("roughcut_original_read_failed");}
   pending=undefined;step++;
  }
  const actions=[{id:"resources.knowledge.mutate",input:{schema_version:1,action:"create",identity:{kind:"knowledge",id:"entry.roughcut.source",scope:{kind:"global"}},fields:{name:"Rough-cut source",summary:text.trim(),applicability:{stages:[],tags:[],languages:[],condition:""}},body:{schema_version:1,subtype:"collection",description:text.trim()},reason:"Preserve the source note during the original rough-cut review"}},{id:"resources.read",input:{ref,offset:0,limit:65536}},{id:"workspace.write",input:{schema_version:1,root_id:root,operation:"write",path,text,expected_sha256:null}},{id:"workspace.read",input:{schema_version:1,root_id:root,operation:"read",path,offset:0,length:262144}}];
  if(step===actions.length)return {schema_version:2,type:"reply",assistant_message:`Rough-cut maintenance complete. I read the resource and file: ${text.trim()} The original pipeline command, work and pending review remain unchanged.`,rolling_summary:"Actual current resource and native file receipts preserved the original source note."};
  const next=actions[step]!;if(!envelope.available_tools.some(row=>row.tool.id===next.id))throw Error("roughcut_actual_tool_unavailable");pending=next.id;return {schema_version:2,type:"command",assistant_message:`Maintain rough-cut source: step ${step+1}`,tool:{id:next.id,version:"1.0.0"},input:next.id.startsWith("workspace.")?workspaceCommandSchema.parse(next.input):next.input};
 }};
}
