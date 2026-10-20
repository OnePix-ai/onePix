import {createHash} from "node:crypto";
import {workspaceCommandSchema,workspaceMutationReceiptSchema} from "@onepix/agent-contracts";

type Envelope={available_tools:{tool:{id:string;version:string};description:string}[];evidence:{observations:{tool:{id:string};status:string;output:unknown}[]}};
/** Requests only original host-described paths; every next request consumes the actual prior receipt. */
export function entryFiles(scope:"task"|"global"="task",negativeCas=false){
 const initial="onePix original source fact: the library opened in 1998.\n",updated="onePix verified source fact: the library opened in 1998.\n";
 const digest=(text:string)=>createHash("sha256").update(text).digest("hex");
 let step=0,rootId="",prefix="",trash="",pending:ReturnType<typeof workspaceCommandSchema.parse>|undefined;
 const observed:unknown[]=[];
 return {initial,updated,observed,get prefix(){return prefix;},decide(envelope:Envelope):unknown{
  if(!rootId){const offered=envelope.available_tools.find(row=>row.tool.id==="workspace.write");const binding=/Root ID: ([a-z0-9_]+)\. Default output directory: ([^ ]+)\//u.exec(offered?.description??"");if(!binding)throw Error("original_workspace_descriptor_required");rootId=binding[1]!;prefix=scope==="global"?"entry-global":binding[2]!;}
  if(pending){const last=envelope.evidence.observations.at(-1);if(!last||last.status!=="succeeded"||last.tool.id!==`workspace.${pending.operation}`)throw Error("original_workspace_result_required");observed.push({command:pending,output:last.output});
   if(pending.operation==="read"){const result=last.output;if(!result||typeof result!=="object"||!("text" in result)||!("sha256" in result)||result.text!==updated||result.sha256!==digest(updated))throw Error("actual_workspace_readback_mismatch");}
   else {const receipt=workspaceMutationReceiptSchema.parse(last.output);if(receipt.status!==(negativeCas&&step===1?"conflict":"committed"))throw Error("original_workspace_mutation_not_committed");if(pending.operation==="trash")trash=receipt.trash_operation_id!;}
   step++;pending=undefined;
  }
  const path=`${prefix}/entry-source.txt`,copy=`${prefix}/entry-copy.txt`,moved=`${prefix}/entry-restored.txt`;
  const fullActions=[{operation:"write",path,text:initial,expected_sha256:null},{operation:"patch",path,expected_sha256:digest(initial),edits:[{start:0,end:initial.length,text:updated}]},{operation:"read",path,offset:0,length:262144},{operation:"copy",path,destination:copy,expected_sha256:digest(updated),source_kind:"file"},{operation:"move",path:copy,destination:moved,expected_sha256:digest(updated),source_kind:"file"},{operation:"trash",path:moved,expected_sha256:digest(updated),source_kind:"file"},{operation:"restore",path:moved,expected_sha256:digest(updated),source_kind:"file",trash_operation_id:trash},{operation:"read",path:moved,offset:0,length:262144}];
  const normalActions=scope==="global"?[fullActions[0]!,fullActions[1]!,fullActions[2]!,{...fullActions[5]!,path},{...fullActions[6]!,path},{...fullActions[7]!,path}]:fullActions;
  const actions=negativeCas?[normalActions[0]!,{operation:"write",path,text:"Rejected stale replacement",expected_sha256:"0".repeat(64)},...normalActions.slice(1)]:normalActions;
  if(step===actions.length)return {schema_version:2,type:"reply",assistant_message:`${scope==="task"?"Task":"Global"} file lifecycle complete. I read the restored original bytes: ${updated.trim()} The current work and review are unchanged.`,rolling_summary:"Original host workspace receipts and full readback preserved the source fact."};
  pending=workspaceCommandSchema.parse({schema_version:1,root_id:rootId,...actions[step]});const id=`workspace.${pending.operation}`;if(!envelope.available_tools.some(row=>row.tool.id===id))throw Error("original_workspace_tool_unavailable");
  return {schema_version:2,type:"command",assistant_message:`Maintain source file: step ${step+1}`,tool:{id,version:"1.0.0"},input:pending};
 }};
}
