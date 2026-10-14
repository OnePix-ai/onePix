import { createHash } from "node:crypto";
import { readFileSync, statSync, readdirSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { canonicalCreationValue, pipelineRunCompositionRecordSchema } from "@onepix/application";
import { standardContextSchema, pipelineProductionDraft } from "@onepix/pipelines";
import { createStoryboardSource, FfmpegMediaExecutor } from "@onepix/media/node";
import { FilePipelineRunCompositionStore, FsArtifactStore, FsCheckpointStore, FsTaskStore, FsTaskWorkspaceStore } from "@onepix/persistence";
import { PNG } from "pngjs";
import type { PipelineCheckpointV1 } from "@onepix/domain";
import { DesktopProductionPhaseService } from "../packages/node-engine/src/internal/utility/composition/production-phase.js";
import { compositionDigest } from "../packages/node-engine/src/internal/utility/media/creation-composition-authority.js";

// Explicit local original diagnostic; normal regressions below have no retained
// test-results dependency and independently register their own task/root identity.
const originalDiagnostic = process.env.ONEPIX_RECIPE_ORIGINAL_DIAGNOSTIC === "1";
const provenance = originalDiagnostic ? (() => {
  const bytes = readFileSync(new URL("./fixtures/product-entry/interactive10-recipe-provenance.json", import.meta.url));
  expect(hash(bytes)).toBe("b9ef3be7a8272098d8590ab419451bbe2825dd0c7a82ebd985265ca77179f539");
  return JSON.parse(bytes.toString());
})() : undefined;
function original(name: string) {
  if (!provenance) throw Error("explicit_original_diagnostic_required");
  const source = provenance.sources[name], bytes = readFileSync(source.path);
  expect({ bytes: bytes.length, mode: `0o${(statSync(source.path).mode & 0o777).toString(8)}`, sha256: hash(bytes) }).toEqual({ bytes: source.bytes, mode: source.mode, sha256: source.sha256 });
  return JSON.parse(bytes.toString());
}
function inventory(path: string): { path: string; bytes: number; mode: number; sha256: string }[] {
  return readdirSync(path, { withFileTypes: true }).flatMap(row => {
    const child = join(path, row.name);
    return row.isDirectory() ? inventory(child) : row.isFile() ? [{ path: child, bytes: statSync(child).size, mode: statSync(child).mode, sha256: hash(readFileSync(child)) }] : [];
  });
}
function hash(bytes: Uint8Array) { return createHash("sha256").update(bytes).digest("hex"); }

it.runIf(originalDiagnostic)("retains the original prepared first-shot recipe at the real storyboard owner/compiler seam", async () => {
  const before = inventory(provenance.original_root);
  const storyboard = pipelineRunCompositionRecordSchema.parse(original("storyboard").record);
  const final = pipelineRunCompositionRecordSchema.parse(original("final").record);
  const parent = original("parent").record, sample = original("sample"), script = original("script"), review = original("review");
  const context = standardContextSchema.parse(storyboard.checkpoint.context);
  expect(storyboard.request).toEqual(parent.request);
  expect(final.request).toEqual(parent.request);
  expect(context.input).toEqual(parent.request.input);
  expect(context.prepared_recipes).toHaveLength(1);
  const prepared = context.prepared_recipes![0]!;
  expect(prepared.target_shot_id).toBe("brand_source");
  expect(prepared.recipe).toMatchObject({ caption: "Verify the original source date.", title: "Original source", policy: "caption-recipe-v1", layout: { id: "video-caption" }, bundle: parent.request.input.authoring.shots[0].recipe.bundle });
  expect(script.creation_document).toEqual(parent.document);
  expect(parent.document.shots).toEqual([]);
  expect(review.creation_document).toEqual(storyboard.document);
  expect(review.creation.pending_review).toMatchObject({ stage: "rough_cut", document_revision: storyboard.document.revision });
  expect(review.creation_document.shots[0].locked).toEqual({ visual: false, caption: false, duration: false });
  expect(storyboard.workspace_root_digest).toBe(final.workspace_root_digest);
  const firstScene = original("scene_first"), secondScene = original("scene_second");
  expect([firstScene, secondScene].map(row => row.scene.shot_id)).toEqual(["brand_source", "source_followup"]);
  expect([firstScene, secondScene].map(row => row.work.digest)).toEqual([final.document_digest, final.document_digest]);

  const evidenceParent = resolve("test-results/native-evidence");
  mkdirSync(evidenceParent, { recursive: true });
  const root = mkdtempSync(join(evidenceParent, "product-entry-recipe-original-"));
  const taskRoot = resolve(provenance.original_root, "profile/home/.onepix/data/tasks", storyboard.run.task_id);
  const effect = vi.fn(() => { throw Error("diagnostic_effect_forbidden"); });
  const boundary = vi.fn(() => { throw Error("controlled_original_owner_boundary"); });
  const records = original("artifacts").artifacts;
  // No new native probe: replay the exact retained source probe at this external
  // seam, while the actual owner and shared compiler run unmodified.
  const native = vi.spyOn(FfmpegMediaExecutor.prototype, "execute").mockImplementation(async job => {
    expect(job).toMatchObject({ kind: "probe", operation: "collect_stable_probe", inspection: "composition" });
    if (!("media" in job)) throw Error("diagnostic_native_effect_forbidden");
    const source = storyboard.sources.find(row => canonicalCreationValue(row.artifact) === canonicalCreationValue(job.media));
    if (!source) throw Error("diagnostic_original_probe_unavailable");
    return { kind: "composition-source", evidence: source.evidence } as never;
  });
  let admitted: unknown;
  try {
    const service = new DesktopProductionPhaseService({ root, tasksRoot: resolve(taskRoot, ".."), utilityRoot: root,
      checkpoints: { load: async () => storyboard.checkpoint, save: effect, remove: effect },
      tasks: { loadRun: async () => sample.run.value }, workspaces: { load: async () => original("workspace") },
      creationAuthority: { resolveProducerOwner: async () => ({ parent, run: sample.run.value }) },
      artifacts: { list: async () => records, get: async (_task: string, path: string) => readFileSync(join(taskRoot, path)), put: effect },
      resources: { putJson: boundary, resolve: effect }, composition: { compose: effect }, runtime: effect,
    } as never);
    await expect(service.prepare(pipelineProductionDraft("standard", context), new AbortController().signal)).rejects.toThrow("controlled_original_owner_boundary");
    admitted = await new FilePipelineRunCompositionStore(root).get(storyboard.id);
    const owner = pipelineRunCompositionRecordSchema.parse(admitted);
    expect(owner.workspace_root_digest).toBe(storyboard.workspace_root_digest);
    expect(owner.checkpoint).toEqual(storyboard.checkpoint);
    expect(owner.run).toEqual(storyboard.run);
    expect(owner.request_digest).toBe(compositionDigest(parent.request));
    expect(owner.document.id).toBe(parent.document.id);
    expect(owner.document.revision).toBe(parent.document.revision + 1);
    expect(owner.document.artifacts.find(row => row.id === "entry_script")).toEqual(parent.document.artifacts[0]);
    expect(owner.document.resource_bindings).toEqual(storyboard.document.resource_bindings);
    expect(effect).not.toHaveBeenCalled();
    expect(native).toHaveBeenCalledTimes(1);
    expect(boundary).toHaveBeenCalledTimes(1);
    expect(owner.document.shots[0]).toMatchObject({ id: "brand_source", caption: prepared.recipe.caption, recipe: prepared.recipe });
    expect(owner.document.shots[1]).not.toHaveProperty("recipe");
    expect(owner.document.shots[1]?.caption).toBe(context.storyboard!.frames[1]!.narration);
  } finally {
    const sourceProbeReplayCalls = native.mock.calls.length;
    native.mockRestore();
    const after = inventory(provenance.original_root);
    writeFileSync(join(root, "diagnostic.json"), JSON.stringify({ boundary: "Actual original task path/inode, checkpoint, request and preserved source probe; new diagnostic owner only. No generation/materialization/render/native operation and no original write. Not original UI completion.", original_before: before, original_after: after, unchanged: canonicalCreationValue(before) === canonicalCreationValue(after), admitted, effectCalls: effect.mock.calls.length, sourceProbeReplayCalls, boundaryCalls: boundary.mock.calls.length }, null, 2));
    expect(after).toEqual(before);
  }
});

it.each(["per-shot", "global", "automatic"] as const)("prepares %s authoring in an independently registered task before review", async mode => {
  const seed = JSON.parse(readFileSync(new URL("./fixtures/product-entry/recipe-owner-context.json", import.meta.url), "utf8"));
  const selected = seed.prepared_recipes[0];
  if (mode === "global") {
    seed.input.authoring.recipe = seed.input.authoring.shots[0].recipe;
    delete seed.input.authoring.shots[0].recipe;
    selected.target_shot_id = null;
  } else if (mode === "automatic") {
    delete seed.input.authoring.shots[0].recipe;
    delete seed.prepared_recipes;
  }
  const context = standardContextSchema.parse(seed), taskId = context.task_id;
  const parent = resolve("test-results/native-evidence");mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, "product-entry-recipe-isolated-")), tasksRoot = join(root, "tasks"), ownerRoot = join(root, "owners");
  const clock = { now: () => new Date("2026-10-07T00:00:00.000Z") };
  const tasks = new FsTaskStore(tasksRoot), workspaces = new FsTaskWorkspaceStore(tasksRoot), checkpoints = new FsCheckpointStore(tasksRoot), artifacts = new FsArtifactStore(tasksRoot, clock);
  const request = { schema_version: 1 as const, pipeline_id: "standard", pipeline_version: "1.0.0", input: context.input };
  const run = { schema_version: 1 as const, task_id: taskId, pipeline_id: "standard", pipeline_version: "1.0.0", provider_invocation_scope: "direct" as const, origin: { kind: "standalone" as const }, status: "running" as const, created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() };
  const checkpoint = { schema_version: 1 as const, task_id: taskId, pipeline_id: "standard", pipeline_version: "1.0.0", completed_stage: "initialize_storyboard" as const, next_stage: "prepare_production" as const, context: JSON.parse(JSON.stringify(context)), external_task_refs: {}, request_sha256: compositionDigest(request), original_request: request, updated_at: clock.now().toISOString() };
  await workspaces.create({ schema_version: 1, task_id: taskId, output_policy: "global", display_title: "Isolated recipe regression", created_at: run.created_at, updated_at: run.updated_at });
  // The same literal request already passes FsCheckpointStore's runtime JSON
  // schema; its TypeScript input type includes optional undefined properties.
  await tasks.saveRun(run);await checkpoints.save(checkpoint as unknown as PipelineCheckpointV1);
  const identity = { task_id: taskId, created_at: run.created_at, pipeline_id: "standard", pipeline_version: "1.0.0", provider_invocation_scope: "direct", origin: run.origin }, phaseId = `phase_${compositionDigest([identity, checkpoint.request_sha256, compositionDigest(checkpoint)]).slice(0, 40)}`;
  const placeholder = createStoryboardSource(context.input.authoring!.output!.width, context.input.authoring!.output!.height), digest = hash(placeholder);
  const artifactId = `art_${compositionDigest([phaseId, "labelled-storyboard-plane", digest]).slice(0, 26)}`;
  await artifacts.put({ task_id: taskId, kind: "image", path: `assets/${artifactId}.png`, bytes: placeholder });
  const effect = vi.fn(() => { throw Error("diagnostic_effect_forbidden"); }), boundary = vi.fn(() => { throw Error("controlled_isolated_owner_boundary"); });
  const png = PNG.sync.read(Buffer.from(placeholder));
  const probe = vi.spyOn(FfmpegMediaExecutor.prototype, "execute").mockImplementation(async job => {
    expect(job).toMatchObject({ kind: "probe", operation: "collect_stable_probe", inspection: "composition" });
    return { kind: "composition-source", evidence: { kind: "image", width: png.width, height: png.height, orientation: 1, pixel_digest: hash(png.data) } } as never;
  });
  try {
    const service = new DesktopProductionPhaseService({ root: ownerRoot, tasksRoot, utilityRoot: root, tasks, workspaces, checkpoints, artifacts, resources: { putJson: boundary, resolve: effect }, composition: { compose: effect }, runtime: effect } as never);
    await expect(service.prepare(pipelineProductionDraft("standard", context), new AbortController().signal)).rejects.toThrow("controlled_isolated_owner_boundary");
    const owner = pipelineRunCompositionRecordSchema.parse(await new FilePipelineRunCompositionStore(ownerRoot).get(`pipeline_${compositionDigest(identity)}_storyboard`));
    const taskStat = statSync(join(tasksRoot, taskId));
    expect(owner.workspace_root_digest).toBe(compositionDigest({ path: join(tasksRoot, taskId), dev: taskStat.dev, ino: taskStat.ino }));
    expect(owner.run).toEqual(identity);expect(owner.request).toEqual(request);expect(owner.checkpoint).toEqual(checkpoint);
    expect(owner.document.shots.map(shot => shot.id)).toEqual(["brand_source", "source_followup"]);
    if (mode === "automatic") {
      expect(owner.document.shots.every(shot => !shot.recipe)).toBe(true);
      expect(owner.document.shots[0]?.caption).toBe(context.storyboard!.frames[0]!.narration);
    } else {
      expect(owner.document.shots[0]).toMatchObject({ caption: selected.recipe.caption, recipe: selected.recipe });
      if (mode === "global") expect(owner.document.shots[1]).toMatchObject({ caption: selected.recipe.caption, recipe: selected.recipe });
      else expect(owner.document.shots[1]).not.toHaveProperty("recipe");
    }
    expect(boundary).toHaveBeenCalledTimes(1);expect(probe).toHaveBeenCalledTimes(1);expect(effect).not.toHaveBeenCalled();
  } finally { probe.mockRestore(); }
});
