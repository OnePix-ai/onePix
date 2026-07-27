import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
} from "node:fs";
import {
  readFile,
  rm,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fileURLToPath,
  pathToFileURL,
} from "node:url";

export const M4_TESTS = Object.freeze([
  "packages/application/test/capability.test.ts",
  "packages/application/test/standard-contracts.test.ts",
  "packages/application/test/batch-create.test.ts",
  "packages/model-ports/test/generation.test.ts",
  "packages/pipelines/test/pipeline-recovery.test.ts",
  "packages/pipelines/test/standard-context.test.ts",
  "packages/pipelines/test/standard-planning-stages.test.ts",
  "packages/pipelines/test/standard-scheduler.test.ts",
  "packages/pipelines/test/standard-produce-assets.test.ts",
  "packages/pipelines/test/standard-post-production.test.ts",
  "packages/pipelines/test/standard-definition.test.ts",
  "packages/media/test/planning.test.ts",
  "packages/media/test/media-executor.test.ts",
  "packages/persistence/test/task-resource-store.test.ts",
  "packages/contracts/test/ipc.test.ts",
  "apps/desktop/test/template-render-service.test.ts",
  "apps/desktop/test/frame-render-service.test.ts",
  "apps/desktop/test/standard-services.test.ts",
  "apps/desktop/test/playback-protocol.test.ts",
  "apps/desktop/test/resource-import-service.test.ts",
  "apps/desktop/test/ipc-handlers.test.ts",
  "apps/desktop/test/preload-api.test.ts",
  "apps/desktop/test/renderer-app.test.tsx",
  "tests/contract/m4-standard-golden.contract.test.ts",
  "tests/contract/m4-boundaries.contract.test.ts",
  "tests/contract/m4-network-denial.contract.test.ts",
  "tests/integration/standard-media.test.ts",
]);

function execute(executable, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, options);
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal !== null) {
        reject(new Error(`M4 test runner terminated by ${signal}`));
        return;
      }
      resolve(code ?? 1);
    });
  });
}

function installProcessNetworkDenial(auditPath) {
  const require = createRequire(import.meta.url);
  const dns = require("node:dns");
  const http = require("node:http");
  const https = require("node:https");
  const net = require("node:net");
  const record = (boundary) => {
    appendFileSync(
      auditPath,
      `${JSON.stringify({ boundary, pid: process.pid })}\n`,
      "utf8",
    );
    throw new TypeError("External I/O forbidden by M4 gate");
  };
  const denied = (boundary) =>
    function forbidden() {
      return record(boundary);
    };
  const deniedAsync = (boundary) =>
    async function forbiddenAsync() {
      return record(boundary);
    };
  const deniedLookup = deniedAsync("dns.promises.lookup");

  globalThis.fetch = denied("fetch");
  http.request = denied("http.request");
  http.get = denied("http.get");
  https.request = denied("https.request");
  https.get = denied("https.get");
  net.connect = denied("net.connect");
  net.createConnection = denied("net.createConnection");
  dns.lookup = denied("dns.lookup");
  dns.resolve = denied("dns.resolve");
  dns.resolve4 = denied("dns.resolve4");
  dns.resolve6 = denied("dns.resolve6");
  dns.promises.lookup = async (hostname, options) => {
    if (hostname === "localhost") {
      return options !== null &&
          typeof options === "object" &&
          options.all === true
        ? [{ address: "127.0.0.1", family: 4 }]
        : { address: "127.0.0.1", family: 4 };
    }
    return deniedLookup();
  };
  dns.promises.resolve = deniedAsync("dns.promises.resolve");
}

const processAuditPath = process.env.ONEPIX_M4_NETWORK_AUDIT_FILE;
if (processAuditPath !== undefined && processAuditPath !== "") {
  installProcessNetworkDenial(processAuditPath);
}

async function readAudit(path) {
  try {
    return (await readFile(path, "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch (error) {
    if (
      error !== null &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return [];
    }
    throw error;
  }
}

export async function runM4Tests(dependencies = {}) {
  const executable = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  const auditPath = dependencies.auditPath ??
    join(tmpdir(), `onepix-m4-network-${process.pid}-${randomUUID()}.jsonl`);
  const prepareAudit = dependencies.prepareAudit ??
    (() => rm(auditPath, { force: true }));
  const readAuditRecords = dependencies.readAudit ??
    (() => readAudit(auditPath));
  const removeAudit = dependencies.removeAudit ??
    (() => rm(auditPath, { force: true }));
  await prepareAudit();
  const preload = `--import=${pathToFileURL(fileURLToPath(import.meta.url)).href}`;
  const existingNodeOptions = process.env.NODE_OPTIONS?.trim();
  const env = {
    ...process.env,
    NODE_OPTIONS: existingNodeOptions === undefined || existingNodeOptions === ""
      ? preload
      : `${existingNodeOptions} ${preload}`,
    ONEPIX_M4_NETWORK_AUDIT_FILE: auditPath,
  };
  let exitCode;
  let attempts;
  try {
    exitCode = await (
      dependencies.execute?.(
        executable,
        ["exec", "vitest", "run", ...M4_TESTS],
        { env, shell: false, stdio: "inherit" },
      ) ?? execute(
        executable,
        ["exec", "vitest", "run", ...M4_TESTS],
        { env, shell: false, stdio: "inherit" },
      )
    );
    attempts = await readAuditRecords();
  } finally {
    await removeAudit();
  }
  if (attempts.length !== 0) {
    throw new Error(
      `M4 external I/O audit recorded ${attempts.length} attempt${
        attempts.length === 1 ? "" : "s"
      }`,
    );
  }
  console.log("M4 external I/O audit: 0");
  return exitCode;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await runM4Tests();
}
