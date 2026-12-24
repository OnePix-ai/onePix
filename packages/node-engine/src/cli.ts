import { open } from "node:fs/promises";
import { runAgentCli } from "@onepix/agent-execution";
import { cliCapabilities, describeCliHost } from "./cli-capabilities.js";
import { parseStandaloneInstallation } from "./standalone-installation.js";
import type { EphemeralCredentials } from "./credentials.js";
import type { createStandaloneCreationHost, StandaloneCreationHostOptions, StandaloneInstallation } from "./standalone.js";

interface NodeCreationCliOptions extends Omit<StandaloneCreationHostOptions, "credentials" | "startupSignal"> {
  readonly bindInstallation?: (installation: StandaloneInstallation) => StandaloneInstallation;
}

/** Never include arbitrary exception text, file names or provider responses. */
function shutdownReason(error:unknown, depth=0):string {
  if (depth>4) return "host_close_failed";
  if (error instanceof AggregateError) {
    for(const cause of error.errors) {
      const reason=shutdownReason(cause,depth+1);
      if(reason!=="host_close_failed") return reason;
    }
  }
  if (error instanceof Error && "code" in error && error.code==="NATIVE_FS_GUARD_EXECUTION_LOST") return "execution_ownership_lost";
  const known=["node_host_drain_failed","execution_lifetime_unresolved","renderer_close_failed","resource_close_failed","provider_close_failed"];
  return error instanceof Error && known.includes(error.message) ? error.message : "host_close_failed";
}

async function readText(path: string, maxBytes: number): Promise<string> {
  const handle = await open(path, "r");
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size > maxBytes) throw Error("input_invalid");
    const bytes = await handle.readFile();
    if (bytes.byteLength > maxBytes) throw Error("input_invalid");
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } finally {
    await handle.close();
  }
}

export async function runNodeCreationCli(
  input: readonly string[],
  signal: AbortSignal,
  options: NodeCreationCliOptions = {},
): Promise<{ output: string; exitCode: number }> {
  const { bindInstallation, ...hostOptions } = options;
  let host: Awaited<ReturnType<typeof createStandaloneCreationHost>> | undefined;
  let credentials: EphemeralCredentials | undefined;
  let direct: {command:"start"|"resume";task_id:string;task_session_id?:string} | undefined;
  let download: {task_id:string;cloud_task_key?:string} | undefined;
  let agent: {command:string;task_session_id:string;operation_id?:string;document_revision?:number} | undefined;
  let output = "";
  let exitCode = 2;
  try {
    const args = [...input];
    let configPath: string | undefined;
    let descriptor: number | undefined;
    while (args[0]?.startsWith("--")) {
      const flag = args.shift();
      const value = args.shift();
      if (!value || value.length > 4096 || value.includes("\0")) throw Error("arguments_invalid");
      if (flag === "--host" && configPath === undefined) {
        configPath = value;
      } else if (flag === "--credential-fd" && descriptor === undefined && /^[0-9]+$/u.test(value)) {
        descriptor = Number(value);
        if (!Number.isSafeInteger(descriptor) || descriptor < 3 || descriptor > 1024) throw Error("arguments_invalid");
      } else {
        throw Error("arguments_invalid");
      }
    }

    const installationPath = configPath;
    exitCode = await runAgentCli(args, {
      readText,
      stdout: value => { output += value; },
      stderr: () => {},
    }, installationPath ? {
      async lookupAdmission(task) { return host?.lookupAdmission?.(task); },
      async execute(request, operationSignal) {
        if(request.command==="start" || request.command==="resume"){
          const {task_id,task_session_id}=request.input;
          direct={command:request.command,task_id,...(task_session_id ? {task_session_id} : {})};
        } else if(request.command==="recover-download"){
          const {task_id}=request.input;
          download="cloud_task_key" in request.input ? {task_id,cloud_task_key:request.input.cloud_task_key} : {task_id};
        }
        if (request.command==="new-intent" || request.command==="continue" || request.command==="feedback" ||
            request.command==="generate" || request.command==="approve" || request.command==="create" && request.input.kind==="agent") {
          const input=request.command==="approve" || request.command==="create" ? request.input.request : request.input;
          if (input.task_session_id) agent={command:request.command,task_session_id:input.task_session_id,
            ...("operation_id" in input ? {operation_id:input.operation_id} : "idempotency_key" in input ? {operation_id:input.idempotency_key} : {}),
            ...("document_revision" in input ? {document_revision:input.document_revision} : {})};
        }
        const parsed = parseStandaloneInstallation(await readText(installationPath, 65_536));
        const installation = bindInstallation?.(parsed) ?? parsed;
        if (request.command === "voice-input") {
          // Dictation has no provider credentials, video renderer or task admission.
          const { cliVoiceInput } = await import("./cli-voice.js");
          return cliVoiceInput(installation, request.input, operationSignal ?? signal, !!bindInstallation);
        }
        const { createStandaloneCreationHost, readCredentialDescriptor } = await import("./standalone.js");
        if (descriptor !== undefined) {
          credentials = await readCredentialDescriptor(descriptor, {
            signal: operationSignal ?? signal,
            timeoutMs: 60_000,
          });
        }
        // A plain Node catalog has no desktop ports to probe. Do not enroll a
        // workspace or start media helpers just to describe the command set.
        if (request.command === "capabilities" && !hostOptions.createRenderHost && !hostOptions.desktopCredentialStorage) {
          (operationSignal ?? signal).throwIfAborted();
          const render = await (await import("./render.js")).standaloneRenderAvailable(installation.documentRuntimeRoot);
          const catalog = cliCapabilities(request.input, { render, credentials: credentials !== undefined });
          return {...catalog,value:{...catalog.value,host:describeCliHost(installation.executionMode,false,
            credentials ? "descriptor" : "unavailable")}};
        }
        try {
          host = await createStandaloneCreationHost(installation, {
            ...hostOptions,
            startupSignal: operationSignal ?? signal,
            ...(credentials ? { credentials } : {}),
          });
        } catch (error) {
          if (request.command !== "preflight") throw error;
          const { FfmpegRuntimeError } = await import("@onepix/media/node");
          if (!(error instanceof FfmpegRuntimeError)) throw error;
          const { ffmpegUnavailablePreflight } = await import("./cli-production.js");
          const failure = ffmpegUnavailablePreflight(request.input.input);
          return {...failure,value:{...failure.value,host:describeCliHost(installation.executionMode,
            !!hostOptions.desktopCredentialStorage,credentials ? "descriptor" : "unavailable")}};
        }
        return host.execute(request, operationSignal);
      },
    } : undefined, signal);
  } catch {
    output = JSON.stringify({ schema_version: 1, status: "invalid", error: "INVALID_REQUEST" }) + "\n";
  } finally {
    const result = JSON.parse(output || "{}");
    const agentLookup = async () => {
      if(!agent) return {};
      const receipt=agent.operation_id ? await host?.readAgentReceipt?.(agent.task_session_id,agent.operation_id).catch(()=>undefined) : undefined;
      return {...agent,dispatch_state:"unknown",lookup:{schema_version:1,task_session_id:agent.task_session_id},
        ...receipt,automatic_retry:false,next_action:"status"};
    };
    try {
      await host?.close();
      if(agent && ["OBSERVATION_INTERRUPTED","EXECUTION_FAILED"].includes(result.error)){
        output=JSON.stringify({...result,...await agentLookup()})+"\n";
      }
    } catch (error) {
      const originalExit=exitCode;
      exitCode = 13;
      const session = result.value?.task_session_id ?? result.task_session_id;
      const accepted = result.admission === "accepted" || !!result.value?.task_session_id;
      output = JSON.stringify({ schema_version: 1, status: "unknown", error: "HOST_DRAIN_INCOMPLETE",
        shutdown_error:shutdownReason(error),last_exit_code:originalExit,
        ...(agent ? {...await agentLookup(),last_status:result.status,...(result.error ? {last_error:result.error} : {}),
          ...(Number.isSafeInteger(result.value?.creation?.document_revision) ? {document_revision:result.value.creation.document_revision} : {}),
        } : {}),
        ...(download ? {command:"recover-download",...download,next_action:"cloud-tasks",lookup:{schema_version:1,task_id:download.task_id}} : {}),
        ...(direct ? {...direct,task_session_id: session ?? direct.task_session_id, admission:accepted ? "accepted":"unknown",
          last_status:result.status,next_action:"status",lookup:{schema_version:1,task_id:direct.task_id}} : {}) }) + "\n";
    }
    credentials?.dispose();
  }
  return { output, exitCode };
}
