import { open } from "node:fs/promises";
import { runAgentCli } from "@onepix/agent-execution";
import { cliCapabilities, describeCliHost } from "./cli-capabilities.js";
import type { EphemeralCredentials } from "./credentials.js";
import type { createStandaloneCreationHost, StandaloneCreationHostOptions, StandaloneInstallation } from "./standalone.js";

interface NodeCreationCliOptions extends Omit<StandaloneCreationHostOptions, "credentials" | "startupSignal"> {
  readonly bindInstallation?: (installation: StandaloneInstallation) => StandaloneInstallation;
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
        const {
          createStandaloneCreationHost, parseStandaloneInstallation, readCredentialDescriptor,
        } = await import("./standalone.js");
        const parsed = parseStandaloneInstallation(await readText(installationPath, 65_536));
        const installation = bindInstallation?.(parsed) ?? parsed;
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
          const render = installation.render
            ? await (await import("./render.js")).standaloneRenderAvailable(installation.render)
            : false;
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
    try {
      await host?.close();
    } catch {
      exitCode = 13;
      const result = JSON.parse(output || "{}");
      const session = result.value?.task_session_id ?? result.task_session_id;
      const accepted = result.admission === "accepted" || !!result.value?.task_session_id;
      output = JSON.stringify({ schema_version: 1, status: "unknown", error: "HOST_DRAIN_INCOMPLETE",
        ...(download ? {command:"recover-download",...download,next_action:"cloud-tasks",lookup:{schema_version:1,task_id:download.task_id}} : {}),
        ...(direct ? {...direct,task_session_id: session ?? direct.task_session_id, admission:accepted ? "accepted":"unknown",
          last_status:result.status,next_action:"status",lookup:{schema_version:1,task_id:direct.task_id}} : {}) }) + "\n";
    }
    credentials?.dispose();
  }
  return { output, exitCode };
}
