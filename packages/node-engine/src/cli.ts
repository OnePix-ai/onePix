import { open } from "node:fs/promises";
import { runAgentCli } from "@onepix/agent-execution";
import { cliCapabilities } from "./cli-capabilities.js";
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
      async execute(request, operationSignal) {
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
          return cliCapabilities(request.input, { render, credentials: credentials !== undefined });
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
          return ffmpegUnavailablePreflight(request.input.input);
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
      output = JSON.stringify({ schema_version: 1, status: "unknown", error: "HOST_DRAIN_INCOMPLETE" }) + "\n";
    }
    credentials?.dispose();
  }
  return { output, exitCode };
}
