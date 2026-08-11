import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error Executable gate runner intentionally has no declaration file.
import { DIGITAL_HUMAN_PIPELINE_GATE_PHASES, runDigitalHumanPipelineGate } from "../../scripts/quality/digital-human-pipeline/gate.mjs";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

describe("Digital Human pipeline local gate runner", () => {
  it("runs the fixed local-only phases and writes candidate-bound evidence", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-digital-human-pipeline-gate-"));
    roots.push(root);
    const calls: string[][] = [];
    const candidate = "a".repeat(40);
    let tick = 0;

    const result = await runDigitalHumanPipelineGate({
      evidencePath: join(root, "gate.json"),
      inspectCandidate: async () => ({ candidate, clean: true }),
      now: () => new Date(1_700_000_000_000 + tick++ * 1_000),
      repositoryRoot: root,
      run: async (command: string, args: readonly string[]) => {
        calls.push([command, ...args]);
        return 0;
      },
    });

    expect(calls).toEqual(DIGITAL_HUMAN_PIPELINE_GATE_PHASES.map(
      ({ command, args }: { command: string; args: readonly string[] }) => [command, ...args],
    ));
    expect(calls.flat()).not.toContain("gh");
    expect(calls.map((call) => call.join(" ")).join("\n")).not.toMatch(
      /git\s+push|workflow[_ -]?dispatch/iu,
    );
    expect(DIGITAL_HUMAN_PIPELINE_GATE_PHASES.map(({ id }: { id: string }) => id)).toEqual([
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
    expect(calls[10]).toEqual(["node", "scripts/run-digital-human-pipeline-production-scan.mjs"]);
    expect(result.local_status).toBe("LOCAL_PASS");
    const evidence = JSON.parse(await readFile(join(root, "gate.json"), "utf8"));
    expect(evidence).toMatchObject({
      candidate,
      gate: "digital-human-pipeline",
      local_status: "LOCAL_PASS",
      schema_version: 1,
    });
    expect(evidence.phases).toHaveLength(DIGITAL_HUMAN_PIPELINE_GATE_PHASES.length);
    expect(evidence.phases.every(({ status }: { status: string }) => status === "PASS"))
      .toBe(true);
  });

  it("stops after the first failed phase and persists the failure", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-digital-human-pipeline-gate-"));
    roots.push(root);
    let calls = 0;

    const result = await runDigitalHumanPipelineGate({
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
    const root = await mkdtemp(join(tmpdir(), "onepix-digital-human-pipeline-gate-"));
    roots.push(root);
    const calls: string[][] = [];

    const result = await runDigitalHumanPipelineGate({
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
      call.join(" ") === "node scripts/run-digital-human-pipeline-production-scan.mjs"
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
    const root = await mkdtemp(join(tmpdir(), "onepix-digital-human-pipeline-gate-"));
    roots.push(root);
    let calls = 0;
    const run = async () => {
      calls += 1;
      return 0;
    };

    await expect(runDigitalHumanPipelineGate({
      inspectCandidate: async () => ({ candidate: "c".repeat(40), clean: false }),
      repositoryRoot: root,
      run,
    })).rejects.toThrow("clean committed candidate");
    await expect(runDigitalHumanPipelineGate({
      inspectCandidate: async () => ({ candidate: "not-a-commit", clean: true }),
      repositoryRoot: root,
      run,
    })).rejects.toThrow("candidate is invalid");
    expect(calls).toBe(0);
  });

  it("uses the Digital Human pipeline candidate-scoped default evidence path", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-digital-human-pipeline-gate-"));
    roots.push(root);
    const candidate = "d".repeat(40);

    await runDigitalHumanPipelineGate({
      inspectCandidate: async () => ({ candidate, clean: true }),
      now: () => new Date("2026-08-03T00:00:00.000Z"),
      repositoryRoot: root,
      run: async () => 0,
    });

    const evidencePath = join(
      root,
      "test-results",
      "digital-human-pipeline",
      candidate,
      "local",
      "gate.json",
    );
    expect(JSON.parse(await readFile(evidencePath, "utf8")))
      .toMatchObject({ candidate, gate: "digital-human-pipeline", local_status: "LOCAL_PASS" });
  });
});
