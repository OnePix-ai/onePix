import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it } from "vitest";
import { CreationSessionService, CreationOperationService, CreationCompositionService, type CompositionRequest } from "@onepix/application";
import { creationAdmissionSchema, creationAdmissionAuthorization } from "@onepix/agent-contracts";
import { FileCreationAdmissionStore, FileCreationSessionStore, FsTaskStore, FsTaskWorkspaceStore, FsCheckpointStore, FsArtifactStore, FileCreationCompositionStore, FileProducerCheckpointStore } from "@onepix/persistence";
import { DesktopProducerCheckpointStore } from "../../src/utility/composition/producer-checkpoint-store.js";
import { DesktopCreationCompositionAuthority, compositionDigest } from "../../src/utility/media/creation-composition-authority.js";
import { DesktopCreationCompositionSources } from "../../src/utility/media/creation-composition-service.js";
import { imageBytes, imagePlan } from "../../../../packages/media/test/composition-fixture.js";
import { FfmpegRuntimeResolver } from "@onepix/media/node";
import { recordFileName } from "../../../../packages/persistence/src/agent-record-file.js";

const roots: string[] = [];
const clock = { now: () => new Date("2026-09-08T00:00:00.000Z") };
const signal = () => new AbortController().signal;
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture(pipeline = "standard") {
  const root = await mkdtemp(join(tmpdir(), "onepix-producer-capture-")); roots.push(root);
  const owners = join(root, "owners"), tasksRoot = join(root, "tasks");
  const bytes = imageBytes([80, 20, 130], 192, 96, true), media = imagePlan([bytes]);
  media.document.resource_bindings = [];
  const tasks = new FsTaskStore(tasksRoot), workspaces = new FsTaskWorkspaceStore(tasksRoot), artifacts = new FsArtifactStore(tasksRoot, clock), raw = new FsCheckpointStore(tasksRoot);
  const admissions = new FileCreationAdmissionStore(owners), sessions = new FileCreationSessionStore(owners);
  async function owner(task_id: string, task_session_id: string, document: typeof media.document, kind: string) {
    const operation_id = `direct_${compositionDigest(task_id).slice(0, 40)}`;
    const request = { schema_version: 1 as const, pipeline_id: kind, pipeline_version: "1.0.0", input: { topic: "Original producer" } };
    const input = { operation_id, task_id, task_session_id, scope: "global" as const, input_revision: document.revision, document, resource_catalog_revision: 0, request, resources: [], models: [], budget: { max_calls: 1, max_cost_microunits: 0 }, estimated_cost: { kind: "known" as const, microunits: 0 } };
    const admission = creationAdmissionSchema.parse({ ...input, schema_version: 2, source: { kind: "direct" }, identity_digest: compositionDigest({ kind: "direct", ...input }), input_digest: compositionDigest(request), intent_journal_revision: null, admitted_at: clock.now().toISOString() });
    await admissions.save(admission);
    await new CreationSessionService({ store: sessions, clock }).create({ task_session_id, scope: "global", document, resource_catalog_revision: 0, execution_policy: { schema_version: 1, mode: "direct", submitted_input_revision: document.revision } });
    const operations = new CreationOperationService({ store: sessions, clock, authorization: { resolve: async () => ({ scope: "global", capabilities: [kind], ...creationAdmissionAuthorization(admission) }) }, port: { id: "desktop_pipeline", supports_idempotency_lookup: false, submit: async () => { throw Error("No generation allowed"); }, lookup: async () => undefined } });
    await operations.prepare({ task_session_id, expected_revision: 0, operation_id, stage: "brief", document_revision: document.revision, input_revision: document.revision, input_digest: admission.input_digest, capability: kind, resource_versions: document.resource_bindings, estimated_cost: { kind: "known", microunits: 0 } });
    await operations.markDispatched({ task_session_id, operation_id, expected_revision: 1 });
    await workspaces.create({ schema_version: 1, task_id, display_title: "Original owner", output_policy: "global", created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() });
    await tasks.saveRun({ schema_version: 1, origin:{kind:"creation",operation_id,task_session_id}, task_id, pipeline_id: kind, pipeline_version: "1.0.0", provider_invocation_scope: "direct", status: "running", created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() });
    return { admission, operations };
  }
  const producer = await owner(media.sources[0]!.artifact.task_id, `task_session_${"p".repeat(26)}`, media.document, pipeline);
  const record = await artifacts.put({ task_id: producer.admission.task_id, bytes, kind: "image", path: "original/source.png" });
  const checkpoint = { schema_version: 1 as const, task_id: producer.admission.task_id, pipeline_id: pipeline, pipeline_version: "1.0.0", request_sha256: producer.admission.input_digest, updated_at: clock.now().toISOString(), completed_stage: "produce_assets" as const, next_stage: "post_production" as const, external_task_refs: {}, context: { task_id: producer.admission.task_id, inventory: [{ artifact: media.sources[0]!.artifact, frame_index: 0, operation: pipeline === "asset-based" ? "materialized" : "visual", path: record.path, size_bytes: record.size }] } };
  const build = () => {
    const captures = new FileProducerCheckpointStore(owners);
    const authority = new DesktopCreationCompositionAuthority({ admissions: new FileCreationAdmissionStore(owners), sessions: new FileCreationSessionStore(owners), tasks: new FsTaskStore(tasksRoot), workspaces: new FsTaskWorkspaceStore(tasksRoot), checkpoints: new FsCheckpointStore(tasksRoot), artifacts: new FsArtifactStore(tasksRoot, clock), producerCheckpoints: captures });
    const checkpoints = new DesktopProducerCheckpointStore({ checkpoints: new FsCheckpointStore(tasksRoot), captures, authority });
    return { captures, authority, checkpoints };
  };
  return { root, owners, tasksRoot, tasks, raw, artifacts, admissions, sessions, media, bytes, record, producer, checkpoint, owner, build };
}

it("retains the final composition checkpoint through crashes and publication failures until durable completion", async () => {
  const f = await fixture("creation.compose"), store = f.build().checkpoints;
  const final = { ...f.checkpoint, completed_stage: "finalize", next_stage: null } as const;
  await store.save(final);
  const run = (await f.tasks.loadRun(final.task_id))!;
  for (const status of ["running", "interrupted", "failed"] as const) {
    await f.tasks.saveRun({ ...run, status });
    await store.remove(final.task_id);
    expect(await f.raw.load(final.task_id)).toEqual(final);
  }
  await f.tasks.saveRun({ ...run, status: "completed" });
  await store.remove(final.task_id);
  expect(await f.raw.load(final.task_id)).toBeUndefined();
});

it("captures an original producer before cleanup and admits the first adopted child after the terminal gap", async () => {
  const f = await fixture(), first = f.build();
  await first.checkpoints.save(f.checkpoint);
  const saved = await f.raw.load(f.producer.admission.task_id); const checkpoint_digest = compositionDigest(saved);
  await first.checkpoints.remove(f.producer.admission.task_id);
  expect(await f.raw.load(f.producer.admission.task_id)).toBeUndefined();
  expect((await f.tasks.loadRun(f.producer.admission.task_id))?.status).toBe("running");
  const target = await f.owner(`task_${"t".repeat(26)}`, `task_session_${"t".repeat(26)}`, f.media.document, "creation.compose");
  const request: CompositionRequest = { schema_version: 1, id: "first_child", parent_operation_id: target.admission.operation_id, expected_parent_digest: compositionDigest(target.admission), task_session_id: target.admission.task_session_id, work: { kind: "existing", revision: 0 }, variant: { id: "authored", revision: 0, kind: "authored", purpose: "preview", policy_version: "composition-v1", title_policy: "first_visual_shot" }, styles: [], origins: [{ artifact: { id: "image_a", revision: 0 }, producer_operation_id: f.producer.admission.operation_id, checkpoint_digest }] };
  const currentOnly = f.build().authority; delete (currentOnly.options as { producerCheckpoints?: unknown }).producerCheckpoints;
  await expect(currentOnly.prepare(request, signal())).rejects.toThrow("composition_checkpoint_mismatch");
  let probes = 0;
  const composition = () => { const { authority } = f.build(), store = new FileCreationCompositionStore(f.owners), sources = new DesktopCreationCompositionSources({ store, artifacts: new FsArtifactStore(f.tasksRoot, clock), utilityRoot: f.root, runtimeResolver: () => { probes++; return new FfmpegRuntimeResolver().resolve({ isPackaged: false, repositoryRoot: new URL("../../../..", import.meta.url).pathname }); } }); return { service: new CreationCompositionService({ store, authority, sources, digest: compositionDigest }), sources }; };
  const admitted = await composition().service.admit(request, signal());
  expect(admitted.provenance[0]!.checkpoint).toEqual(saved);
  const result = await composition().service.materialize(admitted.id, signal());
  expect(await composition().service.materialize(admitted.id, signal())).toEqual(result);
  expect(await composition().sources.resolveBytes(admitted.id, result.sources[0]!.artifact, signal())).toEqual(new Uint8Array(f.bytes));
  expect(await f.artifacts.get(f.producer.admission.task_id, f.record.path)).toEqual(f.bytes);
  expect(probes).toBe(1);
}, 30_000);

it.each(["standard", "asset-based", "short-drama"])("preserves %s typed inventory with exact restart replay and rejects conflicting capture", async pipeline => {
  const f = await fixture(pipeline), first = f.build();
  if(pipeline==="short-drama")Object.assign(f.checkpoint.context.inventory[0]!,{generation_receipt:{schema_version:1,task_id:f.checkpoint.task_id,id:`res_${"r".repeat(26)}`,digest:"d".repeat(64)}});
  await first.checkpoints.save(f.checkpoint);
  const checkpoint = await f.raw.load(f.checkpoint.task_id), hash = compositionDigest(checkpoint);
  const capture = await first.captures.get(f.checkpoint.task_id, hash);
  expect(capture?.checkpoint).toEqual(checkpoint);
  expect(capture?.producer).toMatchObject({ admission_digest: compositionDigest(f.producer.admission), run_created_at: clock.now().toISOString() });
  expect(await f.build().captures.save(capture!)).toEqual(capture);
  await expect(f.build().captures.save({ ...capture!, producer: { ...capture!.producer, run_created_at: "2026-09-08T01:00:00.000Z" } })).rejects.toThrow("producer_checkpoint_conflict");
  await expect(f.build().captures.save({ ...capture!, checkpoint_digest: "a".repeat(64) })).rejects.toThrow("producer_checkpoint_digest_mismatch");
  const invalid = structuredClone(f.checkpoint); invalid.context.inventory[0]!.operation = "unknown";
  await expect(first.checkpoints.save(invalid)).rejects.toThrow();
  expect(await f.raw.load(f.checkpoint.task_id)).toEqual(invalid);
});

async function reusedSpeechCheckpoint() {
  const f = await fixture("asset-based");
  const bytes = Buffer.alloc(44 + 3200);
  bytes.write("RIFF", 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16000, 24); bytes.writeUInt32LE(32000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36); bytes.writeUInt32LE(3200, 40);
  const record = await f.artifacts.put({ task_id: f.checkpoint.task_id, kind: "audio", path: "speech/shared.wav", bytes });
  const artifact = { ...f.media.sources[0]!.artifact, id: `art_${record.sha256.slice(0, 26)}`, kind: "audio" as const, digest: record.sha256 };
  const speech = { artifact, operation: "speech", frame_index: 0, path: record.path, size_bytes: record.size,
    probe: { format: { format_name: "wav", duration: 0.1 }, streams: [{ codec_type: "audio", codec_name: "pcm_s16le", channels: 1, sample_rate: 16000 }] } };
  const checkpoint = { ...f.checkpoint, context: { ...f.checkpoint.context, inventory: [speech, { ...structuredClone(speech), frame_index: 1 }] } };
  return { f, bytes, record, checkpoint };
}

it("captures and replays two scene uses of the same committed speech artifact without rewriting usage rows", async () => {
  const { f, bytes, record, checkpoint } = await reusedSpeechCheckpoint();
  await f.build().checkpoints.save(checkpoint);
  const hash = compositionDigest(checkpoint);
  expect((await f.build().captures.get(checkpoint.task_id, hash))?.checkpoint).toEqual(checkpoint);
  expect(f.build().authority.inventory(checkpoint, f.producer.admission)).toEqual(checkpoint.context.inventory);
  await f.build().checkpoints.remove(checkpoint.task_id);
  expect(await f.raw.load(checkpoint.task_id)).toBeUndefined();
  expect((await f.build().captures.get(checkpoint.task_id, hash))?.checkpoint).toEqual(checkpoint);
  expect(await f.artifacts.get(checkpoint.task_id, record.path)).toEqual(bytes);
  await f.build().checkpoints.save(checkpoint);
  expect(await f.raw.load(checkpoint.task_id)).toEqual(checkpoint);
});

it.each(["id", "path", "digest", "kind", "task", "size", "probe"] as const)("rejects conflicting reused speech %s while preserving the original checkpoint", async fault => {
  const { f, checkpoint } = await reusedSpeechCheckpoint();
  const changed = structuredClone(checkpoint), second = changed.context.inventory[1]!;
  if (fault === "id") second.artifact.id = `art_${"x".repeat(26)}`;
  if (fault === "path") second.path = "speech/other.wav";
  if (fault === "digest") second.artifact.digest = "f".repeat(64);
  if (fault === "kind") { (second.artifact as { kind: string }).kind = "image"; second.operation = "materialized"; }
  if (fault === "task") second.artifact.task_id = `task_${"x".repeat(26)}`;
  if (fault === "size") second.size_bytes++;
  if (fault === "probe") second.probe.format.duration = 0.2;
  await expect(f.build().checkpoints.save(changed)).rejects.toThrow("composition_inventory_identity_mismatch");
  expect(await f.raw.load(changed.task_id)).toEqual(changed);
  expect(await f.build().captures.get(changed.task_id, compositionDigest(changed))).toBeUndefined();
});

it("capture publication failure preserves the saved checkpoint and exact retry protects cleanup", async () => {
  const f = await fixture(), original = f.build();
  const failed = new DesktopProducerCheckpointStore({ checkpoints: f.raw, authority: original.authority, captures: { get: original.captures.get.bind(original.captures), save: async () => { throw Error("capture publication unavailable"); } } });
  await expect(failed.save(f.checkpoint)).rejects.toThrow("capture publication unavailable");
  expect(await f.raw.load(f.checkpoint.task_id)).toEqual(f.checkpoint);
  await expect(failed.remove(f.checkpoint.task_id)).rejects.toThrow("capture publication unavailable");
  expect(await f.raw.load(f.checkpoint.task_id)).toEqual(f.checkpoint);
  await f.build().checkpoints.remove(f.checkpoint.task_id);
  expect(await f.raw.load(f.checkpoint.task_id)).toBeUndefined();
  expect(await f.build().captures.get(f.checkpoint.task_id, compositionDigest(f.checkpoint))).toBeDefined();
});

it("unowned ordinary tasks retain checkpoint save/load/remove without fabricated capture", async () => {
  const f = await fixture(), normal = { ...f.checkpoint, task_id: `task_${"u".repeat(26)}`, context: { ...f.checkpoint.context, task_id: `task_${"u".repeat(26)}` } };
  const wrapper = f.build().checkpoints;
  await wrapper.save(normal); expect(await wrapper.load(normal.task_id)).toEqual(normal);
  await wrapper.remove(normal.task_id); expect(await wrapper.load(normal.task_id)).toBeUndefined();
  expect(await f.build().captures.get(normal.task_id, compositionDigest(normal))).toBeUndefined();
});

async function child(f: Awaited<ReturnType<typeof fixture>>, document = f.media.document) {
  const target = await f.owner(`task_${"t".repeat(26)}`, `task_session_${"t".repeat(26)}`, document, "creation.compose");
  const request: CompositionRequest = { schema_version: 1, id: "new_child", parent_operation_id: target.admission.operation_id, expected_parent_digest: compositionDigest(target.admission), task_session_id: target.admission.task_session_id, work: { kind: "existing", revision: 0 }, variant: { id: "authored", revision: 0, kind: "authored", purpose: "preview", policy_version: "composition-v1", title_policy: "first_visual_shot" }, styles: [], origins: [{ artifact: { id: "image_a", revision: 0 }, producer_operation_id: f.producer.admission.operation_id, checkpoint_digest: compositionDigest(f.checkpoint) }] };
  return { target, request };
}

it.each(["wrong-digest", "changed-run", "changed-admission", "scope", "cancelled", "corrupt"] as const)("rejects %s after checkpoint cleanup", async fault => {
  const f = await fixture(), producer = f.producer.admission;
  await f.build().checkpoints.save(f.checkpoint); await f.build().checkpoints.remove(producer.task_id);
  const { request } = await child(f);
  if (fault === "wrong-digest") (request.origins[0] as Extract<CompositionRequest["origins"][number], {producer_operation_id:string}>).checkpoint_digest = "a".repeat(64);
  if (fault === "changed-run") await f.tasks.saveRun({ ...(await f.tasks.loadRun(producer.task_id))!, created_at: "2026-09-07T00:00:00.000Z" });
  if (fault === "changed-admission") {
    const { writeAgentRecord } = await import("../../../../packages/persistence/src/agent-record-file.js");
    await writeAgentRecord(f.owners, "creation-admissions-v2", producer.operation_id, { ...producer, admitted_at: "2026-09-07T00:00:00.000Z" });
  }
  if (fault === "scope") {
    const path = join(f.tasksRoot, producer.task_id, "workspace.json");
    const workspace = JSON.parse(await readFile(path, "utf8"));
    await writeFile(path, JSON.stringify({ ...workspace, project_id: `project_${"x".repeat(26)}` }));
  }
  if (fault === "cancelled") await f.producer.operations.cancel({ task_session_id: producer.task_session_id, operation_id: producer.operation_id, expected_revision: 2 });
  if (fault === "corrupt") await writeFile(join(f.owners, "producer-checkpoints-v1", recordFileName(JSON.stringify([producer.task_id, compositionDigest(f.checkpoint)]))), "{");
  await expect(f.build().authority.prepare(request, signal())).rejects.toThrow();
});

it("requires explicit adoption in the new original work even with a genuine protected capture", async () => {
  const f = await fixture(); await f.build().checkpoints.save(f.checkpoint); await f.build().checkpoints.remove(f.checkpoint.task_id);
  const other = imagePlan([imageBytes([1, 2, 3])]).document;
  const { request } = await child(f, other);
  const candidate = structuredClone(f.media.document); candidate.revision = 1;
  request.work = { kind: "generated_candidate", document: candidate, checkpoint_digest: compositionDigest(f.checkpoint) };
  await expect(f.build().authority.prepare(request, signal())).rejects.toThrow("composition_source_not_adopted");
});

it("resolves the exact older published checkpoint while current inventory advances, but never masks a corrupt current checkpoint", async () => {
  const f = await fixture(); await f.build().checkpoints.save(f.checkpoint);
  const { request } = await child(f);
  await f.raw.save({ ...f.checkpoint, updated_at: "2026-09-08T00:01:00.000Z", next_stage: "finalize" });
  expect((await f.build().authority.prepare(request, signal())).provenance[0]!.checkpoint).toEqual(f.checkpoint);
  await writeFile(join(f.tasksRoot, f.checkpoint.task_id, "checkpoint.json"), "{");
  await expect(f.build().authority.prepare(request, signal())).rejects.toThrow();
});

it("refuses capture and cleanup for cancelled original producers", async () => {
  const f = await fixture(); await f.build().checkpoints.save(f.checkpoint);
  await f.producer.operations.cancel({ task_session_id: f.producer.admission.task_session_id, operation_id: f.producer.admission.operation_id, expected_revision: 2 });
  await expect(f.build().checkpoints.remove(f.checkpoint.task_id)).rejects.toThrow();
  expect(await f.raw.load(f.checkpoint.task_id)).toEqual(f.checkpoint);
});

it("the actual runner cleanup precedes terminal publication while its protected source capture remains usable", async () => {
  const f = await fixture(); await f.build().checkpoints.save(f.checkpoint);
  const { PipelineRunner } = await import("../../../../packages/pipelines/src/runner.js");
  const { DefaultTaskCoordinator } = await import("@onepix/application");
  const { FsEventStore } = await import("@onepix/persistence");
  const { pipelineStages } = await import("@onepix/domain");
  type Context = typeof f.checkpoint.context;
  const input = f.producer.admission.request.input;
  const definition: import("@onepix/application").PipelineDefinition<typeof input, Context, Context, {}> = {
    id: "standard", version: "1.0.0", inputSchema: { parse: value => value as typeof input }, contextSchema: { parse: value => value as Context }, outputSchema: { parse: value => value as Context },
    createContext: async () => f.checkpoint.context, buildResult: async value => value,
    steps: pipelineStages.map(id => ({ id, version: "1.0.0", retryPolicy: { decide: () => ({ retry: false }) }, execute: async value => value })),
  };
  const events = new FsEventStore(f.tasksRoot);
  let finalCheckpoint = f.checkpoint;
  const wrapper = f.build().checkpoints, save = wrapper.save.bind(wrapper);
  wrapper.save = async value => { await save(value); if (value.completed_stage === "finalize") finalCheckpoint = value as typeof f.checkpoint; };
  const coordinator = new DefaultTaskCoordinator({ clock, taskStore: f.tasks, eventJournal: events, publisher: { publish: async () => {} }, completion: { complete: async taskId => {
    expect(await f.raw.load(taskId)).toBeUndefined();
    expect((await events.read(taskId)).some(value => value.kind === "pipeline" && value.event.type === "pipeline.completed")).toBe(false);
    throw Error("Process interrupted before durable completed terminal");
  } }, execution: { start: async () => { throw Error("No new generation allowed"); }, cancel: async () => {}, interrupt: async () => { throw Error("Unexpected targeted interruption"); }, resume: async (taskId, observer) => {
    const runner = new PipelineRunner({ checkpointStore: wrapper, clock, pipelineEventSink: { emit: event => observer.onEvent({ kind: "pipeline", event }) }, traceSink: { emit: event => observer.onEvent({ kind: "trace", event }) }, requestHasher: { hash: async value => compositionDigest(value) }, sleeper: { sleep: async () => { throw Error("No retry allowed"); } } });
    const result = await runner.resume({ taskId, definition, input, services: {}, signal: signal() });
    return result.status === "awaiting_review" ? { status: result.status, review: result.review } : { status: "completed", output: result.output };
  } } });
  await f.tasks.saveRun({ ...(await f.tasks.loadRun(f.checkpoint.task_id))!, status: "interrupted" });
  await coordinator.resume(f.checkpoint.task_id);
  expect((await f.tasks.loadRun(f.checkpoint.task_id))?.status).toBe("failed");
  expect(await f.raw.load(f.checkpoint.task_id)).toBeUndefined();
  expect(await f.build().captures.get(f.checkpoint.task_id, compositionDigest(finalCheckpoint))).toBeDefined();
  const { request } = await child(f); (request.origins[0] as Extract<CompositionRequest["origins"][number], {producer_operation_id:string}>).checkpoint_digest = compositionDigest(finalCheckpoint);
  expect((await f.build().authority.prepare(request, signal())).provenance[0]!.checkpoint).toEqual(finalCheckpoint);
}, 30_000);

it("existing record byte limits reject an oversized capture without deleting its original checkpoint", async () => {
  const f = await fixture();
  const expanded = { ...f.checkpoint, context: { ...f.checkpoint.context, retained_text: "" } };
  expanded.context.retained_text = "x".repeat(1_048_576 - Buffer.byteLength(JSON.stringify(expanded, undefined, 2) + "\n") - 128);
  await f.raw.save(expanded);
  await expect(f.build().checkpoints.remove(expanded.task_id)).rejects.toThrow();
  expect(await f.raw.load(expanded.task_id)).toEqual(expanded);
  expect(await f.build().captures.get(expanded.task_id, compositionDigest(expanded))).toBeUndefined();
});

it("uses exact run origin despite another inferred-name admission and rejects a forged origin", async () => {
  const f = await fixture(), parent = f.producer.admission;
  const operation_id = `plan_${compositionDigest(parent.task_id).slice(0, 40)}`;
  const { schema_version, input_digest, identity_digest, admitted_at, source, intent_journal_revision, ...input } = parent;
  const alternate = { ...input, operation_id };
  await f.admissions.save(creationAdmissionSchema.parse({ ...alternate, schema_version, input_digest, identity_digest: compositionDigest({ kind: "direct", ...alternate }), admitted_at, source, intent_journal_revision }));
  await f.build().checkpoints.save(f.checkpoint);
  expect((await f.build().captures.get(parent.task_id,compositionDigest(f.checkpoint)))!.producer.operation_id).toBe(parent.operation_id);
  const run=(await f.tasks.loadRun(parent.task_id))!;
  await expect(f.tasks.saveRun({...run,origin:{kind:"creation",operation_id,task_session_id:parent.task_session_id}})).rejects.toThrow("Storage operation failed");
  expect((await f.tasks.loadRun(parent.task_id))!.origin).toEqual(run.origin);
  expect(await f.raw.load(f.checkpoint.task_id)).toEqual(f.checkpoint);
});

it.each([{ sizes: [90, 90, 90] }, { sizes: [129] }])("captures unselected intermediate MiB $sizes without selected-source limits or media reads", async ({ sizes }) => {
  const f = await fixture(), base = f.build();
  // These are controlled committed-inventory metadata, not claimed generated media files.
  // Only the selected original PNG below has real bytes; capture must not read intermediates.
  const intermediateRecords = sizes.map((mib, index) => ({ ...f.record, path: `intermediate/part-${index}.mp4`, kind: "video", size: mib * 1024 * 1024, sha256: String(index + 1).repeat(64) }));
  const inventory = intermediateRecords.map((record, index) => ({ artifact: { ...f.media.sources[0]!.artifact, id: `art_${String(index + 1).repeat(26)}`, kind: "video" as const, digest: record.sha256 }, frame_index: index, operation: "segment", path: record.path, size_bytes: record.size }));
  const checkpoint = { ...f.checkpoint, context: { ...f.checkpoint.context, inventory: [...inventory, ...f.checkpoint.context.inventory] } };
  let reads = 0;
  const authority = new DesktopCreationCompositionAuthority({ ...base.authority.options, artifacts: {
    list: async () => [...intermediateRecords, f.record],
    put: f.artifacts.put.bind(f.artifacts),
    get: async () => { reads++; throw Error("capture must not read potentially huge media bytes"); },
  } });
  const wrapper = new DesktopProducerCheckpointStore({ checkpoints: f.raw, captures: base.captures, authority });
  await wrapper.save(checkpoint); await wrapper.remove(checkpoint.task_id);
  expect(reads).toBe(0); expect(await f.raw.load(checkpoint.task_id)).toBeUndefined();
  const { request } = await child(f); (request.origins[0] as Extract<CompositionRequest["origins"][number], {producer_operation_id:string}>).checkpoint_digest = compositionDigest(checkpoint);
  const actual = f.build(), store = new FileCreationCompositionStore(f.owners);
  const sources = new DesktopCreationCompositionSources({ store, artifacts: f.artifacts, utilityRoot: f.root, runtimeResolver: () => new FfmpegRuntimeResolver().resolve({ isPackaged: false, repositoryRoot: new URL("../../../..", import.meta.url).pathname }) });
  const service = new CreationCompositionService({ store, authority: actual.authority, sources, digest: compositionDigest });
  const admitted = await service.admit(request, signal());
  const result = await service.materialize(admitted.id, signal());
  expect(await sources.resolveBytes(admitted.id, result.sources[0]!.artifact, signal())).toEqual(new Uint8Array(f.bytes));
  await writeFile(join(f.tasksRoot, f.checkpoint.task_id, f.record.path), imageBytes([77, 4, 5]));
  await expect(actual.authority.prepare({ ...request, id: "corrupt_selected_child" }, signal())).rejects.toThrow();
  await expect(service.materialize(admitted.id, signal())).rejects.toThrow();
}, 30_000);

it("still rejects inventory that differs from the original committed record identity", async () => {
  const f = await fixture(), changed = structuredClone(f.checkpoint);
  changed.context.inventory[0]!.size_bytes++;
  await expect(f.build().checkpoints.save(changed)).rejects.toThrow("producer_checkpoint_artifact_mismatch");
  expect(await f.raw.load(changed.task_id)).toEqual(changed);
  expect(await f.build().captures.get(changed.task_id, compositionDigest(changed))).toBeUndefined();
});
