import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { pipelineRequestSchema, seriesCreationDocumentSchema, seriesRunJournalSchema } from "@onepix/domain";
import { deriveSeriesDelivery, seriesChildIdentity, seriesEpisodeSelectionDigest } from "@onepix/application";
import { creationAdmissionAuthorization, creationAdmissionIdentity } from "@onepix/agent-contracts";
import { FsArtifactStore, FsTaskStore, FsTaskWorkspaceStore, TaskResourceStore } from "@onepix/persistence";
import { seriesProductionFixture } from "../../../../packages/application/test/series-production-fixture.js";
import { seriesImpactFixture } from "../../../../packages/application/test/series-impact-fixture.js";
import { NativeSeriesHost } from "../../../../packages/node-engine/src/internal/utility/series/host.js";
import { NativeProductionStageStore } from "../../../../packages/node-engine/src/internal/utility/short-drama/records.js";
import { productionDigest } from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import { StandardArtifactManifestRegistry } from "../../../../packages/node-engine/src/internal/utility/standard/media-service.js";
import { assetHostFixture } from "./asset-preparation-host-fixture.js";

it.each(["current", "wrong-environment", "wrong-journal", "failed-episode", "failed-episode-with-output"] as const)("verifies a completed series without its temporary provider snapshot (%s)", async binding => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-series-terminal-snapshot-")));
  const signal = new AbortController().signal;
  try {
    const seed = await assetHostFixture();
    const { input } = await seriesProductionFixture(["E1"]);
    const admission = structuredClone(seed.f.admission);
    const project_id = input.manifest.project_id;
    admission.scope = "project";
    admission.project_id = project_id;
    admission.document = seriesCreationDocumentSchema.parse({
      schema_version: 2, work_kind: "series", id: "series_work", revision: 0,
      brief: { title: "Test series", objective: "Test terminal proof", language: "zh" },
      resource_bindings: [], artifacts: [], series: {},
    });
    input.work = { id: admission.document.id, revision: 0, digest: productionDigest(admission.document) };
    admission.request = pipelineRequestSchema.parse({ schema_version: 1, pipeline_id: "series-production", pipeline_version: "1.0.0", input });
    admission.input_digest = productionDigest(admission.request);
    admission.identity_digest = productionDigest(creationAdmissionIdentity(admission));
    const task_id = admission.task_id;
    const clock = { now: () => new Date("2026-10-21T00:00:00Z") };
    const now = clock.now().toISOString();
    const tasksRoot = join(root, "tasks");
    const tasks = new FsTaskStore(tasksRoot);
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    const resources = new TaskResourceStore(tasksRoot);
    await tasks.saveMetadata(task_id, { task_id, status: "completed", input: admission.request.input, created_at: now });
    await new FsTaskWorkspaceStore(tasksRoot).create({
      schema_version: 1, task_id, display_title: "Series", output_policy: "project", project_id,
      created_at: now, updated_at: now,
    });
    const state = structuredClone(seed.f.state);
    state.document = admission.document;
    state.session.scope = "project";
    state.session.project_id = project_id;
    const loadForTask = vi.fn(async () => undefined);
    const current = vi.fn(async () => { throw Error("quality_original_publication_unavailable"); });
    const entry = {
      originalAdmission: async () => admission,
      sessions: { get: async () => state },
      dependencies: { tasks: { loadRun: async () => ({ status: "completed" }) }, savedSnapshots: { loadForTask }, quality: { current } },
    };
    const put = (value: unknown) => resources.putJson(task_id, value, signal);
    const seriesManifest = await put(input.manifest);
    const stages = new NativeProductionStageStore({ artifacts, admission, originalAdmission: entry.originalAdmission });
    const provider_snapshot_digest = admission.provider_snapshot!.digest;
    await stages.retain("series_environment", {
      schema_version: 1, project_id, root_identity: "original_project_root", revision: 0,
      manifest: seriesManifest, provider_snapshot_digest: binding === "wrong-environment" ? "0".repeat(64) : provider_snapshot_digest,
    }, signal);
    const plan = await put({ kind: "terminal-fixture-plan" });
    const shared = await seriesChildIdentity(admission.identity_digest, "shared_assets");
    const node_id = `episode_${productionDigest("E1").slice(0, 40)}`;
    const episode = await seriesChildIdentity(admission.identity_digest, node_id);
    const failedEpisode = binding === "failed-episode" || binding === "failed-episode-with-output";
    const snapshot = failedEpisode ? (await seriesImpactFixture()).episodes[0]!.input : undefined;
    const input_snapshot = snapshot && await put(snapshot);
    const journal = await put(seriesRunJournalSchema.parse({
      schema_version: 1, id: "series_run", revision: 0, series_id: input.series_id, project_id,
      root: {
        task_id, operation_id: admission.operation_id, identity_digest: admission.identity_digest,
        admission_digest: productionDigest(admission),
        provider_snapshot_digest: binding === "wrong-journal" ? "0".repeat(64) : provider_snapshot_digest,
        allowance_owner_id: creationAdmissionAuthorization(admission).parent_allowance.owner_id,
      },
      plan, plan_digest: plan.digest, plans: [{ reference: plan, digest: plan.digest }],
      active_media_node: null, cancelled: false, cancelled_episode_ids: [],
      nodes: [{ ...shared, id: "shared_assets", pipeline_id: "asset-preparation", plan, request: plan, document: plan,
        ...(input_snapshot ? { status: "succeeded", result: { ...plan, task_id: shared.task_id } } : { status: "failed" }),
        cancel_requested: false }, ...(input_snapshot ? [{ ...episode, id: node_id, episode_id: "E1", pipeline_id: "short-drama",
        plan, request: plan, document: plan, input_snapshot, status: "failed", cancel_requested: false }] : [])],
    }));
    const childRef = { ...plan, task_id: episode.task_id };
    const output = binding === "failed-episode-with-output" ? {
      final_video: { ...childRef, id: `art_${"v".repeat(26)}`, kind: "video" },
      thumbnail: { ...childRef, id: `art_${"i".repeat(26)}`, kind: "image" },
      publication: childRef, assessment: childRef,
    } : undefined;
    const episodes = [{ episode_id: "E1", node_id, task_id: episode.task_id, status: failedEpisode ? "failed" : "blocked",
      ...(output ? { output } : {}) }];
    const assessmentEpisodes = [{
      episode_id: "E1", selection_digest: snapshot ? await seriesEpisodeSelectionDigest(snapshot, output?.final_video ?? null) : productionDigest(["E1", admission.input_digest, null]),
      current: false, deterministic: "not-assessed", perceptual: "not-assessed",
    }];
    const target_digest = snapshot ? productionDigest({ series_id: input.series_id, episode_order: ["E1"],
      episodes: [{ episode_id: "E1", selection_digest: assessmentEpisodes[0]!.selection_digest }] }) : productionDigest(assessmentEpisodes);
    const report = {
      schema_version: 1, series_id: input.series_id, target_digest,
      media: "partial", story: "intent-only", deterministic: "not-assessed", perceptual: "not-assessed",
      human: { status: "not-assessed" }, episodes: assessmentEpisodes,
    };
    const assessment = await put({ ...report, digest: productionDigest(report) });
    const delivery = await deriveSeriesDelivery({
      schema_version: 1, task_id, series_id: input.series_id, requested_episode_ids: ["E1"],
      journal, manifest: await put({ episodes }), shared_assets: [], episodes, assessment,
      root_publication: { status: "failed", reason: "Controlled partial publication" }, product_acceptance: "unassessed",
    });
    const delivery_reference = await put(delivery);
    const host = new NativeSeriesHost({
      root, entry: () => entry as never, resources, artifacts, manifest: new StandardArtifactManifestRegistry(),
      projects: { get: async () => undefined }, packages: {} as never, intents: {} as never,
      publisher: {} as never, retained: {} as never, acceptance: { assertCurrent: async () => {} },
      publish: async () => { throw Error("Terminal verification must never publish"); },
    });
    const verified = host.verify(admission, {
      schema_version: 1, task_id, pipeline: { id: "series-production", version: "1.0.0" }, delivery, delivery_reference,
    }, signal);
    if (binding === "current" || failedEpisode) {
      await expect(verified).resolves.toMatchObject({ revision: 1, series: { manifest: seriesManifest, delivery: delivery_reference } });
    } else {
      await expect(verified).rejects.toThrow("series_original_environment_binding");
    }
    expect(loadForTask).not.toHaveBeenCalled();
    expect(current).not.toHaveBeenCalled();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
