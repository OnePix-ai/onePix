import { PipelineRecipeOwner } from "../../src/utility/composition/pipeline-recipe-owner.js";
import { createDesktopCreationResourceSources } from "../../src/utility/resources/sources.js";
import { loadCreationResources } from "../../src/utility/task-session/creation-resources.js";
import { sourcePage } from "../../../../packages/agent-contracts/test/creation-source-fixture.js";
import { creationAppliedResourceProof } from "@onepix/agent-contracts";
import { mkdir, mkdtemp, realpath, rm, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { creationSourceAdoptionSchema, createStandardInput, CreationCompositionService, CreationOperationService, CreationSessionService, compositionAdmissionSchema, type CompositionRequest, type ResourceOwnerCommit } from "@onepix/application";
import { pipelineRequestSchema, templateBundleRefSchema, taskSessionSchema, styleProfileBodySchema, artifactRefSchema } from "@onepix/domain";
import { source as styleSource } from "../../../../packages/resources/test/style-profile-fixture.js";
import { creationAdmissionAuthorization, creationAdmissionSchema } from "@onepix/agent-contracts";
import { FileCreationJournalStore, FileCompositionExecutionStore, FileCreationAdmissionStore, FileCreationSessionStore, FileResourceAttachmentStore, FileStyleRenderAttemptStore, FsArtifactStore, FsCheckpointStore, FsTaskStore, FsTaskWorkspaceStore, FileResourceOwnerRepository, FileResourceCatalog, TaskResourceStore, resourceOwnerCommandDigest } from "@onepix/persistence";
import { recordFileName } from "../../../../packages/persistence/src/agent-record-file.js";
import { FileCreationCompositionStore } from "../../../../packages/persistence/src/creation-composition-store.js";
import { DesktopCreationCompositionAuthority, compositionDigest } from "../../src/utility/media/creation-composition-authority.js";
import { StandardArtifactManifestRegistry } from "../../src/utility/standard/media-service.js";
import { DesktopCreationCompositionSources } from "../../src/utility/media/creation-composition-service.js";
import { CreationStyleSceneOwner } from "../../src/utility/media/creation-style-scene-owner.js";
import { CreationCompositionExecutionAuthority, creationCompositionExecutionIntent } from "../../src/utility/media/creation-composition-execution.js";
import { CompositionExecutionService } from "../../src/utility/media/composition-execution-service.js";
import { StyleSceneRenderService } from "../../src/utility/media/style-scene-render-service.js";
import { TemplateRenderService } from "../../src/utility/media/template-render-service.js";
import { ImmutableTemplateBundleLoader, StyleFontLoader, StylePlanePublisher } from "@onepix/resources/node";
import { renderTextMeasurementsSchema } from "@onepix/media";
import { creationStyleBindings } from "../../src/utility/task-session/creation-resources.js";
import { FfmpegRuntimeResolver } from "@onepix/media/node";
import { imageBytes, imagePlan, harness, digest as mediaByteDigest } from "../../../../packages/media/test/composition-fixture.js";

const roots: string[] = [];
const clock = { now: () => new Date("2026-09-08T00:00:00.000Z") };
const signal = () => new AbortController().signal;
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function setup(media?: { bytes: Uint8Array; kind: "video" }, secondRevision?: Uint8Array) {
  const root = await mkdtemp(join(tmpdir(), "onepix-composition-owner-")); roots.push(root);
  const taskRoot = join(root, "tasks"); const owners = join(root, "owners");
  const png = imageBytes([25, 45, 60], 192, 96, true); const bytes = media?.bytes ?? png; const raw = imagePlan(secondRevision ? [png, secondRevision] : [png]); raw.document.resource_bindings = [];
  if (secondRevision) {
    const second = raw.document.artifacts[1]!;
    const oldId = second.id; second.id = raw.document.artifacts[0]!.id; second.revision = 1;
    const selected = { id: second.id, revision: second.revision };
    for (const shot of raw.document.shots) {
      shot.candidates = shot.candidates.map(ref => ref.id === oldId ? selected : ref);
      if (shot.selected_visual?.id === oldId) shot.selected_visual = selected;
    }
    for (const clip of raw.document.timeline.clips) if (clip.artifact.id === oldId) clip.artifact = selected;
    raw.sources[1]!.original = { ...selected, digest: second.digest };
  }
  if (media) { const artifact = artifactRefSchema.parse({ ...raw.sources[0]!.artifact, kind: media.kind, digest: mediaByteDigest(bytes) }); raw.sources[0]!.artifact = artifact; raw.document.artifacts[0] = { ...raw.document.artifacts[0]!, kind: media.kind, content: artifact, digest: artifact.digest }; raw.document.shots[0]!.visual_motion = { kind: "native_video" }; }
  const task_id = raw.sources[0]!.artifact.task_id; const task_session_id = `task_session_${"a".repeat(26)}`;
  const artifacts = new FsArtifactStore(taskRoot, clock); const record = await artifacts.put({ bytes, task_id, kind: media?.kind ?? "image", path: media ? "original/source.mp4" : "original/source.png" });
  const records = [record];
  if (secondRevision) records.push(await artifacts.put({ bytes: secondRevision, task_id, kind: "image", path: "original/source-revision-1.png" }));
  const workspaces = new FsTaskWorkspaceStore(taskRoot);
  await workspaces.create({ schema_version: 1, task_id, display_title: "Composition source", output_policy: "global", created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() });
  const tasks = new FsTaskStore(taskRoot); await tasks.saveRun({ schema_version: 1, origin:{kind:"creation",operation_id:"generate_1",task_session_id}, task_id, pipeline_id: "standard", pipeline_version: "1.0.0", provider_invocation_scope: "direct", status: "running", created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() });
  const request = { schema_version: 1 as const, pipeline_id: "standard", pipeline_version: "1.0.0", input: { topic: "Fixture source inventory" } };
  const input = { operation_id: "generate_1", task_id, task_session_id, scope: "global" as const, input_revision: 0, document: raw.document, resource_catalog_revision: 0, request, resources: [], models: [], budget: { max_calls: 1, max_cost_microunits: 0 }, estimated_cost: { kind: "known" as const, microunits: 0 } };
  const parent = creationAdmissionSchema.parse({ ...input, schema_version: 2, source: { kind: "direct" }, identity_digest: compositionDigest({ kind: "direct", ...input }), input_digest: compositionDigest(request), intent_journal_revision: null, admitted_at: clock.now().toISOString() });
  const admissions = new FileCreationAdmissionStore(owners); await admissions.save(parent);
  const sessions = new FileCreationSessionStore(owners);
  const sessionService = new CreationSessionService({ store: sessions, clock });
  await sessionService.create({ task_session_id, scope: "global", document: raw.document, resource_catalog_revision: 0, execution_policy: { schema_version: 1, mode: "direct", submitted_input_revision: 0 } });
  const operations = new CreationOperationService({ store: sessions, clock, authorization: { resolve: async () => ({ scope: "global", capabilities: ["standard"], ...creationAdmissionAuthorization(parent) }) }, port: { id: "fixture", supports_idempotency_lookup: false, submit: async () => { throw Error("No provider submission in source materialization"); }, lookup: async () => undefined } });
  await operations.prepare({ task_session_id, expected_revision: 0, operation_id: parent.operation_id, stage: "brief", document_revision: 0, input_revision: 0, input_digest: parent.input_digest, capability: "standard", resource_versions: [], estimated_cost: { kind: "known", microunits: 0 } });
  await operations.markDispatched({ task_session_id, expected_revision: 1, operation_id: parent.operation_id });
  const checkpoints = new FsCheckpointStore(taskRoot);
  const checkpoint = { schema_version: 1 as const, task_id, pipeline_id: "standard", pipeline_version: "1.0.0", request_sha256: parent.input_digest, updated_at: clock.now().toISOString(), completed_stage: "produce_assets" as const, next_stage: "post_production" as const, external_task_refs: {}, context: { task_id, inventory: records.map((entry, i) => ({ artifact: raw.sources[i]!.artifact, frame_index: i, operation: "visual", path: entry.path, size_bytes: entry.size })) } };
  await checkpoints.save(checkpoint);
  const intent: CompositionRequest = { schema_version: 1, id: "compose_1", parent_operation_id: parent.operation_id, expected_parent_digest: compositionDigest(parent), task_session_id, work: { kind: "existing", revision: 0 }, variant: { id: "preview_1", revision: 0, kind: "authored", purpose: "preview", policy_version: "composition-v1", title_policy: "first_visual_shot" }, styles: [], origins: raw.document.artifacts.map(artifact => ({ artifact: { id: artifact.id, revision: artifact.revision }, producer_operation_id: parent.operation_id, checkpoint_digest: compositionDigest(checkpoint) })) };
  const observations = { runtime_resolves: 0 };
  const runtimeResolver = () => { observations.runtime_resolves++; return new FfmpegRuntimeResolver().resolve({ isPackaged: false, repositoryRoot: new URL("../../../..", import.meta.url).pathname }); };
  const build = (store = new FileCreationCompositionStore(owners)) => {
    const authority = new DesktopCreationCompositionAuthority({ admissions: new FileCreationAdmissionStore(owners), sessions: new FileCreationSessionStore(owners), tasks, workspaces, checkpoints, artifacts });
    const registry = new StandardArtifactManifestRegistry();
    const sources = new DesktopCreationCompositionSources({ store, artifacts, runtimeResolver, utilityRoot: root, artifactManifest: registry });
    return { store, authority, sources, registry, service: new CreationCompositionService({ store, authority, sources, digest: compositionDigest }) };
  };
  return { root, taskRoot, owners, bytes, raw, parent, intent, artifacts, record, records, checkpoints, checkpoint, workspaces, sessions, build, observations, operations };
}
it.each(["read-refused", "cancelled"] as const)("settles every producer proof read before %s", async refusal => {
  const env = await setup(), authority = env.build().authority, options = authority.options;
  const releases: (() => void)[] = [], observers: { mockRestore(): void }[] = [], started = new Set<string>();
  const gate = () => new Promise<void>(resolve => releases.push(resolve));
  const gates = [gate(), gate(), gate(), gate()];
  const original = Error(`producer_${refusal}`), controller = new AbortController();
  const get = options.sessions.get.bind(options.sessions), document = options.sessions.getDocument.bind(options.sessions), workspace = options.workspaces.load.bind(options.workspaces), run = options.tasks.loadRun.bind(options.tasks);
  let result: Promise<{ error: unknown }> | undefined, settled = false;
  try {
    observers.push(vi.spyOn(options.sessions, "get").mockImplementation(async (...args) => { started.add("state"); await gates[0]; if (refusal === "read-refused") throw original; return get(...args); }));
    observers.push(vi.spyOn(options.sessions, "getDocument").mockImplementation(async (...args) => { started.add("document"); await gates[1]; return document(...args); }));
    observers.push(vi.spyOn(options.workspaces, "load").mockImplementation(async (...args) => { started.add("workspace"); await gates[2]; return workspace(...args); }));
    observers.push(vi.spyOn(options.tasks, "loadRun").mockImplementation(async (...args) => { started.add("run"); await gates[3]; return run(...args); }));
    result = authority.resolveProducerOwner(env.parent.operation_id, controller.signal)
      .then(() => ({ error: undefined }), error => ({ error }))
      .then(value => { settled = true; return value; });
    await vi.waitFor(() => expect([...started].sort()).toEqual(["document", "run", "state", "workspace"]), { timeout: 1000, interval: 10 });
    if (refusal === "cancelled") controller.abort(original);
    releases[0]!(); await new Promise(resolve => setImmediate(resolve));
    expect(settled).toBe(false);
    releases.forEach(release => release());
    expect((await result).error).toBe(original);
  } finally {
    releases.forEach(release => release()); await result;
    observers.forEach(observer => observer.mockRestore());
  }
});

it("uses one verified source read for a probe and never reuses bytes across probes", async()=>{
  const env=await setup(), {service,sources,store}=env.build();
  const admission=await service.admit(env.intent,signal());
  const value=await store.savePublication(await sources.materialize(admission,admission.sources[0]!,signal()));
  const reads=vi.spyOn(env.artifacts,"getVerified");
  await sources.probe(admission,value,signal());
  expect(reads).toHaveBeenCalledTimes(1);
  reads.mockResolvedValueOnce(undefined);
  await expect(sources.probe(admission,value,signal())).rejects.toThrow("composition_artifact_record_mismatch");
});

it("retains both selected revisions of one artifact across interrupted publication and restart", async () => {
  const secondBytes = imageBytes([150, 20, 60], 192, 96, true);
  const env = await setup(undefined, secondBytes); const first = env.build();
  const admitted = await first.service.admit(env.intent, signal());
  expect(admitted.sources.map(pin => [pin.original.id, pin.original.revision])).toEqual([["image_a", 0], ["image_a", 1]]);
  const duplicate = compositionAdmissionSchema.safeParse({ ...admitted, sources: [...admitted.sources, { ...admitted.sources[0], intended: { ...admitted.sources[0]!.intended, id: `art_${"z".repeat(26)}`, path: "composition/duplicate.png" } }] });
  expect(duplicate.success).toBe(false);
  if (duplicate.success) throw Error("Duplicate source tuple accepted");
  expect(duplicate.error.issues.some(issue => issue.message === "composition_duplicate_source")).toBe(true);
  const save = first.store.savePublication.bind(first.store);
  first.store.savePublication = async publication => {
    if (publication.artifact.id === admitted.sources[1]!.intended.id) throw Error("second revision receipt interrupted");
    return save(publication);
  };
  await expect(first.service.materialize(admitted.id, signal())).rejects.toThrow("second revision receipt interrupted");
  expect(env.observations.runtime_resolves).toBe(1);
  expect(await env.artifacts.list(admitted.task_id)).toHaveLength(4);
  const restarted = env.build(); const result = await restarted.service.materialize(admitted.id, signal());
  await expect(restarted.store.savePublication({ ...result.sources[0]!.publication, source: result.sources[1]!.publication.source })).rejects.toThrow("composition_publication_mismatch");
  await expect(restarted.store.saveProbe({ ...result.sources[0]!.receipt, source: result.sources[1]!.receipt.source })).rejects.toThrow("composition_probe_mismatch");
  for (const [i, expected] of [env.bytes, secondBytes].entries()) {
    const value = result.sources[i]!; const pin = admitted.sources[i]!;
    expect(value.artifact.id).toBe(pin.intended.id);
    expect(value.publication.record.path).toBe(pin.intended.path);
    expect(value.receipt).toMatchObject({ source: { id: "image_a", revision: i } });
    expect(await restarted.sources.resolveBytes(admitted.id, value.artifact, signal())).toEqual(new Uint8Array(expected));
    expect(await env.artifacts.get(admitted.task_id, env.records[i]!.path)).toEqual(expected);
  }
  expect(await env.build().service.materialize(admitted.id, signal())).toEqual(result);
  expect(await env.artifacts.list(admitted.task_id)).toHaveLength(4);
  expect(env.observations.runtime_resolves).toBe(2);
  expect((await env.sessions.get(env.parent.task_session_id))!.document).toEqual(env.raw.document);
}, 30_000);

it("composes the actual admitted creation work through the shared kernel and verifies the same output after restart", async () => {
  const env = await setup(), base = env.build();
  const admission = await base.service.admit(env.intent, signal());
  const materialized = await base.service.materialize(admission.id, signal());
  const tasks = new FsTaskStore(env.taskRoot), resources = new TaskResourceStore(env.taskRoot);
  await tasks.saveMetadata(admission.task_id, { task_id: admission.task_id, status: "running", created_at: env.parent.admitted_at, input: env.parent.request.input });
  const owner = new CreationStyleSceneOwner({ store: base.store, authority: base.authority, sources: base.sources, resources, styles: new FileResourceOwnerRepository({ root: env.owners, kind: "style", body: styleProfileBodySchema, isSystemId: () => false }) });
  const options = { owner, sources: base.sources, artifacts: env.artifacts, resources, scene_manifests: [] };
  const intent = creationCompositionExecutionIntent(admission.id);
  const authority = new CreationCompositionExecutionAuthority(options);
  const authorized = await authority.resolve(intent, signal());
  expect(authorized.owner).toEqual({ kind: "creation", id: admission.id, digest: compositionDigest(admission) });
  expect(authorized.sources[0]!.artifact).toEqual(materialized.sources[0]!.artifact);
  expect(authorized.document).toEqual(env.raw.document);
  expect(authorized.scenes).toEqual([{ shot_id: "shot_1", background: "#000000", media: { rect: { x: 0, y: 0, width: 160, height: 90 }, fit: "contain", position: "center", corner_radius_px: 0 }, layers: [{ kind: "media" }] }]);
  await expect(authority.resolve({ ...intent, execution_id: "unrelated_execution" }, signal())).rejects.toThrow(/identity/);
  const runtime = await new FfmpegRuntimeResolver().resolve({ isPackaged: false, repositoryRoot: new URL("../../../..", import.meta.url).pathname });
  const create = () => new CompositionExecutionService({ authority: new CreationCompositionExecutionAuthority(options), artifacts: env.artifacts, resources, runtime, utilityRoot: env.root, store: new FileCompositionExecutionStore(env.owners) });
  const first = await create().reconcile(intent, signal());
  if (first.status !== "ready") throw new Error("Expected original kernel publication");
  expect(first.video.evidence.video).toMatchObject({ width: 160, height: 90, frames: 30 });
  expect(first.thumbnail.image).toMatchObject({ width: 160, height: 90 });
  const records = await env.artifacts.list(admission.task_id);
  expect(records.filter(record => record.kind === "video")).toHaveLength(1);
  expect(await create().verify(intent, first.receipt_ref, signal())).toEqual(first);
  expect(await env.artifacts.list(admission.task_id)).toEqual(records);
  expect((await env.sessions.get(admission.task_session_id))!.document).toEqual(env.raw.document);
}, 30_000);
it("admits exact work and restores identical source bytes and actual probe after restart", async () => {
  const env = await setup(); const first = env.build();
  const admitted = await first.service.admit(env.intent, signal());
  expect(admitted.document).toEqual(env.raw.document);
  const result = await first.service.materialize(admitted.id, signal());
  expect(result.sources[0]!.evidence).toMatchObject({ kind: "image", width: 192, height: 96, orientation: 1 });
  expect(await env.artifacts.get(admitted.task_id, admitted.sources[0]!.intended.path)).toEqual(env.bytes);
  expect(await env.artifacts.get(admitted.task_id, env.record.path)).toEqual(env.bytes);
  const restarted = env.build();
  expect(restarted.registry.resolve(result.sources[0]!.artifact)).toBeUndefined();
  expect(await restarted.sources.resolveBytes(admitted.id, result.sources[0]!.artifact, signal())).toEqual(new Uint8Array(env.bytes));
  expect(restarted.registry.resolve(result.sources[0]!.artifact)).toEqual(result.sources[0]!.publication.record);
  expect(await restarted.service.materialize(admitted.id, signal())).toEqual(result);
  expect(await env.artifacts.list(admitted.task_id)).toHaveLength(2);
  expect(env.observations.runtime_resolves).toBe(1);
  expect((await env.sessions.get(env.parent.task_session_id))!.document).toEqual(env.raw.document);
}, 30_000);
it("reconciles publication before receipt under its previously committed identity", async () => {
  const env = await setup(); const first = env.build(); const admitted = await first.service.admit(env.intent, signal());
  const real = first.store.savePublication.bind(first.store); let interrupted = false;
  first.store.savePublication = async value => { if (!interrupted) { interrupted = true; throw Error("receipt interrupted"); } return real(value); };
  await expect(first.service.materialize(admitted.id, signal())).rejects.toThrow("receipt interrupted");
  expect(await env.artifacts.list(admitted.task_id)).toHaveLength(2);
  const result = await env.build().service.materialize(admitted.id, signal());
  expect(result.sources[0]!.artifact.id).toBe(admitted.sources[0]!.intended.id);
  expect(await env.artifacts.list(admitted.task_id)).toHaveLength(2);
}, 30_000);
it("rejects reused child payload, forged artifact ID and changed source bytes", async () => {
  const env = await setup(); const owner = env.build(); await owner.service.admit(env.intent, signal());
  await expect(owner.service.admit({ ...env.intent, variant: { ...env.intent.variant, purpose: "export" } }, signal())).rejects.toThrow("composition_identity_conflict");
  const forged = structuredClone(env.intent); forged.id = "forged"; forged.work = { kind: "generated_candidate", document: structuredClone(env.raw.document), checkpoint_digest: compositionDigest(env.checkpoint) }; forged.work.document.revision = 1;
  const content = forged.work.document.artifacts[0]!; if (content.kind === "text") throw Error("image expected");
  content.content = { ...content.content, id: `art_${"z".repeat(26)}` };
  await expect(owner.service.admit(forged, signal())).rejects.toThrow("composition_inventory_source_missing");
  await writeFile(join(env.taskRoot, env.parent.task_id, env.record.path), imageBytes([10, 20, 30], 192, 96));
  await expect(owner.service.materialize(env.intent.id, signal())).rejects.toThrow();
  expect(await env.artifacts.list(env.parent.task_id)).toHaveLength(1);
});
it("retains an exact generated candidate and original checkpoint after current work and checkpoint advance", async () => {
  const env = await setup(); const owner = env.build();
  const candidate = structuredClone(env.raw.document); candidate.revision = 1; candidate.brief.title = "Generated candidate";
  const intent = { ...env.intent, work: { kind: "generated_candidate" as const, document: candidate, checkpoint_digest: compositionDigest(env.checkpoint) } };
  const admission = await owner.service.admit(intent, signal());
  await env.checkpoints.save({ ...env.checkpoint, updated_at: "2026-09-08T01:00:00.000Z", next_stage: "finalize" });
  await env.operations.recordOutcome({ task_session_id: env.parent.task_session_id, expected_revision: 2, operation_id: env.parent.operation_id, outcome: { status: "succeeded", artifacts: [env.raw.sources[0]!.artifact] } });
  const edited = structuredClone(env.raw.document); edited.revision = 1; edited.brief.title = "User revision";
  await new CreationSessionService({ store: env.sessions, clock }).reviseDocument({ task_session_id: env.parent.task_session_id, expected_revision: 3, operation_id: "edit_1", document: edited });
  const result = await env.build().service.materialize(admission.id, signal());
  expect(result.admission.document).toEqual(candidate);
  expect((await env.sessions.get(env.parent.task_session_id))!.document.brief.title).toBe("User revision");
  expect(result.admission.provenance[0]!.checkpoint).toEqual(env.checkpoint);
  expect(result.admission.document_digest).not.toBe(compositionDigest(edited));
}, 30_000);
it("rejects unknown checkpoint and record path/size authority even when bytes digest matches", async () => {
  const env = await setup(); const owner = env.build();
  await expect(owner.service.admit({ ...env.intent, origins: [{ ...env.intent.origins[0], checkpoint_digest: "a".repeat(64) }] }, signal())).rejects.toThrow("composition_checkpoint_mismatch");
  const changed = structuredClone(env.checkpoint); changed.context.inventory[0]!.size_bytes++;
  await env.checkpoints.save(changed);
  await expect(owner.service.admit({ ...env.intent, origins: [{ ...env.intent.origins[0], checkpoint_digest: compositionDigest(changed) }] }, signal())).rejects.toThrow("composition_artifact_record_mismatch");
  changed.context.inventory[0]!.size_bytes--; changed.context.inventory[0]!.path = "unadmitted/source.png";
  await env.checkpoints.save(changed);
  await expect(owner.service.admit({ ...env.intent, origins: [{ ...env.intent.origins[0], checkpoint_digest: compositionDigest(changed) }] }, signal())).rejects.toThrow("composition_artifact_record_mismatch");
  expect(await owner.store.get(env.intent.id)).toBeUndefined();
});
it("does not allow a fabricated materialization pin or resolve an alias with equal bytes", async () => {
  const env = await setup(); const owner = env.build(); const admission = await owner.service.admit(env.intent, signal());
  const pin = structuredClone(admission.sources[0]!); pin.intended.id = `art_${"z".repeat(26)}`;
  await expect(owner.sources.materialize(admission, pin, signal())).rejects.toThrow("composition_source_selection_mismatch");
  const result = await owner.service.materialize(admission.id, signal());
  const alias = { ...result.sources[0]!.artifact, id: `art_${"z".repeat(26)}` };
  expect(await env.build().sources.resolveBytes(admission.id, alias, signal())).toBeUndefined();
  const controller = new AbortController(); controller.abort();
  await expect(owner.service.materialize(admission.id, controller.signal)).rejects.toThrow();
  expect(await env.artifacts.list(admission.task_id)).toHaveLength(2);
}, 30_000);
async function additionalOwner(env: Awaited<ReturnType<typeof setup>>, label: "b" | "c" | "d", project: boolean | string = false, adoptedDocument?: typeof env.raw.document, resources: typeof env.parent.resources = [], globalOutput = false, requestOverride?: typeof env.parent.request) {
  const task_id = `task_${label.repeat(26)}`; const task_session_id = `task_session_${label.repeat(26)}`; const operation_id = `producer_${label}`;
  const document = structuredClone(adoptedDocument ?? env.raw.document);
  if (!adoptedDocument) {
    const artifact = document.artifacts[0]!; if (artifact.kind === "text") throw Error("Image expected"); artifact.content = { ...artifact.content, task_id };
  }
  const scope = project ? { scope: "project" as const, project_id: typeof project === "string" ? project : `project_${"p".repeat(26)}` } : { scope: "global" as const };
  const request = requestOverride ?? env.parent.request;
  const input = { operation_id, task_id, task_session_id, ...scope, input_revision: 0, document, resource_catalog_revision: 0, request, resources, models: [], budget: { max_calls: 1, max_cost_microunits: 0 }, estimated_cost: { kind: "known" as const, microunits: 0 } };
  const parent = creationAdmissionSchema.parse({ ...input, schema_version: 2, source: { kind: "direct" }, identity_digest: compositionDigest({ kind: "direct", ...input }), input_digest: compositionDigest(request), intent_journal_revision: null, admitted_at: clock.now().toISOString() });
  await new FileCreationAdmissionStore(env.owners).save(parent);
  await env.workspaces.create({ schema_version: 1, task_id, display_title: label, output_policy: globalOutput ? "global" : scope.scope, ...(project ? { project_id: scope.project_id } : {}), created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() });
  await new FsTaskStore(env.taskRoot).saveRun({ schema_version: 1, origin:{kind:"creation",operation_id,task_session_id}, task_id, pipeline_id: "standard", pipeline_version: "1.0.0", provider_invocation_scope: "direct", status: "running", created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() });
  await new CreationSessionService({ store: env.sessions, clock }).create({ task_session_id, ...scope, document, resource_catalog_revision: 0, execution_policy: { schema_version: 1, mode: "direct", submitted_input_revision: 0 } });
  const operations = new CreationOperationService({ store: env.sessions, clock, authorization: { resolve: async () => ({ ...scope, capabilities: ["standard"], ...creationAdmissionAuthorization(parent) }) }, port: { id: "fixture", supports_idempotency_lookup: false, submit: async () => { throw Error("No generation"); }, lookup: async () => undefined } });
  await operations.prepare({ task_session_id, expected_revision: 0, operation_id, stage: "brief", document_revision: 0, input_revision: 0, input_digest: parent.input_digest, capability: "standard", resource_versions: document.resource_bindings, estimated_cost: { kind: "known", microunits: 0 } });
  await operations.markDispatched({ task_session_id, expected_revision: 1, operation_id });
  const record = await env.artifacts.put({ bytes: env.bytes, task_id, path: "original/source.png", kind: "image" });
  const artifact = document.artifacts[0]!; if (artifact.kind === "text") throw Error("Image expected");
  const checkpoint = { ...env.checkpoint, task_id, request_sha256: parent.input_digest, context: { task_id, inventory: [{ artifact: artifact.content, frame_index: 0, operation: "visual", path: record.path, size_bytes: record.size }] } };
  if (!adoptedDocument) await env.checkpoints.save(checkpoint);
  return { parent, document, checkpoint, record };
}
it.each([false, true])("rejects unadopted sources even in shared scope (other project=%s)", async project => {
  const env = await setup(); const producer = await additionalOwner(env, "b", project);
  const document = structuredClone(producer.document); document.revision = 1;
  const intent = { ...env.intent, work: { kind: "generated_candidate", document, checkpoint_digest: compositionDigest(env.checkpoint) }, origins: [{ artifact: { id: document.artifacts[0]!.id, revision: 0 }, producer_operation_id: producer.parent.operation_id, checkpoint_digest: compositionDigest(producer.checkpoint) }] };
  await expect(env.build().service.admit(intent, signal())).rejects.toThrow(project ? "composition_source_scope_denied" : "composition_source_not_adopted");
  expect(await env.build().store.get(env.intent.id)).toBeUndefined();
});
it("copies an explicitly adopted cross-task source using its original exact inventory authority", async () => {
  const env = await setup(); const producer = await additionalOwner(env, "b"); const consumer = await additionalOwner(env, "c", false, producer.document);
  const intent = { ...env.intent, id: "compose_adopted", parent_operation_id: consumer.parent.operation_id, expected_parent_digest: compositionDigest(consumer.parent), task_session_id: consumer.parent.task_session_id, origins: [{ artifact: { id: producer.document.artifacts[0]!.id, revision: 0 }, producer_operation_id: producer.parent.operation_id, checkpoint_digest: compositionDigest(producer.checkpoint) }] };
  const owner = env.build(); const admission = await owner.service.admit(intent, signal());
  const result = await owner.service.materialize(admission.id, signal());
  expect(result.sources[0]!.artifact.task_id).toBe(consumer.parent.task_id);
  expect(result.admission.sources[0]!.source.task_id).toBe(producer.parent.task_id);
  expect(await env.artifacts.get(producer.parent.task_id, producer.record.path)).toEqual(env.bytes);
  expect(await env.artifacts.get(consumer.parent.task_id, result.sources[0]!.publication.record.path)).toEqual(env.bytes);
}, 30_000);
it("resolves a real scoped default once, keeps its pin after restart, and keeps adopted styles independent of prompt context", async () => {
  const env = await setup(); const content = styleSource(); const ref = content.metadata.ref;
  const styles = new FileResourceOwnerRepository({ root: env.owners, kind: "style", body: styleProfileBodySchema, isSystemId: () => false });
  const catalog = new FileResourceCatalog({ root: env.owners, describe: () => { throw Error("Catalog listing is not used for exact default resolution"); } });
  const slot = { kind: "style" as const, scope: { kind: "global" as const }, purpose: "creation" };
  const command: ResourceOwnerCommit<typeof content.body> = { schema_version: 1, action: "create", primary: { kind: "content", expected_revision: null, expected_state_revision: null, content, state: { ref, state_revision: 0, status: { lifecycle: "live", requested_enabled: true, effective_ref: ref, validation: { state: "passed", ref, issues: [] }, projection: { state: "ready", ref, issues: [] } } } }, default_changes: [{ slot, expected_revision: null, target: ref }] };
  const commit = async (value: ResourceOwnerCommit<typeof content.body>, id: string) => { const context = { actor: "system" as const, task_scope: { kind: "global" as const }, allow_global: true, timestamp: clock.now().toISOString(), operation_id: `resource_operation_${id}` }; const result = await styles.commit({ ...context, command_digest: resourceOwnerCommandDigest(value, context) }, value); if (result.status !== "ok") throw Error(JSON.stringify(result)); };
  await commit(command, "style_create");
  const document = structuredClone(env.raw.document); document.resource_bindings = [{ ref, target_shot_id: document.shots[0]!.id }];
  const resourceSignal = new AbortController().signal;
  const host=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:resourceSignal,deferredKnowledgeSignal:resourceSignal,root:env.owners,resourcesRoot:resolve("resources"),policyKeys:{knowledge:"1".repeat(64),skill:"2".repeat(64),style:"3".repeat(64)}});
  const metadata=taskSessionSchema.parse({schema_version:1,task_session_id:`task_session_${"b".repeat(26)}`,kind:"agent",phase:"draft",revision:0,created_at:clock.now().toISOString(),updated_at:clock.now().toISOString(),display_title:"Film",output_policy:"global",agent_session_ids:[],run_task_ids:[]});
  const selectedContext=await loadCreationResources({taskSession:metadata,sources:async()=>host,metadata:{get:async()=>metadata},stage:"brief"});
  expect(selectedContext.pages.map(page=>page.ref)).toEqual([ref]);
  const originalProofs=selectedContext.pages.map(creationAppliedResourceProof);
  const parent = await additionalOwner(env, "b", false, document,originalProofs);
  const intent = { ...env.intent, id: "styled", parent_operation_id: parent.parent.operation_id, expected_parent_digest: compositionDigest(parent.parent), task_session_id: parent.parent.task_session_id, styles: [{ target_shot_id: document.shots[0]!.id, ref, selection: { kind: "default", purpose: "creation" } }] };
  const build = () => { const owner = env.build(); return new CreationCompositionService({ store: owner.store, authority: new DesktopCreationCompositionAuthority({ ...owner.authority.options, styles, catalog }), sources: owner.sources, digest: compositionDigest }); };
  const admission = await build().admit(intent, signal());
  await expect(build().admit({ ...intent, id: "unknown_default", styles: [{ ...intent.styles[0], selection: { kind: "default", purpose: "unknown" } }] }, signal())).rejects.toThrow("composition_style_default_mismatch");
  await commit({ schema_version: 1, action: "set_default", default_changes: [{ slot, expected_revision: 0, target: null }] }, "clear_style_default");
  expect(await build().admit(intent, signal())).toEqual(admission);

  const freshIntent = { ...intent, id: "substitute", styles: [{ ...intent.styles[0], selection: { kind: "authored" } }] };
  const childAdmission = await build().admit(freshIntent, signal());
  expect(childAdmission).toMatchObject({ styles: [{ ref }] });
  const unprovedParent = await additionalOwner(env, "c", false, document, []);
  const unprovedIntent = { ...freshIntent, id: "unproved_after_disable", parent_operation_id: unprovedParent.parent.operation_id, expected_parent_digest: compositionDigest(unprovedParent.parent), task_session_id: unprovedParent.parent.task_session_id };
  const conflictingParent = await additionalOwner(env, "d", false, document, [creationAppliedResourceProof({ ...sourcePage("{}", "style"), ref: { ...ref, digest: "f".repeat(64) } })]);
  const conflictingIntent = { ...freshIntent, id: "conflicting_while_effective", parent_operation_id: conflictingParent.parent.operation_id, expected_parent_digest: compositionDigest(conflictingParent.parent), task_session_id: conflictingParent.parent.task_session_id };
  await expect(build().admit(conflictingIntent, signal())).resolves.toMatchObject({ styles: [{ ref }] });
  await commit({ schema_version: 1, action: "set_enabled", primary: { kind: "state", expected_revision: 0, expected_state_revision: 0, state: { ref, state_revision: 1, status: { lifecycle: "live", requested_enabled: false, effective_ref: null, validation: { state: "passed", ref, issues: [] }, projection: { state: "ready", ref, issues: [] } } } }, default_changes: [] }, "disable_style");
  expect(await build().admit(intent, signal())).toEqual(admission);
  expect(await build().admit(freshIntent, signal())).toEqual(childAdmission);
  await expect(build().admit(unprovedIntent, signal())).rejects.toThrow("composition_style_not_effective");
  await expect(build().admit({ ...conflictingIntent, id: "conflicting_after_disable" }, signal())).rejects.toThrow("composition_style_not_effective");
  await expect(build().admit({ ...intent, id: "retained_original_parent", styles: [{ ...intent.styles[0], selection: { kind: "authored" } }] }, signal())).resolves.toMatchObject({ styles: [{ ref }] });
  expect(parent.parent.resources).toEqual(originalProofs);
}, 60_000);
it("preserves real decoded native frame clocks and audio sample extent in a restarted receipt", async () => {
  const generator = await harness(); roots.push(generator.root);
  const video = await generator.run(["-f", "lavfi", "-i", "testsrc2=s=160x90:r=30", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ac", "2"], "mp4");
  const env = await setup({ bytes: video.bytes, kind: "video" }); const owner = env.build(); const admission = await owner.service.admit(env.intent, signal());
  const result = await owner.service.materialize(admission.id, signal());
  const evidence = result.sources[0]!.evidence;
  expect(evidence).toMatchObject({ kind: "video", width: 160, height: 90, audio: { sample_rate: 48000, channels: 2, samples: 48000 } });
  if (evidence.kind !== "video") throw Error("Native evidence expected");
  expect(evidence.frames).toHaveLength(30);
  expect(await env.build().service.materialize(admission.id, signal())).toEqual(result);
  expect(env.observations.runtime_resolves).toBe(1);
}, 30_000);
it("rejects tampered committed probe JSON without modifying original or materialized media", async () => {
  const env = await setup(); const owner = env.build(); const admission = await owner.service.admit(env.intent, signal());
  const result = await owner.service.materialize(admission.id, signal());
  const key = JSON.stringify(["probe", admission.id, [result.sources[0]!.original.id, result.sources[0]!.original.revision]]);
  const path = join(env.owners, "creation-compositions-v1", recordFileName(key));
  const envelope = JSON.parse(await readFile(path, "utf8")); envelope.record.value.evidence.width++;
  await writeFile(path, JSON.stringify(envelope));
  await expect(env.build().service.materialize(admission.id, signal())).rejects.toThrow();
  expect(await env.artifacts.get(admission.task_id, env.record.path)).toEqual(env.bytes);
  expect(await env.artifacts.get(admission.task_id, admission.sources[0]!.intended.path)).toEqual(env.bytes);
}, 30_000);
it.each([false, true])("admits explicitly adopted global media into a project (global output=%s)", async globalOutput => {
  const env = await setup(); const consumer = await additionalOwner(env, "b", true, env.raw.document, [], globalOutput);
  const intent = { ...env.intent, parent_operation_id: consumer.parent.operation_id, expected_parent_digest: compositionDigest(consumer.parent), task_session_id: consumer.parent.task_session_id };
  const owner = env.build(); const admission = await owner.service.admit(intent, signal());
  expect(admission.scope).toEqual({ kind: "project", project_id: consumer.parent.project_id });
  const result = await env.build().service.materialize(admission.id, signal());
  expect(result.sources[0]!.artifact.task_id).toBe(consumer.parent.task_id);
  expect(await env.artifacts.get(env.parent.task_id, env.record.path)).toEqual(env.bytes);
  expect(await env.artifacts.get(consumer.parent.task_id, result.sources[0]!.publication.record.path)).toEqual(env.bytes);
}, 30_000);
it("rejects unadopted global media requested by a project work", async () => {
  const env = await setup(); const consumer = await additionalOwner(env, "b", true);
  const candidate = structuredClone(env.raw.document); candidate.revision = 1;
  const intent = { ...env.intent, parent_operation_id: consumer.parent.operation_id, expected_parent_digest: compositionDigest(consumer.parent), task_session_id: consumer.parent.task_session_id, work: { kind: "generated_candidate", document: candidate, checkpoint_digest: compositionDigest(consumer.checkpoint) } };
  await expect(env.build().service.admit(intent, signal())).rejects.toThrow("composition_source_not_adopted");
});
it.each([false, true])("rejects project media crossing its scope despite global output policy (target project=%s)", async targetProject => {
  const env = await setup(); const producer = await additionalOwner(env, "b", true, undefined, [], true);
  const consumer = await additionalOwner(env, "c", targetProject ? `project_${"q".repeat(26)}` : false, producer.document);
  const intent = { ...env.intent, parent_operation_id: consumer.parent.operation_id, expected_parent_digest: compositionDigest(consumer.parent), task_session_id: consumer.parent.task_session_id, origins: [{ artifact: { id: producer.document.artifacts[0]!.id, revision: 0 }, producer_operation_id: producer.parent.operation_id, checkpoint_digest: compositionDigest(producer.checkpoint) }] };
  await expect(env.build().service.admit(intent, signal())).rejects.toThrow("composition_source_scope_denied");
});

it.each([false, true])("derives private scenes from adopted work after caption edits and reorder (recipe=%s)", async withRecipe => {
  const env = await setup(undefined, imageBytes([80, 100, 25], 192, 96, true));
  const content = styleSource(), ref = content.metadata.ref;
  const styles = new FileResourceOwnerRepository({ root: env.owners, kind: "style", body: styleProfileBodySchema, isSystemId: () => false });
  const context = { actor: "system" as const, task_scope: { kind: "global" as const }, allow_global: true, timestamp: clock.now().toISOString(), operation_id: "resource_operation_private_scene_style" };
  const command: ResourceOwnerCommit<typeof content.body> = { schema_version: 1, action: "create", primary: { kind: "content", expected_revision: null, expected_state_revision: null, content, state: { ref, state_revision: 0, status: { lifecycle: "live", requested_enabled: true, effective_ref: ref, validation: { state: "passed", ref, issues: [] }, projection: { state: "ready", ref, issues: [] } } } }, default_changes: [] };
  expect((await styles.commit({ ...context, command_digest: resourceOwnerCommandDigest(command, context) }, command)).status).toBe("ok");
  const document = structuredClone(env.raw.document);
  document.brief.title = "私有项目序章"; document.brief.output.width = 640; document.brief.output.height = 360;
  document.shots[1]!.caption = "第二镜的独立字幕"; document.shots[1]!.caption_timing = { start_frame: 5, duration_frames: 20 };
  document.resource_bindings = [{ ref }];
  const recipes = new PipelineRecipeOwner(new ImmutableTemplateBundleLoader(resolve("resources")));
  if (withRecipe) {
    const [prepared] = await recipes.prepare({ recipe: { bundle: templateBundleRefSchema.parse({ id: "onepix.1080x1920.video-default", version: "1.0.0", digest: "8d1fceaeacc456fe69592d2e11341c95c02e455ca58eabc9049e1d4dd1a12bfc" }), parameters: { title: "原作品配方标题", text: "原模板旧字幕" } } }, signal());
    for (const shot of document.shots) shot.recipe = prepared!.recipe;
    document.timeline.clips[0]!.start_frame = 30;
    document.timeline.clips[1]!.start_frame = 0;
    document.shots.reverse();
    document.timeline.clips.reverse();
  }
  const consumer = await additionalOwner(env, "b", true, document, [], true);
  const intent = { ...env.intent, id: "private_scenes", parent_operation_id: consumer.parent.operation_id, expected_parent_digest: compositionDigest(consumer.parent), task_session_id: consumer.parent.task_session_id, styles: [{ ref, selection: { kind: "authored" as const } }] };
  const base = env.build();
  const authority = new DesktopCreationCompositionAuthority({ ...base.authority.options, styles });
  const service = new CreationCompositionService({ ...base, authority, digest: compositionDigest });
  const admitted = await service.admit(intent, signal());
  const tasks = new FsTaskStore(env.taskRoot);
  await tasks.saveMetadata(admitted.task_id, { task_id: admitted.task_id, status: "running", created_at: consumer.parent.admitted_at, input: consumer.parent.request.input });
  const options = { store: base.store, authority, styles, sources: base.sources, resources: new TaskResourceStore(env.taskRoot), recipes };
  await expect(new CreationStyleSceneOwner(options).ensure(admitted.id, signal())).rejects.toThrow(/publication/);
  const materialized = await service.materialize(admitted.id, signal());
  const owner = new CreationStyleSceneOwner(options), prepared = await owner.ensure(admitted.id, signal());
  expect(prepared.budget).toMatchObject({ task_id: consumer.parent.task_id, scope: { kind: "project", project_id: consumer.parent.project_id }, parent: { kind: "creation", id: admitted.id, digest: compositionDigest(admitted) }, max_attempts: withRecipe ? 3 : 1 });
  expect(JSON.parse(new TextDecoder().decode((await options.resources.resolve(prepared.document_ref)).bytes))).toEqual(document);
  if (withRecipe) {
    const { recipes: _recipes, ...withoutRecipes } = options;
    await expect(new CreationStyleSceneOwner(withoutRecipes).ensure(admitted.id, signal())).rejects.toThrow("creation_original_recipe_service_missing");
  }
  const oldBudgetId = `creation_style_${compositionDigest({ admission: compositionDigest(admitted), policy: { id: "creation-style-v1", title: "first_visual_shot", layout: "automatic" } })}`;
  expect(prepared.budget.id).not.toBe(oldBudgetId);
  expect(prepared.budget.id).not.toBe(`creation_style_${compositionDigest({admission:compositionDigest(admitted),policy:{id:"creation-style-v2",title:"verified_recipe_or_first_visual_shot",caption:"current_work",layout:"verified_recipe_or_automatic"}})}`);
  const sceneAuthority = owner.sceneAuthority(admitted.id);
  await expect(sceneAuthority.resolve({ budget_id: oldBudgetId, shot_id: "shot_1" }, signal())).rejects.toThrow(/budget/);
  const first = await sceneAuthority.resolve({ budget_id: prepared.budget.id, shot_id: "shot_1" }, signal());
  const second = await sceneAuthority.resolve({ budget_id: prepared.budget.id, shot_id: "shot_2" }, signal());
  expect(first.scene).toMatchObject({ task_id: consumer.parent.task_id, output: { width: 640, height: 360 }, title: withRecipe ? "原作品配方标题" : null, caption: null, media: materialized.sources.find(source => source.original.id === document.shots.find(shot => shot.id === "shot_1")!.selected_visual!.id && source.original.revision === document.shots.find(shot => shot.id === "shot_1")!.selected_visual!.revision)!.artifact, layout: { kind: withRecipe ? "regions" : "automatic" } });
  expect(second.scene).toMatchObject({ title: withRecipe ? "原作品配方标题" : null, caption: "第二镜的独立字幕" });
  if (withRecipe) {const {colors:_lockedPalette,...layoutOverrides}=document.shots[0]!.recipe!.overrides;expect(second.scene.overrides).toEqual(layoutOverrides);if(content.body.schema_version!==1)throw Error("fixture schema");expect(second.profile.body).toMatchObject({rules:{colors:content.body.rules.colors}});}
  expect(first.timings).toEqual(withRecipe ? { title: { start_frame: 0, duration_frames: 30 } } : {});
  expect(second.timings).toEqual({ ...(withRecipe ? { title: { start_frame: 0, duration_frames: 30 } } : {}), caption: { start_frame: 5, duration_frames: 20 } });
  expect(first.work.digest).toBe(prepared.document_ref.digest);
  expect(first.context.task_scope).toEqual(admitted.scope);
  const probes = env.observations.runtime_resolves;
  expect(await new CreationStyleSceneOwner(options).ensure(admitted.id, signal())).toEqual(prepared);
  expect(env.observations.runtime_resolves).toBe(probes);
  await expect(sceneAuthority.resolve({ budget_id: "representative_budget", shot_id: "shot_1" }, signal())).rejects.toThrow(/budget/);
  await expect(sceneAuthority.resolve({ budget_id: prepared.budget.id, shot_id: "foreign_shot" }, signal())).rejects.toThrow(/shot/);
  const before = await readFile(join(env.taskRoot, admitted.task_id, "metadata.json"));
  await tasks.saveRun({ ...(await tasks.loadRun(admitted.task_id))!, status: "cancelled" });
  await expect(owner.ensure(admitted.id, signal())).rejects.toThrow();
  expect(await readFile(join(env.taskRoot, admitted.task_id, "metadata.json"))).toEqual(before);
}, 30_000);

it("verifies original private title and caption scene receipts before actual styled composition and restart", async () => {
  const env = await setup(), base = env.build(), resources = new TaskResourceStore(env.taskRoot);
  const repositoryRoot = new URL("../../../..", import.meta.url).pathname;
  const content = styleSource(), ref = content.metadata.ref;
  const styles = new FileResourceOwnerRepository({ root: env.owners, kind: "style", body: styleProfileBodySchema, isSystemId: () => false });
  const context = { actor: "system" as const, task_scope: { kind: "global" as const }, allow_global: true, timestamp: clock.now().toISOString(), operation_id: "resource_operation_composed_style" };
  const command: ResourceOwnerCommit<typeof content.body> = { schema_version: 1, action: "create", primary: { kind: "content", expected_revision: null, expected_state_revision: null, content, state: { ref, state_revision: 0, status: { lifecycle: "live", requested_enabled: true, effective_ref: ref, validation: { state: "passed", ref, issues: [] }, projection: { state: "ready", ref, issues: [] } } } }, default_changes: [] };
  expect((await styles.commit({ ...context, command_digest: resourceOwnerCommandDigest(command, context) }, command)).status).toBe("ok");
  const candidate = structuredClone(env.raw.document); candidate.revision = 1;
  candidate.brief.title = "山河 · 一素"; candidate.brief.output.width = 1080; candidate.brief.output.height = 1920;
  candidate.shots[0]!.caption = "光影之间，看见故事。";
  candidate.resource_bindings = creationStyleBindings([], [ref]);
  const intent = { ...env.intent, id: "styled_execution", work: { kind: "generated_candidate", document: candidate, checkpoint_digest: compositionDigest(env.checkpoint) }, styles: [{ ref, selection: { kind: "authored" } }] };
  const authority = new DesktopCreationCompositionAuthority({ ...base.authority.options, styles });
  const admission = await new CreationCompositionService({ ...base, authority, digest: compositionDigest }).admit(intent, signal());
  await new CreationCompositionService({ ...base, authority, digest: compositionDigest }).materialize(admission.id, signal());
  const tasks = new FsTaskStore(env.taskRoot);
  await tasks.saveMetadata(admission.task_id, { task_id: admission.task_id, status: "running", created_at: env.parent.admitted_at, input: env.parent.request.input });
  const owner = new CreationStyleSceneOwner({ store: base.store, authority, styles, sources: base.sources, resources });
  const prepared = await owner.ensure(admission.id, signal());
  await mkdir(join(env.root, "managed")); const managed = await realpath(join(env.root, "managed"));
  const fixturesRoot = join(repositoryRoot, "packages/media/test/fixtures/composition-style");
  const fixtures = JSON.parse(await readFile(join(fixturesRoot, "representative-captures.json"), "utf8")) as { captures: { file: string; original_capture: { text_measurements: unknown[]; host: { png_sha256: string } } }[] };
  let renders = 0, ids = 0;
  const render = new TemplateRenderService({ bundleLoader: new ImmutableTemplateBundleLoader(managed), ids: { nextRenderRequestId: () => `render_${String(++ids).padStart(26, "0")}`, nextCorrelationId: () => `correlation_${String(++ids).padStart(26, "0")}` }, bridge: { render: async payload => {
    renders++;
    const fixture = fixtures.captures.find(value => value.file === `representative-${payload.request.measure_text?.[0]}.png`)!;
    const bytes = new Uint8Array(await readFile(join(fixturesRoot, fixture.file)));
    // Replay existing actual development captures; this is a consumer integration test, not new Electron evidence.
    return { schema_version: 1, task_id: payload.request.task_id, correlation_id: payload.request.correlation_id, width: 1080, height: 1920, has_alpha: true, png: bytes.buffer, png_sha256: fixture.original_capture.host.png_sha256, text_measurements: renderTextMeasurementsSchema.parse(fixture.original_capture.text_measurements), diagnostics: [], render_duration_ms: 30 };
  } } });
  const scene = new StyleSceneRenderService({ authority: owner.sceneAuthority(admission.id), artifacts: env.artifacts, resources, attempts: new FileStyleRenderAttemptStore(env.owners), render, fonts: new StyleFontLoader({ packagedRoot: join(repositoryRoot, "resources"), files: new FileResourceAttachmentStore({ root: env.owners, isSystemId: () => false }) }), publisher: new StylePlanePublisher(managed) });
  const rendered = await scene.reconcile({ budget_id: prepared.budget.id, shot_id: "shot_1" }, signal());
  if (rendered.status !== "ready") throw new Error("Expected original private scene");
  const commonIntent = creationCompositionExecutionIntent(admission.id);
  const options = { owner, sources: base.sources, resources, artifacts: env.artifacts, scene, scene_manifests: [{ shot_id: "shot_1", ref: rendered.manifest_ref }] };
  const executable = new CreationCompositionExecutionAuthority(options);
  const authorized = await executable.resolve(commonIntent, signal());
  expect(authorized.styles).toEqual([ref]);
  expect(authorized.document.resource_bindings).toEqual([{ ref }]);
  expect(authorized.document).toEqual(candidate);
  expect(authorized.scenes[0]!.layers.map(layer => layer.kind)).toEqual(["media", "raster"]);
  expect(authorized.scenes[0]!.layers.flatMap(layer => layer.kind === "raster" ? [layer.text?.measurement.role] : [])).toEqual(["caption"]);
  for (const plane of authorized.scenes[0]!.layers) if (plane.kind === "raster") {
    expect(await authorized.resolveBytes(plane.artifact, signal())).toBeDefined();
    expect(await authorized.resolveBytes(plane.text!.measurement_ref, signal())).toBeDefined();
  }
  const forged = await resources.putJson(admission.task_id, { scene: rendered.scene, renderer_id: "onepix.native-canvas" });
  await expect(new CreationCompositionExecutionAuthority({ ...options, scene_manifests: [{ shot_id: "shot_1", ref: forged }] }).resolve(commonIntent, signal())).rejects.toThrow();
  await expect(new CreationCompositionExecutionAuthority({ ...options, scene_manifests: [] }).resolve(commonIntent, signal())).rejects.toThrow(/manifest/);
  expect(await authorized.resolveBytes(forged, signal())).toBeUndefined();
  const runtime = await new FfmpegRuntimeResolver().resolve({ isPackaged: false, repositoryRoot });
  const create = () => new CompositionExecutionService({ authority: new CreationCompositionExecutionAuthority(options), artifacts: env.artifacts, resources, runtime, utilityRoot: env.root, store: new FileCompositionExecutionStore(env.owners) });
  const first = await create().reconcile(commonIntent, signal());
  if (first.status !== "ready") throw new Error("Expected actual styled composition");
  expect(first.video.evidence.video).toMatchObject({ width: 1080, height: 1920, frames: 30 });
  expect(first.thumbnail.image).toMatchObject({ width: 360, height: 640 });
  expect(await create().verify(commonIntent, first.receipt_ref, signal())).toEqual(first);
  expect(renders).toBe(1);
  expect((await env.sessions.get(admission.task_session_id))!.document).toEqual(env.raw.document);
}, 60_000);

it("inspects completed source bytes after cancellation without reviving the original effect",async()=>{
 const env=await setup(),host=env.build();
 const state=(await env.sessions.get(env.parent.task_session_id))!;
 const op=state.operations[0]!;op.status="succeeded";op.outcome={status:"succeeded",artifacts:[env.raw.sources[0]!.artifact]};
 await env.sessions.save({...state,revision:state.revision+1},state.revision);
 const task=await host.authority.options.tasks.loadRun(env.parent.task_id);
 await new FsTaskStore(env.taskRoot).saveRun({...task!,status:"completed"});
 const journal=new FileCreationJournalStore(env.owners);
 await journal.append({schema_version:2,task_session_id:env.parent.task_session_id,event_id:"cancel_boundary",sequence:0,timestamp:clock.now().toISOString(),document_revision:0,stage:"brief",payload:{type:"control.notice",text:"The user cancelled future progression."}},null);
 const authority=new DesktopCreationCompositionAuthority({...host.authority.options,journal});
 await expect(authority.resolveProducerOwner(env.parent.operation_id,signal())).rejects.toThrow();
 await expect(authority.resolveProducerOwner(env.parent.operation_id,signal(),true)).resolves.toMatchObject({parent:{identity_digest:env.parent.identity_digest}});
 expect(await env.artifacts.get(env.parent.task_id,env.record.path)).toEqual(env.bytes);
});

it("materializes an explicitly adopted research import through common source authority without producer provenance", async () => {
  const env = await setup(); const built = env.build();
  const { creationResearchImportSchema } = await import("@onepix/agent-contracts");
  const artifact = env.raw.sources[0]!.artifact, operation_id = artifact.id.slice(4).padEnd(64,"0");
  const imported = creationResearchImportSchema.parse({schema_version:1,id:`import_${operation_id.slice(0,26)}`,grant_id:`research_grant_${"a".repeat(64)}`,operation_id,input_digest:"b".repeat(64),task_session_id:env.parent.task_session_id,task_id:artifact.task_id,work_id:env.raw.document.id,scope:"global",source:{kind:"download",source_url:"https://example.com/source.png",observed:{page_id:`page_${"a".repeat(32)}`,snapshot_epoch:1,viewport_epoch:1},retrieved_at:clock.now().toISOString(),content_digest:artifact.digest,content_type:"image/png",rights:"unknown"},workspace:{root_id:"fixture-root",root_identity:"nfi1:windows:0000000000000001:00000000000000000000000000000002",root_revision:0,path:"original/source.png",native_operation_id:operation_id,binding_sha256:"c".repeat(64)},resource:{schema_version:1,id:`res_${"a".repeat(26)}`,task_id:artifact.task_id,digest:artifact.digest},media:{artifact,record:env.record},byte_count:env.bytes.byteLength,committed_at:clock.now().toISOString()});
  const authority = new DesktopCreationCompositionAuthority({...built.authority.options,researchSource:async(sessionId,ref)=>sessionId===imported.task_session_id&&compositionDigest(ref)===compositionDigest(artifact)?imported:undefined});
  const service = new CreationCompositionService({store:built.store,authority,sources:built.sources,digest:compositionDigest});
  const research_import = {id:imported.id,task_id:imported.task_id,receipt_digest:compositionDigest(imported)};
  const intent = {...env.intent,origins:[{artifact:{id:env.raw.document.artifacts[0]!.id,revision:0},research_import}]};
  const admission = await service.admit(intent,signal());
  expect(admission.provenance).toEqual([]);expect(admission.sources[0]).toMatchObject({research_import});
  const output = await service.materialize(admission.id,signal());
  expect(await built.sources.resolveBytes(admission.id,output.sources[0]!.artifact,signal())).toEqual(new Uint8Array(env.bytes));
  await expect(authority.prepare({...intent,id:"forged_research",origins:[{...intent.origins[0]!,research_import:{...research_import,receipt_digest:"f".repeat(64)}}]},signal())).rejects.toThrow("research_source_mismatch");
  const unavailable = new DesktopCreationCompositionAuthority({...built.authority.options,researchSource:async()=>undefined});
  await expect(unavailable.verify(admission,signal())).rejects.toThrow("research_source_mismatch");
});

it.each(["read", "historical-read", "copy", "logical-copy", "feedback-copy"])("reads exact original adopted producer bytes with immutable final proof and rejects partial or foreign work (%s)",async(mode)=>{
 const env=await setup();
 const input=createStandardInput({schema_version:2,mode:"fixed",text:"Original admitted source",visual:{mode:"none"},text_selection:{provider_id:"fixture",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"fixture"},authoring:{schema_version:1,narration:false,visual_kind:"image",shots:[{id:env.raw.document.shots[0]!.id,visual_kind:"image",...(mode==="logical-copy"?{source_work:env.raw.document.shots[0]!.selected_visual}:{})}]}},{defaultTemplate:templateBundleRefSchema.parse({id:"onepix.1080x1920.fixture",version:"1.0.0",digest:"a".repeat(64)})});
 const request=pipelineRequestSchema.parse({schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input});
 const target=await additionalOwner(env,"b",false,env.raw.document,[],false,request),authority=env.build().authority;
 const checkpoint={...env.checkpoint,completed_stage:"finalize" as const,next_stage:null};await env.checkpoints.save(checkpoint);
 const run=await authority.options.tasks.loadRun(env.parent.task_id);await new FsTaskStore(env.taskRoot).saveRun({...run!,status:"completed"});
 const state=(await env.sessions.get(env.parent.task_session_id))!;state.operations[0]!.status="succeeded";state.operations[0]!.outcome={status:"succeeded",artifacts:[env.raw.sources[0]!.artifact]};await env.sessions.save({...state,revision:state.revision+1},state.revision);
 const ref={id:env.raw.document.artifacts[0]!.id,revision:0};
 const selection={kind:"creation-artifact" as const,parent_operation_id:target.parent.operation_id,admission_digest:compositionDigest(target.parent),work:{id:target.document.id,revision:target.document.revision,digest:compositionDigest(target.document)},original:ref,artifact:env.raw.sources[0]!.artifact,target:{role:"visual" as const,shot_id:target.document.shots[0]!.id},origin:{artifact:ref,producer_operation_id:env.parent.operation_id,checkpoint_digest:compositionDigest(checkpoint)}};
 expect(await authority.originalSourceSelection(target.parent.operation_id,ref,selection.target,signal())).toEqual(selection);
 if(mode==="historical-read"){
  const tasks=new FsTaskStore(env.taskRoot),completed=(await tasks.loadRun(target.parent.task_id))!;
  await tasks.saveRun({...completed,status:"completed"});
  const saved=(await env.sessions.get(target.parent.task_session_id))!;
  saved.operations[0]!.status="succeeded";
  saved.operations[0]!.outcome={status:"succeeded",artifacts:[]};
  await env.sessions.save({...saved,revision:saved.revision+1},saved.revision);
  const history=new DesktopCreationCompositionAuthority({...authority.options,journal:{
   visit:async(id,visit)=>{if(id===target.parent.task_session_id)visit({sequence:99,payload:{type:"control.notice",text:"The user cancelled future progression."}} as never);},
  } as NonNullable<typeof authority.options.journal>});
  await expect(history.originalSourceSelection(target.parent.operation_id,ref,selection.target,signal())).rejects.toThrow("creation_original_cancelled");
  const prior=await history.originalSourceSelection(target.parent.operation_id,ref,selection.target,signal(),true);
  await expect(history.readOriginalSource(prior,signal())).rejects.toThrow("creation_original_cancelled");
  expect((await history.readOriginalSource(prior,signal(),true)).bytes).toEqual(new Uint8Array(env.bytes));
  return;
 }
 if(mode!=="read") {
  const {DesktopPipelineSourceOwner}=await import("../../src/utility/composition/pipeline-source-owner.js");
  const context={task_id:target.parent.task_id,input:request.input};
  await new FsTaskStore(env.taskRoot).saveMetadata(target.parent.task_id,{task_id:target.parent.task_id,status:"running",created_at:target.parent.admitted_at,input:request.input});
  await env.checkpoints.save({...checkpoint,task_id:target.parent.task_id,original_request:request,request_sha256:target.parent.input_digest,completed_stage:"initialize_storyboard",next_stage:"prepare_production",context});
  const runtime=await new FfmpegRuntimeResolver().resolve({isPackaged:false,repositoryRoot:new URL("../../../..",import.meta.url).pathname}),resources=new TaskResourceStore(env.taskRoot);
  let puts=0;const options={root:env.owners,tasksRoot:env.taskRoot,tasks:new FsTaskStore(env.taskRoot),workspaces:env.workspaces,checkpoints:env.checkpoints,resources,runtime,utilityRoot:env.root,creationAuthority:authority,artifacts:{list:env.artifacts.list.bind(env.artifacts),get:env.artifacts.get.bind(env.artifacts),put:async(raw:Parameters<typeof env.artifacts.put>[0])=>{puts++;return env.artifacts.put(raw);}}};
  let unknown=false;let feedbackOptions={};
  let feedback_derivation:import("@onepix/application").PhaseFeedbackStoryboardProof|undefined;
  if(mode==="feedback-copy"){
    const {feedbackStoryboardProofFixture}=await import("../../../../packages/application/test/phase-feedback-storyboard-fixture.js");
    const originalCheckpoint=(await env.checkpoints.load(target.parent.task_id))!,proposed={...target.document,revision:target.document.revision+1};
    const fixture=feedbackStoryboardProofFixture();feedback_derivation={...fixture,parent_operation_id:target.parent.operation_id,admission_digest:compositionDigest(target.parent),original:{...fixture.original,request_digest:target.parent.input_digest,checkpoint:{...originalCheckpoint,completed_stage:"prepare_production",next_stage:"produce_assets"}},binding:{...fixture.binding,operation_id:target.parent.operation_id,work:{id:target.document.id,revision:target.document.revision,digest:compositionDigest(target.document)}},proposed:{id:proposed.id,revision:proposed.revision,digest:compositionDigest(proposed)}} as import("@onepix/application").PhaseFeedbackStoryboardProof;
    const active=(await options.tasks.loadRun(target.parent.task_id))!;await options.tasks.saveRun({...active,status:"awaiting_review",review:{schema_version:1,phase_id:fixture.original.phase_id,stage:"rough_cut",work:{id:target.document.id,revision:target.document.revision},request_digest:target.parent.input_digest,checkpoint_digest:fixture.original.checkpoint_digest,artifacts:[]}});
    feedbackOptions={feedbackAuthority:{verify:async(_proof:unknown,readMode:string)=>{if(unknown&&readMode==="fresh_effect")throw Error("phase_feedback_fresh_application_required");return {parent:target.parent,document:proposed,checkpoint:originalCheckpoint,projection:{document:proposed,feedback_event_ids:[fixture.binding.feedback.event_id],source_overrides:[]}};}}};
  }
  const sourceOptions={...options,...feedbackOptions} as ConstructorParameters<typeof DesktopPipelineSourceOwner>[0];
  const materialize={...(feedback_derivation?{feedback_derivation}:{}),task_id:target.parent.task_id,pipeline_id:"standard" as const,phase:"storyboard" as const,context,source:mode==="logical-copy"?{kind:"creation-work" as const,original:selection.original,target:selection.target}:selection,kind:"image" as const};
  const published=await new DesktopPipelineSourceOwner(sourceOptions).materialize(materialize,signal());
  expect(published.artifact.task_id).toBe(target.parent.task_id);expect(published.artifact.digest).toBe(selection.artifact.digest);expect(new Uint8Array((await env.artifacts.get(target.parent.task_id,published.path))!)).toEqual(new Uint8Array(env.bytes));expect(published.source_receipt.task_id).toBe(target.parent.task_id);
  expect(await new DesktopPipelineSourceOwner(sourceOptions).materialize(materialize,signal())).toEqual(published);expect(puts).toBe(1);
  if(mode==="feedback-copy"){
    unknown=true;await expect(new DesktopPipelineSourceOwner(sourceOptions).materialize(materialize,signal())).rejects.toThrow("fresh_application_required");
    expect((await new DesktopPipelineSourceOwner(sourceOptions).verifyReceipt(published.source_receipt,signal())).feedback_derivation).toEqual(feedback_derivation);expect(puts).toBe(1);
    await expect(new DesktopPipelineSourceOwner(sourceOptions).materialize({...materialize,feedback_derivation:{...feedback_derivation!,application:{event_id:"foreign",operation_id:"foreign"}}},signal(),"read")).rejects.toThrow("materialization_unknown");expect(puts).toBe(1);
  }
 }
 const source=await authority.readOriginalSource(selection,signal());expect(source.bytes).toEqual(new Uint8Array(env.bytes));expect(source.record).toEqual(env.record);expect(source.provenance?.checkpoint).toEqual(checkpoint);
 const failed=(await env.sessions.get(env.parent.task_session_id))!;failed.operations[0]!.status="failed";failed.operations[0]!.outcome={status:"failed"};
 await env.sessions.save({...failed,revision:failed.revision+1},failed.revision);
 await expect(authority.readOriginalSource(selection,signal())).rejects.toThrow("producer_incomplete");
 const restore=(await env.sessions.get(env.parent.task_session_id))!;restore.operations[0]!.status="succeeded";restore.operations[0]!.outcome={status:"succeeded",artifacts:[selection.artifact]};await env.sessions.save({...restore,revision:restore.revision+1},restore.revision);
 await expect(authority.readOriginalSource({...selection,work:{...selection.work,revision:1}},signal())).rejects.toThrow("original_work");
 await expect(authority.readOriginalSource({...selection,artifact:{...selection.artifact,id:`art_${"z".repeat(26)}`}},signal())).rejects.toThrow("not_adopted");
 await env.checkpoints.save(env.checkpoint);await expect(authority.readOriginalSource({...selection,origin:{...selection.origin,checkpoint_digest:compositionDigest(env.checkpoint)}},signal())).rejects.toThrow("producer_incomplete");
 await env.checkpoints.save(checkpoint);await writeFile(join(env.taskRoot,env.parent.task_id,env.record.path),new Uint8Array(env.bytes.length));await expect(authority.readOriginalSource(selection,signal())).rejects.toThrow("Storage operation failed");
});


it.each(["workspace", "research"])("reads exact original %s proof without manufacturing producer inventory",async(kind)=>{
 const env=await setup(),base=env.build().authority,artifact=env.raw.sources[0]!.artifact,ref={id:env.raw.document.artifacts[0]!.id,revision:0},sha="a".repeat(64);
 const common={task_session_id:env.parent.task_session_id,work_id:env.parent.document.id};
 const adoption=creationSourceAdoptionSchema.parse({schema_version:1,id:`adoption_${"a".repeat(26)}`,source:{schema_version:1,...common,scope:{kind:"global"},task_id:artifact.task_id,original_owner_digest:sha,action_id:"adopt",action_digest:sha,request_digest:sha,grant_revision:0,import_operation_id:sha,import_action_id:"import",import_command_digest:sha,import_binding_digest:sha,root_id:"original",root_identity:"nfi1:windows:0000000000000001:00000000000000000000000000000002",root_revision:0,relative_path:env.record.path,resource:{schema_version:1,id:`res_${"a".repeat(26)}`,task_id:artifact.task_id,digest:artifact.digest},byte_count:env.record.size},artifact,record:env.record,created_at:env.parent.admitted_at});
 const {creationResearchImportSchema}=await import("@onepix/agent-contracts");
 const imported=creationResearchImportSchema.parse({schema_version:1,id:`import_${artifact.id.slice(4)}`,grant_id:`research_grant_${sha}`,operation_id:artifact.id.slice(4).padEnd(64,"0"),input_digest:sha,...common,scope:"global",task_id:artifact.task_id,source:{kind:"download",source_url:"https://example.com/source.png",observed:{page_id:`page_${"a".repeat(32)}`,snapshot_epoch:1,viewport_epoch:1},retrieved_at:env.parent.admitted_at,content_digest:artifact.digest,content_type:"image/png",rights:"unknown"},workspace:{root_id:"original",root_identity:"nfi1:windows:0000000000000001:00000000000000000000000000000002",root_revision:0,path:env.record.path,native_operation_id:sha,binding_sha256:sha},resource:adoption.source.resource,media:{artifact,record:env.record},byte_count:env.record.size,committed_at:env.parent.admitted_at});
 const authority=new DesktopCreationCompositionAuthority({...base.options,...(kind==="workspace"?{workspaceSource:async()=>adoption}:{researchSource:async()=>imported})});
 const ambiguous=new DesktopCreationCompositionAuthority({...base.options,workspaceSource:async()=>adoption,researchSource:async()=>imported});await expect(ambiguous.originalSourceSelection(env.parent.operation_id,ref,{role:"visual",shot_id:env.raw.document.shots[0]!.id},signal())).rejects.toThrow("ambiguous");
 const selection=await authority.originalSourceSelection(env.parent.operation_id,ref,{role:"visual",shot_id:env.raw.document.shots[0]!.id},signal());
 const read=await authority.readOriginalSource(selection,signal());expect(read.bytes).toEqual(new Uint8Array(env.bytes));expect(read.provenance).toBeUndefined();
 const forged=structuredClone(selection);if("workspace_adoption" in forged.origin)forged.origin.workspace_adoption.receipt_digest="f".repeat(64);if("research_import" in forged.origin)forged.origin.research_import.receipt_digest="f".repeat(64);
 await expect(authority.readOriginalSource(forged,signal())).rejects.toThrow("source_mismatch");
 const revoked=new DesktopCreationCompositionAuthority({...base.options,workspaceSource:async()=>undefined,researchSource:async()=>undefined});await expect(revoked.readOriginalSource(selection,signal())).rejects.toThrow("source_mismatch");
 const cancelled=new AbortController();cancelled.abort();await expect(authority.readOriginalSource(selection,cancelled.signal)).rejects.toThrow();
});
