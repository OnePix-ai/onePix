import { afterEach, describe, expect, it, vi } from "vitest";
import { chmod, mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";

// @ts-expect-error Executable quality module intentionally has no declaration file.
import { writeDevelopmentVerificationReport } from "../../scripts/quality/development-verification/report.mjs";
// @ts-expect-error Executable quality module intentionally has no declaration file.
import { createProductionCommandRunner, runDevelopmentVerification } from "../../scripts/quality/development-verification/runner.mjs";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })));
});

async function temporaryDirectory() {
  const path = await mkdtemp(join(tmpdir(), "onepix-development-verification-"));
  temporaryDirectories.push(path);
  return path;
}

const successfulPlan = () => ({
  base: "origin/main",
  candidate_requirements: [],
  commands: [
    {
      args: [
        "scripts/quality/development-verification/check-diff.mjs",
        "--base",
        "origin/main",
      ],
      executable: "node",
      id: "git-diff-check",
      reasons: ["always"],
    },
    { args: ["typecheck"], executable: "pnpm", id: "typecheck", reasons: ["agent-packages"] },
  ],
  dirty: true,
  escalation: "NONE",
  head: "a".repeat(40),
  mode: "task",
  paths: ["packages/agent-planning/src/coordinator.ts"],
  runtime_change: true,
  scopes: ["agent-packages"],
});

function deepFreeze<T>(value: T): T {
  if (Array.isArray(value)) value.forEach(deepFreeze);
  else if (value !== null && typeof value === "object") Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
}

function frozenPlan(plan = successfulPlan()) {
  return deepFreeze(plan);
}

const reportRecord = () => ({
  base: "origin/main",
  candidate_requirements: [],
  changed_paths: ["packages/agent-planning/src/coordinator.ts"],
  commands: [{
    args: ["scripts/quality/development-verification/check-diff.mjs", "--base", "origin/main"],
    completed_at: "2027-01-15T08:00:01.000Z",
    duration_ms: 1000,
    executable: "node",
    exit_code: 0,
    id: "git-diff-check",
    reasons: ["always"],
    started_at: "2027-01-15T08:00:00.000Z",
    status: "PASS",
  }],
  dirty: true,
  escalation: "NONE",
  head: "a".repeat(40),
  local_status: "LOCAL_PASS",
  mode: "task",
  schema_version: 1,
  scopes: ["agent-packages"],
  trust_scope: "development-feedback-v1",
});

describe("development verification runner", () => {
  it.each([
    ["darwin", "pnpm"],
    ["win32", "pnpm.cmd"],
  ])("spawns the reviewed command without a shell on %s", async (platform, expectedExecutable) => {
    const child = new EventEmitter() as EventEmitter & {
      exitCode: number | null;
      kill: ReturnType<typeof vi.fn>;
      killed: boolean;
    };
    child.exitCode = null;
    child.kill = vi.fn();
    child.killed = false;
    const spawnImpl = vi.fn(() => child);
    const signalSource = new EventEmitter();
    const runCommand = createProductionCommandRunner({ platform, spawn: spawnImpl });

    const completion = runCommand("pnpm", ["typecheck"], "/repository", signalSource);
    expect(spawnImpl).toHaveBeenCalledWith(expectedExecutable, ["typecheck"], {
      cwd: "/repository",
      shell: false,
      stdio: "inherit",
      windowsHide: true,
    });
    child.exitCode = 0;
    child.emit("close", 0, null);
    await expect(completion).resolves.toBe(0);
    expect(signalSource.listenerCount("SIGINT")).toBe(0);
    expect(signalSource.listenerCount("SIGTERM")).toBe(0);
    expect(child.listenerCount("error")).toBe(0);
    expect(child.listenerCount("close")).toBe(0);
  });

  it.each([
    [7, null, 7],
    [null, "SIGKILL", 1],
    [999, null, 1],
  ])("maps child close code=%s signal=%s to %s", async (code, signal, expected) => {
    const child = Object.assign(new EventEmitter(), {
      exitCode: null as number | null,
      kill: vi.fn(),
      killed: false,
    });
    const signalSource = new EventEmitter();
    const runCommand = createProductionCommandRunner({ spawn: () => child });
    const completion = runCommand("node", ["script.mjs"], "/repository", signalSource);
    child.emit("close", code, signal);
    await expect(completion).resolves.toBe(expected);
    expect(signalSource.listenerCount("SIGINT")).toBe(0);
    expect(signalSource.listenerCount("SIGTERM")).toBe(0);
  });

  it("maps spawn errors to failure and cleans up every listener", async () => {
    const child = Object.assign(new EventEmitter(), {
      exitCode: null,
      kill: vi.fn(),
      killed: false,
    });
    const signalSource = new EventEmitter();
    const runCommand = createProductionCommandRunner({ spawn: () => child });
    const completion = runCommand("node", ["script.mjs"], "/repository", signalSource);
    child.emit("error", new Error("spawn failed"));
    await expect(completion).resolves.toBe(1);
    expect(signalSource.listenerCount("SIGINT")).toBe(0);
    expect(signalSource.listenerCount("SIGTERM")).toBe(0);
    expect(child.listenerCount("error")).toBe(0);
    expect(child.listenerCount("close")).toBe(0);
  });

  it.each(["SIGINT", "SIGTERM"])("forwards %s and records interruption as failure", async (signal) => {
    const child = Object.assign(new EventEmitter(), {
      exitCode: null as number | null,
      kill: vi.fn(),
      killed: false,
    });
    const signalSource = new EventEmitter();
    const runCommand = createProductionCommandRunner({ spawn: () => child });
    const completion = runCommand("node", ["script.mjs"], "/repository", signalSource);
    signalSource.emit(signal);
    expect(child.kill).toHaveBeenCalledWith(signal);
    child.exitCode = 0;
    child.emit("close", 0, null);
    await expect(completion).resolves.toBe(1);
    expect(signalSource.listenerCount("SIGINT")).toBe(0);
    expect(signalSource.listenerCount("SIGTERM")).toBe(0);
  });

  it("runs every successful command serially and writes development-only timing evidence", async () => {
    const repositoryRoot = await temporaryDirectory();
    const reportPath = join(repositoryRoot, "test-results/development-verification/latest.json");
    const calls: string[][] = [];
    let tick = 0;

    const report = await runDevelopmentVerification(frozenPlan(), {
      now: () => new Date(1_800_000_000_000 + tick++ * 1_000),
      reportPath,
      repositoryRoot,
      runCommand: async (executable: string, args: string[]) => {
        calls.push([executable, ...args]);
        return 0;
      },
    });

    expect(calls).toEqual([[
      "node",
      "scripts/quality/development-verification/check-diff.mjs",
      "--base",
      "origin/main",
    ], ["pnpm", "typecheck"]]);
    expect(report).toMatchObject({
      local_status: "LOCAL_PASS",
      schema_version: 1,
      trust_scope: "development-feedback-v1",
    });
    expect(report.commands.map(({ duration_ms }: { duration_ms: number }) => duration_ms)).toEqual([1000, 1000]);
    expect(JSON.parse(await readFile(reportPath, "utf8"))).toEqual(report);
    expect(Object.isFrozen(report)).toBe(true);
  });

  it("stops after the first failed command and writes the partial report", async () => {
    const repositoryRoot = await temporaryDirectory();
    const reportPath = join(repositoryRoot, "latest.json");
    const calls: string[][] = [];
    const plan = successfulPlan();
    plan.commands.push({ args: ["build"], executable: "pnpm", id: "desktop-build", reasons: ["later"] });

    const report = await runDevelopmentVerification(frozenPlan(plan), {
      now: () => new Date("2027-01-15T08:00:00.000Z"),
      reportPath,
      repositoryRoot,
      runCommand: async (executable: string, args: string[]) => {
        calls.push([executable, ...args]);
        return calls.length === 2 ? 7 : 0;
      },
    });

    expect(calls).toEqual([[
      "node",
      "scripts/quality/development-verification/check-diff.mjs",
      "--base",
      "origin/main",
    ], ["pnpm", "typecheck"]]);
    expect(report.local_status).toBe("LOCAL_FAIL");
    expect(report.commands).toHaveLength(2);
    expect(report.commands[1]).toMatchObject({ exit_code: 7, status: "FAIL" });
    expect(JSON.parse(await readFile(reportPath, "utf8"))).toEqual(report);
  });

  it("records an injected command-runner error as a failed command", async () => {
    const repositoryRoot = await temporaryDirectory();
    const report = await runDevelopmentVerification(frozenPlan(), {
      now: () => new Date("2027-01-15T08:00:00.000Z"),
      reportPath: join(repositoryRoot, "latest.json"),
      repositoryRoot,
      runCommand: async () => { throw new Error("spawn failed"); },
    });

    expect(report).toMatchObject({ local_status: "LOCAL_FAIL" });
    expect(report.commands).toEqual([expect.objectContaining({ exit_code: 1, status: "FAIL" })]);
  });

  it("records no runtime change only for an empty non-runtime plan", async () => {
    const repositoryRoot = await temporaryDirectory();
    const plan = frozenPlan({ ...successfulPlan(), commands: [], paths: [], runtime_change: false, scopes: [] });
    const report = await runDevelopmentVerification(plan, {
      now: () => new Date("2027-01-15T08:00:00.000Z"),
      reportPath: join(repositoryRoot, "latest.json"),
      repositoryRoot,
      runCommand: async () => { throw new Error("must not run"); },
    });

    expect(report).toMatchObject({ commands: [], local_status: "NO_RUNTIME_CHANGE" });
  });

  it("reports LOCAL_PASS for a successful clean full-mode run", async () => {
    const repositoryRoot = await temporaryDirectory();
    const plan = frozenPlan({
      ...successfulPlan(),
      dirty: false,
      mode: "full",
      paths: [],
      runtime_change: false,
      scopes: [],
    });
    const report = await runDevelopmentVerification(plan, {
      now: () => new Date("2027-01-15T08:00:00.000Z"),
      reportPath: join(repositoryRoot, "latest.json"),
      repositoryRoot,
      runCommand: async () => 0,
    });
    expect(report.local_status).toBe("LOCAL_PASS");
  });

  it("accepts report paths sorted by Unicode code point", async () => {
    const repositoryRoot = await temporaryDirectory();
    const privateUse = "docs/\uE000.md";
    const emoji = "docs/\u{1F600}.md";
    const plan = frozenPlan({
      ...successfulPlan(),
      commands: [],
      paths: [privateUse, emoji],
      runtime_change: false,
      scopes: ["documentation"],
    });
    const report = await runDevelopmentVerification(plan, {
      now: () => new Date("2027-01-15T08:00:00.000Z"),
      reportPath: join(repositoryRoot, "latest.json"),
      repositoryRoot,
      runCommand: async () => { throw new Error("must not run"); },
    });
    expect(report.changed_paths).toEqual([privateUse, emoji]);
  });

  it("rejects mutable or non-catalog command plans before starting a child process", async () => {
    const repositoryRoot = await temporaryDirectory();
    const calls: string[][] = [];
    const options = {
      now: () => new Date("2027-01-15T08:00:00.000Z"),
      reportPath: join(repositoryRoot, "latest.json"),
      repositoryRoot,
      runCommand: async (executable: string, args: string[]) => {
        calls.push([executable, ...args]);
        return 0;
      },
    };

    await expect(runDevelopmentVerification(successfulPlan(), options)).rejects.toThrow(/frozen/u);
    const nonCatalogPlan = successfulPlan();
    nonCatalogPlan.commands[0]!.args = ["status"];
    await expect(runDevelopmentVerification(frozenPlan(nonCatalogPlan), options)).rejects.toThrow(/catalog/u);
    expect(calls).toEqual([]);
  });

  it("records an interruption as a failure even when the active child returns zero", async () => {
    const repositoryRoot = await temporaryDirectory();
    const signalSource = new EventEmitter();
    const report = await runDevelopmentVerification(frozenPlan(), {
      now: () => new Date("2027-01-15T08:00:00.000Z"),
      reportPath: join(repositoryRoot, "latest.json"),
      repositoryRoot,
      runCommand: async () => {
        signalSource.emit("SIGINT");
        return 0;
      },
      signalSource,
    });

    expect(report).toMatchObject({ local_status: "LOCAL_FAIL" });
    expect(report.commands).toEqual([expect.objectContaining({ exit_code: 1, status: "FAIL" })]);
    expect(signalSource.listenerCount("SIGINT")).toBe(0);
    expect(signalSource.listenerCount("SIGTERM")).toBe(0);
  });

  it("writes an exact canonical report without command output or environment fields", async () => {
    const repositoryRoot = await temporaryDirectory();
    const reportPath = join(repositoryRoot, "nested/latest.json");
    const report = reportRecord();
    await mkdir(join(repositoryRoot, "nested"), { mode: 0o755, recursive: true });
    if (process.platform !== "win32") await chmod(join(repositoryRoot, "nested"), 0o755);

    const written = await writeDevelopmentVerificationReport(reportPath, report);
    const serialized = await readFile(reportPath, "utf8");

    expect(serialized).toBe('{"base":"origin/main","candidate_requirements":[],"changed_paths":["packages/agent-planning/src/coordinator.ts"],"commands":[{"args":["scripts/quality/development-verification/check-diff.mjs","--base","origin/main"],"completed_at":"2027-01-15T08:00:01.000Z","duration_ms":1000,"executable":"node","exit_code":0,"id":"git-diff-check","reasons":["always"],"started_at":"2027-01-15T08:00:00.000Z","status":"PASS"}],"dirty":true,"escalation":"NONE","head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","local_status":"LOCAL_PASS","mode":"task","schema_version":1,"scopes":["agent-packages"],"trust_scope":"development-feedback-v1"}\n');
    expect(written).toEqual(JSON.parse(serialized));
    expect(Object.keys(written).sort()).toEqual([
      "base", "candidate_requirements", "changed_paths", "commands", "dirty", "escalation", "head",
      "local_status", "mode", "schema_version", "scopes", "trust_scope",
    ]);
    expect(Object.keys(written.commands[0]).sort()).toEqual([
      "args", "completed_at", "duration_ms", "executable", "exit_code", "id", "reasons", "started_at", "status",
    ]);
    expect(serialized).not.toMatch(/stdout|stderr|environment|command_display|secret/iu);
    expect(Object.isFrozen(written)).toBe(true);
    if (process.platform !== "win32") {
      expect((await stat(reportPath)).mode & 0o777).toBe(0o600);
      expect((await stat(join(repositoryRoot, "nested"))).mode & 0o777).toBe(0o700);
    }
  });

  it("rejects reports with a non-approved mode or schema version", async () => {
    const repositoryRoot = await temporaryDirectory();

    await expect(writeDevelopmentVerificationReport(join(repositoryRoot, "mode.json"), {
      ...reportRecord(), mode: "candidate",
    })).rejects.toThrow(/mode/u);
    await expect(writeDevelopmentVerificationReport(join(repositoryRoot, "schema.json"), {
      ...reportRecord(), schema_version: 2,
    })).rejects.toThrow(/schema/u);
  });
});
