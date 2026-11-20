import { open } from "node:fs/promises";
import { runAgentCli } from "@onepix/agent-execution";
import type { EphemeralCredentials } from "./credentials.js";
import type { createStandaloneCreationHost, StandaloneInstallation } from "./standalone.js";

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
  bindInstallation: (installation: StandaloneInstallation) => StandaloneInstallation = value => value,
): Promise<{ output: string; exitCode: number }> {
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
        const installation = bindInstallation(parseStandaloneInstallation(await readText(installationPath, 65_536)));
        if (descriptor !== undefined) {
          credentials = await readCredentialDescriptor(descriptor, {
            signal: operationSignal ?? signal,
            timeoutMs: 60_000,
          });
        }
        host = await createStandaloneCreationHost(installation, credentials ? { credentials } : {});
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
