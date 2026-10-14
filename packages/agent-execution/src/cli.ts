import {artifactRefSchema,taskSessionIdSchema} from "@onepix/domain";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";
import {
  ipcContract,ipcChannels,taskSessionGetRequestSchema, taskSessionCreateAgentRequestSchema,
  taskSessionCreateManualRequestSchema, taskSessionGenerateRequestSchema,
  taskSessionApproveRequestSchema, taskSessionSendRequestSchema,
  taskSessionCreationContinueRequestSchema, taskSessionCreationEditRequestSchema,
  taskSessionCreationUndoRequestSchema, taskSessionCreationRedoRequestSchema,
  taskSessionCreationConfirmReviewRequestSchema, taskSessionCreationPolicyRequestSchema,
  taskSessionCancelRequestSchema,taskResourceListSchema,taskResourceReadSchema,taskResourceResolveSchema,
} from "@onepix/contracts";
const MAX_BYTES=4*1024*1024;
const page=z.object({schema_version:z.literal(1),cursor:z.string().min(1).max(512).optional(),limit:z.number().int().min(1).max(100).default(50)}).strict();
export const creationCliSchemas={
  capabilities:page,
  start:ipcContract[ipcChannels.taskStart].request,
  inspect:taskSessionGetRequestSchema,
  create:z.discriminatedUnion("kind",[
    z.object({kind:z.literal("agent"),request:taskSessionCreateAgentRequestSchema}).strict(),
    z.object({kind:z.literal("manual"),request:taskSessionCreateManualRequestSchema}).strict(),
  ]),
  generate:taskSessionGenerateRequestSchema,
  approve:z.object({request:taskSessionApproveRequestSchema,expected_plan_id:z.string().min(1).max(128),expected_bundle_digest:z.string().regex(/^[a-f0-9]{64}$/u)}).strict(),
  "register-root":z.object({schema_version:z.literal(1),path:z.string().min(1).max(4096),display_name:z.string().min(1).max(128)}).strict(),
  resources:taskResourceListSchema,
  "resource-read":taskResourceReadSchema,
  "resource-resolve":taskResourceResolveSchema,
  export:z.object({schema_version:z.literal(1),task_session_id:taskSessionIdSchema,document_revision:z.number().int().nonnegative(),artifact:artifactRefSchema}).strict(),
  feedback:taskSessionSendRequestSchema,
  continue:taskSessionCreationContinueRequestSchema,
  edit:taskSessionCreationEditRequestSchema,
  undo:taskSessionCreationUndoRequestSchema,
  redo:taskSessionCreationRedoRequestSchema,
  "confirm-review":taskSessionCreationConfirmReviewRequestSchema,
  "select-policy":taskSessionCreationPolicyRequestSchema,
  cancel:taskSessionCancelRequestSchema,
} as const;
export type CreationCliCommand=keyof typeof creationCliSchemas;
export type CreationCliRequest={ [K in CreationCliCommand]:{command:K;input:z.infer<(typeof creationCliSchemas)[K]>} }[CreationCliCommand];
export interface AgentCliIo {
  readonly readText:(path:string,maxBytes:number)=>Promise<string>;
  readonly stdout:(value:string)=>void;
  readonly stderr:(value:string)=>void;
}
export type CreationCliStatus="ready"|"completed"|"awaiting_plan_approval"|"awaiting_review"|"pending"|"unknown"|"failed";
export interface CreationCliHost {
  execute(request:CreationCliRequest,signal?:AbortSignal):Promise<{status:CreationCliStatus;value:unknown}>;
}
const codes:Record<CreationCliStatus,number>={ready:0,completed:0,awaiting_plan_approval:10,awaiting_review:11,pending:12,unknown:13,failed:5};
/** Current CLI requests carry intent and expected revisions; host ports supply authority. */
export async function runAgentCli(args:readonly string[],io:AgentCliIo,host?:CreationCliHost,signal?:AbortSignal):Promise<number>{
  const output=(status:string,extra:Record<string,unknown>={})=>io.stdout(`${JSON.stringify({schema_version:1,status,...extra})}\n`);
  let request:CreationCliRequest;
  try{
    if(!Array.isArray(args)||args.length>3||args.some(v=>typeof v!=="string"||v.length===0||v.length>4096||v.includes("\0")))throw Error();
    const validate=args[0]==="validate",command=args[validate?1:0];
    if(!command||!Object.hasOwn(creationCliSchemas,command))throw Error();
    const path=args[validate?2:1];
    if(args.length!==(validate?3:path?2:1)||(!path&&command!=="capabilities"))throw Error();
    const text=path?await io.readText(path,MAX_BYTES):'{"schema_version":1}';
    if(new TextEncoder().encode(text).byteLength>MAX_BYTES)throw Error();
    const input=creationCliSchemas[command as CreationCliCommand].parse(parseWithoutDuplicateKeys(text,false));
    request={command,input} as CreationCliRequest;
    if(validate){output("valid",{command});return 0;}
  }catch{output("invalid",{error:"INVALID_REQUEST"});return 2;}
  if(!host){output("unavailable",{command:request.command,error:"HOST_UNAVAILABLE"});return 4;}
  try{
    signal?.throwIfAborted();
    const result=await host.execute(request,signal);
    if(signal?.aborted){output("unknown",{command:request.command,error:"OBSERVATION_INTERRUPTED"});return 13;}
    output(result.status,{command:request.command,value:result.value});return codes[result.status];
  }catch(error){
    // Host exceptions can contain transport/request secrets: never print their message.
    const code=error!==null&&typeof error==="object"&&"code"in error?String(error.code):"";
    const conflict=code==="EXECUTION_BUSY"||code==="REVISION_CONFLICT"||code==="IDENTITY_CONFLICT"||code==="OPERATION_ID_REUSED"||code==="REVIEW_CONFLICT";
    const unavailable=code==="HOST_UNAVAILABLE"||code.startsWith("CREDENTIAL_");
    output(signal?.aborted?"unknown":conflict?"conflict":unavailable?"unavailable":"failed",{command:request.command,error:signal?.aborted?"OBSERVATION_INTERRUPTED":code==="EXECUTION_BUSY"?"EXECUTION_BUSY":conflict?"REVISION_CONFLICT":unavailable?"HOST_UNAVAILABLE":"EXECUTION_FAILED"});
    return signal?.aborted?13:conflict?3:unavailable?4:5;
  }
}
