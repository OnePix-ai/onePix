import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { M5A_NETWORK_AUDIT_ENV, M5A_NETWORK_SESSION_ENV, authorizeTestTarget, createM5ANetworkEnvironment, readM5ANetworkAudit } from "../../scripts/m5a-network-guard.mjs";
// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { M5A_TESTS, runM5ATests } from "../../scripts/run-m5a-tests.mjs";
// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { M5A_COVERAGE_ARGS, runM5ACoverage } from "../../scripts/run-m5a-coverage.mjs";
// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { M5A_CANONICAL_COMMANDS, canonicalCommandSetSha256, normalizeColorEnvironment } from "../../scripts/run-m5a-canonical.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import { M5A_REPEAT_ATTEMPTS } from "../../scripts/run-m5a-repeat.mjs";
import {
  M5A_ADAPTER_THRESHOLDS,
  M5A_COVERAGE_EXCLUDE,
  M5A_COVERAGE_INCLUDE,
} from "../../vitest.m5a-coverage.config.js";
import baseVitestConfig from "../../vitest.config.js";
import m5aCoverageConfig from "../../vitest.m5a-coverage.config.js";

const execFileAsync = promisify(execFile);
const temporaryRoots: string[] = [];

const expectedTests = [
  "packages/model-ports/test/provider-contracts.test.ts",
  "packages/model-ports/test/generation.test.ts",
  "packages/model-ports/test/index.test.ts",
  "packages/provider-adapters/test/snapshot.test.ts",
  "packages/provider-adapters/test/failure.test.ts",
  "packages/provider-adapters/test/operation.test.ts",
  "packages/provider-adapters/test/semaphore.test.ts",
  "packages/provider-adapters/test/endpoint-policy.test.ts",
  "packages/provider-adapters/test/http-transport.test.ts",
  "packages/provider-adapters/test/registry.test.ts",
  "packages/provider-adapters/test/openai-compatible-text.test.ts",
  "packages/persistence/test/provider-snapshot-store.test.ts",
  "packages/testing/test/provider-fixture.test.ts",
  "packages/contracts/test/utility.test.ts",
  "packages/contracts/test/ipc.test.ts",
  "packages/pipelines/test/standard-definition.test.ts",
  "packages/pipelines/test/standard-post-production.test.ts",
  "apps/desktop/test/provider-credential-service.test.ts",
  "apps/desktop/test/provider-settings-service.test.ts",
  "apps/desktop/test/provider-settings-migration.test.ts",
  "apps/desktop/test/settings-service.test.ts",
  "apps/desktop/test/provider-credential-bridge.test.ts",
  "apps/desktop/test/electron-utility-child.test.ts",
  "apps/desktop/test/utility-supervisor.test.ts",
  "apps/desktop/test/utility-runtime.test.ts",
  "apps/desktop/test/utility-provider-host.test.ts",
  "apps/desktop/test/provider-utility-client.test.ts",
  "apps/desktop/test/standard-services.test.ts",
  "apps/desktop/test/standard-services-adversarial.test.ts",
  "apps/desktop/test/provider-configuration-coordinator.test.ts",
  "apps/desktop/test/ipc-handlers.test.ts",
  "apps/desktop/test/preload-api.test.ts",
  "tests/contract/m5a-boundaries.contract.test.ts",
  "tests/contract/provider-http.contract.test.ts",
  "tests/contract/ipc.contract.test.ts",
] as const;

const expectedCanonicalCommands = [
  ["pnpm", ["test:m5a"]],
  ["pnpm", ["test:m5a:coverage"]],
  ["pnpm", ["vitest", "run", "tests/integration/standard-provider.test.ts"]],
  ["pnpm", ["vitest", "run", "apps/desktop/test/renderer-app.test.tsx"]],
  ["pnpm", ["vitest", "run", "--config", "vitest.renderer-layout.config.ts"]],
  ["pnpm", ["--filter", "@onepix/desktop", "build"]],
  ["pnpm", ["playwright", "test", "tests/e2e/provider-settings.electron.spec.ts"]],
] as const;

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

describe("M5A gate contract", () => {
  it("runs the frozen focused tests through executable plus argv with no shell", async () => {
    const calls: Array<{
      readonly args: readonly string[];
      readonly executable: string;
      readonly options: { readonly shell: boolean };
    }> = [];
    const exitCode = await runM5ATests({
      auditRecords: [{ kind: "ready", pid: 1, session: "session-12345678" }],
      execute: async (executable: string, args: readonly string[], options: any) => {
        calls.push({ args, executable, options });
        return 0;
      },
      pnpmInvocation: (args: readonly string[]) => ({
        args: ["pnpm.cjs", ...args],
        executable: process.execPath,
      }),
      session: "session-12345678",
    });

    expect(M5A_TESTS).toEqual(expectedTests);
    expect(exitCode).toBe(0);
    expect(calls).toEqual([{
      args: ["pnpm.cjs", "exec", "vitest", "run", ...expectedTests],
      executable: process.execPath,
      options: expect.objectContaining({ shell: false }),
    }]);
  });

  it("runs the exact coverage config through executable plus argv with no shell", async () => {
    const calls: unknown[] = [];
    const exitCode = await runM5ACoverage({
      auditRecords: [{ kind: "ready", pid: 1, session: "session-12345678" }],
      execute: async (executable: string, args: readonly string[], options: any) => {
        calls.push({ args, executable, options });
        return 0;
      },
      pnpmInvocation: (args: readonly string[]) => ({
        args: ["pnpm.cjs", ...args],
        executable: process.execPath,
      }),
      session: "session-12345678",
    });

    expect(M5A_COVERAGE_ARGS).toEqual([
      "exec",
      "vitest",
      "run",
      "--config",
      "vitest.m5a-coverage.config.ts",
    ]);
    expect(exitCode).toBe(0);
    expect(calls).toEqual([{
      args: ["pnpm.cjs", ...M5A_COVERAGE_ARGS],
      executable: process.execPath,
      options: expect.objectContaining({ shell: false }),
    }]);
  });

  it("freezes the immutable canonical order, command hash, and 20-run count", () => {
    expect(M5A_CANONICAL_COMMANDS).toEqual(expectedCanonicalCommands);
    expect(Object.isFrozen(M5A_CANONICAL_COMMANDS)).toBe(true);
    expect(M5A_CANONICAL_COMMANDS.every((entry: unknown) => Object.isFrozen(entry))).toBe(true);
    expect(canonicalCommandSetSha256()).toMatch(/^[a-f0-9]{64}$/u);
    expect(M5A_REPEAT_ATTEMPTS).toBe(20);
  });

  it("normalizes only the conflicting canonical color environment", () => {
    expect(normalizeColorEnvironment({
      FORCE_COLOR: "1",
      NO_COLOR: "1",
      OTHER: "preserved",
    })).toEqual({
      FORCE_COLOR: "1",
      OTHER: "preserved",
    });
    expect(normalizeColorEnvironment({
      NO_COLOR: "1",
      OTHER: "preserved",
    })).toEqual({
      NO_COLOR: "1",
      OTHER: "preserved",
    });
  });

  it("freezes the M5A coverage scope and adapter thresholds", () => {
    expect(M5A_COVERAGE_INCLUDE).toEqual([
      "packages/provider-adapters/src/**/*.ts",
      "packages/model-ports/src/provider/**/*.ts",
      "packages/model-ports/src/generation/text.ts",
      "packages/model-ports/src/generation/vision.ts",
      "packages/persistence/src/provider-snapshot-store.ts",
      "apps/desktop/src/main/provider-configuration-coordinator.ts",
      "apps/desktop/src/main/provider-credential-bridge-host.ts",
      "apps/desktop/src/main/provider-credential-service.ts",
      "apps/desktop/src/main/provider-settings-migration.ts",
      "apps/desktop/src/main/provider-settings-service.ts",
      "apps/desktop/src/main/provider-utility-client.ts",
      "apps/desktop/src/utility/provider/**/*.ts",
      "apps/desktop/src/utility/standard/services.ts",
    ]);
    expect(M5A_COVERAGE_EXCLUDE).toEqual(["**/index.ts"]);
    expect(M5A_ADAPTER_THRESHOLDS).toEqual({
      branches: 80,
      functions: 85,
      lines: 85,
      statements: 85,
    });
    expect(baseVitestConfig.server?.host).toBe("127.0.0.1");
    expect(m5aCoverageConfig.server?.host).toBe("127.0.0.1");
    expect(m5aCoverageConfig.test?.coverage?.thresholds).toEqual({
      "packages/provider-adapters/src/**/*.ts": M5A_ADAPTER_THRESHOLDS,
    });
  });

  it.each([
    ["localhost", 443],
    ["::1", 443],
    ["[::1]", 443],
    ["0.0.0.0", 443],
    ["127.0.0.2", 443],
    ["10.0.0.1", 443],
    ["192.168.1.1", 443],
    ["example.invalid", 443],
    ["127.0.0.1", 0],
  ])("denies the non-exact target %s:%s and counts it", (host, port) => {
    const audit = { externalAttempts: 0, loopbackAttempts: 0 };
    expect(() => authorizeTestTarget(host, port, audit)).toThrow(
      "M5A external network denied",
    );
    expect(audit).toEqual({ externalAttempts: 1, loopbackAttempts: 0 });
  });

  it("allows and counts only an exact IPv4 loopback target", () => {
    const audit = { externalAttempts: 0, loopbackAttempts: 0 };
    expect(authorizeTestTarget("127.0.0.1", 443, audit)).toBeUndefined();
    expect(audit).toEqual({ externalAttempts: 0, loopbackAttempts: 1 });
  });

  it("puts the guard first and rejects an earlier preload or require hook", () => {
    const clean = createM5ANetworkEnvironment({
      auditPath: "/tmp/audit.jsonl",
      baseEnv: { NODE_OPTIONS: "--trace-warnings" },
      session: "session-12345678",
    });
    expect(clean.NODE_OPTIONS).toMatch(/^--import=.*m5a-network-guard\.mjs/u);
    expect(clean.NODE_OPTIONS).toContain("--trace-warnings");
    expect(() => createM5ANetworkEnvironment({
      auditPath: "/tmp/audit.jsonl",
      baseEnv: { NODE_OPTIONS: "--require=early-hook.cjs" },
      session: "session-12345678",
    })).toThrow("M5A rejects pre-existing Node preload hooks");
    expect(() => createM5ANetworkEnvironment({
      auditPath: "/tmp/audit.jsonl",
      baseEnv: { NODE_OPTIONS: "--import=early-hook.mjs" },
      session: "session-12345678",
    })).toThrow("M5A rejects pre-existing Node preload hooks");
  });

  it("preloads child processes even when they omit NODE_OPTIONS and audits alternate APIs", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-guard-"));
    temporaryRoots.push(root);
    const auditPath = join(root, "audit.jsonl");
    const parentPath = join(root, "parent.mjs");
    const childPath = join(root, "child.mjs");
    const session = "session-child-propagation";
    const guardUrl = pathToFileURL(
      new URL("../../scripts/m5a-network-guard.mjs", import.meta.url).pathname,
    ).href;

    await writeFile(childPath, `
      import dns from "node:dns";
      try { dns.Resolver.prototype.resolve4.call(new dns.Resolver(), "localhost", () => {}); }
      catch (error) {
        if (error.message !== "M5A external network denied") process.exitCode = 11;
      }
    `, "utf8");
    await writeFile(parentPath, `
      import { spawn } from "node:child_process";
      import http from "node:http";
      import net from "node:net";
      const server = http.createServer((_request, response) => response.end("ok"));
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      const address = server.address();
      await new Promise((resolve, reject) => {
        http.get(\`http://127.0.0.1:\${address.port}/\`, (response) => {
          response.resume();
          response.once("end", resolve);
        }).once("error", reject);
      });
      await new Promise((resolve, reject) => server.close(
        (error) => error === undefined ? resolve() : reject(error),
      ));
      for (const host of ["::1", "0.0.0.0", "example.invalid"]) {
        try { new net.Socket().connect({ host, port: 443 }); }
        catch (error) {
          if (error.message !== "M5A external network denied") process.exitCode = 12;
        }
      }
      const child = spawn(process.execPath, [${JSON.stringify(childPath)}], {
        env: {
          ${JSON.stringify(M5A_NETWORK_AUDIT_ENV)}: process.env[${JSON.stringify(M5A_NETWORK_AUDIT_ENV)}],
          ${JSON.stringify(M5A_NETWORK_SESSION_ENV)}: process.env[${JSON.stringify(M5A_NETWORK_SESSION_ENV)}],
        },
        shell: false,
        stdio: "inherit",
      });
      child.once("exit", (code) => {
        if (code !== 0) process.exitCode = 13;
      });
    `, "utf8");

    await execFileAsync(process.execPath, [parentPath], {
      env: {
        ...process.env,
        NODE_OPTIONS: `--import=${guardUrl}`,
        [M5A_NETWORK_AUDIT_ENV]: auditPath,
        [M5A_NETWORK_SESSION_ENV]: session,
      },
    });

    const records = await readM5ANetworkAudit(auditPath);
    expect(new Set(records.filter((record: any) => record.kind === "ready")
      .map((record: any) => record.pid)).size).toBe(2);
    expect(records.filter((record: any) => record.kind === "external")
      .map((record: any) => record.host)).toEqual([
      "::1",
      "0.0.0.0",
      "example.invalid",
      "localhost",
    ]);
    expect(records.filter((record: any) => record.kind === "bind")).toEqual([
      expect.objectContaining({ host: "127.0.0.1", port: 0 }),
    ]);
    expect(records.filter((record: any) => record.kind === "loopback").length)
      .toBeGreaterThan(0);
    expect(records.every((record: any) => record.session === session)).toBe(true);
  });
});
