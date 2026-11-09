import {copyHistoricalProfile} from "../support/historical-profile.js";
import { inspectFullPipelineAudio } from "./full-pipeline-audio.js";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { build } from "vite";
import { bundleElectronFixture } from "../support/electron-fixture-launch.js";
import { fullPipelineVisualTimeouts } from "../support/full-pipeline-visual-timeouts.js";
import { visualFixtureTimeouts } from "../support/visual-fixture-timeouts.js";
const root = resolve(".");
const electron = createRequire(import.meta.url)("electron") as string;
const launch = promisify(execFile);
test("runs real standard and asset snapshot factories with actual text rendering and common composition", async ({}, info) => {
  test.setTimeout(fullPipelineVisualTimeouts.playwrightMs);
  const main = info.outputPath("main.cjs"), host = info.outputPath("host"), managed = info.outputPath("managed"), output = info.outputPath("output");
  await mkdir(managed, { recursive: true }); await mkdir(output, { recursive: true }); await buildHarness(main, host);
  const resultFile = join(output, "result.json");
  let failure: unknown;
  try { await launch(electron, ["--force-color-profile=srgb", main, resultFile, host, join(root, "resources"), output], { timeout: fullPipelineVisualTimeouts.childProcessMs, maxBuffer: 256 * 1024, env: { ...process.env, ONEPIX_FULL_PIPELINE_FIXTURE: "1", ONEPIX_VISUAL_MANAGED_ROOT: managed } }); } catch(error) { failure = error; }
  const result = JSON.parse(await readFile(resultFile, "utf8").catch(error => { throw failure ?? error; }));
  expect(result.fatal, String(failure ?? "")).toBeUndefined(); expect(failure).toBeUndefined();
  expect(result.fullPipeline.summaries.map((item: { kind: string }) => item.kind)).toEqual(["standard", "asset-based", "graphic", "approved", "asset-direct", "asset-approved"]);
  for (const item of result.fullPipeline.summaries) { expect(item.completed).toBe("completed"); expect(item.source_preserved).toBe(true); expect(item.document.brief.title).toBe("原作品标题"); expect(item.probe.streams).toEqual(expect.arrayContaining([expect.objectContaining({ codec_type: "video", width: 1080, height: 1920 })]));
    expect({ text: item.model_calls.after.textCalls - item.model_calls.before.textCalls, vision: item.model_calls.after.visionCalls - item.model_calls.before.visionCalls }).toEqual(item.kind.startsWith("asset") ? { text: 1, vision: 2 } : { text: 0, vision: 0 });
    if (["standard", "asset-based", "asset-direct", "asset-approved"].includes(item.kind)) {
      expect(item.document.shots).toHaveLength(2); expect(item.source_audio_preserved).toBe(true); expect(item.music_preserved).toBe(true);
      expect(item.document.audio_tracks).toEqual([expect.objectContaining({ role: "source", locked: true }), expect.objectContaining({ role: "music", locked: true })]);
      expect(item.document.audio_tracks[0].clips[0]).toMatchObject({ start_frame: 30, duration_frames: 30, gain: 0.6 });
      expect(item.document.audio_tracks[1].clips).toHaveLength(item.kind === "standard" ? 5 : 1);
      expect(item.probe.streams).toEqual(expect.arrayContaining([expect.objectContaining({ codec_type: "audio" })]));
    } else expect(item.document.audio_tracks).toEqual([]); }
  expect(result.fullPipeline.summaries.find((item: { kind: string }) => item.kind === "graphic")).toMatchObject({ origin: { kind: "creation" }, confirmations: 0 });
  expect(result.fullPipeline.summaries.find((item: { kind: string }) => item.kind === "approved")).toMatchObject({ origin: { kind: "creation" }, confirmations: 0, approval: { kind: "approved_plan", approval_id: "approval_factory_1" } });
  expect(result.fullPipeline.batch).toMatchObject({ origin: { kind: "creation" }, confirmations: 0, result: { items: [{ status: "succeeded" }] } });
  expect(result.fullPipeline.batch.model_calls.after).toEqual(result.fullPipeline.batch.model_calls.before);
  expect(result.fullPipeline.summaries.find((item: { kind: string }) => item.kind === "asset-direct")).toMatchObject({ origin: { kind: "creation" }, confirmations: 0, approval: { kind: "direct" } });
  expect(result.fullPipeline.summaries.find((item: { kind: string }) => item.kind === "asset-approved")).toMatchObject({ origin: { kind: "creation" }, confirmations: 0, approval: { kind: "approved_plan", approval_id: "approval_factory_1" } });
  expect(result.fullPipeline.repair.before_audio).toEqual(result.fullPipeline.repair.after_audio);
  expect(result.fullPipeline.repair.callsBefore).toEqual(result.fullPipeline.repair.callsAfter);
  const audio = await inspectFullPipelineAudio(root, output);
  await writeFile(join(output, "audio-evidence.json"), JSON.stringify(audio, null, 2));
  expect(audio.standard.first.sourceRatio).toBeLessThan(0.05);
  expect(audio.standard.first.musicRatio).toBeGreaterThan(0.24); expect(audio.standard.first.musicRatio).toBeLessThan(0.36);
  expect(audio.standard.second.sourceRatio).toBeGreaterThan(0.48); expect(audio.standard.second.sourceRatio).toBeLessThan(0.72);
  expect(audio.standard.second.musicRatio).toBeGreaterThan(0.24); expect(audio.standard.second.musicRatio).toBeLessThan(0.36);
  expect(audio.standard.loop.musicRatio).toBeGreaterThan(0.24); expect(audio.standard.loop.musicRatio).toBeLessThan(0.36);
  expect(audio.asset.first.musicRatio).toBeGreaterThan(0.24); expect(audio.asset.first.musicRatio).toBeLessThan(0.36);
  expect(audio.asset.afterTruncate.musicRatio).toBeLessThan(0.05);
  expect(audio.asset.second.musicRatio).toBeLessThan(0.05);
  expect(audio.asset.second.sourceRatio).toBeGreaterThan(0.48); expect(audio.asset.second.sourceRatio).toBeLessThan(0.72);
  expect(audio.repair.maxDifference).toBeLessThan(0.0001);
  const measurements = result.fullPipeline.captures.flatMap((capture: { measurements: unknown[] }) => capture.measurements);
  expect(measurements).toEqual(expect.arrayContaining([expect.objectContaining({ content: "山河 · 一素", visible: true, overflow: false }), expect.objectContaining({ content: "真实字幕", visible: true, overflow: false })]));
  expect(result.fullPipeline.textCalls).toBe(3); expect(result.fullPipeline.visionCalls).toBe(6);
  expect(result.diagnostics.network).toEqual([]); expect(result.diagnostics.protocol).toEqual([]);
});
async function buildHarness(main: string, host: string): Promise<void> {
  await Promise.all([
    bundleElectronFixture({
      entryPath: join(root, "tests/visual/fixtures/template-visual-electron-main.ts"),
      outputPath: main,
    }),
    build({
      configFile: false, logLevel: "silent", base: "./",
      root: join(root, "apps/desktop/src/render-window"),
      build: {
        outDir: host, emptyOutDir: true, assetsDir: ".", cssCodeSplit: false,
        rollupOptions: {
          input: join(root, "apps/desktop/src/render-window/index.html"),
          output: {
            entryFileNames: "host.js", chunkFileNames: "[name].js",
            assetFileNames: (asset) => asset.names.some((name) => name.endsWith(".css")) ? "host.css" : "[name][extname]",
          },
        },
      },
    }),
  ]);
}

import { inspectIndependentTracks } from "./full-pipeline-audio.js";
import { creationAdmissionIdentity } from "@onepix/agent-contracts";
import { compositionDigest } from "../../apps/desktop/src/utility/media/creation-composition-authority.js";
test("runs fix1 mixed narration animation and effects through original direct and approved factory owners", async ({}, info) => {
  test.setTimeout(visualFixtureTimeouts.playwrightMs);
  const replaySource = process.env.ONEPIX_FIX1_REUSE_OUTPUT;
  if(replaySource)test.skip(process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC!=="1","Explicit historical output diagnostic");
  const replayOutput=replaySource?await copyHistoricalProfile(replaySource,info.outputPath("replayed-output")):undefined;
  const main = info.outputPath("main.cjs"), host = info.outputPath("host"), managed = info.outputPath("managed"), output = replayOutput ?? info.outputPath("output");
  if (!replayOutput) { await mkdir(managed, { recursive: true }); await mkdir(output, { recursive: true }); await buildHarness(main, host); }
  const resultFile = join(output, "result.json");
  let failure: unknown;
  const { FORCE_COLOR: _force, NO_COLOR: _no, ...environment } = process.env;
  try { if (!replayOutput) await launch(electron, ["--force-color-profile=srgb", main, resultFile, host, join(root, "resources"), output], { timeout: visualFixtureTimeouts.childProcessMs, maxBuffer: 256 * 1024, env: { ...environment, ONEPIX_FULL_PIPELINE_FIXTURE: "1", ONEPIX_FULL_PIPELINE_FIX1: "1", ONEPIX_VISUAL_MANAGED_ROOT: managed } }); } catch (error) { failure = error; }
  const result = JSON.parse(await readFile(resultFile, "utf8").catch(error => { throw failure ?? error; }));
  expect(result.fatal, String(failure ?? "")).toBeUndefined(); expect(failure).toBeUndefined();
  expect(result.fullPipeline.summaries.map((item: { kind: string }) => item.kind)).toEqual(process.env.ONEPIX_FIX1_CASES?.split(",") ?? ["standard-fix1", "asset-direct", "asset-approved"]);
  const evidence = [];
  for (const item of result.fullPipeline.summaries) {
    expect(item.completed).toBe("completed"); expect(item.confirmations).toBe(0); expect(item.source_preserved).toBe(true);
    expect(item.admission.source.kind).toBe(item.kind === "asset-approved" ? "approved_plan" : "direct");
    if (item.kind === "asset-approved") expect(item.admission.document.continuity).toEqual({ schema_version: 1, requirements: [], visual_pins: [], voice_pins: [] });
    expect(item.snapshots.creation).toEqual({ operation_id: item.admission.operation_id, task_session_id: item.admission.task_session_id,
      admission_digest: compositionDigest(item.admission), identity_digest: compositionDigest(creationAdmissionIdentity(item.admission)),
      input_digest: compositionDigest(item.admission.request), source_kind: item.admission.source.kind });
    expect(item.admission.resources.map((proof: { ref: { kind: string } }) => proof.ref.kind).sort()).toEqual(["knowledge", "memory", "skill"]);
    expect(item.snapshots.resources).toEqual(expect.arrayContaining(item.admission.resources.map((proof: { ref: unknown }) => proof.ref)));
    expect(item.admission.models.map((model: { capability: string }) => model.capability).sort()).toEqual(["speech", "text", "video", "vision"]);
    expect(item.admission.provider_snapshot.id).toBe(item.snapshots.provider.id);
    expect(item.snapshots.models.map((model: { model_id: string }) => model.model_id).sort()).toEqual(item.kind === "standard-fix1" ? ["fixture-speech", "fixture-text"] : ["fixture-animation", "fixture-speech", "fixture-text"]);
    expect(item.execution.budget).toEqual(item.media_budget); expect(item.execution.document).toEqual(item.document);
    expect(item.execution.owner_digest).toBe(compositionDigest(item.owner_record));
    expect(item.media_budget.parent.digest).toBe(compositionDigest({ identity: item.owner_record.run, request: item.owner_record.request, checkpoint: item.checkpoint, document: item.document, workspace: { workspace: item.owner_record.workspace, root_digest: item.owner_record.workspace_root_digest }, creation: item.snapshots.creation }));
    expect(item.media_budget.parent.id).toBe(item.owner);
    expect(item.media_budget.composition.max_attempts).toBe(1);
    expect(item.admission.budget).toEqual({ max_calls: item.kind === "asset-approved" ? 3 : 8,
      max_cost_microunits: 0, cost_policy: { kind: "unknown_allowed" } });
    expect(item.document.audio_tracks.map((track: { role: string }) => track.role)).toEqual(item.kind === "standard-fix1"
      ? ["source", "narration", "music", "effect"] : ["narration", "source", "music", "effect"]);
    expect(item.document.audio_tracks[3]).toMatchObject({ id: "hits", locked: true, clips: [{ id: "hit_first", start_frame: 9, duration_frames: 9, source_in_frame: 3, gain: 0.4 }, { id: "hit_second", start_frame: 39, duration_frames: 9, source_in_frame: 6, gain: 0.4 }] });
    if (item.kind !== "standard-fix1") {
      expect(item.generationCalls).toHaveLength(1); expect(item.source_dependency_checks).toBe(true);
      const inventory = item.checkpoint.context.inventory;
      const animated = inventory.find((value: { operation: string }) => value.operation === "animated");
      const reference = inventory.find((value: { operation: string; frame_index: number }) => value.operation === "materialized" && value.frame_index === 1).artifact;
      const driving = inventory.find((value: { operation: string; frame_index: number }) => value.operation === "speech" && value.frame_index === 1).artifact;
      expect(item.generationCalls[0].inputs).toEqual([{ kind: "first_frame", resource: reference }, { kind: "driving_audio", resource: driving }]);
      expect(animated.generation_inputs).toEqual([reference, driving]);
      const generated = item.document.artifacts.find((value: { digest: string }) => value.digest === animated.artifact.digest);
      expect(generated.dependencies).toEqual(expect.arrayContaining([expect.objectContaining({ id: item.document.artifacts.find((value: { digest: string }) => value.digest === reference.digest).id }), expect.objectContaining({ id: item.document.artifacts.find((value: { digest: string }) => value.digest === driving.digest).id })]));
    }
    const audio = await inspectIndependentTracks(root, output, item.kind); evidence.push({ kind: item.kind, audio });
    for (const window of audio.windows) {
      expect(window.music).toBeGreaterThan(0.24); expect(window.music).toBeLessThan(0.36);
      expect(window.narration).toBeGreaterThan(0.8); expect(window.narration).toBeLessThan(1.2);
      if (window.start < 1) expect(window.source).toBeLessThan(0.05); else { expect(window.source).toBeGreaterThan(0.48); expect(window.source).toBeLessThan(0.72); }
      if (window.start === 0.4 || window.start === 1.4) { expect(window.effect).toBeGreaterThan(0.32); expect(window.effect).toBeLessThan(0.48); } else expect(window.effect).toBeLessThan(0.05);
    }
  }
  await writeFile(join(output, "independent-track-evidence.json"), JSON.stringify(evidence, null, 2));
  expect(result.fullPipeline.speechCalls).toHaveLength(result.fullPipeline.summaries.length * 2); expect(result.fullPipeline.generationCalls).toHaveLength(result.fullPipeline.summaries.filter((item: { kind: string }) => item.kind !== "standard-fix1").length);
  expect(result.diagnostics.network).toEqual([]); expect(result.diagnostics.protocol).toEqual([]);
});
