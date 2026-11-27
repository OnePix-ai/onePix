import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { creationAdmissionAuthorization, creationAdmissionIdentity, type CreationAdmissionV2 } from "@onepix/agent-contracts";
import { deriveSeriesDelivery, seriesChildIdentity } from "@onepix/application";
import { artifactRefSchema, pipelineRequestSchema, resourceRefSchema, seriesCreationDocumentSchema, type ResourceRef } from "@onepix/domain";
import { FileSeriesRunStore } from "@onepix/persistence";
import { shortDramaPipelineOutputSchema } from "@onepix/pipelines";
import { seriesCoordinatorFixture } from "../../../../packages/application/test/series-coordinator-fixture.js";
import { seriesProductionFixture } from "../../../../packages/application/test/series-production-fixture.js";
import { creationFixture } from "../../../../packages/domain/test/creation-fixture.js";
import { canonicalNativeManifestSha256 } from "../../../../packages/node-engine/src/internal/native-fs-guard/protocol.js";
import { NativeSeriesEpisodeSupplementResult } from "../../../../packages/node-engine/src/internal/utility/series/episode-supplement-result.js";
import type { NativeSeriesHost } from "../../../../packages/node-engine/src/internal/utility/series/host.js";
import { NativeSeriesWorkView } from "../../../../packages/node-engine/src/internal/utility/series/work-view.js";
import { productionDigest } from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import { assetHostFixture } from "./asset-preparation-host-fixture.js";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const signal = new AbortController().signal;
const at = "2026-11-12T00:00:00.000Z";
function pin(admission: CreationAdmissionV2) {
  admission.input_digest = productionDigest(admission.request);
  admission.identity_digest = productionDigest(creationAdmissionIdentity(admission));
  return admission;
}

async function fixture(missingAudio = false) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "onepix-supplement-result-")));
  roots.push(dir);
  const seed = await assetHostFixture(), f = await seriesCoordinatorFixture();
  f.fail("E1");
  await f.create().run({ id: "supplement_fixture", plan: f.reference }, signal);
  const journal = f.read(), { input } = await seriesProductionFixture(), project_id = input.manifest.project_id;
  const audioGap = { cue_id: "music", role: "music" as const, reason: "source_required" as const };
  if (missingAudio) input.episodes[0]!.audio_cues = [{ id: "music", role: "music", description: "Background music", start_frame: 0, duration_frames: 30 }];
  const document = seriesCreationDocumentSchema.parse({ schema_version: 2, work_kind: "series", id: "series_work", revision: 4,
    brief: { title: "Series", objective: "Episodes", language: "en" }, artifacts: [], resource_bindings: [], series: {} });
  const root = pin({ ...seed.f.admission, task_id: journal.root.task_id, task_session_id: `task_session_${"r".repeat(26)}`,
    operation_id: journal.root.operation_id, scope: "project", project_id, document, input_revision: 4,
    request: pipelineRequestSchema.parse({ schema_version: 1, pipeline_id: "series-production", pipeline_version: "1.0.0",
      input: { ...input, recovery: { schema_version: 1, original_task_id: seed.f.admission.task_id, approval: journal.plan } } }),
  });
  const { artifacts, resources } = seed.nativeOptions;
  const json = (value: unknown, taskId = root.task_id) => resources.putJson(taskId, value, signal);
  const read = async (ref: ResourceRef) => JSON.parse(new TextDecoder().decode((await resources.resolve(ref, signal)).bytes));
  journal.id = `series_run_${root.identity_digest.slice(0, 40)}`;
  journal.revision = 0;
  journal.project_id = project_id;
  journal.root = { task_id: root.task_id, operation_id: root.operation_id, identity_digest: root.identity_digest,
    admission_digest: productionDigest(root), provider_snapshot_digest: root.provider_snapshot!.digest,
    allowance_owner_id: creationAdmissionAuthorization(root).parent_allowance.owner_id };
  for (const row of journal.nodes) {
    Object.assign(row, await seriesChildIdentity(root.identity_digest, row.id));
    if (row.result) row.result = { ...row.result, task_id: row.task_id };
  }
  const node = journal.nodes.find(row => row.episode_id === "E1")!;
  const store = new FileSeriesRunStore(dir), claim = { checkpoint_digest: "a".repeat(64), failure_digest: "b".repeat(64) };
  await store.compareAndSwap(null, journal);
  await store.claimCheckpointRecovery(0, journal.id, node.id, claim);
  node.checkpoint_recovery = claim;
  journal.revision = 2;
  await store.compareAndSwap(1, journal);
  const child = pin({ ...root, task_id: node.task_id, task_session_id: node.task_session_id, operation_id: node.operation_id,
    document: { ...creationFixture(), id: node.work_id }, input_revision: 0,
    source: { kind: "series_child", execution_policy: { schema_version: 1, mode: "direct", submitted_input_revision: 0 } },
    series_parent: { task_id: root.task_id, operation_id: root.operation_id, identity_digest: root.identity_digest, node_id: node.id, plan: node.plan },
    request: pipelineRequestSchema.parse({ schema_version: 1, pipeline_id: "short-drama", pipeline_version: "1.0.0", input: {} }),
  });
  const media = (task_id: string, kind: "video" | "image") => artifactRefSchema.parse({ schema_version: 1, task_id,
    id: `art_${(kind === "video" ? "v" : "p").repeat(26)}`, kind, digest: (kind === "video" ? "a" : "b").repeat(64) });
  const summary = async (taskId: string) => ({ final_video: media(taskId, "video"), thumbnail: media(taskId, "image"),
    publication: await json({ kind: "composition" }, taskId), assessment: await json({ kind: "assessment" }, taskId) });
  const childSummary = await summary(child.task_id);
  const output = shortDramaPipelineOutputSchema.parse({
    schema_version: 1, task_id: child.task_id, pipeline: { id: "short-drama", version: "1.0.0" }, ...childSummary,
    snapshot: await json({ kind: "snapshot" }, child.task_id), work: await json(child.document, child.task_id),
    media_summary: { format: { duration: 45, format_name: "mp4" }, streams: [{ codec_type: "video", codec_name: "h264", width: 1080, height: 1920 }] },
    inventory: [{ artifact: childSummary.final_video, operation: "final", frame_index: null, path: "media/final.mp4",
      size_bytes: 3, generation_receipt: childSummary.publication }],
  });
  const otherEpisodes = await Promise.all(journal.nodes.filter(row => row.episode_id && row.id !== node.id).map(async row => ({
    episode_id: row.episode_id!, node_id: row.id, task_id: row.task_id, status: "succeeded" as const,
    output: { ...await summary(row.task_id), project_publication: await json({ kind: "published" }, row.task_id) },
  })));
  const journalRef = await json(journal);
  const episodes = [{ episode_id: node.episode_id!, node_id: node.id, task_id: child.task_id, status: "failed", ...(missingAudio ? { audio_gaps: [audioGap] } : {}) }, ...otherEpisodes];
  const manifestBody = { schema_version: 1, kind: "series-delivery-manifest", series_id: input.series_id,
    requested_episode_ids: input.requested_episode_ids, journal: journalRef, episodes, shared_assets: [], product_acceptance: "unassessed" };
  const manifestRef = await json(manifestBody);
  const rootArtifact = await artifacts.put({ task_id: root.task_id, path: "series-manifest.v1.json", kind: "series-manifest", bytes: new Uint8Array([1, 2, 3]) });
  const intentFor = (record: typeof rootArtifact) => ({ task_id: record.task_id, output_owner_task_id: record.task_id, project_id, state: "committed",
    prepared_at: at, updated_at: at, artifact_count: 1, total_bytes: record.size,
    manifest_sha256: canonicalNativeManifestSha256([{ index: 0, relative_path: record.path, byte_count: record.size, sha256: record.sha256 }]),
  });
  const rootIntent = intentFor(rootArtifact);
  const original = await deriveSeriesDelivery({ schema_version: 1, task_id: root.task_id, series_id: input.series_id,
    requested_episode_ids: input.requested_episode_ids, journal: journalRef, manifest: manifestRef,
    root_publication: { status: "published", receipt: await json(rootIntent) }, shared_assets: [], product_acceptance: "unassessed", episodes,
  });
  const originalRef = await json(original);
  const current = seriesCreationDocumentSchema.parse({ ...document, revision: 5, series: { delivery: originalRef } });
  const event = (task_id: string, output: unknown) => ({ schema_version: 1, task_id, journal_sequence: 0, kind: "pipeline" as const,
    event: { schema_version: 1, type: "pipeline.completed" as const, sequence: 0, timestamp: at, output } });
  const rootEvent = event(root.task_id, { schema_version: 1, task_id: root.task_id, pipeline: { id: "series-production", version: "1.0.0" },
    delivery_reference: originalRef, delivery: original });
  const childEvent = event(child.task_id, output);
  const nativeRecord = await artifacts.put({ task_id: child.task_id, path: "native-artifact", kind: "video", bytes: new Uint8Array([1, 2, 3]) });
  const intent = intentFor(nativeRecord);
  const state = { document: current, session: { scope: "project", project_id, phase: "completed" },
    operations: [{ id: root.operation_id, capability: "series-production", status: "succeeded" }] };
  const childState = { document: child.document, session: { task_session_id: child.task_session_id, scope: "project", project_id },
    operations: [{ id: child.operation_id, capability: "short-drama", provider_id: "desktop_pipeline", provider_receipt: child.task_id,
      dispatched_at: at, document_revision: child.document.revision, input_revision: child.input_revision, input_digest: child.input_digest,
      resource_versions: child.document.resource_bindings, authorization: creationAdmissionAuthorization(child), status: "succeeded",
      outcome: { status: "succeeded", provider_receipt: child.task_id, artifacts: [output.final_video] } }] };
  const entry = { sessions: { get: async (id: string) => id === child.task_session_id ? childState : state }, admissions: { get: async () => root },
    originalAdmission: async (taskId: string) => taskId === root.task_id ? root : taskId === child.task_id ? child : undefined,
    recoveryAdmission: () => ({ signal, verify: async () => {} }), lookup: async () => ({ status: "succeeded" }),
    journal: { visit: async () => {} }, dependencies: {
      events: { read: async (taskId: string) => taskId === root.task_id ? [rootEvent] : [childEvent] },
      tasks: { loadRun: async (taskId: string) => ({ task_id: taskId, status: "completed", pipeline_version: "1.0.0",
        pipeline_id: taskId === root.task_id ? "series-production" : "short-drama",
        origin: { kind: "creation", task_session_id: taskId === root.task_id ? root.task_session_id : child.task_session_id,
          operation_id: taskId === root.task_id ? root.operation_id : child.operation_id } }) },
    },
  };
  let replaceManifest = false;
  const verify = vi.fn(async () => {
    const manifest = replaceManifest ? { kind: "foreign-manifest" } : await read(manifestRef);
    if (productionDigest(manifest) !== productionDigest(manifestBody)) throw Error("series_delivery_changed");
    return current;
  });
  const readCompleted = vi.fn(async (reference: ResourceRef) => {
    const raw = await read(reference);
    expect(raw).toMatchObject({ kind: "series-child-result", node_id: node.id, plan: node.plan, admission_digest: productionDigest(child), output });
    return { admission: child, output, project_publication: resourceRefSchema.parse(raw.project_publication) };
  });
  const host = {
    options: { root: dir, entry: () => entry, resources, artifacts: { ...artifacts, list: async (taskId: string) => taskId === child.task_id ? [nativeRecord] : taskId === root.task_id ? [rootArtifact] : [] },
      intents: { load: async (taskId: string) => taskId === child.task_id ? intent : rootIntent } },
    authorize: async () => {}, verify, authority: { resolve: async () => root },
    children: { readCompleted },
    json: async (ref: ResourceRef) => replaceManifest && ref.digest === manifestRef.digest ? { kind: "foreign-manifest" } : read(ref),
  } as unknown as NativeSeriesHost;
  const result = new NativeSeriesEpisodeSupplementResult({ host });
  const view = new NativeSeriesWorkView({ host, children: { readAdmission: async () => undefined } as never, supplement: result });
  return { result, view, root, child, originalRef, otherEpisodes, rootEvent, journal, store, state, verify, readCompleted, intent,
    replaceManifest: () => { replaceManifest = true; },
  };
}

it("appends one exact supplement and shows complete on V4 while retaining its historical projection", async () => {
  const f = await fixture();
  await expect(f.result.read(f.root, signal)).resolves.toBeUndefined();
  expect((await f.view.read(f.root.task_session_id, signal))?.series?.delivery_status).toBe("partial");
  const appended = await f.result.record(f.root, f.child, signal);
  expect(appended.episode).toMatchObject({ episode_id: "E1", task_id: f.child.task_id, status: "succeeded", output: { project_publication: { task_id: f.child.task_id } } });
  expect(appended.episodes.slice(1)).toEqual(f.otherEpisodes);
  await expect(f.result.record(f.root, f.child, signal)).resolves.toEqual(appended);
  await expect(f.result.read(f.root, signal)).resolves.toEqual(appended);
  expect(f.state.document.series.delivery).toEqual(f.originalRef);
  expect(await f.store.load(f.journal.id)).toEqual(f.journal);
  const view = await f.view.read(f.root.task_session_id, signal);
  expect(view?.series?.delivery_status).toBe("complete");
  expect(view?.series?.episodes.map(row => row.status)).toEqual(["succeeded", "succeeded", "succeeded"]);
});

it("publishes a supplemental video while keeping delivery partial for unresolved music", async () => {
  const f = await fixture(true);
  const appended = await f.result.record(f.root, f.child, signal);
  expect(appended.episode).toMatchObject({ status: "succeeded", audio_gaps: [{ cue_id: "music", role: "music", reason: "source_required" }] });
  expect(appended.delivery_status).toBe("partial");
  await expect(f.result.readProjection(f.root, signal)).resolves.toEqual(appended);
});

it("refuses a different episode and fails verification after the historical terminal changes", async () => {
  const f = await fixture();
  await expect(f.result.record(f.root, { ...f.child, task_id: f.otherEpisodes[0]!.task_id }, signal)).rejects.toThrow();
  await expect(f.result.read(f.root, signal)).resolves.toBeUndefined();
  await f.result.record(f.root, f.child, signal);
  f.rootEvent.journal_sequence++;
  await expect(f.result.read(f.root, signal)).rejects.toThrow("series_supplement_result_changed");
});

it("does not project an appended result if original manifest verification fails", async () => {
  const f = await fixture();
  await f.result.record(f.root, f.child, signal);
  f.replaceManifest();
  await expect(f.result.read(f.root, signal)).rejects.toThrow("series_delivery_changed");
});

it("reads the protected supplement for display without reopening film verification", async () => {
  const f = await fixture();
  await expect(f.result.hasRetained(f.root.task_id, signal)).resolves.toBe(false);
  await expect(f.result.readProjection(f.root, signal)).resolves.toBeUndefined();
  const appended = await f.result.record(f.root, f.child, signal);
  f.verify.mockClear();
  f.readCompleted.mockClear();
  await expect(f.result.hasRetained(f.root.task_id, signal)).resolves.toBe(true);
  await expect(f.result.readProjection(f.root, signal)).resolves.toEqual(appended);
  expect(f.verify).not.toHaveBeenCalled();
  expect(f.readCompleted).not.toHaveBeenCalled();
  f.intent.state = "retained";
  await expect(f.result.readProjection(f.root, signal)).rejects.toThrow();
  f.intent.state = "committed";
  f.replaceManifest();
  await expect(f.result.readProjection(f.root, signal)).rejects.toThrow();
});
