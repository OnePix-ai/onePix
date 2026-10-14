import { describe, expect, it } from "vitest";
import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

import {
  INTENTIONAL_ASSET_SECURITY_DIFFERENCES,
  assertRepeatedAssetCharacterization,
  compareAssetCharacterizations,
  createAssetCharacterizationGolden,
} from "../../scripts/quality/asset-pipeline/asset-characterization.mjs";
import { runAssetTypescriptCharacterization } from "../../scripts/quality/asset-pipeline/run-asset-typescript.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../..");

const securityModel = {
  legacy: {
    audio_concat: "shell_file_list",
    missing_resource: "skip_or_warn",
    provider_selection: "source_and_workflow_paths",
    scene_asset_reference: "absolute_path",
    tail_frame_reference: "mutable_task_path",
  },
  typescript: {
    audio_concat: "structured_media_job",
    missing_resource: "fail_closed_imported_resource",
    provider_selection: "snapshot_pinned_registry_selection",
    scene_asset_reference: "opaque_resource_id",
    tail_frame_reference: "owned_artifact",
  },
} as const;

function run(implementation: "legacy" | "typescript") {
  return {
    implementation,
    input: {
      assets: [
        { asset_id: "asset:image:1", display_name: "image.png", kind: "image" },
        { asset_id: "asset:video:2", display_name: "video.mp4", kind: "video" },
      ],
      intent: "Introduce the collection",
      target_duration_seconds: 10,
      title: "Collection",
    },
    output: {
      analyzed_assets: [
        { asset_id: "asset:image:1", description: "A bright cover", kind: "image" },
        {
          asset_id: "asset:video:2",
          description: "Video asset (analysis failed)",
          kind: "video",
        },
      ],
      duration_seconds: 4,
      frame_count: 3,
      pipeline: "asset-based@1.0.0",
      resolved_assets: ["asset:image:1", "asset:video:2", "asset:image:1"],
      title: "Collection",
      warnings: ["storyboard"],
    },
    safety: { network_calls: 0, paid_provider_calls: 0 },
    scenario_id: "asset.mixed",
    schema_version: 1 as const,
    security_model: securityModel[implementation],
    trace: [
      { operations: ["workspace.prepare", "analysis.image", "analysis.video.fallback"], stage: "setup_environment" },
      { operations: [], stage: "determine_title" },
      { operations: ["content.script"], stage: "generate_content" },
      { operations: ["match.exact", "match.display_name", "match.fallback"], stage: "plan_visuals" },
      { operations: [], stage: "initialize_storyboard" },
      { operations: ["speech", "concat_audio", "materialize", "compose"], stage: "produce_assets" },
      { operations: ["concat", "bgm.disabled", "probe"], stage: "post_production" },
      { operations: ["persistence.metadata", "persistence.storyboard.warning"], stage: "finalize" },
    ],
  };
}

describe("Asset pipeline AssetBased characterization comparator", () => {
  it("accepts only the five approved security differences", () => {
    const compared = compareAssetCharacterizations(run("legacy"), run("typescript"));

    expect(compared.output).toEqual(run("legacy").output);
    expect(compared.trace).toEqual(run("legacy").trace);
    expect(compared.security_differences).toEqual(
      INTENTIONAL_ASSET_SECURITY_DIFFERENCES,
    );
    expect(compared.safety).toEqual({ network_calls: 0, paid_provider_calls: 0 });
  });

  it("rejects an unapproved semantic difference", () => {
    const typescript = run("typescript");
    typescript.output.frame_count = 4;

    expect(() => compareAssetCharacterizations(run("legacy"), typescript))
      .toThrow(/unapproved.*output\.frame_count/iu);
  });

  it("rejects external or paid work in either offline run", () => {
    const legacy = run("legacy");
    legacy.safety.network_calls = 1;

    expect(() => compareAssetCharacterizations(legacy, run("typescript")))
      .toThrow(/zero network and paid-provider calls/iu);
  });

  it("requires byte-identical repeats and binds all golden fixtures", () => {
    const bytes = Buffer.from(`${JSON.stringify(run("legacy"))}\n`);
    expect(assertRepeatedAssetCharacterization("legacy", bytes, bytes)).toMatch(
      /^[0-9a-f]{64}$/u,
    );
    expect(() => assertRepeatedAssetCharacterization(
      "legacy",
      bytes,
      Buffer.from(`${JSON.stringify({ ...run("legacy"), changed: true })}\n`),
    )).toThrow(/legacy.*byte-identical/iu);

    const compared = compareAssetCharacterizations(run("legacy"), run("typescript"));
    const golden = createAssetCharacterizationGolden({
      compared,
      inputBytes: Buffer.from("{\"fixture\":true}\n"),
      legacyRepeatSha256: "a".repeat(64),
      typescriptRepeatSha256: "b".repeat(64),
    });

    expect(Object.keys(golden.files).sort()).toEqual([
      "asset-mixed.output.json",
      "asset-mixed.trace.json",
      "manifest.json",
      "security-differences.json",
    ]);
    expect(golden.manifest.fixtures).toMatchObject({
      input: { path: "asset-mixed.input.json" },
      output: { path: "asset-mixed.output.json" },
      security_differences: { path: "security-differences.json" },
      trace: { path: "asset-mixed.trace.json" },
    });
    expect(golden.manifest.runs).toEqual({
      legacy: { repeat_sha256: "a".repeat(64) },
      typescript: { repeat_sha256: "b".repeat(64) },
    });
  });
});

describe("Asset pipeline TypeScript AssetBased characterization", () => {
  it("refuses the historical missing scene source instead of silently choosing another asset", async () => {
    const input = JSON.parse(await readFile(resolve(repositoryRoot, "tests/fixtures/asset-pipeline/asset-mixed.input.json"), "utf8"));
    await expect(runAssetTypescriptCharacterization(input)).rejects.toMatchObject({ message: "AssetBased scene 3 asset reference is unavailable" });
  });

  it("runs the actual nine-stage pipeline twice with exact offline results", async () => {
    const input = JSON.parse(await readFile(
      resolve(repositoryRoot, "tests/fixtures/asset-pipeline/asset-mixed.input.json"),
      "utf8",
    ));
    input.script[2].asset_reference = input.assets[0].resource.id;
    const first = await runAssetTypescriptCharacterization(input);
    const second = await runAssetTypescriptCharacterization(input);

    expect(first).toEqual(second);
    expect(first.trace.map(({ stage }: { stage: string }) => stage)).toEqual([
      "setup_environment",
      "determine_title",
      "generate_content",
      "plan_visuals",
      "initialize_storyboard",
      "prepare_production",
      "produce_assets",
      "post_production",
      "finalize",
    ]);
    expect(first.output).toMatchObject({
      duration_seconds: 15,
      frame_count: 3,
      pipeline: "asset-based@1.0.0",
      resolved_assets: ["asset:image:1", "asset:video:2", "asset:image:1"],
      warnings: ["storyboard"],
    });
    expect(first.trace.find(({ stage }: { stage: string }) => stage === "prepare_production")?.operations).toEqual([
      { name: "production.prepare", status: "unavailable", shot_count: 3 },
      { name: "production.reconcile", status: "unavailable" },
    ]);
    expect(first.trace.find(({ stage }: { stage: string }) => stage === "produce_assets")?.operations[0]).toEqual({ name: "production.resolve", shot_count: 3 });
    expect(first.trace.find(({ stage }: { stage: string }) => stage === "post_production")?.operations).toEqual([{ name: "composition.publish", duration_seconds: 15 }]);
    expect(first.trace.find(({ stage }: { stage: string }) => stage === "finalize")?.operations).toEqual(expect.arrayContaining([{ name: "composition.verify" }]));
    expect(first.safety).toEqual({ network_calls: 0, paid_provider_calls: 0 });
  });

  it("publishes one local-only characterization command outside production", async () => {
    const entrypoint = resolve(repositoryRoot, "scripts/run-asset-pipeline-characterization.mjs");
    expect(existsSync(entrypoint)).toBe(true);
    const manifest = JSON.parse(await readFile(resolve(repositoryRoot, "package.json"), "utf8"));
    expect(manifest.scripts["asset-pipeline:characterize"]).toBe(
      "node scripts/run-asset-pipeline-characterization.mjs",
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
        expect(productionSource).not.toContain("run-asset-pipeline-characterization");
        expect(productionSource).not.toContain("run_asset_reference");
      }
    }
  });
});
