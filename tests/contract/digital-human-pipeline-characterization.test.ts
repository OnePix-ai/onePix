import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  DIGITAL_HUMAN_SCENARIO_IDS,
  INTENTIONAL_DIGITAL_HUMAN_SECURITY_DIFFERENCES,
  assertRepeatedDigitalHumanCharacterization,
  canonicalDigitalHumanCharacterizationJson,
  compareDigitalHumanCharacterizations,
  createDigitalHumanCharacterizationGolden,
} from "../../scripts/quality/digital-human-pipeline/digital-human-characterization.mjs";
import { runDigitalHumanTypescriptCharacterization } from
  "../../scripts/quality/digital-human-pipeline/run-digital-human-typescript.mjs";
import { runDigitalHumanPipelineCharacterization } from "../../scripts/run-digital-human-pipeline-characterization.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const fixtureRoot = resolve(repositoryRoot, "tests/fixtures/digital-human-pipeline");

function run(implementation: "legacy" | "typescript", scenarioId = "digital-human.product") {
  const product = scenarioId === "digital-human.product";
  return {
    audit: {
      network_calls: 0,
      operations: product
        ? ["text.generate", "image.generate", "speech.synthesize", "video.generate"]
        : ["speech.synthesize", "video.generate"],
      paid_provider_calls: 0,
    },
    implementation,
    input: {
      mode: product ? "product" : "custom",
      product_name: product ? "Product fixture" : "",
      script: product ? "" : "Custom fixture script",
    },
    output: {
      artifacts: {
        narration: "audio/narration.wav",
        presenter: "images/presenter.png",
        video: "video/final.mp4",
      },
      mode: product ? "product" : "custom",
      pipeline: "digital-human@1.0.0",
      presenter_source: product ? "composed" : "character",
      resolved_script: product
        ? "Introducing Product fixture."
        : "Custom fixture script",
      warnings: [],
    },
    scenario_id: scenarioId,
    schema_version: 1 as const,
    security_model: implementation === "legacy"
      ? {
          provider_paths: "branch_specific",
          publication: "mutable_output_paths",
          resource_identity: "filesystem_paths",
          role_input: "path_lists",
          product_operations: "combined_generation",
        }
      : {
          provider_paths: "unified_stage_order",
          publication: "verified_task_owned_artifacts",
          resource_identity: "opaque_task_resources",
          role_input: "single_resource_per_role",
          product_operations: "separate_text_and_image",
        },
    trace: [
      { operations: ["workspace.prepare"], stage: "setup_environment" },
      { operations: [product ? "text.generate" : "script.supplied"], stage: "resolve_script" },
      { operations: [product ? "image.generate" : "character.materialize"], stage: "compose_presenter" },
      { operations: ["speech.synthesize"], stage: "synthesize_speech" },
      { operations: ["video.generate"], stage: "generate_talking_video" },
      { operations: ["persistence.metadata"], stage: "finalize" },
    ],
  };
}

describe("Digital Human pipeline Digital Human characterization comparator", () => {
  it("pins the three legacy scenarios and five reviewed security differences", () => {
    expect(DIGITAL_HUMAN_SCENARIO_IDS).toEqual([
      "digital-human.character",
      "digital-human.custom",
      "digital-human.product",
    ]);
    expect(INTENTIONAL_DIGITAL_HUMAN_SECURITY_DIFFERENCES.map(({ id }) => id))
      .toEqual([
        "single-image-per-role",
        "opaque-task-resources",
        "separate-product-text-and-image-operations",
        "unified-direct-and-workflow-stage-order",
        "verified-task-owned-publication",
      ]);
  });

  it("accepts only exact semantics and zero-network zero-paid runs", () => {
    const compared = compareDigitalHumanCharacterizations(
      run("legacy"),
      run("typescript"),
    );
    expect(compared.output).toEqual(run("legacy").output);
    expect(compared.trace).toEqual(run("legacy").trace);
    expect(compared.audit).toMatchObject({
      network_calls: 0,
      paid_provider_calls: 0,
    });

    const changed = run("typescript");
    changed.output.resolved_script = "Changed narration";
    expect(() => compareDigitalHumanCharacterizations(run("legacy"), changed))
      .toThrow(/unapproved.*output\.resolved_script/iu);
    const unsafe = run("legacy");
    unsafe.audit.network_calls = 1;
    expect(() => compareDigitalHumanCharacterizations(unsafe, run("typescript")))
      .toThrow(/zero network and paid-provider calls/iu);
  });

  it("requires canonical byte-identical repeats and binds every fixture digest", () => {
    expect(canonicalDigitalHumanCharacterizationJson({ z: 1, a: { d: 2, b: 1 } }))
      .toBe('{\n  "a": {\n    "b": 1,\n    "d": 2\n  },\n  "z": 1\n}\n');
    const bytes = Buffer.from(canonicalDigitalHumanCharacterizationJson(run("legacy")));
    expect(assertRepeatedDigitalHumanCharacterization("legacy", bytes, bytes))
      .toMatch(/^[0-9a-f]{64}$/u);
    expect(() => assertRepeatedDigitalHumanCharacterization(
      "typescript",
      bytes,
      Buffer.from("{}\n"),
    )).toThrow(/typescript.*byte-identical/iu);

    const scenarios = DIGITAL_HUMAN_SCENARIO_IDS.map((id) => ({
      compared: compareDigitalHumanCharacterizations(run("legacy", id), run("typescript", id)),
      inputBytes: Buffer.from(`{"scenario_id":"${id}"}\n`),
      legacyRepeatSha256: "a".repeat(64),
      typescriptRepeatSha256: "b".repeat(64),
    }));
    const golden = createDigitalHumanCharacterizationGolden({ scenarios });
    expect(Object.keys(golden.files).sort()).toEqual([
      "digital-human-character.output.json",
      "digital-human-custom.output.json",
      "digital-human-product.output.json",
      "manifest.json",
      "security-differences.json",
    ]);
    expect(golden.manifest.scenarios.map(({ id }) => id)).toEqual(
      DIGITAL_HUMAN_SCENARIO_IDS,
    );
    expect(golden.manifest.network_calls).toBe(0);
    expect(golden.manifest.paid_provider_calls).toBe(0);
  });
});

describe("Digital Human pipeline TypeScript Digital Human characterization", () => {
  it("rejects a TypeScript run whose normalized input differs from the frozen legacy input", async () => {
    await expect(runDigitalHumanPipelineCharacterization({
      mapTypescriptResult: (
        typescript: Awaited<ReturnType<typeof runDigitalHumanTypescriptCharacterization>>,
      ) => ({
        ...typescript,
        input: { ...typescript.input, script: `${typescript.input.script} changed` },
      }),
    })).rejects.toThrow(/unapproved.*input\.script/iu);
  }, 15_000);

  it("runs the actual six-stage pipeline twice for all three offline scenarios", async () => {
    for (const scenarioId of DIGITAL_HUMAN_SCENARIO_IDS) {
      const slug = scenarioId.slice("digital-human.".length);
      const input = JSON.parse(await readFile(
        resolve(fixtureRoot, `digital-human-${slug}.input.json`),
        "utf8",
      ));
      const first = await runDigitalHumanTypescriptCharacterization(input);
      const second = await runDigitalHumanTypescriptCharacterization(input);
      expect(first).toEqual(second);
      expect(first.trace.map(({ stage }: { stage: string }) => stage)).toEqual([
        "setup_environment",
        "resolve_script",
        "compose_presenter",
        "synthesize_speech",
        "generate_talking_video",
        "finalize",
      ]);
      expect(first.audit).toMatchObject({ network_calls: 0, paid_provider_calls: 0 });
    }
  });

  it("publishes one local-only command and keeps characterization out of production", async () => {
    const entrypoint = resolve(repositoryRoot, "scripts/run-digital-human-pipeline-characterization.mjs");
    expect(existsSync(entrypoint)).toBe(true);
    const manifest = JSON.parse(await readFile(resolve(repositoryRoot, "package.json"), "utf8"));
    expect(manifest.scripts["digital-human-pipeline:characterize"]).toBe(
      "node scripts/run-digital-human-pipeline-characterization.mjs",
    );
    if (!existsSync(entrypoint)) return;
    const source = await readFile(entrypoint, "utf8");
    expect(source).not.toMatch(/\bgh\b|git\s+push|workflow[_ -]?dispatch/iu);
    expect(source).not.toMatch(/\.py\b|\bpython(?:3)?\b/iu);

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
        expect(productionSource).not.toContain("run-digital-human-pipeline-characterization");
        expect(productionSource).not.toContain("run-digital-human-python");
      }
    }
  });
});
