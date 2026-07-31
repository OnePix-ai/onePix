import { randomBytes, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { bootstrapM5AGuard } from "./bootstrap.mjs";
import {
  M5A_NETWORK_AUDIT_ENV,
  M5A_NETWORK_SESSION_ENV,
  assertM5ANetworkAudit,
  createM5AProcessAudit,
  getActiveM5AGuard,
  readM5ANetworkAudit,
} from "./network-policy.mjs";

const repositoryRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const guardPath = join(repositoryRoot, "scripts", "m5a-network-guard.mjs");
const guardImport = `--import=${pathToFileURL(guardPath).href}`;

function capturePublicRuntime(environment) {
  return Object.freeze({
    arch: process.arch,
    argv: Array.from(process.argv),
    env: Object.freeze(environment),
    execArgv: Array.from(process.execArgv),
    execPath: process.execPath,
    pid: process.pid,
    platform: process.platform,
  });
}

export async function runM5APublicEntrypoint(options) {
  const active = getActiveM5AGuard(options.runtimeUrl);
  if (active !== undefined) {
    const implementation = await import(options.runtimeUrl);
    const value = await options.run(
      implementation,
      active.context,
      active.context.argv.slice(2),
    );
    const records = await readM5ANetworkAudit(active.auditPath);
    assertM5ANetworkAudit(records, active.session, {
      auditPath: active.auditPath,
      authKey: active.authKey,
    });
    return value;
  }
  const session = `m5a-root-${process.pid}-${randomUUID()}`;
  const auditPath = join(
    tmpdir(),
    `onepix-m5a-root-${process.pid}-${randomUUID()}.jsonl`,
  );
  const authKey = randomBytes(32).toString("hex");
  const environment = {
    ...process.env,
    NODE_OPTIONS: guardImport,
    ONEPIX_M5A_NETWORK_AUTH: authKey,
    [M5A_NETWORK_AUDIT_ENV]: auditPath,
    [M5A_NETWORK_SESSION_ENV]: session,
  };
  const runtime = capturePublicRuntime(environment);
  await writeFile(
    auditPath,
    `${JSON.stringify({ kind: "ready", pid: runtime.pid, session })}\n`,
    { encoding: "utf8", mode: 0o600 },
  );
  const audit = createM5AProcessAudit(auditPath, session);
  return bootstrapM5AGuard({
    allowedNodeEntrypointsJson: JSON.stringify([
      fileURLToPath(options.runtimeUrl),
    ]),
    audit,
    auditPath,
    authKey,
    expandInstalledPolicy: true,
    mediaRuntimeExecutables: options.mediaRuntimeExecutables,
    nodeOptions: guardImport,
    packageSmokeExecutable: options.packageSmokeExecutable,
    repositoryRoot,
    requireGitHubCli: options.requireGitHubCli === true,
    session,
  }, {
    loadRuntime: async () => {
      const implementation = await import(options.runtimeUrl);
      return {
        async run(context) {
          const value = await options.run(
            implementation,
            context,
            context.argv.slice(2),
          );
          const records = await readM5ANetworkAudit(auditPath);
          assertM5ANetworkAudit(records, session, { auditPath, authKey });
          return value;
        },
      };
    },
    runtime,
  });
}
