import { randomBytes, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { bootstrapPROVIDER_COREGuard } from "./bootstrap.mjs";
import {
  PROVIDER_CORE_NETWORK_AUDIT_ENV,
  PROVIDER_CORE_NETWORK_SESSION_ENV,
  assertPROVIDER_CORENetworkAudit,
  createPROVIDER_COREProcessAudit,
  getActivePROVIDER_COREGuard,
  readPROVIDER_CORENetworkAudit,
} from "./network-policy.mjs";

const repositoryRoot = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const guardPath = join(repositoryRoot, "scripts", "quality", "provider-core", "network-guard.mjs");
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

export async function runPROVIDER_COREPublicEntrypoint(options) {
  const active = getActivePROVIDER_COREGuard(options.runtimeUrl);
  if (active !== undefined) {
    const implementation = await import(options.runtimeUrl);
    const value = await options.run(
      implementation,
      active.context,
      active.context.argv.slice(2),
    );
    const records = await readPROVIDER_CORENetworkAudit(active.auditPath);
    assertPROVIDER_CORENetworkAudit(records, active.session, {
      auditPath: active.auditPath,
      authKey: active.authKey,
    });
    return value;
  }
  const session = `provider-core-root-${process.pid}-${randomUUID()}`;
  const auditPath = join(
    tmpdir(),
    `onepix-provider-core-root-${process.pid}-${randomUUID()}.jsonl`,
  );
  const authKey = randomBytes(32).toString("hex");
  const environment = {
    ...process.env,
    NODE_OPTIONS: guardImport,
    ONEPIX_PROVIDER_CORE_NETWORK_AUTH: authKey,
    [PROVIDER_CORE_NETWORK_AUDIT_ENV]: auditPath,
    [PROVIDER_CORE_NETWORK_SESSION_ENV]: session,
  };
  const runtime = capturePublicRuntime(environment);
  await writeFile(
    auditPath,
    `${JSON.stringify({ kind: "ready", pid: runtime.pid, session })}\n`,
    { encoding: "utf8", mode: 0o600 },
  );
  const audit = createPROVIDER_COREProcessAudit(auditPath, session);
  return bootstrapPROVIDER_COREGuard({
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
          const records = await readPROVIDER_CORENetworkAudit(auditPath);
          assertPROVIDER_CORENetworkAudit(records, session, { auditPath, authKey });
          return value;
        },
      };
    },
    runtime,
  });
}
