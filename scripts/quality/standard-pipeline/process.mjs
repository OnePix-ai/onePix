import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { platform as hostPlatform, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { STANDARD_PIPELINE_NETWORK_AUDIT_ENV } from "./network-denial.mjs";

export function resolvePnpmInvocation(args, options = {}) {
  const platform = options.platform ?? hostPlatform();
  const execPath = options.execPath ?? process.execPath;
  const npmExecPath = options.npmExecPath ?? process.env.npm_execpath;
  if (
    typeof npmExecPath === "string" &&
    /\.(?:c|m)?js$/iu.test(npmExecPath)
  ) {
    return { args: [npmExecPath, ...args], executable: execPath };
  }
  if (platform === "win32") {
    throw new Error("Standard pipeline requires npm_execpath to resolve the native pnpm CLI on Windows");
  }
  return { args: [...args], executable: "pnpm" };
}

export async function readStandardPipelineAudit(path) {
  try {
    return (await readFile(path, "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch (error) {
    if (error !== null && typeof error === "object" && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

export function assertStandardPipelineAudit(records) {
  for (const record of records) {
    if (
      record === null ||
      typeof record !== "object" ||
      !Number.isSafeInteger(record.pid) ||
      (record.kind !== "ready" &&
        !(record.kind === "attempt" && typeof record.boundary === "string"))
    ) {
      throw new Error("Standard pipeline external I/O audit record is invalid");
    }
  }
  const readyProcesses = records.filter(({ kind }) => kind === "ready").length;
  if (readyProcesses === 0) {
    throw new Error("Standard pipeline network denial preload did not report readiness");
  }
  const attempts = records.filter(({ kind }) => kind === "attempt");
  if (attempts.length !== 0) {
    throw new Error(
      `Standard pipeline external I/O audit recorded ${attempts.length} attempt${
        attempts.length === 1 ? "" : "s"
      }`,
    );
  }
  return { attempts: 0, readyProcesses };
}

export async function runWithStandardPipelineNetworkAudit(run, options = {}) {
  const auditPath = options.auditPath ??
    join(tmpdir(), `onepix-standard-pipeline-network-${process.pid}-${randomUUID()}.jsonl`);
  const prepareAudit = options.prepareAudit ?? (() => rm(auditPath, { force: true }));
  const readAudit = options.readAudit ?? (() => readStandardPipelineAudit(auditPath));
  const removeAudit = options.removeAudit ?? (() => rm(auditPath, { force: true }));
  await prepareAudit();
  const preload = `--import=${pathToFileURL(
    fileURLToPath(new URL("./network-denial.mjs", import.meta.url)),
  ).href}`;
  const baseEnv = options.env ?? process.env;
  const nodeOptions = baseEnv.NODE_OPTIONS?.trim();
  const env = {
    ...baseEnv,
    NODE_OPTIONS: nodeOptions === undefined || nodeOptions === ""
      ? preload
      : `${nodeOptions} ${preload}`,
    [STANDARD_PIPELINE_NETWORK_AUDIT_ENV]: auditPath,
  };
  try {
    const value = await run(env);
    const audit = assertStandardPipelineAudit(await readAudit());
    return { audit, value };
  } finally {
    await removeAudit();
  }
}
