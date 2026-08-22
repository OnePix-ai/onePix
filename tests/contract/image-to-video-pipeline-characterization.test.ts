import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  IMAGE_TO_VIDEO_SCENARIO_IDS,
  INTENTIONAL_IMAGE_TO_VIDEO_SECURITY_DIFFERENCES,
  assertRepeatedImageToVideoCharacterization,
  canonicalImageToVideoCharacterizationJson,
  compareImageToVideoCharacterizations,
  createImageToVideoCharacterizationGolden,
} from "../../scripts/quality/image-to-video-pipeline/image-to-video-characterization.mjs";
import {
  projectImageToVideoRuntimeSelection,
  runImageToVideoTypescriptCharacterization,
} from
  "../../scripts/quality/image-to-video-pipeline/run-image-to-video-typescript.mjs";
import { runImageToVideoPipelineCharacterization } from "../../scripts/run-image-to-video-pipeline-characterization.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const fixtureRoot = resolve(repositoryRoot, "tests/fixtures/image-to-video-pipeline");
const selection = Object.freeze({
  model_id: "fixture-i2v",
  provider_id: "fixture",
});

function digest(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function run(implementation: "legacy" | "typescript") {
  return {
    audit: {
      network_calls: 0,
      paid_provider_calls: 0,
      video_generate: {
        capability: "first_frame_i2v",
        operation: "video.generate",
        resource_ids: ["resource:first"],
        selection,
      },
    },
    implementation,
    input: {
      image_count: 2,
      images: ["resource:first", "resource:ignored"],
      prompt: "Fixture motion",
      selection,
    },
    output: {
      first_image: "resource:first",
      ignored_image_count: 1,
      pipeline: "image-to-video@1.0.0",
      prompt: "Fixture motion",
      selected_image_count: 2,
      selection,
      video: "video/final.mp4",
      warnings: [],
    },
    scenario_id: "i2v.first-image-only",
    schema_version: 1 as const,
    security_model: implementation === "legacy"
      ? {
          capability_catalog: "configured_capability_names",
          first_image_disclosure: "implicit_first_image_only",
          publication: "mutable_output_paths",
          recovery: "process_local_generation",
          resource_identity: "filesystem_paths",
        }
      : {
          capability_catalog: "verified_semantic_i2v_catalog",
          first_image_disclosure: "explicit_first_image_disclosure",
          publication: "verified_task_owned_artifacts",
          recovery: "registered_external_task_recovery",
          resource_identity: "opaque_task_resources",
        },
    trace: [
      {
        operations: [
          "workspace.prepare",
          "image.validate:resource:first",
          "image.validate:resource:ignored",
        ],
        stage: "setup_environment",
      },
      {
        operations: ["capability.resolve:first_frame_i2v"],
        stage: "resolve_capability",
      },
      {
        operations: ["video.generate:resource:first"],
        stage: "generate_video",
      },
      {
        operations: ["video.publish"],
        stage: "verify_and_publish",
      },
      {
        operations: ["persistence.metadata"],
        stage: "finalize",
      },
    ],
  };
}

describe("Image-to-Video pipeline Image-to-Video characterization comparator", () => {
  it("pins first-only compatibility and five reviewed security differences", () => {
    expect(IMAGE_TO_VIDEO_SCENARIO_IDS).toEqual(["i2v.first-image-only"]);
    expect(INTENTIONAL_IMAGE_TO_VIDEO_SECURITY_DIFFERENCES.map(({ id }) => id))
      .toEqual([
        "explicit-first-image-disclosure",
        "opaque-task-resources",
        "verified-semantic-i2v-catalog",
        "registered-external-task-recovery",
        "verified-task-owned-publication",
      ]);
  });

  it("accepts only exact first-only semantics with zero network and paid calls", () => {
    const compared = compareImageToVideoCharacterizations(
      run("legacy"),
      run("typescript"),
    );
    expect(compared.output).toEqual(run("legacy").output);
    expect(compared.trace).toEqual(run("legacy").trace);
    expect(compared.audit).toMatchObject({
      network_calls: 0,
      paid_provider_calls: 0,
      video_generate: { resource_ids: ["resource:first"] },
    });

    const ignored = run("typescript");
    ignored.audit.video_generate.resource_ids.push("resource:ignored");
    expect(() => compareImageToVideoCharacterizations(run("legacy"), ignored))
      .toThrow(/unapproved.*audit\.video_generate\.resource_ids/iu);
    const unsafe = run("legacy");
    unsafe.audit.network_calls = 1;
    expect(() => compareImageToVideoCharacterizations(unsafe, run("typescript")))
      .toThrow(/zero network and paid-provider calls/iu);
  });

  it("requires canonical repeats and binds every reviewed fixture digest", async () => {
    expect(canonicalImageToVideoCharacterizationJson({ z: 1, a: { d: 2, b: 1 } }))
      .toBe('{\n  "a": {\n    "b": 1,\n    "d": 2\n  },\n  "z": 1\n}\n');
    const bytes = Buffer.from(canonicalImageToVideoCharacterizationJson(run("legacy")));
    expect(assertRepeatedImageToVideoCharacterization("legacy", bytes, bytes))
      .toMatch(/^[0-9a-f]{64}$/u);
    expect(() => assertRepeatedImageToVideoCharacterization(
      "typescript",
      bytes,
      Buffer.from("{}\n"),
    )).toThrow(/typescript.*byte-identical/iu);

    const inputBytes = Buffer.from('{"scenario_id":"i2v.first-image-only"}\n');
    const golden = createImageToVideoCharacterizationGolden({
      scenarios: [{
        compared: compareImageToVideoCharacterizations(
          run("legacy"),
          run("typescript"),
        ),
        inputBytes,
        legacyRepeatSha256: "a".repeat(64),
        typescriptRepeatSha256: "b".repeat(64),
      }],
    });
    expect(Object.keys(golden.files).sort()).toEqual([
      "i2v.first-image-only.output.json",
      "manifest.json",
      "security-differences.json",
    ]);
    expect(golden.manifest.scenarios.map(({ id }) => id)).toEqual(
      IMAGE_TO_VIDEO_SCENARIO_IDS,
    );
    expect(golden.manifest.network_calls).toBe(0);
    expect(golden.manifest.paid_provider_calls).toBe(0);

    for (const name of [
      "i2v.first-image-only.input.json",
      "i2v.first-image-only.output.json",
      "security-differences.json",
      "manifest.json",
    ]) {
      const bytesOnDisk = await readFile(resolve(fixtureRoot, name));
      expect(Buffer.from(canonicalImageToVideoCharacterizationJson(
        JSON.parse(bytesOnDisk.toString("utf8")),
      )).equals(bytesOnDisk)).toBe(true);
    }
    const manifest = JSON.parse(await readFile(
      resolve(fixtureRoot, "manifest.json"),
      "utf8",
    ));
    const scenario = manifest.scenarios[0];
    expect(scenario.id).toBe("i2v.first-image-only");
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

describe("Image-to-Video pipeline TypeScript Image-to-Video characterization", () => {
  it("rejects a runtime selection that is not the exact fixture capability", () => {
    expect(() => projectImageToVideoRuntimeSelection({
      ...selection,
      profile_id: "provider_profile_wrong",
    })).toThrow(/runtime selection/iu);
  });

  it("rejects a TypeScript run whose normalized input differs from the frozen legacy input", async () => {
    await expect(runImageToVideoPipelineCharacterization({
      mapTypescriptResult: (
        typescript: Awaited<ReturnType<typeof runImageToVideoTypescriptCharacterization>>,
      ) => ({
        ...typescript,
        input: { ...typescript.input, prompt: "Changed TypeScript prompt" },
      }),
    })).rejects.toThrow(/unapproved.*input\.prompt/iu);
  }, 60_000);

  it("runs the real five-stage pipeline twice with only the first image in generation", async () => {
    const input = JSON.parse(await readFile(
      resolve(fixtureRoot, "i2v.first-image-only.input.json"),
      "utf8",
    ));
    const first = await runImageToVideoTypescriptCharacterization(input);
    const second = await runImageToVideoTypescriptCharacterization(input);
    expect(first).toEqual(second);
    expect(first.input.images).toEqual(["resource:first", "resource:ignored"]);
    expect(first.audit.video_generate.resource_ids).toEqual(["resource:first"]);
    expect(JSON.stringify(first.audit.video_generate)).not.toContain("resource:ignored");
    expect(first.trace.map(({ stage }) => stage)).toEqual([
      "setup_environment",
      "resolve_capability",
      "generate_video",
      "verify_and_publish",
      "finalize",
    ]);
    expect(first.audit).toMatchObject({ network_calls: 0, paid_provider_calls: 0 });
  });

  it("publishes one local command and keeps Python characterization out of production", async () => {
    const entrypoint = resolve(repositoryRoot, "scripts/run-image-to-video-pipeline-characterization.mjs");
    expect(existsSync(entrypoint)).toBe(true);
    const manifest = JSON.parse(await readFile(resolve(repositoryRoot, "package.json"), "utf8"));
    expect(manifest.scripts["image-to-video-pipeline:characterize"]).toBe(
      "node scripts/run-image-to-video-pipeline-characterization.mjs",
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
        expect(productionSource).not.toContain("run-image-to-video-pipeline-characterization");
        expect(productionSource).not.toContain("run-image-to-video-python");
      }
    }
  });
});
