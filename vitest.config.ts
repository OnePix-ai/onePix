import { defineConfig } from "vitest/config";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import type { TestModule } from "vitest/node";
import type { Reporter } from "vitest/reporters";

interface ModuleLoadDiagnosticPort {
  readonly zodRoot?: string;
  readonly read?: (path: string) => Uint8Array;
  readonly write?: (line: string) => void;
}

/** Observe collection failures without importing dependencies or changing their result. */
export function createModuleLoadFailureReporter(port: ModuleLoadDiagnosticPort = {}): Reporter {
  const observed = new Set<string>();
  const read = port.read ?? ((path: string) => {
    if (statSync(path).size > 1_048_576) throw Error("diagnostic_source_too_large");
    return readFileSync(path);
  });
  const write = port.write ?? ((line: string) => { process.stderr.write(`${line}\n`); });
  const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const rawError = (value: unknown, seen = new Set<unknown>(), depth = 0): unknown => {
    if (typeof value !== "object" || value === null) return typeof value === "string" ? value.slice(0, 65_536) : value;
    if (seen.has(value) || depth === 8) return { observation: "cycle_or_depth_limit" };
    seen.add(value);
    const fields: Record<string, unknown> = {};
    for (const key of ["name", "message", "stack"] as const) {
      const text = Reflect.get(value, key);
      if (typeof text === "string") {
        fields[key] = text.slice(0, 65_536);
        if (text.length > 65_536) fields[`${key}_truncated`] = true;
      }
    }
    const cause = Reflect.get(value, "cause");
    if (cause !== undefined) fields.cause = rawError(cause, seen, depth + 1);
    return fields;
  };
  const errorObservation = (value: unknown): unknown => {
    try { return rawError(value); }
    catch { return { observation: "error_fields_unavailable" }; }
  };
  const observe = (module: TestModule): void => {
    try {
      const errors = module.errors();
      const key = `${module.project.name}:${module.moduleId}`;
      if (!errors.length || observed.has(key) || observed.size >= 4) return;
      observed.add(key);
      // Resolve only after failure; reading these bytes is not proof of the worker's loaded bytes.
      let paths: string[] = [];
      let dependencies: readonly unknown[];
      try {
        // Zod belongs to the domain workspace; the repository root does not depend on it.
        const zodRoot = port.zodRoot ?? dirname(createRequire(new URL("./packages/domain/package.json", import.meta.url)).resolve("zod/package.json"));
        paths = ["v4/core/api.js", "v4/core/schemas.js", "v4/classic/schemas.js"].map(path => join(zodRoot, path));
        dependencies = paths.map(path => {
          try {
            const bytes = read(path);
            return { path, observation: "bytes_at_failure", bytes: bytes.byteLength, sha256: digest(bytes) };
          } catch (error) {
            return { path, observation: "unavailable", error: errorObservation(error) };
          }
        });
      } catch (error) {
        dependencies = [{ observation: "unavailable", operation: "dependency_resolution", error: errorObservation(error) }];
      }
      const transforms = [module.moduleId, ...paths, resolve("packages/domain/src/knowledge-source-metadata.ts")].map(path => {
        try {
          const code = module.viteEnvironment?.moduleGraph.getModuleById(path)?.transformResult?.code;
          if (code === undefined) return { path, observation: "not_retained_or_external" };
          const bytes = Buffer.from(code, "utf8");
          return { path, observation: "retained_transform", bytes: bytes.length, sha256: digest(bytes), code: bytes.subarray(0, 65_536).toString("utf8"), truncated: bytes.length > 65_536 };
        } catch (error) {
          return { path, observation: "unavailable", error: errorObservation(error) };
        }
      });
      const diagnostic = {
        schema_version: 1,
        module_id: module.moduleId,
        project: module.project.name,
        runtime: { node: process.version, reporter_pid: process.pid, worker_identity: "not_exposed_by_reporter" },
        errors: errors.slice(0, 4).map(error => errorObservation(error)),
        errors_truncated: errors.length > 4,
        dependencies,
        transforms,
      };
      write(`ONEPIX_MODULE_LOAD_DIAGNOSTIC ${JSON.stringify(diagnostic)}`);
    } catch {
      // A failed observer must not replace, retry or suppress the original collection failure.
    }
  };
  return {
    onTestModuleCollected: observe,
    onTestRunEnd: modules => { for (const module of modules) observe(module); },
  };
}

export function vitestWorkerCount(platform: NodeJS.Platform): number {
  if (platform === "win32") return 1;
  return platform === "darwin" ? 2 : 4;
}

export default defineConfig({
  server: {
    host: "127.0.0.1",
  },
  test: {
    reporters: ["default", createModuleLoadFailureReporter()],
    setupFiles: ["./tests/support/configure-record-lease.ts", "./tests/support/composer-dom.ts", "./tests/support/settings-dom.ts"],
    coverage: {
      enabled: false,
    },
    exclude: ["tests/e2e/**", "tests/support/**", "tests/visual/**"],
    include: [
      "packages/*/test/**/*.test.ts",
      "apps/*/test/**/*.test.ts",
      "apps/*/test/**/*.test.tsx",
      "tests/**/*.test.ts",
      "tests/**/*.spec.ts",
    ],
    maxWorkers: vitestWorkerCount(process.platform),
    passWithNoTests: false,
    testTimeout: 30_000,
  },
});
