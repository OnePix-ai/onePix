import { expect, it, vi } from "vitest";
import {
  CreationSessionService, type CreationSessionStore, type CreationStateV2, shortDramaPipelineInputSchema,
} from "@onepix/application";
import { creationAdmissionAuthorization, creationAdmissionIdentity, type CreationAdmissionV2 } from "@onepix/agent-contracts";
import {
  pipelineCheckpointSchema, pipelineRequestSchema, resourceRefSchema, seriesCreationDocumentSchema, type ArtifactRef,
  type SeriesRunJournalV1, type SeriesRunNodeV1, type TaskEventRecordV1, type TaskRunV1,
} from "@onepix/domain";
import { productionAuthoringFixture } from "../../../../packages/application/test/production-authoring-fixture.js";
import { productionFixture } from "../../../../packages/application/test/production-snapshot-fixture.js";
import { seriesProductionFixture } from "../../../../packages/application/test/series-production-fixture.js";
import { seriesCoordinatorFixture } from "../../../../packages/application/test/series-coordinator-fixture.js";
import { creationFixture } from "../../../../packages/domain/test/creation-fixture.js";
import { NativeSeriesEpisodeCheckpointRecovery } from "../../../../packages/node-engine/src/internal/utility/series/episode-checkpoint-recovery.js";
import { NativeProductionFiles, productionDigest } from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import { NativeProductionStageStore } from "../../../../packages/node-engine/src/internal/utility/short-drama/records.js";
import type { NativeSeriesHost } from "../../../../packages/node-engine/src/internal/utility/series/host.js";
import { assetHostFixture } from "./asset-preparation-host-fixture.js";

const signal = new AbortController().signal;
const at = "2026-11-12T00:00:00.000Z";
const clock = { now: () => new Date(at) };
const error = { code: "WORKFLOW_FAILED", message: "Original prepare failed", retryable: false } as const;
const pin = (admission: CreationAdmissionV2) => {
  admission.input_digest = productionDigest(admission.request);
  admission.identity_digest = productionDigest(creationAdmissionIdentity(admission));
  return admission;
};

async function fixture() {
  const seed = await assetHostFixture(), coordinator = await seriesCoordinatorFixture();
  coordinator.fail("E1");
  await coordinator.create().run({ id: "fixture_run", plan: coordinator.reference }, signal);
  const journal = coordinator.read(), node = journal.nodes.find(row => row.id === "E1")!;
  const { input } = await seriesProductionFixture(), project_id = input.manifest.project_id;
  const rootDocument = seriesCreationDocumentSchema.parse({
    schema_version: 2, work_kind: "series", id: "series_work", revision: 0,
    brief: { title: "Series", objective: "Episodes", language: "en" }, artifacts: [], resource_bindings: [], series: {},
  });
  const root = pin({
    ...seed.f.admission, task_id: journal.root.task_id, task_session_id: `task_session_${"r".repeat(26)}`,
    operation_id: journal.root.operation_id, scope: "project", project_id, document: rootDocument,
    request: pipelineRequestSchema.parse({ schema_version: 1, pipeline_id: "series-production", pipeline_version: "1.0.0",
      input: { ...input, recovery: { schema_version: 1, original_task_id: seed.f.admission.task_id, approval: journal.plan } } }),
  });
  const rootRef = root.provider_snapshot!;
  journal.id = `series_run_${root.identity_digest.slice(0, 40)}`;
  journal.project_id = project_id;
  journal.root = {
    task_id: root.task_id, operation_id: root.operation_id, identity_digest: root.identity_digest,
    admission_digest: productionDigest(root), provider_snapshot_digest: rootRef.digest,
    allowance_owner_id: creationAdmissionAuthorization(root).parent_allowance.owner_id,
  };
  const doc = { ...creationFixture(), id: node.work_id, resource_bindings: [] };
  const rootSnapshot = { provider_snapshot_id: rootRef.id, provider_snapshot_sha256: rootRef.id.slice("provider_snapshot_".length) };
  const base = productionAuthoringFixture();
  const recipe = shortDramaPipelineInputSchema.parse({
    ...base, work: { id: doc.id, revision: 0, digest: productionDigest(doc) },
    video: { ...base.video, dialogue_route: "voiceover" },
    screenplay: { kind: "retained", reference: journal.plan },
    shots: [
      ...base.shots.map(shot => ({ ...shot, duration_policy: "explicit", duration_frames: 60 })),
      ...["S4", "S5"].map(shot_id => ({ ...base.shots[0]!, shot_id })),
    ],
    dialogue_recovery: { schema_version: 1, original_task_id: seed.f.admission.task_id, padding: [],
      decisions: [{ utterance_id: "line_A", kind: "synthesize" }, { utterance_id: "line_B", kind: "subtitle_only" }] },
  });
  const child = pin({
    ...root, task_id: node.task_id, task_session_id: node.task_session_id, operation_id: node.operation_id, document: doc,
    source: { kind: "series_child", execution_policy: { schema_version: 1, mode: "direct", submitted_input_revision: 0 } },
    series_parent: { task_id: root.task_id, operation_id: root.operation_id, identity_digest: root.identity_digest, node_id: node.id, plan: node.plan },
    request: pipelineRequestSchema.parse({ schema_version: 1, pipeline_id: "short-drama", pipeline_version: "1.0.0", input: recipe }),
  });
  const originalAdmission = async (id: string) => id === root.task_id ? root : id === child.task_id ? child : undefined;
  const { artifacts, resources, manifest } = seed.nativeOptions;
  const files = new NativeProductionFiles({ task_id: child.task_id, artifacts, resources, manifest, admit: async () => {} });
  const stages = new NativeProductionStageStore({ artifacts, admission: child, originalAdmission });
  const delegated: NonNullable<CreationStateV2["operations"][number]["provider_calls"]> = [];
  const media = async (name: string, kind: "image" | "audio") => {
    const bytes = new TextEncoder().encode(name);
    return (await files.putArtifact(bytes, kind, kind === "image" ? "png" : "wav", signal)).artifact;
  };
  const result = async (capability: "image" | "speech", request: { task_id: string; correlation_id: string }, artifact: ArtifactRef) => {
    const call_id = `provider_${productionDigest({ task_id: child.task_id, capability, correlation_id: request.correlation_id }).slice(0, 48)}`;
    const binding = { call_id, request_digest: productionDigest(request), provider_snapshot_digest: rootRef.digest, provider_task_id: child.task_id };
    const output = { adapter: { id: "fixture", version: "1.0.0" }, artifact, diagnostics: [],
      ...(capability === "speech" ? { channels: 1, duration_seconds: 1, format: "wav", sample_rate: 48_000 } :
        { task_id: child.task_id, height: 64, width: 64, mime_type: "image/png" }) };
    const result_ref = await resources.putJson(child.task_id, { schema_version: 1, kind: "creation-provider-result", ...binding, output }, signal);
    delegated.push({
      id: call_id, request_digest: binding.request_digest, provider_snapshot_digest: rootRef.digest, provider_task_id: child.task_id,
      capability, result_ref, status: "succeeded", estimated_cost: { kind: "unknown" }, created_at: at, updated_at: at,
    });
  };
  const storyboards = [];
  for (const shot of recipe.shots) {
    const artifact = await media(shot.shot_id, "image"), request = {
      task_id: child.task_id, correlation_id: `correlation_${productionDigest(shot.shot_id).slice(0, 26)}`, selection: recipe.storyboard.selection,
    };
    await result("image", request, artifact);
    const generation_receipt = await files.putJson({
      schema_version: 1, kind: "drama-storyboard-generation", operation_id: child.operation_id, shot_id: shot.shot_id,
      original: artifact, output: artifact, request, request_digest: productionDigest(request), execution: { kind: "generated" },
    }, signal);
    storyboards.push({ shot_id: shot.shot_id, media: artifact, generation_receipt });
  }
  const audio = await media("voice", "audio"), speech = {
    task_id: child.task_id, correlation_id: `correlation_${"a".repeat(26)}`, selection: recipe.characters[0]!.voice!.selection,
  };
  await result("speech", speech, audio);
  const voice = productionFixture().dialogue[0]!;
  const generation_receipt = await files.putJson({
    schema_version: 1, kind: "drama-speech-generation", operation_id: child.operation_id, utterance_id: "line_A",
    source: audio, canonical: audio, request: speech, request_digest: productionDigest(speech), execution: { kind: "generated" },
  }, signal);
  const dialogue = [{ ...voice, utterance_id: "line_A", canonical_audio: audio, generation_receipt }];
  const snapshot = await files.putJson({ storyboards, dialogue }, signal);
  await stages.retain("snapshot", snapshot, signal);
  const contextRef = resourceRefSchema.parse({ ...snapshot, task_id: child.task_id });
  const checkpoint = pipelineCheckpointSchema.parse({
    schema_version: 1, task_id: child.task_id, pipeline_id: "short-drama", pipeline_version: "1.0.0",
    request_sha256: child.input_digest, original_request: child.request, completed_stage: "plan_storyboards",
    next_stage: "prepare_production", external_task_refs: {}, updated_at: at,
    context: { schema_version: 2, input: recipe, task_id: child.task_id, provider_snapshot: rootSnapshot,
      screenplay: contextRef, assets: contextRef, dialogue: contextRef, storyboards: contextRef, snapshot: null,
      videos: null, composition: null, output: null, verified: false },
  });
  const states = new Map<string, CreationStateV2>();
  const save = vi.fn(async (value: CreationStateV2, expected: number | null) => {
    if ((states.get(value.session.task_session_id)?.revision ?? null) !== expected) return false;
    states.set(value.session.task_session_id, structuredClone(value));
    return true;
  });
  const store: CreationSessionStore = {
    save, get: async id => structuredClone(states.get(id)), getDocument: async id => states.get(id)?.document,
  };
  const sessions = new CreationSessionService({ store, clock });
  for (const admission of [root, child]) {
    const owner = admission === root;
    await sessions.create({ task_session_id: admission.task_session_id, scope: "project", project_id, document: admission.document,
      execution_policy: { schema_version: 1, mode: "direct", submitted_input_revision: 0 }, resource_catalog_revision: 0 });
    const state = (await sessions.get(admission.task_session_id))!, authorization = creationAdmissionAuthorization(admission);
    state.parent_allowance = authorization.parent_allowance;
    state.operations = [{
      id: admission.operation_id, capability: owner ? "series-production" : "short-drama", status: owner ? "running" : "failed",
      outcome: owner ? { status: "running", provider_receipt: admission.task_id } : { status: "failed", provider_receipt: admission.task_id, error },
      stage: "brief", document_revision: 0, input_revision: 0, input_digest: admission.input_digest, provider_id: "desktop_pipeline",
      resource_versions: [], estimated_cost: { kind: "unknown" }, authorization,
      dispatched_at: at, created_at: at, updated_at: at, provider_receipt: admission.task_id, ...(owner ? { provider_calls: delegated } : {}),
    }];
    state.revision++;
    await store.save(state, 0);
  }
  save.mockClear();
  const run = (admission: CreationAdmissionV2, pipeline_id: string, status: TaskRunV1["status"]): TaskRunV1 => ({
    schema_version: 1, task_id: admission.task_id, pipeline_id, pipeline_version: "1.0.0", provider_invocation_scope: "direct",
    origin: { kind: "creation", operation_id: admission.operation_id, task_session_id: admission.task_session_id },
    status, created_at: at, updated_at: at, ...(status === "failed" ? { error } : {}),
  });
  const childRun = run(child, "short-drama", "failed");
  const events: TaskEventRecordV1[] = [
    { schema_version: 1, journal_sequence: 10, kind: "pipeline", task_id: child.task_id, event: { schema_version: 1, sequence: 10, timestamp: at, type: "stage.completed", stage: "plan_storyboards" } },
    { schema_version: 1, journal_sequence: 11, kind: "pipeline", task_id: child.task_id, event: { schema_version: 1, sequence: 11, timestamp: at, type: "stage.started", stage: "prepare_production" } },
    { schema_version: 1, journal_sequence: 12, kind: "pipeline", task_id: child.task_id, event: { schema_version: 1, sequence: 12, timestamp: at, type: "pipeline.failed", error } },
  ];
  const siblings = new Map(journal.nodes.filter(row => row.id !== node.id).map(row => [row.task_id, "completed" as TaskRunV1["status"]]));
  const submit = vi.fn(async () => { throw Error("Must not submit"); });
  const entry = {
    originalAdmission, sessions, journal: { visit: async () => {} }, recoveryAdmission: () => undefined,
    dependencies: { clock, savedSnapshots: { loadForTask: async () => seed.f.snapshot },
      tasks: { loadRun: async (id: string) => id === child.task_id ? childRun : id === root.task_id ? run(root, "series-production", "running") : { status: siblings.get(id) },
        loadMetadata: async (id: string) => ({ task_id: id, created_at: at, input: id === child.task_id ? recipe : root.request.input }) },
      metadata: { get: async () => ({ output_policy: "project", project_id, run_task_ids: [child.task_id, root.task_id] }) },
      workspaces: { load: async (task_id: string) => ({ task_id, output_policy: "project", project_id }) },
      events: { read: async () => events }, kernel: { startWithAcceptance: submit, resume: submit },
    },
  };
  const host = { options: { entry: () => entry, artifacts, resources, manifest },
    authorize: async () => {}, authority: { resolve: async () => root },
  } as unknown as NativeSeriesHost;
  const read = vi.fn(async () => ({} as never));
  let durable = journal;
  const recovery = new NativeSeriesEpisodeCheckpointRecovery({
    host, preparation: { read }, checkpoints: { load: async () => checkpoint }, runs: { load: async () => durable },
  });
  return { root, child, journal, node, recovery, save, submit, sessions, states, read, events, siblings, checkpoint,
    persist: (value: SeriesRunJournalV1) => { durable = value; },
  };
}

function claim(journal: SeriesRunJournalV1, node: SeriesRunNodeV1, proof: { checkpoint_digest: string; failure_digest: string }) {
  const active = { ...node, status: "unknown" as const, checkpoint_recovery: proof };
  return {
    journal: { ...journal, revision: journal.revision + 1, active_media_node: node.id, nodes: journal.nodes.map(row => row.id === node.id ? active : row) },
    node: active,
  };
}

it("verifies exactly five boards and the settled delegated speech before reopening only the original child operation", async () => {
  const f = await fixture();
  const proof = await f.recovery.inspect(f.root, f.journal, f.node, signal);
  expect(proof).toEqual({ checkpoint_digest: expect.stringMatching(/^[a-f0-9]{64}$/), failure_digest: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(f.save).not.toHaveBeenCalled();
  expect(f.read).toHaveBeenCalledExactlyOnceWith(f.checkpoint, signal);
  const accepted = claim(f.journal, f.node, proof);
  await expect(f.recovery.reopen(f.root, accepted.journal, accepted.node, signal)).rejects.toThrow("series_checkpoint_recovery_journal");
  f.persist(accepted.journal);
  expect(await f.recovery.matchesFailure(f.root, accepted.journal, accepted.node, signal)).toBe(true);
  await expect(f.recovery.reopen(f.root, accepted.journal, accepted.node, signal)).resolves.toEqual(f.child);
  expect((await f.sessions.get(f.child.task_session_id))?.operations[0]?.status).toBe("running");
  await expect(f.recovery.reopen(f.root, accepted.journal, accepted.node, signal)).resolves.toEqual(f.child);
  expect(f.save).toHaveBeenCalledTimes(1);
  expect(f.submit).not.toHaveBeenCalled();
});

it.each([
  ["active sibling", "series_checkpoint_recovery_original"],
  ["unknown image", "series_checkpoint_recovery_original"],
  ["prior video", "series_checkpoint_recovery_calls"],
  ["changed terminal event", "series_checkpoint_recovery_original"],
  ["invalid retained snapshot", "retained byte digest changed"],
  ["different journal identity", "series_checkpoint_recovery_journal"],
] as const)(
  "fails closed when the original proof has %s",
  async (failure, reason) => {
    const f = await fixture();
    const rootOp = f.states.get(f.root.task_session_id)!.operations[0]!;
    if (failure === "active sibling") f.siblings.set(f.journal.nodes.find(row => row.id === "E2")!.task_id, "running");
    if (failure === "unknown image") rootOp.provider_calls![1]!.status = "unknown";
    if (failure === "prior video") rootOp.provider_calls![1]!.capability = "video";
    if (failure === "changed terminal event") f.events.pop();
    if (failure === "invalid retained snapshot") f.read.mockRejectedValueOnce(Error("retained byte digest changed"));
    if (failure === "different journal identity") f.journal.id = "other_series_run";
    await expect(f.recovery.inspect(f.root, f.journal, f.node, signal)).rejects.toThrow(reason);
    expect(f.save).not.toHaveBeenCalled();
    expect(f.submit).not.toHaveBeenCalled();
  },
);

it("a later terminal event cannot re-use the one original recovery claim", async () => {
  const f = await fixture(), proof = await f.recovery.inspect(f.root, f.journal, f.node, signal);
  const accepted = claim(f.journal, f.node, proof);
  f.persist(accepted.journal);
  const failure = f.events.at(-1)!;
  if (failure.kind !== "pipeline") throw Error("test failure event");
  f.events.push({ ...failure, journal_sequence: 13, event: { ...failure.event, sequence: 13 } });
  expect(await f.recovery.matchesFailure(f.root, accepted.journal, accepted.node, signal)).toBe(false);
  await expect(f.recovery.reopen(f.root, accepted.journal, accepted.node, signal)).rejects.toThrow();
  expect(f.save).not.toHaveBeenCalled();
});
