import { access, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  M8_GATE_PHASES,
  resolveM8ReleaseContractPaths,
  runM8Gate,
  runM8UpdateFixturePhase,
} from "../../scripts/m8/check.mjs";

const roots: string[] = [];
const candidate = "a".repeat(40);

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

async function harness(overrides: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "onepix-m8-gate-"));
  roots.push(root);
  let tick = 0;
  const calls: string[][] = [];
  const options = {
    inspectCandidate: async () => ({ candidate, clean: true }),
    inspectProcesses: async () => [],
    now: () => new Date(1_800_000_000_000 + tick++ * 1_000),
    repositoryRoot: root,
    run: async (command: string, args: readonly string[]) => {
      calls.push([command, ...args]);
      return 0;
    },
    validatePhaseEvidence: async () => undefined,
    ...overrides,
  };
  return { calls, options, root };
}

describe("M8 local candidate gate", () => {
  it("writes update evidence only after both isolated fixture phases pass", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m8-update-gate-"));
    roots.push(root);
    const calls: string[][] = [];
    const options = {
      inspectCandidate: async () => ({ candidate, clean: true }),
      repositoryRoot: root,
      run: async (command: string, args: readonly string[]) => {
        calls.push([command, ...args]);
        return 0;
      },
      runtimeTarget: "darwin-arm64" as const,
    };

    const report = await runM8UpdateFixturePhase(options);

    expect(calls).toEqual([
      ["pnpm", "vitest", "run", "tests/integration/update-fixture.test.ts"],
      [
        "pnpm",
        "playwright",
        "test",
        "tests/e2e/update-settings.electron.spec.ts",
        "--workers=1",
      ],
    ]);
    expect(report).toMatchObject({
      candidate_sha: candidate,
      runtime_target: "darwin-arm64",
      status: "PASS",
    });
    const evidencePath = join(
      root,
      "test-results",
      "m8",
      candidate,
      "local",
      "update-fixture.json",
    );
    expect(JSON.parse(await readFile(evidencePath, "utf8"))).toEqual(report);
    expect((await stat(evidencePath)).mode & 0o777).toBe(0o600);

    await rm(evidencePath);
    let phase = 0;
    await expect(runM8UpdateFixturePhase({
      ...options,
      run: async () => ++phase === 2 ? 17 : 0,
    })).rejects.toThrow(/renderer|update fixture/iu);
    await expect(access(evidencePath)).rejects.toThrow();
  });

  it("resolves release contract files without shell glob expansion", async () => {
    const repositoryRoot = resolve(import.meta.dirname, "../..");
    const paths = await resolveM8ReleaseContractPaths(repositoryRoot);
    const releasePhase = M8_GATE_PHASES.find(({ id }) => id === "release-contracts");

    expect(releasePhase).toMatchObject({
      args: expect.arrayContaining(["scripts/m8/check.mjs", "release-contracts"]),
      command: "node",
    });
    expect(paths).toContain("packages/release/test");
    expect(paths).toContain("tests/contract/m8-gate-runner.test.ts");
    expect(paths.some((path) => path.startsWith("apps/desktop/test/") && path.includes("update")))
      .toBe(true);
    expect(paths.every((path) => !path.includes("*"))).toBe(true);
    await Promise.all(paths.map((path) => access(join(repositoryRoot, path))));
  });

  it("runs exactly twelve ordered phases and writes canonical private evidence", async () => {
    const { calls, options, root } = await harness();
    const result = await runM8Gate(options);

    expect(M8_GATE_PHASES.map(({ id }) => id)).toEqual([
      "formatting",
      "typecheck",
      "release-contracts",
      "supply-chain",
      "update-fixture",
      "recovery-drills",
      "paired-performance",
      "long-run-stability",
      "build",
      "package-current",
      "lifecycle-current",
      "production-scan",
    ]);
    expect(calls).toEqual(M8_GATE_PHASES.map(({ command, args }) => [
      command,
      ...args,
    ]));
    expect(result).toMatchObject({
      candidate_sha: candidate,
      local_status: "LOCAL_PASS",
      schema_version: 1,
      trusted_status: "TRUSTED_DEFERRED",
    });
    expect(result.phases.map(({ phase, status }) => ({ phase, status }))).toEqual(
      M8_GATE_PHASES.map(({ id }) => ({ phase: id, status: "PASS" })),
    );
    const evidencePath = join(root, "test-results", "m8", candidate, "local", "gate.json");
    const source = await readFile(evidencePath, "utf8");
    expect(source).toBe(`${JSON.stringify(JSON.parse(source))}\n`);
    expect((await stat(evidencePath)).mode & 0o777).toBe(0o600);
    expect((await readdir(dirname(evidencePath))).filter((name) => name.endsWith(".tmp")))
      .toEqual([]);
  });

  it("rejects dirty, malformed, changed, and reordered candidates before claiming pass", async () => {
    const dirty = await harness({
      inspectCandidate: async () => ({ candidate, clean: false }),
    });
    await expect(runM8Gate(dirty.options)).rejects.toThrow(/clean committed/iu);

    const malformed = await harness({
      inspectCandidate: async () => ({ candidate: "short", clean: true }),
    });
    await expect(runM8Gate(malformed.options)).rejects.toThrow(/candidate/iu);

    let inspection = 0;
    const changed = await harness({
      inspectCandidate: async () => ({
        candidate: inspection++ === 0 ? candidate : "b".repeat(40),
        clean: true,
      }),
    });
    await expect(runM8Gate(changed.options)).rejects.toThrow(/changed|candidate/iu);

    const reordered = await harness({
      phaseDefinitions: [...M8_GATE_PHASES].reverse(),
    });
    await expect(runM8Gate(reordered.options)).rejects.toThrow(/phase.*order/iu);
  });

  it("fails closed on stale phase evidence, process leaks, and false success values", async () => {
    const stale = await harness({
      validatePhaseEvidence: async (phase: { id: string }) => {
        if (phase.id === "paired-performance") throw new Error("stale evidence");
      },
    });
    await expect(runM8Gate(stale.options)).rejects.toThrow(/stale evidence/iu);

    const leaked = await harness({
      inspectProcesses: async () => ["onePix Helper --type=utility"],
    });
    await expect(runM8Gate(leaked.options)).rejects.toThrow(/process.*leak/iu);

    const falseSuccess = await harness({
      run: async () => ({ exitCode: 0, stdout: "M8_GATE_LOCAL_PASS phases=12" }),
    });
    const result = await runM8Gate(falseSuccess.options);
    expect(result.local_status).toBe("LOCAL_FAIL");
    expect(result.phases).toHaveLength(1);
  });

  it("stops on the first command failure and cannot leave partial final evidence", async () => {
    let calls = 0;
    const { options, root } = await harness({
      run: async () => ++calls === 4 ? 23 : 0,
    });
    const result = await runM8Gate(options);
    expect(result.local_status).toBe("LOCAL_FAIL");
    expect(result.phases).toHaveLength(4);
    expect(result.phases.at(-1)).toMatchObject({ status: "FAIL" });
    const evidencePath = join(root, "test-results", "m8", candidate, "local", "gate.json");
    expect(JSON.parse(await readFile(evidencePath, "utf8"))).toMatchObject({
      local_status: "LOCAL_FAIL",
    });
    await expect(access(`${evidencePath}.tmp`)).rejects.toThrow();
  });

  it("keeps the entrypoint to one literal success marker after all checks", async () => {
    const source = await readFile(
      resolve(import.meta.dirname, "../../scripts/run-m8-gate.mjs"),
      "utf8",
    );
    expect(source.match(/M8_GATE_LOCAL_PASS phases=12/gu)).toHaveLength(1);
    expect(source).not.toMatch(/M8_GATE_LOCAL_FAIL|LOCAL_PASS.*catch/gu);
  });
});
