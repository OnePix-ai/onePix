import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  ACTION_TRANSFER_SCENARIO_IDS,
  INTENTIONAL_ACTION_TRANSFER_SECURITY_DIFFERENCES,
  assertRepeatedActionTransferCharacterization,
  canonicalActionTransferCharacterizationJson,
  compareActionTransferCharacterizations,
  createActionTransferCharacterizationGolden,
  type ActionTransferCharacterizationRun,
} from "../../scripts/quality/action-transfer-pipeline/action-transfer-characterization.mjs";
import {
  projectActionTransferRuntimeSelection,
  runActionTransferTypescriptCharacterization,
} from
  "../../scripts/quality/action-transfer-pipeline/run-action-transfer-typescript.mjs";
import { runActionTransferPipelineCharacterization } from "../../scripts/run-action-transfer-pipeline-characterization.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const fixtureRoot = resolve(repositoryRoot, "tests/fixtures/action-transfer-pipeline");
const selection = Object.freeze({
  model_id: "fixture-action-transfer",
  provider_id: "fixture",
});

function digest(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function run(
  implementation: "legacy" | "typescript",
): ActionTransferCharacterizationRun {
  return {
    audit: {
      network_calls: 0,
      paid_provider_calls: 0,
      video_generate: {
        capability: "action_transfer",
        operation: "video.generate",
        provider_duration_seconds: 10,
        reference_window_seconds: 30,
        resource_ids: [
          "resource:reference-video",
          "resource:character-image",
        ],
        roles: ["first_clip", "reference_image"],
        selection,
      },
    },
    implementation,
    input: {
      character_image: "resource:character-image",
      declared_reference_duration_seconds: 30.9,
      prompt: "Match the reference dance",
      reference_video: "resource:reference-video",
      selection,
    },
    output: {
      character_image: "resource:character-image",
      pipeline: "action-transfer@1.0.0",
      prompt: "Match the reference dance",
      provider_duration_seconds: 10,
      reference_video: "resource:reference-video",
      reference_window_seconds: 30,
      selection,
      source: "direct",
      video: "video/final.mp4",
      warnings: [],
    },
    scenario_id: "action-transfer.duration-limit",
    schema_version: 1 as const,
    security_model: implementation === "legacy"
      ? {
          capability_catalog: "configured_action_transfer_ability",
          duration_source: "caller_supplied_duration",
          publication: "mutable_output_paths",
          recovery: "process_local_generation",
          resource_identity: "filesystem_paths",
          resource_selection: "pipeline_path_parameters",
        }
      : {
          capability_catalog: "verified_action_transfer_catalog",
          duration_source: "utility_owned_media_probe",
          publication: "verified_task_owned_artifacts",
          recovery: "registered_external_task_recovery",
          resource_identity: "opaque_task_resources",
          resource_selection: "single_resource_native_selection",
        },
    trace: [
      {
        operations: [
          "workspace.prepare",
          "inputs.inspect:resource:character-image:resource:reference-video:30",
        ],
        stage: "setup_environment",
      },
      {
        operations: ["capability.resolve:action_transfer:10"],
        stage: "resolve_capability",
      },
      {
        operations: [
          "video.generate:resource:reference-video:resource:character-image:10",
        ],
        stage: "generate_video",
      },
      { operations: ["video.publish"], stage: "verify_and_publish" },
      { operations: ["persistence.metadata"], stage: "finalize" },
    ],
  };
}

describe("Action Transfer pipeline Action Transfer characterization comparator", () => {
  it("pins the duration-limit scenario and six reviewed security differences", () => {
    expect(ACTION_TRANSFER_SCENARIO_IDS).toEqual([
      "action-transfer.duration-limit",
    ]);
    expect(INTENTIONAL_ACTION_TRANSFER_SECURITY_DIFFERENCES.map(({ id }) => id))
      .toEqual([
        "single-resource-native-selection",
        "utility-owned-media-probe",
        "opaque-task-resources",
        "verified-action-transfer-catalog",
        "registered-external-task-recovery",
        "verified-task-owned-publication",
      ]);
  });

  it("accepts only exact duration and semantic resource audits with no external calls", () => {
    const compared = compareActionTransferCharacterizations(
      run("legacy"),
      run("typescript"),
    );
    expect(compared.output).toEqual(run("legacy").output);
    expect(compared.trace).toEqual(run("legacy").trace);
    expect(compared.audit).toMatchObject({
      network_calls: 0,
      paid_provider_calls: 0,
      video_generate: {
        provider_duration_seconds: 10,
        reference_window_seconds: 30,
        resource_ids: [
          "resource:reference-video",
          "resource:character-image",
        ],
      },
    });

    const reversed = run("typescript");
    reversed.audit.video_generate.resource_ids.reverse();
    expect(() => compareActionTransferCharacterizations(run("legacy"), reversed))
      .toThrow(/unapproved.*audit\.video_generate\.resource_ids/iu);
    const unsafe = run("legacy");
    unsafe.audit.paid_provider_calls = 1;
    expect(() => compareActionTransferCharacterizations(unsafe, run("typescript")))
      .toThrow(/zero network and paid-provider calls/iu);
  });

  it("requires canonical repeats and binds every reviewed fixture digest", async () => {
    expect(canonicalActionTransferCharacterizationJson({ z: 1, a: { d: 2, b: 1 } }))
      .toBe('{\n  "a": {\n    "b": 1,\n    "d": 2\n  },\n  "z": 1\n}\n');
    const bytes = Buffer.from(canonicalActionTransferCharacterizationJson(run("legacy")));
    expect(assertRepeatedActionTransferCharacterization("legacy", bytes, bytes))
      .toMatch(/^[0-9a-f]{64}$/u);
    expect(() => assertRepeatedActionTransferCharacterization(
      "typescript",
      bytes,
      Buffer.from("{}\n"),
    )).toThrow(/typescript.*byte-identical/iu);

    const inputBytes = Buffer.from(
      '{"scenario_id":"action-transfer.duration-limit"}\n',
    );
    const golden = createActionTransferCharacterizationGolden({
      scenarios: [{
        compared: compareActionTransferCharacterizations(
          run("legacy"),
          run("typescript"),
        ),
        inputBytes,
        legacyRepeatSha256: "a".repeat(64),
        typescriptRepeatSha256: "b".repeat(64),
      }],
    });
    expect(Object.keys(golden.files).sort()).toEqual([
      "action-transfer.duration-limit.output.json",
      "manifest.json",
      "security-differences.json",
    ]);
    expect(golden.manifest.scenarios.map(({ id }) => id)).toEqual(
      ACTION_TRANSFER_SCENARIO_IDS,
    );
    expect(golden.manifest.network_calls).toBe(0);
    expect(golden.manifest.paid_provider_calls).toBe(0);

    for (const name of [
      "action-transfer.duration-limit.input.json",
      "action-transfer.duration-limit.output.json",
      "security-differences.json",
      "manifest.json",
    ]) {
      const bytesOnDisk = await readFile(resolve(fixtureRoot, name));
      expect(Buffer.from(canonicalActionTransferCharacterizationJson(
        JSON.parse(bytesOnDisk.toString("utf8")),
      )).equals(bytesOnDisk)).toBe(true);
    }
    const manifest = JSON.parse(await readFile(
      resolve(fixtureRoot, "manifest.json"),
      "utf8",
    ));
    expect(manifest.scenarios.map(({ id }: { id: string }) => id)).toEqual([
      "action-transfer.duration-limit",
    ]);
    const scenario = manifest.scenarios[0];
    expect(scenario.input.sha256).toBe(digest(await readFile(
      resolve(fixtureRoot, scenario.input.path),
    )));
    expect(scenario.output.sha256).toBe(digest(await readFile(
      resolve(fixtureRoot, scenario.output.path),
    )));
    expect(manifest.security_differences.sha256).toBe(digest(await readFile(
      resolve(fixtureRoot, manifest.security_differences.path),
    )));
  });
});

describe("Action Transfer pipeline TypeScript Action Transfer characterization", () => {
  it("rejects a runtime selection that is not the exact fixture capability", () => {
    expect(() => projectActionTransferRuntimeSelection({
      ...selection,
      profile_id: "provider_profile_wrong",
    })).toThrow(/runtime selection/iu);
  });

  it("rejects a TypeScript run whose normalized input differs from the frozen legacy input", async () => {
    await expect(runActionTransferPipelineCharacterization({
      mapTypescriptResult: (
        typescript: Awaited<ReturnType<typeof runActionTransferTypescriptCharacterization>>,
      ) => ({
        ...typescript,
        input: { ...typescript.input, prompt: "Changed TypeScript prompt" },
      }),
    })).rejects.toThrow(/unapproved.*input\.prompt/iu);
  }, 60_000);

  it("runs the real five-stage pipeline twice with exact dual-duration semantics", async () => {
    const input = JSON.parse(await readFile(
      resolve(fixtureRoot, "action-transfer.duration-limit.input.json"),
      "utf8",
    ));
    const first = await runActionTransferTypescriptCharacterization(input);
    const second = await runActionTransferTypescriptCharacterization(input);
    expect(first).toEqual(second);
    expect(first.output).toMatchObject({
      provider_duration_seconds: 10,
      reference_window_seconds: 30,
    });
    expect(first.audit.video_generate.resource_ids).toEqual([
      "resource:reference-video",
      "resource:character-image",
    ]);
    expect(first.trace.map(({ stage }: { stage: string }) => stage)).toEqual([
      "setup_environment",
      "resolve_capability",
      "generate_video",
      "verify_and_publish",
      "finalize",
    ]);
    expect(first.audit).toMatchObject({ network_calls: 0, paid_provider_calls: 0 });
  });

  it("publishes one local command and keeps Python characterization out of production", async () => {
    const entrypoint = resolve(repositoryRoot, "scripts/run-action-transfer-pipeline-characterization.mjs");
    expect(existsSync(entrypoint)).toBe(true);
    const manifest = JSON.parse(await readFile(resolve(repositoryRoot, "package.json"), "utf8"));
    expect(manifest.scripts["action-transfer-pipeline:characterize"]).toBe(
      "node scripts/run-action-transfer-pipeline-characterization.mjs",
    );
    if (!existsSync(entrypoint)) return;
    const source = await readFile(entrypoint, "utf8");
    expect(source).not.toMatch(/\bgh\b|git\s+push|workflow[_ -]?dispatch/iu);
    expect(source).not.toMatch(/\.py\b|\bpython(?:3)?\b/iu);
    expect(source).toMatch(/API_KEY\|ACCESS_TOKEN\|AUTH_TOKEN\|PASSWORD\|SECRET/iu);

    const packageDirectories = (await readdir(resolve(repositoryRoot, "packages"), {
      withFileTypes: true,
    })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    const sourceRoots = [
      "apps/desktop/src",
      ...packageDirectories.map((directory) => `packages/${directory}/src`),
    ].filter((path) => existsSync(resolve(repositoryRoot, path)));
    for (const path of sourceRoots) {
      const productionFiles = await readdir(resolve(repositoryRoot, path), { recursive: true });
      for (const file of productionFiles.filter((name) => /\.[cm]?[jt]sx?$/u.test(name))) {
        const productionSource = await readFile(resolve(repositoryRoot, path, file), "utf8");
        expect(productionSource).not.toContain("run-action-transfer-pipeline-characterization");
        expect(productionSource).not.toContain("run-action-transfer-python");
      }
    }
  });
});
