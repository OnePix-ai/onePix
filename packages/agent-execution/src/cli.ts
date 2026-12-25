import {taskIdSchema,taskSessionIdSchema} from "@onepix/domain";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";
import { voiceRequestSchema } from "@onepix/contracts/settings";
import {
  cloudDownloadRequestSchema,taskSessionOperationIdSchema,ipcContract,ipcChannels,taskSessionGetRequestSchema, taskSessionCreateAgentRequestSchema,
  taskSessionCreateManualRequestSchema, taskSessionUpdateRequestSchema, taskSessionGenerateRequestSchema,
  taskSessionApproveRequestSchema, taskSessionListRequestSchema, taskSessionRejectRequestSchema, taskSessionSendRequestSchema,
  taskSessionCreationContinueRequestSchema, taskSessionCreationEditRequestSchema,
  taskSessionCreationNewIntentRequestSchema,
  taskSessionCreationUndoRequestSchema, taskSessionCreationRedoRequestSchema,
  taskSessionCreationConfirmReviewRequestSchema, taskSessionCreationPolicyRequestSchema,
  taskSessionCancelRequestSchema,taskResourceListSchema,taskResourceReadSchema,taskResourceResolveSchema,
} from "@onepix/contracts";
import { creationCliProductionSchemas } from "./cli-production.js";
import { creationCliWorkspaceSchemas } from "./cli-workspace.js";
import { creationCliLibrarySchemas, libraryConflictCurrent } from "./cli-library.js";
const MAX_BYTES=4*1024*1024;
const page=z.object({schema_version:z.literal(1),cursor:z.string().min(1).max(512).optional(),limit:z.number().int().min(1).max(100).default(100)}).strict();
const pathlessCommands = new Set<string>(["capabilities", "projects", "tasks", "production-catalog", "asset-scopes"]);
export const creationCliSchemas={
  ...creationCliProductionSchemas,
  ...creationCliWorkspaceSchemas,
  ...creationCliLibrarySchemas,
  capabilities:page,
  "voice-input":voiceRequestSchema,
  projects:z.object({schema_version:z.literal(1),search:z.string().trim().min(1).max(160).optional()}).strict(),
  tasks:taskSessionListRequestSchema,
  start:ipcContract[ipcChannels.taskStart].request,
  inspect:z.union([taskSessionGetRequestSchema, taskSessionGetRequestSchema.omit({task_session_id:true}).extend({task_id:taskIdSchema})]),
  status:z.union([z.object({schema_version:z.literal(1),task_session_id:taskSessionIdSchema,operation_id:taskSessionOperationIdSchema}).strict(), taskSessionGetRequestSchema.pick({schema_version:true,task_session_id:true}), z.object({schema_version:z.literal(1),task_id:taskIdSchema}).strict()]),
  "cloud-tasks":z.union([
    z.object({schema_version:z.literal(1),task_id:taskIdSchema}).strict(),
    cloudDownloadRequestSchema.options[0].omit({refresh_only:true}).extend({schema_version:z.literal(1),refresh:z.literal(true)}),
  ]),
  "recover-download":z.union([
    cloudDownloadRequestSchema.options[0].omit({refresh_only:true}).extend({schema_version:z.literal(1)}),
    cloudDownloadRequestSchema.options[1].extend({schema_version:z.literal(1)}),
    cloudDownloadRequestSchema.options[2].extend({schema_version:z.literal(1)}),
  ]),
  create:z.discriminatedUnion("kind",[
    z.object({kind:z.literal("agent"),request:taskSessionCreateAgentRequestSchema}).strict(),
    z.object({kind:z.literal("manual"),request:taskSessionCreateManualRequestSchema}).strict(),
  ]),
  update:taskSessionUpdateRequestSchema,
  generate:taskSessionGenerateRequestSchema,
  approve:z.object({request:taskSessionApproveRequestSchema,expected_plan_id:z.string().min(1).max(128),expected_bundle_digest:z.string().regex(/^[a-f0-9]{64}$/u)}).strict(),
  reject:taskSessionRejectRequestSchema,
  "register-root":z.object({schema_version:z.literal(1),path:z.string().min(1).max(4096),display_name:z.string().min(1).max(128)}).strict(),
  resources:taskResourceListSchema,
  "resource-read":taskResourceReadSchema,
  "resource-resolve":taskResourceResolveSchema,
  feedback:taskSessionSendRequestSchema,
  "new-intent":taskSessionCreationNewIntentRequestSchema,
  continue:taskSessionCreationContinueRequestSchema,
  resume:z.object({schema_version:z.literal(1),task_id:taskIdSchema,task_session_id:taskSessionIdSchema}).strict(),
  edit:taskSessionCreationEditRequestSchema,
  undo:taskSessionCreationUndoRequestSchema,
  redo:taskSessionCreationRedoRequestSchema,
  "confirm-review":taskSessionCreationConfirmReviewRequestSchema,
  "select-policy":taskSessionCreationPolicyRequestSchema,
  cancel:taskSessionCancelRequestSchema,
} as const;
export type CreationCliCommand=keyof typeof creationCliSchemas;
export type CreationCliRequest={ [K in CreationCliCommand]:{command:K;input:z.infer<(typeof creationCliSchemas)[K]>} }[CreationCliCommand];
export function isCliLibraryRequest(request: CreationCliRequest): request is Extract<CreationCliRequest, { command: keyof typeof creationCliLibrarySchemas }> {
  return Object.hasOwn(creationCliLibrarySchemas, request.command);
}
export interface AgentCliIo {
  readonly readText:(path:string,maxBytes:number)=>Promise<string>;
  readonly stdout:(value:string)=>void;
  readonly stderr:(value:string)=>void;
}
export type CreationCliStatus="ready"|"completed"|"awaiting_plan_approval"|"awaiting_review"|"pending"|"unknown"|"failed";
export interface CreationCliHost {
  lookupAdmission?(task:z.infer<typeof taskIdSchema>):Promise<string|undefined>;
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
    if(args.length!==(validate?2:1)+(path?1:0)||(!path&&!pathlessCommands.has(command)))throw Error();
    const text=path?await io.readText(path,MAX_BYTES):'{"schema_version":1}';
    if(new TextEncoder().encode(text).byteLength>MAX_BYTES)throw Error();
    const input=creationCliSchemas[command as CreationCliCommand].parse(parseWithoutDuplicateKeys(text,false));
    request={command,input} as CreationCliRequest;
    if(validate){output("valid",{command});return 0;}
  }catch{output("invalid",{error:"INVALID_REQUEST"});return 2;}
  if(!host){output("unavailable",{command:request.command,error:"HOST_UNAVAILABLE"});return 4;}
  const interrupted = async (cause:string, result?: Awaited<ReturnType<CreationCliHost["execute"]>>) => {
    const receipt = { command:request.command, error:"OBSERVATION_INTERRUPTED", interruption:cause };
    if (request.command === "recover-download" || request.command === "cloud-tasks" && "refresh" in request.input) {
      const {task_id}=request.input;
      const cloud_task_key="cloud_task_key" in request.input ? request.input.cloud_task_key : undefined;
      output("unknown",{...receipt,task_id,cloud_task_key,next_action:"cloud-tasks",lookup:{schema_version:1,task_id}});
      return codes.unknown;
    }
    if (request.command !== "start" && request.command !== "resume") {
      output("unknown",receipt);
      return codes.unknown;
    }
    const {task_id,task_session_id} = request.input;
    const observed = z.object({
      task_session_id:taskSessionIdSchema, progress:z.object({stage:z.string().regex(/^[a-z_]{1,48}$/).optional()}).optional(),
    }).safeParse(result?.value);
    const recorded = observed.success ? observed.data.task_session_id :
      await host.lookupAdmission?.(task_id).catch(()=>undefined);
    const accepted = taskSessionIdSchema.safeParse(recorded);
    output("unknown",{
      ...receipt,task_id,task_session_id:accepted.success ? accepted.data : task_session_id,
      last_stage:observed.success ? observed.data.progress?.stage : undefined,
      admission:accepted.success ? "accepted" : "unknown", last_status:result?.status,
      next_action:"status",lookup:{schema_version:1,task_id},
    });
    return codes.unknown;
  };
  try{
    signal?.throwIfAborted();
    const result=await host.execute(request,signal);
    if(signal?.aborted)return interrupted("observer_aborted",result);
    output(result.status,{command:request.command,value:result.value});return codes[result.status];
  }catch(error){
    // Host exceptions can contain transport/request secrets: never print their message.
    const code=error!==null&&typeof error==="object"&&"code"in error?String(error.code):"";
    if (signal?.aborted || code === "NATIVE_FS_GUARD_EXECUTION_LOST") {
      return interrupted(code === "NATIVE_FS_GUARD_EXECUTION_LOST" ? "ownership_lost" : "observer_aborted");
    }
    if (code === "EXECUTION_BUSY" && (request.command === "start" || request.command === "resume")) {
      output("conflict",{command:request.command,error:code,task_id:request.input.task_id,
        task_session_id:request.input.task_session_id,next_action:"status",retry_after_ms:5000});
      return 3;
    }
    if (request.command === "file-reference" && code === "EXECUTION_BUSY") {
      output("conflict",{command:request.command,error:code,busy_scope:request.input.kind === "pipeline" ? "task" : "session",
        retryable:true,retry_after_ms:500});
      return 3;
    }
    if (isCliLibraryRequest(request)) {
      if (["LIBRARY_DESTINATION_EXISTS", "LIBRARY_FILE_CHANGED", "REVISION_CONFLICT", "OPERATION_CONFLICT", "NAME_CONFLICT", "DEPENDENCY_CONFLICT"].includes(code)) {
        const current = code === "REVISION_CONFLICT" && error instanceof Error && "current" in error
          ? libraryConflictCurrent.safeParse(error.current) : undefined;
        output("conflict", { command: request.command, error: code, ...(current?.success ? { current: current.data } : {}) });
        return 3;
      }
      if (["LIBRARY_FILE_INVALID", "LIBRARY_FILE_UNAVAILABLE", "COLLECTION_UNAVAILABLE", "IMPORT_SOURCE_INVALID",
        "INVALID_ARCHIVE", "SCOPE_DENIED", "VALIDATION_FAILED", "PROTECTED_RESOURCE", "NOT_FOUND",
        "CURSOR_INVALID", "CURSOR_EXPIRED", "UNSUPPORTED_CAPABILITY"].includes(code)) {
        output("failed", { command: request.command, error: code });
        return codes.failed;
      }
      if (code === "RECOVERY_REQUIRED") {
        output("unknown", { command: request.command, error: code });
        return codes.unknown;
      }
    }
    if (code === "SKILL_SELECTION_UNAVAILABLE") {
      output("failed", {
        command: request.command,
        error: code,
        hint: "Reselect the skill's current effective version or remove it from source_selections.skills, then submit the task request again.",
      });
      return codes.failed;
    }
    if(request.command==="new-intent" && error instanceof Error) {
      if (code==="PROVIDER_RESULT_UNRESOLVED") {
        const task=taskIdSchema.safeParse("blocking_task_id" in error ? error.blocking_task_id : undefined);
        output("conflict",{command:request.command,error:code,retry_generation:false,
          ...(task.success ? {blocking_task_id:task.data,next_action:"cloud-tasks",lookup:{schema_version:1,task_id:task.data}}
            : {next_action:"reconcile"})});
        return 3;
      }
      if (code==="COMPOSITION_SOURCE_UNAVAILABLE" || code==="ACTION_RESULT_UNRESOLVED") {
        output("conflict",{command:request.command,error:code,retry_generation:false,
          next_action:code==="COMPOSITION_SOURCE_UNAVAILABLE"?"file-references":"reconcile"});
        return 3;
      }
      if (code==="REVISION_CONFLICT" && "current" in error) {
        const version=z.number().int().nonnegative();
        const current=z.object({revision:version,metadata_revision:version,document_revision:version}).safeParse(error.current);
        if(current.success){
          const {expected_revision:revision,expected_metadata_revision:metadata_revision,document_revision}=request.input;
          output("conflict",{command:request.command,error:code,expected:{revision,metadata_revision,document_revision},
            current:current.data,next_action:"inspect"});
          return 3;
        }
      }
    }
    const conflict=code==="EXECUTION_BUSY"||code==="REVISION_CONFLICT"||code==="IDENTITY_CONFLICT"||code==="OPERATION_ID_REUSED"||code==="REVIEW_CONFLICT";
    const unavailable=code==="HOST_UNAVAILABLE"||code.startsWith("CREDENTIAL_");
    output(conflict?"conflict":unavailable?"unavailable":"failed",{command:request.command,error:code==="EXECUTION_BUSY"?"EXECUTION_BUSY":conflict?"REVISION_CONFLICT":unavailable?"HOST_UNAVAILABLE":"EXECUTION_FAILED"});
    return conflict?3:unavailable?4:5;
  }
}
