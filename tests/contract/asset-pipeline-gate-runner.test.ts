import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error Executable gate runner intentionally has no declaration file.
import { ASSET_PIPELINE_GATE_PHASES, runAssetPipelineGate } from "../../scripts/quality/asset-pipeline/gate.mjs";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

describe("Asset pipeline local gate runner", () => {
  it("runs the fixed local-only phases and writes a passing evidence summary", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-asset-pipeline-gate-"));
    roots.push(root);
    const calls: string[][] = [];
    const candidate = "a".repeat(40);
    let tick = 0;

    const result = await runAssetPipelineGate({
      evidencePath: join(root, "gate.json"),
      inspectCandidate: async () => ({ candidate, clean: true }),
      now: () => new Date(1_700_000_000_000 + tick++ * 1_000),
      repositoryRoot: root,
      run: async (command: string, args: readonly string[]) => {
        calls.push([command, ...args]);
        return 0;
      },
    });

    expect(calls).toEqual(ASSET_PIPELINE_GATE_PHASES.map(
      ({ command, args }: { command: string; args: readonly string[] }) => [command, ...args],
    ));
    expect(calls.flat()).not.toContain("gh");
    expect(calls.map((call) => call.join(" ")).join("\n")).not.toMatch(
      /git\s+push|workflow[_ -]?dispatch/iu,
    );
    expect(ASSET_PIPELINE_GATE_PHASES.map(({ id }: { id: string }) => id)).toEqual([
      "formatting",
      "typecheck",
      "full-vitest",
      "characterization-repeats",
      "media-fixtures",
      "templates",
      "build",
      "visual",
      "electron-e2e",
      "package-smoke",
      "production-scan",
      "pnpm-check",
    ]);
    expect(calls[9]).toEqual(["pnpm", "package:current"]);
    expect(calls[10]).toEqual(["node", "scripts/run-asset-pipeline-production-scan.mjs"]);
    expect(result.local_status).toBe("LOCAL_PASS");
    const evidence = JSON.parse(await readFile(join(root, "gate.json"), "utf8"));
    expect(evidence).toMatchObject({
      candidate,
      gate: "asset-pipeline",
      local_status: "LOCAL_PASS",
      schema_version: 1,
    });
    expect(evidence.phases).toHaveLength(ASSET_PIPELINE_GATE_PHASES.length);
    expect(evidence.phases.every(({ status }: { status: string }) => status === "PASS"))
      .toBe(true);
  });

  it("stops after the first failed phase and persists the failure", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-asset-pipeline-gate-"));
    roots.push(root);
    let calls = 0;

    const result = await runAssetPipelineGate({
      evidencePath: join(root, "gate.json"),
      inspectCandidate: async () => ({ candidate: "b".repeat(40), clean: true }),
      now: () => new Date("2026-08-03T00:00:00.000Z"),
      repositoryRoot: root,
      run: async () => ++calls === 2 ? 7 : 0,
    });

    expect(calls).toBe(2);
    expect(result.local_status).toBe("LOCAL_FAIL");
    expect(result.phases).toMatchObject([
      { status: "PASS" },
      { exit_code: 7, status: "FAIL" },
    ]);
    expect(JSON.parse(await readFile(join(root, "gate.json"), "utf8")))
      .toMatchObject({ local_status: "LOCAL_FAIL" });
  });

  it("stops before production scan when current-target packaging fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-asset-pipeline-gate-"));
    roots.push(root);
    const calls: string[][] = [];

    const result = await runAssetPipelineGate({
      evidencePath: join(root, "gate.json"),
      inspectCandidate: async () => ({ candidate: "e".repeat(40), clean: true }),
      now: () => new Date("2026-08-03T00:00:00.000Z"),
      repositoryRoot: root,
      run: async (command: string, args: readonly string[]) => {
        calls.push([command, ...args]);
        return command === "pnpm" && args[0] === "package:current" ? 23 : 0;
      },
    });

    expect(calls.at(-1)).toEqual(["pnpm", "package:current"]);
    expect(calls.some((call) =>
      call.join(" ") === "node scripts/run-asset-pipeline-production-scan.mjs"
    )).toBe(false);
    expect(result).toMatchObject({
      local_status: "LOCAL_FAIL",
      phases: expect.arrayContaining([{
        args: ["package:current"],
        command: "pnpm",
        duration_ms: 0,
        exit_code: 23,
        id: "package-smoke",
        status: "FAIL",
      }]),
    });
    expect(result.phases).toHaveLength(10);
  });

  it("rejects a dirty candidate before running any phase", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-asset-pipeline-gate-"));
    roots.push(root);
    let calls = 0;

    await expect(runAssetPipelineGate({
      inspectCandidate: async () => ({ candidate: "c".repeat(40), clean: false }),
      repositoryRoot: root,
      run: async () => {
        calls += 1;
        return 0;
      },
    })).rejects.toThrow("clean committed candidate");
    expect(calls).toBe(0);
  });

  it("uses the candidate-scoped default evidence path", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-asset-pipeline-gate-"));
    roots.push(root);
    const candidate = "d".repeat(40);

    await runAssetPipelineGate({
      inspectCandidate: async () => ({ candidate, clean: true }),
      now: () => new Date("2026-08-03T00:00:00.000Z"),
      repositoryRoot: root,
      run: async () => 0,
    });

    const evidencePath = join(
      root,
      "test-results",
      "asset-pipeline",
      candidate,
      "local",
      "gate.json",
    );
    expect(JSON.parse(await readFile(evidencePath, "utf8")))
      .toMatchObject({ candidate, local_status: "LOCAL_PASS" });
  });
});
