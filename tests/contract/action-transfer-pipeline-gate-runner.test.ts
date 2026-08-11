import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error Executable gate runner intentionally has no declaration file.
import { ACTION_TRANSFER_PIPELINE_GATE_PHASES, runActionTransferPipelineGate } from "../../scripts/quality/action-transfer-pipeline/gate.mjs";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

describe("Action Transfer pipeline local gate runner", () => {
  it("runs the fixed local-only phases and writes candidate-bound evidence", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-action-transfer-pipeline-gate-"));
    roots.push(root);
    const evidencePath = join(root, "gate.json");
    const calls: string[][] = [];
    const candidate = "a".repeat(40);
    let tick = 0;

    const result = await runActionTransferPipelineGate({
      evidencePath,
      inspectCandidate: async () => ({ candidate, clean: true }),
      now: () => new Date(1_700_000_000_000 + tick++ * 1_000),
      repositoryRoot: root,
      run: async (command: string, args: readonly string[]) => {
        calls.push([command, ...args]);
        return 0;
      },
    });

    expect(calls).toEqual(ACTION_TRANSFER_PIPELINE_GATE_PHASES.map(
      ({ command, args }: { command: string; args: readonly string[] }) => [command, ...args],
    ));
    expect(calls.flat()).not.toContain("gh");
    expect(calls.map((call) => call.join(" ")).join("\n")).not.toMatch(
      /git\s+push|workflow[_ -]?dispatch/iu,
    );
    expect(ACTION_TRANSFER_PIPELINE_GATE_PHASES.map(({ id }: { id: string }) => id)).toEqual([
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
    expect(calls[10]).toEqual(["node", "scripts/run-action-transfer-pipeline-production-scan.mjs"]);
    expect(result.local_status).toBe("LOCAL_PASS");
    const evidence = JSON.parse(await readFile(evidencePath, "utf8"));
    expect(evidence).toMatchObject({
      candidate,
      gate: "action-transfer-pipeline",
      local_status: "LOCAL_PASS",
      schema_version: 1,
    });
    expect(evidence.phases).toHaveLength(ACTION_TRANSFER_PIPELINE_GATE_PHASES.length);
    expect(evidence.phases.every(({ status }: { status: string }) => status === "PASS"))
      .toBe(true);
    if (process.platform !== "win32") {
      expect((await stat(evidencePath)).mode & 0o777).toBe(0o600);
    }
  });

  it("stops after the first failed phase and persists the failure", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-action-transfer-pipeline-gate-"));
    roots.push(root);
    let calls = 0;

    const result = await runActionTransferPipelineGate({
      evidencePath: join(root, "gate.json"),
      inspectCandidate: async () => ({ candidate: "b".repeat(40), clean: true }),
      now: () => new Date("2026-08-04T00:00:00.000Z"),
      repositoryRoot: root,
      run: async () => ++calls === 3 ? 7 : 0,
    });

    expect(calls).toBe(3);
    expect(result.local_status).toBe("LOCAL_FAIL");
    expect(result.phases).toMatchObject([
      { status: "PASS" },
      { status: "PASS" },
      { exit_code: 7, status: "FAIL" },
    ]);
    expect(JSON.parse(await readFile(join(root, "gate.json"), "utf8")))
      .toMatchObject({ local_status: "LOCAL_FAIL" });
  });

  it("stops before production scan when current-target packaging fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-action-transfer-pipeline-gate-"));
    roots.push(root);
    const calls: string[][] = [];

    const result = await runActionTransferPipelineGate({
      evidencePath: join(root, "gate.json"),
      inspectCandidate: async () => ({ candidate: "e".repeat(40), clean: true }),
      now: () => new Date("2026-08-04T00:00:00.000Z"),
      repositoryRoot: root,
      run: async (command: string, args: readonly string[]) => {
        calls.push([command, ...args]);
        return command === "pnpm" && args[0] === "package:current" ? 23 : 0;
      },
    });

    expect(calls.at(-1)).toEqual(["pnpm", "package:current"]);
    expect(calls.some((call) =>
      call.join(" ") === "node scripts/run-action-transfer-pipeline-production-scan.mjs"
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

  it("rejects a dirty or malformed candidate before any phase", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-action-transfer-pipeline-gate-"));
    roots.push(root);
    let calls = 0;
    const run = async () => {
      calls += 1;
      return 0;
    };

    await expect(runActionTransferPipelineGate({
      inspectCandidate: async () => ({ candidate: "c".repeat(40), clean: false }),
      repositoryRoot: root,
      run,
    })).rejects.toThrow("clean committed candidate");
    await expect(runActionTransferPipelineGate({
      inspectCandidate: async () => ({ candidate: "not-a-commit", clean: true }),
      repositoryRoot: root,
      run,
    })).rejects.toThrow("candidate is invalid");
    expect(calls).toBe(0);
  });

  it("uses the Action Transfer pipeline candidate-scoped default evidence path", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-action-transfer-pipeline-gate-"));
    roots.push(root);
    const candidate = "d".repeat(40);

    await runActionTransferPipelineGate({
      inspectCandidate: async () => ({ candidate, clean: true }),
      now: () => new Date("2026-08-04T00:00:00.000Z"),
      repositoryRoot: root,
      run: async () => 0,
    });

    const evidencePath = join(
      root,
      "test-results",
      "action-transfer-pipeline",
      candidate,
      "local",
      "gate.json",
    );
    expect(JSON.parse(await readFile(evidencePath, "utf8")))
      .toMatchObject({ candidate, gate: "action-transfer-pipeline", local_status: "LOCAL_PASS" });
  });
});
