import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  createRecoveryObservation,
  createRecoveryReport,
  digestRecoveryFixture,
  RELEASE_HARDENING_RECOVERY_SCENARIO_IDS,
  parseRecoveryReport,
  writeRecoveryReport,
} from "../../scripts/quality/release-hardening/recovery-report.mjs";

const candidateSha = "a".repeat(40);
const temporaryRoots: string[] = [];

function passingObservation(
  scenarioId: (typeof RELEASE_HARDENING_RECOVERY_SCENARIO_IDS)[number],
  overrides: Record<string, unknown> = {},
) {
  const expectedRendererSurvival =
    scenarioId !== "post-checkpoint-app-exit" &&
    scenarioId !== "installer-interruption";
  return createRecoveryObservation({
    cleanup_status: "PASS",
    committed_data_readable: true,
    duplicate_paid_operation_identity: false,
    expected_renderer_survival: expectedRendererSurvival,
    explicit_resume: true,
    external_request_count: 0,
    fixture_sha256: digestRecoveryFixture({ scenario_id: scenarioId }),
    interrupted_terminal_count: 1,
    orphan_process_count: 0,
    paid_operation_count: 0,
    paid_operation_identities: [],
    raw_observations: [
      { check_id: `${scenarioId}.fault_observed`, result: true },
      { check_id: `${scenarioId}.resume_completed`, result: true },
    ],
    renderer_private_value_count: 0,
    renderer_survived: expectedRendererSurvival,
    scenario_id: scenarioId,
    support_status: "SUPPORTED",
    ...overrides,
  });
}

function passingReport() {
  return createRecoveryReport({
    candidate_sha: candidateSha,
    observations: RELEASE_HARDENING_RECOVERY_SCENARIO_IDS.map((scenarioId) =>
      passingObservation(scenarioId)
    ),
  });
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

describe("ReleaseHardening recovery report", () => {
  it("seals the exact required scenario inventory and candidate-bound summary", () => {
    const report = passingReport();

    expect(RELEASE_HARDENING_RECOVERY_SCENARIO_IDS).toEqual([
      "utility-exit",
      "render-worker-exit",
      "storage-enospc-eio",
      "provider-disconnect",
      "post-checkpoint-app-exit",
      "update-corruption-truncation",
      "installer-interruption",
      "quarantine-shutdown",
    ]);
    expect(report).toMatchObject({
      candidate_sha: candidateSha,
      schema_version: 1,
      summary: {
        local_status: "PASS",
        passed_scenarios: 8,
        scenario_count: 8,
        trusted_status: "TRUSTED_DEFERRED",
      },
    });
    expect(report.fixture_digests.map(({ scenario_id }) => scenario_id))
      .toEqual(RELEASE_HARDENING_RECOVERY_SCENARIO_IDS);
    expect(parseRecoveryReport(structuredClone(report))).toEqual(report);
  });

  it("rejects missing, duplicate, reordered, unsupported, and failed scenarios", () => {
    const observations = RELEASE_HARDENING_RECOVERY_SCENARIO_IDS.map((scenarioId) =>
      passingObservation(scenarioId)
    );

    expect(() => createRecoveryReport({
      candidate_sha: candidateSha,
      observations: observations.slice(1),
    })).toThrow(/scenario inventory/iu);
    expect(() => createRecoveryReport({
      candidate_sha: candidateSha,
      observations: [observations[0]!, ...observations.slice(0, -1)],
    })).toThrow(/scenario inventory/iu);
    expect(() => createRecoveryReport({
      candidate_sha: candidateSha,
      observations: [...observations].reverse(),
    })).toThrow(/scenario inventory/iu);
    expect(() => createRecoveryReport({
      candidate_sha: candidateSha,
      observations: observations.map((observation, index) =>
        index === 0
          ? passingObservation("utility-exit", { support_status: "UNSUPPORTED" })
          : observation
      ),
    })).toThrow(/supported/iu);
    expect(() => createRecoveryReport({
      candidate_sha: candidateSha,
      observations: observations.map((observation, index) =>
        index === 7
          ? passingObservation("quarantine-shutdown", { cleanup_status: "FAILED" })
          : observation
      ),
    })).toThrow(/cleanup/iu);
  });

  it.each([
    ["renderer survival", { renderer_survived: false }],
    ["interrupted terminal count", { interrupted_terminal_count: 2 }],
    ["explicit resume", { explicit_resume: false }],
    ["committed data", { committed_data_readable: false }],
    ["duplicate paid identity", { duplicate_paid_operation_identity: true }],
    ["external network", { external_request_count: 1 }],
    ["paid operation", { paid_operation_count: 1 }],
    ["Renderer private value", { renderer_private_value_count: 1 }],
    ["orphan process", { orphan_process_count: 1 }],
  ])("fails closed on an invalid %s observation", (_label, override) => {
    expect(() => passingObservation("utility-exit", override)).toThrow();
  });

  it("binds canonical raw observations and fixture bytes to stable digests", () => {
    const first = passingObservation("storage-enospc-eio");
    const second = passingObservation("storage-enospc-eio", {
      raw_observations: [...first.raw_observations].reverse(),
    });

    expect(first.raw_observations_sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(second.raw_observations_sha256).not.toBe(
      first.raw_observations_sha256,
    );
    expect(digestRecoveryFixture({ b: 2, a: 1 })).toBe(
      digestRecoveryFixture({ a: 1, b: 2 }),
    );
    expect(() => parseRecoveryReport({
      ...passingReport(),
      candidate_sha: "not-a-commit",
    })).toThrow(/candidate/iu);
  });

  it("writes deterministic canonical JSON atomically with mode 0600", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-release-hardening-recovery-report-"));
    temporaryRoots.push(root);
    const output = join(root, "nested", "recovery.json");
    const report = passingReport();

    await writeRecoveryReport(output, report);
    const first = await readFile(output, "utf8");
    await writeRecoveryReport(output, structuredClone(report));
    const second = await readFile(output, "utf8");

    expect(second).toBe(first);
    expect(first.endsWith("\n")).toBe(true);
    expect(JSON.parse(first)).toEqual(report);
    expect((await stat(output)).mode & 0o777).toBe(0o600);
  });
});
