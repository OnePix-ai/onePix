import { access, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  isReleaseHardeningOwnedProcessLine,
  RELEASE_HARDENING_GATE_PHASES,
  resolveReleaseHardeningContractPaths,
  runReleaseHardeningGate,
  runReleaseHardeningUpdateFixturePhase,
} from "../../scripts/quality/release-hardening/check.mjs";

const roots: string[] = [];
const candidate = "a".repeat(40);

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

async function harness(overrides: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "onepix-release-hardening-gate-"));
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

describe("Release Hardening local candidate gate", () => {
  it("distinguishes production process identities from repository path text", () => {
    const repositoryRoot = "/Users/reviewer/Code/onePix/.worktrees/candidate";
    const owned = [
      `101 ${repositoryRoot}/release/mac/onePix.app/Contents/MacOS/onePix`,
      `102 ${repositoryRoot}/bin/onePix Helper --type=utility`,
      `1021 ${repositoryRoot}/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron ${repositoryRoot}/apps/desktop`,
      `1022 ${repositoryRoot}/node_modules/electron/dist/Electron.app/Contents/Frameworks/Electron Helper (Renderer).app/Contents/MacOS/Electron Helper --type=renderer`,
      `103 ${repositoryRoot}/node_modules/.bin/electron-vite preview`,
      `104 ${repositoryRoot}/.cache/ffmpeg/darwin-x64/ffmpeg -version`,
      `1041 ${repositoryRoot}/.cache/ffmpeg/darwin-x64/ffprobe -version`,
      `105 ${repositoryRoot}/node_modules/.bin/playwright test`,
      `1051 ${repositoryRoot}/node_modules/.bin/vite preview`,
      `106 node ${repositoryRoot}/tests/e2e/fixture-server.mjs`,
      `107 /usr/bin/hdiutil attach ${repositoryRoot}/release/onePix.dmg`,
    ];
    const unrelated = [
      `201 node /private/tmp/release-hardening-process-probe.mjs ${repositoryRoot}`,
      `202 /bin/zsh -c cd ${repositoryRoot}`,
      `203 node ${repositoryRoot}/scripts/quality/release-hardening/check.mjs production-scan`,
      "204 /Applications/onePix.app/Contents/MacOS/onePix",
    ];

    expect(owned.map((line) => isReleaseHardeningOwnedProcessLine(line, repositoryRoot)))
      .toEqual(Array.from({ length: owned.length }, () => true));
    expect(unrelated.map((line) => isReleaseHardeningOwnedProcessLine(line, repositoryRoot)))
      .toEqual(Array.from({ length: unrelated.length }, () => false));
  });

  it("writes update evidence only after both isolated fixture phases pass", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-release-hardening-update-gate-"));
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

    const report = await runReleaseHardeningUpdateFixturePhase(options);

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
      "release-hardening",
      candidate,
      "local",
      "update-fixture.json",
    );
    expect(JSON.parse(await readFile(evidencePath, "utf8"))).toEqual(report);
    expect((await stat(evidencePath)).mode & 0o777).toBe(0o600);

    await rm(evidencePath);
    let phase = 0;
    await expect(runReleaseHardeningUpdateFixturePhase({
      ...options,
      run: async () => ++phase === 2 ? 17 : 0,
    })).rejects.toThrow(/renderer|update fixture/iu);
    await expect(access(evidencePath)).rejects.toThrow();
  });

  it("resolves release contract files without shell glob expansion", async () => {
    const repositoryRoot = resolve(import.meta.dirname, "../..");
    const paths = await resolveReleaseHardeningContractPaths(repositoryRoot);
    const releasePhase = RELEASE_HARDENING_GATE_PHASES.find(({ id }) => id === "release-contracts");

    expect(releasePhase).toMatchObject({
      args: expect.arrayContaining(["scripts/quality/release-hardening/check.mjs", "release-contracts"]),
      command: "node",
    });
    expect(paths).toContain("packages/release/test");
    expect(paths).toContain("tests/contract/release-hardening-gate-runner.test.ts");
    expect(paths.some((path) => path.startsWith("apps/desktop/test/") && path.includes("update")))
      .toBe(true);
    expect(paths.every((path) => !path.includes("*"))).toBe(true);
    await Promise.all(paths.map((path) => access(join(repositoryRoot, path))));
  });

  it("runs exactly twelve ordered phases and writes canonical private evidence", async () => {
    const { calls, options, root } = await harness();
    const result = await runReleaseHardeningGate(options);

    expect(RELEASE_HARDENING_GATE_PHASES.map(({ id }) => id)).toEqual([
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
    expect(calls).toEqual(RELEASE_HARDENING_GATE_PHASES.map(({ command, args }) => [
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
      RELEASE_HARDENING_GATE_PHASES.map(({ id }) => ({ phase: id, status: "PASS" })),
    );
    const evidencePath = join(root, "test-results", "release-hardening", candidate, "local", "gate.json");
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
    await expect(runReleaseHardeningGate(dirty.options)).rejects.toThrow(/clean committed/iu);

    const malformed = await harness({
      inspectCandidate: async () => ({ candidate: "short", clean: true }),
    });
    await expect(runReleaseHardeningGate(malformed.options)).rejects.toThrow(/candidate/iu);

    let inspection = 0;
    const changed = await harness({
      inspectCandidate: async () => ({
        candidate: inspection++ === 0 ? candidate : "b".repeat(40),
        clean: true,
      }),
    });
    await expect(runReleaseHardeningGate(changed.options)).rejects.toThrow(/changed|candidate/iu);

    const reordered = await harness({
      phaseDefinitions: [...RELEASE_HARDENING_GATE_PHASES].reverse(),
    });
    await expect(runReleaseHardeningGate(reordered.options)).rejects.toThrow(/phase.*order/iu);
  });

  it("fails closed on stale phase evidence, process leaks, and false success values", async () => {
    const stale = await harness({
      validatePhaseEvidence: async (phase: { id: string }) => {
        if (phase.id === "paired-performance") throw new Error("stale evidence");
      },
    });
    await expect(runReleaseHardeningGate(stale.options)).rejects.toThrow(/stale evidence/iu);

    let leakDelays = 0;
    let leakInspections = 0;
    const leaked = await harness({
      delay: async (milliseconds: number) => {
        expect(milliseconds).toBe(100);
        leakDelays += 1;
      },
      inspectProcesses: async () => {
        leakInspections += 1;
        return ["onePix Helper --type=utility"];
      },
    });
    await expect(runReleaseHardeningGate(leaked.options)).rejects.toThrow(/process.*leak/iu);
    expect(leakInspections).toBe(101);
    expect(leakDelays).toBe(100);

    let malformedDelays = 0;
    let malformedInspections = 0;
    const invalidInspection = await harness({
      delay: async () => {
        malformedDelays += 1;
      },
      inspectProcesses: async () => {
        malformedInspections += 1;
        return undefined;
      },
    });
    await expect(runReleaseHardeningGate(invalidInspection.options)).rejects.toThrow(/inspection.*invalid/iu);
    expect(malformedInspections).toBe(1);
    expect(malformedDelays).toBe(0);

    const falseSuccess = await harness({
      run: async () => ({ exitCode: 0, stdout: "RELEASE_HARDENING_GATE_LOCAL_PASS phases=12" }),
    });
    const result = await runReleaseHardeningGate(falseSuccess.options);
    expect(result.local_status).toBe("LOCAL_FAIL");
    expect(result.phases).toHaveLength(1);
  });

  it("waits for closing owned processes while persistent leaks still fail closed", async () => {
    let inspections = 0;
    const closing = await harness({
      delay: async () => undefined,
      inspectProcesses: async () => ++inspections === 1
        ? ["onePix Helper --type=utility"]
        : [],
    });

    await expect(runReleaseHardeningGate(closing.options)).resolves.toMatchObject({
      local_status: "LOCAL_PASS",
    });
    expect(inspections).toBe(2);

    let finalPollDelays = 0;
    let finalPollInspections = 0;
    const finalPoll = await harness({
      delay: async () => {
        finalPollDelays += 1;
      },
      inspectProcesses: async () => ++finalPollInspections <= 100
        ? ["onePix Helper --type=utility"]
        : [],
    });
    await expect(runReleaseHardeningGate(finalPoll.options)).resolves.toMatchObject({
      local_status: "LOCAL_PASS",
    });
    expect(finalPollInspections).toBe(101);
    expect(finalPollDelays).toBe(100);
  });

  it("rechecks candidate identity and cleanliness after the process-exit grace", async () => {
    for (const kind of ["dirty", "changed"] as const) {
      let candidateInspections = 0;
      let processInspections = 0;
      const moved = await harness({
        delay: async () => undefined,
        inspectCandidate: async () => {
          candidateInspections += 1;
          return {
            candidate: kind === "changed" && candidateInspections === 3
              ? "b".repeat(40)
              : candidate,
            clean: !(kind === "dirty" && candidateInspections === 3),
          };
        },
        inspectProcesses: async () => ++processInspections === 1
          ? ["onePix Helper --type=utility"]
          : [],
      });

      await expect(runReleaseHardeningGate(moved.options)).rejects.toThrow(/changed|candidate/iu);
      expect(candidateInspections).toBe(3);
      expect(processInspections).toBe(2);
    }
  });

  it("stops on the first command failure and cannot leave partial final evidence", async () => {
    let calls = 0;
    const { options, root } = await harness({
      run: async () => ++calls === 4 ? 23 : 0,
    });
    const result = await runReleaseHardeningGate(options);
    expect(result.local_status).toBe("LOCAL_FAIL");
    expect(result.phases).toHaveLength(4);
    expect(result.phases.at(-1)).toMatchObject({ status: "FAIL" });
    const evidencePath = join(root, "test-results", "release-hardening", candidate, "local", "gate.json");
    expect(JSON.parse(await readFile(evidencePath, "utf8"))).toMatchObject({
      local_status: "LOCAL_FAIL",
    });
    await expect(access(`${evidencePath}.tmp`)).rejects.toThrow();
  });

  it("keeps the entrypoint to one literal success marker after all checks", async () => {
    const source = await readFile(
      resolve(import.meta.dirname, "../../scripts/run-release-hardening-gate.mjs"),
      "utf8",
    );
    expect(source.match(/RELEASE_HARDENING_GATE_LOCAL_PASS phases=12/gu)).toHaveLength(1);
    expect(source).not.toMatch(/RELEASE_HARDENING_GATE_LOCAL_FAIL|LOCAL_PASS.*catch/gu);
  });
});
