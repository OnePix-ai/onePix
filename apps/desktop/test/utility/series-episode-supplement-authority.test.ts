import { expect, it, vi } from "vitest";
import { creationAdmissionAuthorization, creationAdmissionIdentity, type CreationAdmissionV2, type CreationJournalEventV2 } from "@onepix/agent-contracts";
import { deriveSeriesDelivery, shortDramaPipelineInputSchema, type CreationOperationV1, type CreationStateV2 } from "@onepix/application";
import { assetVersionRefSchema, pipelineCheckpointSchema, pipelineRequestSchema, seriesCreationDocumentSchema, type TaskEventRecordV1, type TaskRunV1 } from "@onepix/domain";
import type { ImageGenerationRequest } from "@onepix/model-ports";
import { createProfileFromTemplate, createProviderConfigSnapshot } from "@onepix/provider-adapters";
import { productionAuthoringFixture } from "../../../../packages/application/test/production-authoring-fixture.js";
import { productionFixture } from "../../../../packages/application/test/production-snapshot-fixture.js";
import { seriesCoordinatorFixture } from "../../../../packages/application/test/series-coordinator-fixture.js";
import { seriesProductionFixture } from "../../../../packages/application/test/series-production-fixture.js";
import { creationFixture } from "../../../../packages/domain/test/creation-fixture.js";
import { NativeSeriesEpisodeSupplementAuthority } from "../../../../packages/node-engine/src/internal/utility/series/episode-supplement-authority.js";
import { NativeSeriesEpisodeSupplement } from "../../../../packages/node-engine/src/internal/utility/series/episode-supplement.js";
import * as fictionalMaterial from "../../../../packages/node-engine/src/internal/utility/series/episode-supplement-material.js";
import { arkSupplementSelections, supplementStageKey } from "../../../../packages/node-engine/src/internal/utility/series/episode-supplement-provider.js";
import { NativeProductionFiles, productionDigest } from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import { NativeProductionStageStore } from "../../../../packages/node-engine/src/internal/utility/short-drama/records.js";
import { NativeDramaVideoStore } from "../../../../packages/node-engine/src/internal/utility/short-drama/video-owner.js";
import { assetHostFixture } from "./asset-preparation-host-fixture.js";

const signal = new AbortController().signal;
const now = "2026-11-12T00:00:00.000Z";
const error = { code: "PROVIDER_RATE_LIMITED", retryable: true, message: "Video provider rejected the request (HTTP 429; reason: quota or account balance)" } as const;
const selection = { provider_id: "aliyun-token-plan", profile_id: `provider_profile_${"a".repeat(26)}`, model_id: "wan3.0-video" };
const pin = (value: CreationAdmissionV2) => {
  value.input_digest = productionDigest(value.request);
  value.identity_digest = productionDigest(creationAdmissionIdentity(value));
  return value;
};

async function fixture(ark = false) {
  const [seed, coordinator, series] = await Promise.all([assetHostFixture(), seriesCoordinatorFixture(), seriesProductionFixture()]);
  const providerSnapshot = ark ? createProviderConfigSnapshot({ schema_version: 6, revision: 1, agent_defaults: {}, defaults: {}, profiles: [
    ...seed.f.snapshot.profiles,
    { ...createProfileFromTemplate({ template_id: "volcengine-agent-plan", alias: "Ark fixture", profile_id: `provider_profile_${"v".repeat(26)}` }),
      enabled: true, credential_ref: `credential_${"v".repeat(26)}` },
  ] }) : seed.f.snapshot;
  coordinator.fail("E1");
  await coordinator.create().run({ id: "fixture_run", plan: coordinator.reference }, signal);
  const journal = coordinator.read(), node = journal.nodes.find(row => row.id === "E1")!;
  const project_id = series.input.manifest.project_id;
  const rootDocument = seriesCreationDocumentSchema.parse({ schema_version: 2, work_kind: "series", id: "series_work", revision: 0,
    brief: { title: "Series", objective: "Episodes", language: "en" }, artifacts: [], resource_bindings: [], series: {} });
  const root = pin({ ...seed.f.admission, task_id: journal.root.task_id, task_session_id: `task_session_${"r".repeat(26)}`,
    operation_id: journal.root.operation_id, scope: "project", project_id, document: rootDocument,
    provider_snapshot: { id: providerSnapshot.snapshot_id, digest: productionDigest(providerSnapshot) },
    request: pipelineRequestSchema.parse({ schema_version: 1, pipeline_id: "series-production", pipeline_version: "1.0.0",
      input: { ...series.input, recovery: { schema_version: 1, original_task_id: seed.f.admission.task_id, approval: journal.plan } } }) });
  journal.id = `series_run_${root.identity_digest.slice(0, 40)}`;
  journal.project_id = project_id;
  journal.root = { task_id: root.task_id, operation_id: root.operation_id, identity_digest: root.identity_digest,
    admission_digest: productionDigest(root), provider_snapshot_digest: root.provider_snapshot!.digest,
    allowance_owner_id: creationAdmissionAuthorization(root).parent_allowance.owner_id };
  const { artifacts, resources, manifest } = seed.nativeOptions;
  const json = (taskId: string, value: unknown) => resources.putJson(taskId, value, signal);
  const journalRef = await json(root.task_id, journal);
  const episodes = await Promise.all(journal.nodes.filter(row => row.episode_id).map(async row => {
    const ref = await json(row.task_id, { evidence: row.id });
    const artifact = (kind: "video" | "image") => ({ schema_version: 1, task_id: row.task_id, id: `art_${"a".repeat(26)}`, kind, digest: "b".repeat(64) });
    return { episode_id: row.episode_id, node_id: row.id, task_id: row.task_id, status: row.status,
      ...(row.status === "succeeded" ? { output: { final_video: artifact("video"), thumbnail: artifact("image"), publication: ref, assessment: ref, project_publication: ref } } : {}) };
  }));
  const delivery = await deriveSeriesDelivery({ schema_version: 1, task_id: root.task_id, series_id: series.input.series_id,
    requested_episode_ids: journal.nodes.flatMap(row => row.episode_id ?? []), journal: journalRef, episodes,
    shared_assets: [], manifest: await json(root.task_id, { episodes }), root_publication: { status: "published", receipt: await json(root.task_id, { committed: true }) }, product_acceptance: "unassessed" });
  const deliveryReference = await json(root.task_id, delivery);
  const adopted = seriesCreationDocumentSchema.parse({ ...rootDocument, revision: 1, series: { delivery: deliveryReference } });
  const doc = { ...creationFixture(), id: node.work_id, resource_bindings: [] };
  const base = productionAuthoringFixture();
  const recipe = shortDramaPipelineInputSchema.parse({ ...base, work: { id: doc.id, revision: doc.revision, digest: productionDigest(doc) },
    video: { selection, route_id: "first-frame", dialogue_route: "voiceover" }, screenplay: { kind: "retained", reference: journal.plan },
    shots: [...base.shots.map(shot => ({ ...shot, duration_policy: "explicit", duration_frames: 60 })), ...["S4", "S5"].map(shot_id => ({ ...base.shots[0]!, shot_id }))],
    dialogue_recovery: { schema_version: 1, original_task_id: seed.f.admission.task_id, padding: [],
      decisions: [{ utterance_id: "line_A", kind: "synthesize" }, { utterance_id: "line_B", kind: "subtitle_only" }] },
  });
  const child = pin({ ...root, task_id: node.task_id, task_session_id: node.task_session_id, operation_id: node.operation_id, document: doc,
    source: { kind: "series_child", execution_policy: { schema_version: 1, mode: "direct", submitted_input_revision: 0 } },
    series_parent: { task_id: root.task_id, operation_id: root.operation_id, identity_digest: root.identity_digest, node_id: node.id, plan: node.plan },
    request: pipelineRequestSchema.parse({ schema_version: 1, pipeline_id: "short-drama", pipeline_version: "1.0.0", input: recipe }) });
  const originalAdmission = async (id: string) => id === root.task_id ? root : id === child.task_id ? child : undefined;
  const files = new NativeProductionFiles({ task_id: child.task_id, artifacts, resources, manifest, admit: async () => {} });
  const store = new NativeDramaVideoStore({ task_id: child.task_id, artifacts, admitRetention: async () => {} });
  const childJson = (value: unknown) => json(child.task_id, value);
  const ref = await childJson({ stage: true });
  const { performances } = productionFixture();
  const shotIds = recipe.shots.map(row => row.shot_id);
  const storyboards = await Promise.all(shotIds.map(async shot_id => ({ shot_id, generation_receipt: ref,
    media: (await files.putArtifact(new TextEncoder().encode(shot_id), "image", "png", signal)).artifact })));
  const snapshot = await childJson({ schema_version: 2, id: "snapshot", revision: 0, dialogue_mode: "voiceover",
    work: recipe.work, screenplay: ref, packages: [], instances: [], characters: [], layouts: [], dialogue: [], storyboards,
    performances: shotIds.map(shot_id => ({ ...performances[0]!, shot_id, dialogue_cues: [] })),
    references: shotIds.map(shot_id => ({ shot_id, projection: ref })), style: ref, style_digest: ref.digest,
    capability_plan: ref, clock: ref, dependencies: [] });
  await new NativeProductionStageStore({ artifacts, admission: child, originalAdmission }).retain("snapshot", snapshot, signal);
  const checkpoint = pipelineCheckpointSchema.parse({ schema_version: 1, task_id: child.task_id, pipeline_id: "short-drama", pipeline_version: "1.0.0",
    request_sha256: child.input_digest, original_request: child.request, completed_stage: "prepare_production", next_stage: "produce_assets", external_task_refs: {}, updated_at: now,
    context: { schema_version: 2, input: recipe, task_id: child.task_id, provider_snapshot: { provider_snapshot_id: root.provider_snapshot!.id, provider_snapshot_sha256: root.provider_snapshot!.id.slice("provider_snapshot_".length) },
      screenplay: ref, assets: ref, dialogue: ref, storyboards: ref, snapshot, videos: null, composition: null, output: null, verified: false,
      production_preparation: { schema_version: 1, status: "unavailable", reason: "fixture", phase_id: "phase_fixture",
        request_digest: child.input_digest, draft: doc, draft_ref: ref, assessment_ref: ref } } });
  const delegated: NonNullable<CreationOperationV1["provider_calls"]> = [];
  const video = (await files.putArtifact(new Uint8Array([2, 7, 1]), "video", "mp4", signal)).artifact;
  for (const [i, board] of storyboards.slice(0, 2).entries()) {
    const key = `drama_${productionDigest(["drama-video-v2", { schema_version: 2, task_id: child.task_id, operation_id: child.operation_id, snapshot, shot_id: board.shot_id, route: "silent" }])}`;
    const callKey = `drama_${productionDigest([key, "base"])}`;
    const correlation_id = `correlation_${callKey.slice(6, 32)}`;
    const request = { task_id: child.task_id, correlation_id, selection, prompt: "fixture", width: 1080, height: 1920, parameters: { duration: 9 }, inputs: [{ kind: "first_frame", resource: { ...ref, digest: board.media.digest } }] };
    const call_id = `provider_${productionDigest({ task_id: child.task_id, capability: "video", correlation_id }).slice(0, 48)}`;
    const request_digest = productionDigest(request), provider_snapshot_digest = child.provider_snapshot!.digest;
    await store.retain(callKey, "request", { key: callKey, kind: "direct", request });
    const binding = { schema_version: 1, call_id, request_digest, provider_task_id: child.task_id, provider_snapshot_digest };
    const adapter = { id: "aliyun-token-plan", version: "1.0.0" };
    const output = { adapter, artifact: video, diagnostics: [], task_id: child.task_id, width: 1080, height: 1920, duration_seconds: 9, mime_type: "video/mp4" };
    const result_ref = await childJson(i === 0 ? { ...binding, kind: "creation-provider-result", output } : { ...binding, kind: "creation-provider-submit-failure",
      rejection: { schema_version: 1, kind: "dashscope-video-submit-rejection", code: "RATE_LIMITED", provider_id: selection.provider_id, profile_id: selection.profile_id, model_id: selection.model_id,
        http_status: 429, failure_class: "quota", phase: "submit", retryable: true, adapter, task_id: child.task_id, correlation_id, request_digest } });
    delegated.push({ id: call_id, request_digest, provider_snapshot_digest, provider_task_id: child.task_id, capability: "video",
      result_ref, status: i === 0 ? "succeeded" : "failed", estimated_cost: { kind: "unknown" }, created_at: now, updated_at: now });
    if (i !== 0) continue;
    const receipt = await childJson({ schema_version: 1, kind: "drama-video-generation", execution: { kind: "generated" }, operation_id: child.operation_id,
      call_id: callKey, request, request_digest, output: video, visual_assessment: "not-assessed",
      authority: { kind: "provider-result", call_id, result_ref, request, request_digest, provider_snapshot_digest } });
    await store.retain(callKey, "raw-result", { artifact: video, receipt });
    await store.retain(key, "result", { schema_version: 2, id: key, task_id: child.task_id, operation_id: child.operation_id, snapshot,
      shot_id: board.shot_id, route: "silent", storyboard: board.media, driving: { kind: "none" }, requested_native_duration_seconds: 9,
      output: video, timing: { schema_version: 1, stream_index: 0, time_base: { numerator: 1, denominator: 24 }, duration_ticks: "216", decoded_frames: "216" },
      range: { source_in_frame: 0, duration_frames: recipe.shots[0]!.duration_frames!, fps: recipe.output.fps }, requests: [{ key: callKey, kind: "direct", request_digest, receipt }],
      canonical_dialogue: [], provider_audio: "discard", visual_assessment: "not-assessed" });
  }
  const makeRun = (admission: CreationAdmissionV2, status: TaskRunV1["status"]): TaskRunV1 => ({ schema_version: 1, task_id: admission.task_id, status, created_at: now, updated_at: now,
    pipeline_id: "kind" in admission.request ? "invalid" : admission.request.pipeline_id, pipeline_version: "1.0.0", provider_invocation_scope: "direct",
    origin: { kind: "creation", task_session_id: admission.task_session_id, operation_id: admission.operation_id }, ...(status === "failed" ? { error } : {}) });
  const rootRun = makeRun(root, "completed"), childRun = makeRun(child, "failed");
  const row = (task_id: string, sequence: number, event: object) => ({ schema_version: 1, journal_sequence: sequence, kind: "pipeline", task_id,
    event: { schema_version: 1, sequence, timestamp: now, ...event } }) as TaskEventRecordV1;
  const childEvents = [row(child.task_id, 1, { type: "stage.completed", stage: "prepare_production" }), row(child.task_id, 2, { type: "stage.started", stage: "produce_assets" }), row(child.task_id, 3, { type: "pipeline.failed", error })];
  const terminal = { schema_version: 1, task_id: root.task_id, pipeline: { id: "series-production", version: "1.0.0" }, delivery, delivery_reference: deliveryReference };
  const operations = (admission: CreationAdmissionV2, owner: boolean): CreationOperationV1[] => [{ id: admission.operation_id, provider_id: "desktop_pipeline", status: owner ? "succeeded" : "unknown",
    capability: owner ? "series-production" : "short-drama", stage: "brief", created_at: now, updated_at: now, dispatched_at: now, provider_receipt: admission.task_id,
    input_digest: admission.input_digest, input_revision: admission.input_revision, document_revision: admission.document.revision, resource_versions: admission.document.resource_bindings,
    estimated_cost: { kind: "known", microunits: 0 }, authorization: creationAdmissionAuthorization(admission),
    ...(owner ? { provider_calls: delegated, outcome: { status: "succeeded", provider_receipt: root.task_id, artifacts: [], results: [deliveryReference] } } : { outcome: { status: "unknown", provider_receipt: child.task_id } }) }];
  const state = (admission: CreationAdmissionV2, owner: boolean): CreationStateV2 => ({ schema_version: 2, revision: 1, document: owner ? adopted : doc,
    operations: operations(admission, owner), receipts: [], undo_stack: [], redo_stack: [], parent_allowance: creationAdmissionAuthorization(admission).parent_allowance,
    session: { task_session_id: admission.task_session_id, phase: "working", current_stage: "brief", scope: "project", project_id, created_at: now, updated_at: now,
      confirmations: [], resource_catalog_revision: 0, execution_policy: { schema_version: 1, mode: "direct", submitted_input_revision: 0 } } });
  const rootState = state(root, true);
  let childState = state(child, false), currentCheckpoint: typeof checkpoint | undefined = checkpoint;
  const load = async (id: string) => structuredClone(id === root.task_session_id ? rootState : childState);
  const save = vi.fn(async (next: CreationStateV2) => { childState = structuredClone(next); return true; });
  const phase = vi.fn(async () => ({}));
  const rootRuns = ["task_1", "task_2", "task_3", root.task_id];
  const entry = { originalAdmission, sessions: { get: load, store: { get: load, getDocument: async (id: string) => id === root.task_session_id ? root.document : child.document, save } },
    recoveryAdmission: () => ({ signal, assertActive: () => {}, verify: async () => {} }), journal: { visit: async () => {} },
    dependencies: { clock: { now: () => new Date(now) }, productionPhase: { verify: phase }, savedSnapshots: { loadForTask: async () => providerSnapshot },
      tasks: { loadRun: async (id: string) => id === root.task_id ? rootRun : id === child.task_id ? childRun : { status: "completed" },
        loadMetadata: async (id: string) => ({ task_id: id, created_at: now, input: id === child.task_id ? recipe : root.request.input }) },
      metadata: { get: async (id: string) => ({ task_session_id: id, project_id, output_policy: "project", run_task_ids: id === root.task_session_id ? rootRuns : [child.task_id] }) },
      workspaces: { load: async (id: string) => ({ task_id: id, project_id, output_policy: "project" }) },
      events: { read: async (id: string) => id === root.task_id ? [row(root.task_id, 1, { type: "pipeline.completed", output: terminal })] : childEvents },
    } };
  const host = { options: { entry: () => entry, artifacts, resources, manifest, projects: { get: async () => ({ project_id, root_identity: "fixture", revision: 0 }) },
    intents: { load: async () => ({ state: "committed", task_id: root.task_id, project_id, expected_project_revision: 0, expected_root_identity: "fixture" }) } },
    authorize: async () => {}, authority: { resolve: async () => root }, json: async (reference: typeof ref) => JSON.parse(new TextDecoder().decode((await resources.resolve(reference, signal)).bytes)),
    verify: async () => adopted };
  const authority = new NativeSeriesEpisodeSupplementAuthority({ host: host as never, checkpoints: { load: async () => currentCheckpoint } });
  return { authority, root, child, rootState, childRun, childEvents, delegated, rootRuns, checkpoint, snapshot, shotIds, save, phase, video,
    host, entry, files, providerSnapshot, artifacts, resources, manifest, originalAdmission,
    failAgain: () => {
      const error: NonNullable<TaskRunV1["error"]> = { ...childRun.error!, code: "PROVIDER_TRANSIENT" };
      childRun.error = error;
      childEvents.push(row(child.task_id, 4, { type: "pipeline.resumed", pipeline_id: "short-drama", pipeline_version: "1.0.0" }),
        row(child.task_id, 5, { type: "stage.started", stage: "produce_assets" }),
        row(child.task_id, 6, { type: "pipeline.failed", error }));
    },
    advanced: () => { currentCheckpoint = undefined; childRun.status = "completed"; }, childStatus: () => childState.operations[0]!.status };
}

it("proves the original successful clip and quota stop then reopens only the original child", async () => {
  const f = await fixture();
  const proof = await f.authority.inspect(f.root, signal);
  expect(f.phase).toHaveBeenCalledWith(f.child, expect.anything(), "recovery", signal);
  expect(proof).toMatchObject({ child: f.child, checkpoint: f.checkpoint, snapshot: f.snapshot, shotIds: f.shotIds.slice(1) });
  expect(f.save).not.toHaveBeenCalled();
  await f.authority.reopen(proof, signal);
  await f.authority.reopen(proof, signal);
  expect(f.childStatus()).toBe("running");
  expect(f.save).toHaveBeenCalledOnce();
  expect(f.rootState.operations[0]?.status).toBe("succeeded");
  expect(f.phase).toHaveBeenCalled();
  f.advanced();
  await expect(f.authority.assertOriginal(proof, signal)).resolves.toBeUndefined();
  await expect(f.authority.inspect(f.root, signal)).rejects.toThrow();
});

it("reopens a stopped supplemental attempt only from the same retained checkpoint", async () => {
  const f = await fixture();
  const proof = await f.authority.inspect(f.root, signal);
  await f.authority.reopen(proof, signal);
  f.failAgain();
  await expect(f.authority.inspect(f.root, signal)).rejects.toThrow();
  await expect(f.authority.reopen(proof, signal)).resolves.toBeUndefined();
  f.childEvents.splice(3, 1);
  await expect(f.authority.reopen(proof, signal)).rejects.toThrow();
});

it.each(["unknown submission", "later root version", "missing original failure", "unexpected third video"] as const)("refuses %s without changing the child", async reason => {
  const f = await fixture();
  if (reason === "unknown submission") f.delegated[1]!.status = "unknown";
  if (reason === "later root version") f.rootRuns.push("task_new");
  if (reason === "missing original failure") f.childEvents.pop();
  if (reason === "unexpected third video") f.delegated.push({ ...f.delegated[0]!, id: "unexpected_third" });
  await expect(f.authority.inspect(f.root, signal)).rejects.toThrow();
  expect(f.save).not.toHaveBeenCalled();
});

it.each(["none", "root", "child"] as const)("rechecks the active lease during material writes after one full proof (cancelled: %s)", async cancelled => {
  const f = await fixture(true);
  const proof = await f.authority.inspect(f.root, signal);
  const stages = new NativeProductionStageStore({ artifacts: f.artifacts, admission: f.child, originalAdmission: f.originalAdmission });
  await stages.retain(supplementStageKey("series-episode-supplement-grant"), {
    schema_version: 1, proof, created_at: now, snapshot_digest: productionDigest(f.providerSnapshot),
    selection: arkSupplementSelections(f.providerSnapshot),
  }, signal);
  const assertOriginal = vi.spyOn(f.authority, "assertOriginal");
  let cancelledSession: string | undefined;
  const verify = vi.fn(async () => {});
  const withLease = <T>(_id: string, active: AbortSignal, run: (current: AbortSignal) => Promise<T>) => run(active);
  const nativeResume = vi.fn(async () => { f.advanced(); });
  const entry = { ...f.entry, recoveryAdmission: () => ({ signal, verify }), controller: { recover: async () => {} },
    journal: { visit: async (id: string, visit: (event: CreationJournalEventV2) => void) => {
      if (id === cancelledSession) visit({ sequence: 1, payload: { type: "control.notice", text: "The user cancelled future progression." } } as CreationJournalEventV2);
    } },
    dependencies: { ...f.entry.dependencies, ownership: { withSession: withLease, withTask: withLease }, kernel: { resume: nativeResume } },
  };
  const generate = vi.fn(async (request: ImageGenerationRequest) => ({
    adapter: { id: "volcengine-agent-plan", version: "1.0.0" }, diagnostics: [], task_id: f.child.task_id,
    width: request.width, height: request.height, mime_type: "image/png",
    artifact: (await f.files.putArtifact(new Uint8Array([7, 4, 9]), "image", "png", signal)).artifact,
  }));
  const record = vi.fn(async () => {});
  const supplement = new NativeSeriesEpisodeSupplement({
    host: { ...f.host, options: { ...f.host.options, entry: () => entry } }, authority: f.authority,
    providers: { restore: async () => ({ resolveImage: () => ({ generate }), release: () => {} }) },
    result: { read: async () => undefined, record },
    materials: {}, artifacts: f.artifacts, resources: f.resources, manifest: f.manifest,
  } as unknown as ConstructorParameters<typeof NativeSeriesEpisodeSupplement>[0]);
  const publish = vi.spyOn(fictionalMaterial, "publishFictionalSeriesReference").mockImplementation(async request => {
    const leaseChecks = verify.mock.calls.length;
    await request.check();
    expect(verify.mock.calls.length).toBeGreaterThan(leaseChecks);
    if (cancelled !== "none") cancelledSession = (cancelled === "root" ? f.root : f.child).task_session_id;
    await request.check();
    return assetVersionRefSchema.parse({ scope: { kind: "global" }, asset_id: "fictional", revision: 1, digest: "a".repeat(64) });
  });
  try {
    if (cancelled === "none") {
      await expect(supplement.resume(f.root, signal)).resolves.toBe(true);
      expect(nativeResume).toHaveBeenCalledOnce();
      expect(record).toHaveBeenCalledOnce();
    } else {
      await expect(supplement.resume(f.root, signal)).rejects.toThrow("creation_original_cancelled");
      expect(nativeResume).not.toHaveBeenCalled();
      expect(record).not.toHaveBeenCalled();
    }
    expect(generate).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledOnce();
    expect(assertOriginal).toHaveBeenCalledOnce();
  } finally {
    publish.mockRestore();
  }
});
