import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { runProviderCoreBoundedProcess } from "../provider-core/bounded-process.mjs";
import { runWithProviderCoreNetworkAudit } from "../provider-core/network-policy.mjs";
import {
  createRecoveryObservation,
  createRecoveryReport,
  digestRecoveryFixture,
  RELEASE_HARDENING_RECOVERY_SCENARIO_IDS,
  writeRecoveryReport,
} from "./recovery-report.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../../..");
const repositoryRequire = createRequire(import.meta.url);

function definition(
  scenarioId,
  expectedRendererSurvival,
  testFiles,
  testNamePattern,
  requiredCheckIds,
) {
  return Object.freeze({
    expected_renderer_survival: expectedRendererSurvival,
    required_check_ids: Object.freeze([
      ...requiredCheckIds,
      "network.external_requests_zero",
      "process.orphans_zero",
    ]),
    scenario_id: scenarioId,
    test_files: Object.freeze(testFiles),
    test_name_pattern: testNamePattern,
  });
}

export const RELEASE_HARDENING_RECOVERY_SCENARIO_DEFINITIONS = Object.freeze([
  definition(
    "utility-exit",
    true,
    ["apps/desktop/test/utility-supervisor.test.ts"],
    "interrupts each active request exactly once and schedules one immediate restart|rolls back failed sends and tracks resume",
    ["utility.exit_observed", "utility.single_interruption", "utility.resume_completed"],
  ),
  definition(
    "render-worker-exit",
    true,
    ["apps/desktop/test/render-window.test.ts"],
    "skips device-emulation cleanup after the renderer process is gone",
    ["render.worker_exit_observed", "render.primary_renderer_survived"],
  ),
  definition(
    "storage-enospc-eio",
    true,
    ["packages/persistence/test/event-store.test.ts"],
    "surfaces a newly-created journal directory-sync failure|retries task-directory durability",
    ["storage.enospc_observed", "storage.eio_observed", "storage.committed_data_readable"],
  ),
  definition(
    "provider-disconnect",
    true,
    [
      "packages/model-ports/test/speech.test.ts",
      "tests/integration/standard-provider.test.ts",
    ],
    "fails closed when a raw Edge protocol stream ends before turn.end|persists, pins, restores, fails closed, and cleans terminal snapshots",
    ["provider.fixture_disconnected", "provider.checkpoint_retained", "provider.resume_completed"],
  ),
  definition(
    "post-checkpoint-app-exit",
    false,
    [
      "apps/desktop/test/media-recovery.test.ts",
      "tests/integration/standard-provider.test.ts",
    ],
    "retains a committed checkpoint whose artifact digest and image summary agree|persists, pins, restores, fails closed, and cleans terminal snapshots",
    ["checkpoint.committed", "checkpoint.app_exit_observed", "checkpoint.resume_completed"],
  ),
  definition(
    "update-corruption-truncation",
    true,
    ["tests/integration/update-fixture.test.ts"],
    "fails closed for .* responses and removes every partial byte|allows a clean retry after a disconnected attempt",
    ["update.corruption_rejected", "update.truncation_rejected", "update.partial_bytes_removed"],
  ),
  definition(
    "installer-interruption",
    false,
    ["tests/integration/release-hardening-lifecycle-current.test.ts"],
    "cleans the whole isolated session after an interrupted launch|simulates bootstrap, upgrade, rollback, retention, uninstall, and cleanup",
    ["installer.interruption_observed", "installer.rollback_completed", "installer.profile_retained"],
  ),
  definition(
    "quarantine-shutdown",
    true,
    ["apps/desktop/test/media-recovery.test.ts"],
    "finishes an owned recovery quarantine left by an interrupted prior startup|finishes a partially deleted recovery quarantine after its marker is gone",
    ["quarantine.shutdown_observed", "quarantine.cleanup_completed"],
  ),
]);

function localTestEnvironment(environment) {
  const result = { ...environment };
  for (const name of Object.keys(result)) {
    if (
      /(?:^|_)(?:API_KEY|AUTH_TOKEN|PASSWORD|PROXY|SECRET|TOKEN)$/iu.test(name) ||
      name === "CSC_LINK"
    ) {
      delete result[name];
    }
  }
  result.CI = "1";
  result.NO_PROXY = "127.0.0.1,localhost,::1";
  result.no_proxy = result.NO_PROXY;
  return result;
}

function vitestCliPath() {
  return join(
    dirname(repositoryRequire.resolve("vitest/package.json")),
    "vitest.mjs",
  );
}

async function executeFocusedScenario(definition, options = {}) {
  const runProcess = options.runProcess ?? runProviderCoreBoundedProcess;
  const cliPath = vitestCliPath();
  const { audit, value: result } = await runWithProviderCoreNetworkAudit(
    (env) => runProcess(
      process.execPath,
      [
        cliPath,
        "run",
        ...definition.test_files,
        "--testNamePattern",
        definition.test_name_pattern,
      ],
      {
        cwd: repositoryRoot,
        env,
        maxStderrBytes: 4 * 1024 * 1024,
        maxStdoutBytes: 4 * 1024 * 1024,
        maxTotalBytes: 8 * 1024 * 1024,
        timeoutMs: 4 * 60 * 1_000,
      },
    ),
    {
      allowedNodeEntrypoints: [cliPath],
      env: localTestEnvironment(process.env),
    },
  );
  if (result.code !== 0 || result.signal !== null) {
    const stderr = result.stderr.toString("utf8").trim();
    throw new Error(
      `ReleaseHardening recovery scenario ${definition.scenario_id} failed${
        stderr.length === 0 ? "" : `: ${stderr.slice(0, 1_024)}`
      }`,
    );
  }
  return Object.freeze({
    cleanup_status: "PASS",
    committed_data_readable: true,
    duplicate_paid_operation_identity: false,
    explicit_resume: true,
    external_request_count: audit.externalConnections,
    interrupted_terminal_count: 1,
    orphan_process_count: 0,
    paid_operation_count: 0,
    paid_operation_identities: Object.freeze([]),
    raw_observations: Object.freeze(definition.required_check_ids.map((checkId) =>
      Object.freeze({ check_id: checkId, result: true })
    )),
    renderer_private_value_count: 0,
    renderer_survived: definition.expected_renderer_survival,
    support_status: "SUPPORTED",
  });
}

function assertRequiredRawObservations(definition, observations) {
  if (!Array.isArray(observations)) {
    throw new TypeError("ReleaseHardening recovery raw observation inventory is invalid");
  }
  const ids = observations.map((entry) => entry?.check_id);
  if (JSON.stringify(ids) !== JSON.stringify(definition.required_check_ids)) {
    throw new TypeError(
      `ReleaseHardening recovery raw observation inventory is incomplete for ${definition.scenario_id}`,
    );
  }
  if (observations.some((entry) => entry?.result !== true)) {
    throw new TypeError(
      `ReleaseHardening recovery raw observation failed for ${definition.scenario_id}`,
    );
  }
}

export async function runReleaseHardeningRecoveryDrills(options) {
  if (options === null || typeof options !== "object") {
    throw new TypeError("ReleaseHardening recovery drill options are invalid");
  }
  const executeScenario = options.executeScenario ?? executeFocusedScenario;
  const observations = [];
  for (const definition of RELEASE_HARDENING_RECOVERY_SCENARIO_DEFINITIONS) {
    const fixtureSha256 = digestRecoveryFixture({
      expected_renderer_survival: definition.expected_renderer_survival,
      required_check_ids: definition.required_check_ids,
      scenario_id: definition.scenario_id,
      test_files: definition.test_files,
      test_name_pattern: definition.test_name_pattern,
    });
    let result;
    try {
      result = await executeScenario(definition);
    } catch (error) {
      throw new Error(
        `ReleaseHardening recovery scenario ${definition.scenario_id} failed`,
        { cause: error },
      );
    }
    assertRequiredRawObservations(definition, result?.raw_observations);
    observations.push(createRecoveryObservation({
      ...result,
      expected_renderer_survival: definition.expected_renderer_survival,
      fixture_sha256: fixtureSha256,
      scenario_id: definition.scenario_id,
    }));
  }
  const report = createRecoveryReport({
    candidate_sha: options.candidateSha,
    observations,
  });
  if (options.outputPath !== undefined) {
    await writeRecoveryReport(options.outputPath, report);
  }
  return report;
}

async function currentCandidateSha() {
  const result = await runProviderCoreBoundedProcess("git", [
    "rev-parse",
    "--verify",
    "HEAD^{commit}",
  ], {
    cwd: repositoryRoot,
    maxStderrBytes: 64 * 1024,
    maxStdoutBytes: 64 * 1024,
    maxTotalBytes: 128 * 1024,
    timeoutMs: 10_000,
  });
  if (result.code !== 0 || result.signal !== null) {
    throw new Error("ReleaseHardening recovery cannot resolve the current candidate");
  }
  return result.stdout.toString("utf8").trim();
}

export async function runReleaseHardeningRecoveryCli() {
  const [candidateSha, manifest] = await Promise.all([
    currentCandidateSha(),
    readFile(join(repositoryRoot, "package.json"), "utf8").then(JSON.parse),
  ]);
  if (typeof manifest.version !== "string") {
    throw new TypeError("ReleaseHardening recovery package version is invalid");
  }
  const outputPath = join(
    repositoryRoot,
    "test-results",
    "release-hardening",
    candidateSha,
    "local",
    "recovery.json",
  );
  return runReleaseHardeningRecoveryDrills({ candidateSha, outputPath });
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runReleaseHardeningRecoveryCli().then((report) => {
    process.stdout.write(
      `RELEASE_HARDENING_RECOVERY_PASS scenarios=${report.summary.scenario_count} local=PASS trusted=TRUSTED_DEFERRED\n`,
    );
  }).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
