import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  RELEASE_HARDENING_RECOVERY_SCENARIO_DEFINITIONS,
  runReleaseHardeningRecoveryDrills,
} from "../../scripts/quality/release-hardening/recovery-drills.mjs";
import type {
  ReleaseHardeningRecoveryScenarioResult,
} from "../../scripts/quality/release-hardening/recovery-drills.mjs";
import {
  RELEASE_HARDENING_RECOVERY_SCENARIO_IDS,
  parseRecoveryReport,
} from "../../scripts/quality/release-hardening/recovery-report.mjs";

const candidateSha = "b".repeat(40);
const temporaryRoots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(temporaryRoots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

function resultFor(definition: (typeof RELEASE_HARDENING_RECOVERY_SCENARIO_DEFINITIONS)[number]) {
  return {
    cleanup_status: "PASS" as const,
    committed_data_readable: true,
    duplicate_paid_operation_identity: false,
    explicit_resume: true,
    external_request_count: 0,
    interrupted_terminal_count: 1,
    orphan_process_count: 0,
    paid_operation_count: 0,
    paid_operation_identities: [] as string[],
    raw_observations: definition.required_check_ids.map((checkId) => ({
      check_id: checkId,
      result: true,
    })),
    renderer_private_value_count: 0,
    renderer_survived: definition.expected_renderer_survival,
    support_status: "SUPPORTED" as const,
  };
}

describe("ReleaseHardening release recovery drills", () => {
  it("maps every required failure to existing local recovery verification", () => {
    expect(RELEASE_HARDENING_RECOVERY_SCENARIO_DEFINITIONS.map(({ scenario_id }) => scenario_id))
      .toEqual(RELEASE_HARDENING_RECOVERY_SCENARIO_IDS);
    for (const definition of RELEASE_HARDENING_RECOVERY_SCENARIO_DEFINITIONS) {
      expect(definition.test_files.length).toBeGreaterThan(0);
      expect(definition.test_files.every((path) => path.endsWith(".test.ts")))
        .toBe(true);
      expect(definition.test_name_pattern.length).toBeGreaterThan(4);
      expect(definition.required_check_ids.length).toBeGreaterThanOrEqual(2);
      expect(Object.isFrozen(definition)).toBe(true);
    }
    expect(
      RELEASE_HARDENING_RECOVERY_SCENARIO_DEFINITIONS.find(({ scenario_id }) =>
        scenario_id === "storage-enospc-eio"
      )?.required_check_ids,
    ).toEqual(expect.arrayContaining([
      "storage.enospc_observed",
      "storage.eio_observed",
    ]));
    expect(
      RELEASE_HARDENING_RECOVERY_SCENARIO_DEFINITIONS.find(({ scenario_id }) =>
        scenario_id === "update-corruption-truncation"
      )?.required_check_ids,
    ).toEqual(expect.arrayContaining([
      "update.corruption_rejected",
      "update.truncation_rejected",
    ]));
  });

  it("runs all scenarios, writes one candidate-bound report, and is repeatable", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-release-hardening-recovery-drills-"));
    temporaryRoots.push(root);
    const output = join(root, "recovery.json");
    const calls: string[] = [];
    const executeScenario = vi.fn(async (definition) => {
      calls.push(definition.scenario_id);
      return resultFor(definition);
    });

    const first = await runReleaseHardeningRecoveryDrills({
      candidateSha,
      executeScenario,
      outputPath: output,
    });
    const firstBytes = await readFile(output, "utf8");
    const second = await runReleaseHardeningRecoveryDrills({
      candidateSha,
      executeScenario,
      outputPath: output,
    });

    expect(calls).toEqual([...RELEASE_HARDENING_RECOVERY_SCENARIO_IDS, ...RELEASE_HARDENING_RECOVERY_SCENARIO_IDS]);
    expect(second).toEqual(first);
    expect(await readFile(output, "utf8")).toBe(firstBytes);
    expect(parseRecoveryReport(JSON.parse(firstBytes))).toEqual(first);
  });

  it.each([
    ["unsupported", { support_status: "UNSUPPORTED" }],
    ["cleanup failure", { cleanup_status: "FAILED" }],
    ["orphan", { orphan_process_count: 1 }],
    ["external request", { external_request_count: 1 }],
    ["paid request", { paid_operation_count: 1 }],
    ["Renderer disclosure", { renderer_private_value_count: 1 }],
    ["duplicate paid identity", { duplicate_paid_operation_identity: true }],
    ["missing resume", { explicit_resume: false }],
    ["missing committed data", { committed_data_readable: false }],
    ["duplicate interruption", { interrupted_terminal_count: 2 }],
  ])("does not write evidence after %s", async (_label, override) => {
    const root = await mkdtemp(join(tmpdir(), "onepix-release-hardening-recovery-fail-"));
    temporaryRoots.push(root);
    const output = join(root, "recovery.json");

    await expect(runReleaseHardeningRecoveryDrills({
      candidateSha,
      executeScenario: async (definition) => ({
        ...resultFor(definition),
        ...(definition.scenario_id === "utility-exit" ? override : {}),
      }) as ReleaseHardeningRecoveryScenarioResult,
      outputPath: output,
    })).rejects.toThrow();
    await expect(readFile(output, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("rejects incomplete raw checks before accepting a scenario", async () => {
    await expect(runReleaseHardeningRecoveryDrills({
      candidateSha,
      executeScenario: async (definition) => ({
        ...resultFor(definition),
        raw_observations: definition.scenario_id === "provider-disconnect"
          ? []
          : resultFor(definition).raw_observations,
      }),
    })).rejects.toThrow(/raw observation/iu);
  });
});
