import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it,vi } from "vitest";
import { canonicalCreationValue, unwrapResource, type ResourceMutationContext } from "@onepix/application";
import { resourceRefSchema, styleProfileBodySchema } from "@onepix/domain";
import { StyleResourceOwner } from "@onepix/library-management";
import { FileCompositionExecutionStore, FileResourceAttachmentStore, FileResourceIntentAdmissionStore, FileResourceOwnerRepository, FileStylePreviewTaskOwner, FileStyleRenderAttemptStore, FsArtifactStore, FsProjectRepository, FsTaskStore, FsTaskWorkspaceStore, TaskResourceStore } from "@onepix/persistence";
import { ContentAddressedBlobStore, ImmutableTemplateBundleLoader, StyleFontLoader, StylePlanePublisher, StyleSourceValidator } from "@onepix/resources/node";
import { source } from "../../../packages/resources/test/style-profile-fixture.js";
import { StyleRepresentativeSceneOwner } from "../src/utility/media/style-representative-owner.js";
import { StyleRepresentativeCompositionAuthority, representativeCompositionIntent } from "../src/utility/media/style-representative-composition.js";
import { StyleSceneRenderService } from "../src/utility/media/style-scene-render-service.js";
import { TemplateRenderService } from "../src/utility/media/template-render-service.js";
import { planComposition, renderTextMeasurementsSchema } from "@onepix/media";
import { FfmpegRuntimeResolver } from "@onepix/media/node";
import { StyleRepresentativeProjectionService } from "../src/utility/media/style-representative-projection.js";
import * as executionPolicy from "../src/utility/media/composition-execution-service.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const context = (id: string): ResourceMutationContext => ({ actor: "agent", task_scope: { kind: "global" }, allow_global: true, allow_global_write:true, operation_id: `resource_operation_${id}`, timestamp: "2026-09-08T00:00:00Z" });
const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");

async function setup() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-style-representative-"))); roots.push(root);
  const tasksRoot = join(root, "tasks"), scope = { kind: "global" as const }, identity = { kind: "style" as const, id: "style.documentary", scope };
  const repository = new FileResourceOwnerRepository({ root, kind: "style", body: styleProfileBodySchema, isSystemId: () => false });
  const files = new FileResourceAttachmentStore({ root, isSystemId: () => false });
  const dependencies = { repository, files, isSystemId: () => false, admissions: new FileResourceIntentAdmissionStore({ root, kind: "style", body: styleProfileBodySchema, isSystemId: () => false }), digests: { digest: async (value: unknown) => hash(value) }, bytesDigest: { digest: async (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex") }, validation: new StyleSourceValidator({ files, fonts: new StyleFontLoader({ packagedRoot: resolve("resources"), files }) }) };
  const styles = new StyleResourceOwner(dependencies);
  unwrapResource(await styles.mutate(context("save"), { schema_version: 1, action: "create", identity, fields: { name: "Documentary", summary: "Representative preview", applicability: { stages: [], tags: [], languages: [], condition: "" } }, body: source().body, reason: "Save source before deriving a preview" }));
  const current = unwrapResource(await styles.get(context("read"), identity))!;
  let ids = 0;
  const taskOwner = new FileStylePreviewTaskOwner({ root, tasksRoot, projects: new FsProjectRepository(join(root, "projects")), ids: { nextTaskId: () => `task_${String(++ids).padStart(26, "0")}` } });
  const artifacts = new FsArtifactStore(tasksRoot, { now: () => new Date(context("clock").timestamp) });
  const resources = new TaskResourceStore(tasksRoot);
  const options = { styles, taskOwner, artifacts, resources, blobs: new ContentAddressedBlobStore(resolve("resources")) };
  return { root, tasksRoot, options, dependencies, styles, identity, ref: current.content.metadata.ref, ids: () => ids, artifacts, resources };
}

it("builds a genuine preview task and immutable work from pinned packaged media and saved source", async () => {
  const test = await setup();
  const first = await new StyleRepresentativeSceneOwner(test.options).ensure(context("preview"), test.ref, new AbortController().signal);
  expect(first.scene.media.task_id).toBe(first.admission.task_id);
  expect(first.document.artifacts[0]?.content).toEqual(first.scene.media);
  expect(first.document.brief.title).toBe(first.scene.title);
  expect(first.budget.parent.id).toBe(context("preview").operation_id);
  expect(first.budget.parent.digest).toBe(hash(first.admission));
  expect(first.admission.request).toMatchObject({
    media_budget: {
      policy_version: 1,
      composition: { max_attempts: 1, max_input_bytes: 256 * 1024 * 1024, max_output_bytes: 512 * 1024 * 1024, max_duration_ms: 120_000 },
      thumbnail: { max_attempts: 1, max_input_bytes: 512 * 1024 * 1024, max_output_bytes: 24 * 1024 * 1024, max_duration_ms: 30_000 },
    },
  });
  const bytes = await readFile(resolve("resources/template-sources/images/cinema-still-composition-16x9.webp"));
  expect(Buffer.from((await test.artifacts.get(first.admission.task_id, first.source_record.path))!)).toEqual(bytes);
  const stored = await test.resources.resolve(first.document_ref);
  expect(JSON.parse(new TextDecoder().decode(stored.bytes))).toEqual(first.document);
  expect(await new StyleRepresentativeSceneOwner(test.options).ensure(context("preview"), test.ref, new AbortController().signal)).toEqual(first);
  expect(test.ids()).toBe(1);
  expect(await new FsTaskWorkspaceStore(test.tasksRoot).load(first.admission.task_id)).toMatchObject({ output_policy: "global" });
  const ready = await new StyleRepresentativeSceneOwner(test.options).authority(context("preview"), test.ref).resolve({ budget_id: first.budget.id, plane_id: "representative.title" }, new AbortController().signal);
  expect(ready.work).toEqual({ id: first.document.id, revision: 0, digest: first.document_ref.digest });
  expect(ready.profile.metadata.ref).toEqual(test.ref);
  const sceneAuthority = await new StyleRepresentativeSceneOwner(test.options).sceneAuthority(context("preview"), test.ref).resolve({ budget_id: first.budget.id, shot_id: "representative" }, new AbortController().signal);
  expect(sceneAuthority.timings).toEqual({ title: { start_frame: 0, duration_frames: 30 }, caption: { start_frame: 0, duration_frames: 30 } });
  expect(sceneAuthority.scene.media).toEqual(first.scene.media);
  expect((unwrapResource(await test.styles.get(context("read"), test.identity)))?.state.status.projection.state).toBe("pending");
});

it("rejects forged exact versions and changed operations before creating another task", async () => {
  const test = await setup(); const owner = new StyleRepresentativeSceneOwner(test.options);
  await expect(owner.ensure(context("preview"), { ...test.ref, digest: "f".repeat(64) }, new AbortController().signal)).rejects.toThrow();
  expect(test.ids()).toBe(0);
  const first = await owner.ensure(context("preview"), test.ref, new AbortController().signal);
  await expect(owner.authority(context("preview"), test.ref).resolve({ budget_id: first.budget.id, plane_id: "foreign.title" }, new AbortController().signal)).rejects.toThrow(/plane/);
  await expect(owner.authority(context("preview"), test.ref).resolve({ budget_id: "foreign", plane_id: "representative.title" }, new AbortController().signal)).rejects.toThrow(/budget/);
  await expect(owner.ensure({ ...context("preview"), actor: "user" }, test.ref, new AbortController().signal)).rejects.toThrow();
  expect(test.ids()).toBe(1);
});

it("grants composition only from the real representative task, pinned source and original rendered scene", async () => {
  const test = await setup(); const owner = new StyleRepresentativeSceneOwner(test.options);
  const prepared = await owner.ensure(context("compose"), test.ref, new AbortController().signal);
  const managed = join(test.root, "managed"); await mkdir(managed);
  const fixtureRoot = resolve("packages/media/test/fixtures/composition-style");
  const fixtures = JSON.parse(await readFile(join(fixtureRoot, "representative-captures.json"), "utf8")) as { captures: { file: string; original_capture: { text_measurements: unknown[]; host: { png_sha256: string } } }[] };
  let renders = 0, ids = 0;
  const renderer = new TemplateRenderService({
    bundleLoader: new ImmutableTemplateBundleLoader(managed),
    ids: { nextRenderRequestId: () => `render_${String(++ids).padStart(26, "0")}`, nextCorrelationId: () => `correlation_${String(++ids).padStart(26, "0")}` },
    bridge: { render: async payload => {
      renders++;
      const field = payload.request.measure_text?.[0];
      const fixture = fixtures.captures.find(entry => entry.file === `representative-${field}.png`)!;
      const png = new Uint8Array(await readFile(join(fixtureRoot, fixture.file)));
      return { schema_version: 1, task_id: payload.request.task_id, correlation_id: payload.request.correlation_id, width: 1080, height: 1920, has_alpha: true, png: png.buffer, png_sha256: fixture.original_capture.host.png_sha256, text_measurements: renderTextMeasurementsSchema.parse(fixture.original_capture.text_measurements), diagnostics: [], render_duration_ms: 30 };
    } },
  });
  const scene = new StyleSceneRenderService({
    authority: owner.sceneAuthority(context("compose"), test.ref), artifacts: test.artifacts, resources: test.resources,
    attempts: new FileStyleRenderAttemptStore(test.root), render: renderer,
    fonts: new StyleFontLoader({ packagedRoot: resolve("resources"), files: new FileResourceAttachmentStore({ root: test.root, isSystemId: () => false }) }), publisher: new StylePlanePublisher(managed),
  });
  const rendered = await scene.reconcile({ budget_id: prepared.budget.id, shot_id: "representative" }, new AbortController().signal);
  if (rendered.status !== "ready") throw Error("Expected original scene");
  const options = { owner, context: context("compose"), style: test.ref, scene, scene_manifest: rendered.manifest_ref, artifacts: test.artifacts, resources: test.resources };
  const intent = representativeCompositionIntent(prepared.admission);
  const authority = new StyleRepresentativeCompositionAuthority(options);
  const authorized = await authority.resolve(intent, new AbortController().signal);
  expect(authorized.task_id).toBe(prepared.admission.task_id);
  expect(authorized.owner.digest).toBe(hash(prepared.admission));
  expect(authorized.document).toEqual(prepared.document);
  expect(authorized.document_digest).toBe(hash(prepared.document));
  expect(authorized.budget).toMatchObject({ parent: { id: prepared.admission.operation_id, digest: hash(prepared.admission) }, composition: prepared.admission.request.media_budget.composition, thumbnail: prepared.admission.request.media_budget.thumbnail });
  expect(authorized.sources[0]?.evidence).toMatchObject({ kind: "image", width: 1280, height: 720 });
  const numeric={ document: authorized.document, sources: [...authorized.sources], scenes: [...authorized.scenes], output: authorized.output };
  expect(()=>planComposition(numeric)).toThrow(expect.objectContaining({code:"TEXT_EVIDENCE"}));
  const presentation=executionPolicy.representativeCompositionPresentation(authorized,authorized.representative_admission);
  const job = planComposition(numeric,presentation);
  expect(presentation).toEqual({explicitPresentationTitles:[{shot_id:"representative",title:prepared.source_policy.title}]});
  const changed=structuredClone({...authorized,resolveBytes:undefined});changed.document.brief.title="Unapproved sample title";
  expect(()=>executionPolicy.representativeCompositionPresentation(changed as never,authorized.representative_admission)).toThrow();
  expect(()=>executionPolicy.representativeCompositionPresentation({...authorized,owner:{...authorized.owner,kind:"creation"}},authorized.representative_admission)).toThrow();
  const forgedPolicy=structuredClone(authorized.representative_admission!);forgedPolicy.request.scene_digest="f".repeat(64);
  expect(()=>executionPolicy.representativeCompositionPresentation(authorized,forgedPolicy)).toThrow();
  expect(job.scenes[0]?.layers.map(layer => layer.kind)).toEqual(["media", "raster", "raster"]);
  expect(authorized.thumbnail).toMatchObject({ frame: 0, width: 360, height: 640, fit: "contain" });
  const expectation = await test.resources.resolve(authorized.source_receipts[0]!);
  expect(JSON.parse(new TextDecoder().decode(expectation.bytes))).toMatchObject({ kind: "packaged_source_expectation", source: prepared.scene.media });
  expect(Buffer.from((await authorized.resolveBytes(prepared.scene.media, new AbortController().signal))!)).toEqual(Buffer.from((await test.artifacts.get(prepared.admission.task_id, prepared.source_record.path))!));
  for (const plane of job.scenes[0]!.layers) if (plane.kind === "raster") {
    expect(await authorized.resolveBytes(plane.artifact, new AbortController().signal)).toBeDefined();
    expect(await authorized.resolveBytes(plane.text!.measurement_ref, new AbortController().signal)).toBeDefined();
  }
  const unknown = resourceRefSchema.parse({ schema_version: 1, task_id: prepared.admission.task_id, id: `res_${"f".repeat(26)}`, digest: "f".repeat(64) });
  expect(await authorized.resolveBytes(unknown, new AbortController().signal)).toBeUndefined();
  await expect(authority.resolve({ ...intent, execution_id: "foreign_execution" }, new AbortController().signal)).rejects.toThrow(/identity/);
  const forged = await test.resources.putJson(prepared.admission.task_id, { renderer_id: "onepix.render-window", scene: rendered.scene });
  await expect(new StyleRepresentativeCompositionAuthority({ ...options, scene_manifest: forged }).resolve(intent, new AbortController().signal)).rejects.toThrow();
  const restarted = await new StyleRepresentativeCompositionAuthority(options).resolve(intent, new AbortController().signal);
  const { resolveBytes: _firstResolver, ...firstBinding } = authorized;
  const { resolveBytes: _secondResolver, ...secondBinding } = restarted;
  expect(secondBinding).toEqual(firstBinding);
  expect(renders).toBe(2);
  const store=new FileCompositionExecutionStore(test.root),runtime=await new FfmpegRuntimeResolver().resolve({isPackaged:false,repositoryRoot:resolve(".")});
  const service=new executionPolicy.CompositionExecutionService({authority,store,runtime,utilityRoot:test.root,resources:test.resources,artifacts:test.artifacts});
  const publication=await service.reconcile(intent,new AbortController().signal);if(publication.status!=="ready")throw Error("Original representative publication missing");
  const denied=vi.fn(async():Promise<never>=>{throw Error("readonly_representative_effect");});
  const refs=[publication.binding.work_ref,publication.binding.job_ref,...publication.binding.source_receipts,...publication.binding.scene_receipts];
  const readonlyService=new executionPolicy.CompositionExecutionService({authority:{resolve:async()=>authorized},store:{get:store.get.bind(store),admit:denied,reserve:denied,claimDispatch:denied,capture:denied,complete:denied},runtime:{} as never,utilityRoot:"/never_execute",artifacts:{get:test.artifacts.get.bind(test.artifacts),getVerified:test.artifacts.getVerified.bind(test.artifacts),list:test.artifacts.list.bind(test.artifacts),put:denied},resources:{resolve:test.resources.resolve.bind(test.resources),putJson:async(task,value)=>{for(const ref of refs){if(ref.task_id!==task)continue;const saved=await test.resources.resolve(ref);if(canonicalCreationValue(JSON.parse(new TextDecoder().decode(saved.bytes)))===canonicalCreationValue(value))return ref;}return denied();}}});
  expect(await readonlyService.verifyOriginal(intent,publication.binding,publication.receipt_ref,new AbortController().signal)).toEqual(publication);
  expect(denied).not.toHaveBeenCalled();expect(renders).toBe(2);
}, 60_000);

it("keeps both interrupted preview planes pending and unavailable as a default without redispatching either original draw", async () => {
  const test = await setup(), owner = new StyleRepresentativeSceneOwner(test.options);
  const managed = join(test.root, "managed"); await mkdir(managed);
  let ids = 0;
  const dispatched: { task_id: string; request_id: string; correlation_id: string; field: string | undefined }[] = [];
  const render = new TemplateRenderService({
    bundleLoader: new ImmutableTemplateBundleLoader(managed),
    ids: { nextRenderRequestId: () => `render_${String(++ids).padStart(26, "0")}`, nextCorrelationId: () => `correlation_${String(++ids).padStart(26, "0")}` },
    bridge: { render: async ({ request }) => {
      dispatched.push({ task_id: request.task_id, request_id: request.request_id, correlation_id: request.correlation_id, field: request.measure_text?.[0] });
      throw new Error("Renderer disconnected after dispatch");
    } },
  });
  const options = {
    owner, taskOwner: test.options.taskOwner, artifacts: test.artifacts, resources: test.resources,
    scene: { render, fonts: new StyleFontLoader({ packagedRoot: resolve("resources"), files: test.dependencies.files }), publisher: new StylePlanePublisher(managed), attempts: new FileStyleRenderAttemptStore(test.root) },
    execution: { store: new FileCompositionExecutionStore(test.root), utilityRoot: test.root, runtime: await new FfmpegRuntimeResolver().resolve({ isPackaged: false, repositoryRoot: resolve(".") }) },
    clock: { now: () => new Date("2026-09-08T00:01:00Z") },
  };
  const create = () => new StyleResourceOwner({ ...test.dependencies, projections: new StyleRepresentativeProjectionService(options) });
  let current = unwrapResource(await create().get(context("read"), test.identity))!;
  unwrapResource(await create().mutate(context("validate"), { schema_version: 1, action: "validate", identity: test.identity, expected_revision: current.state.ref.revision, expected_state_revision: current.state.state_revision, reason: "Check exact source before its preview" }));
  current = unwrapResource(await create().get(context("read"), test.identity))!;
  const intent = { schema_version: 1, action: "rebuild_projection", identity: test.identity, expected_revision: current.state.ref.revision, expected_state_revision: current.state.state_revision, reason: "Preview exact validated source" };
  expect(await create().mutate(context("preview"), intent)).toMatchObject({ status: "error", error: { code: "recovery_required" } });
  expect(dispatched.map(draw => draw.field).sort()).toEqual(["caption", "title"]);
  expect(new Set(dispatched.map(draw => draw.task_id)).size).toBe(1);
  expect(new Set(dispatched.map(draw => draw.request_id)).size).toBe(2);
  expect(new Set(dispatched.map(draw => draw.correlation_id)).size).toBe(2);
  const originalDispatches = structuredClone(dispatched);
  expect(unwrapResource(await create().mutate(context("preview"), intent)).settlement).toBe("pending");
  expect(dispatched).toEqual(originalDispatches);
  current = unwrapResource(await create().get(context("read"), test.identity))!;
  expect(current.state.status).toMatchObject({ validation: { state: "passed" }, projection: { state: "pending" }, effective_ref: null });
  expect(current.state.status.projection.manifest_ref).toBeUndefined();
  const prepared = await owner.ensure(context("preview"), test.ref, new AbortController().signal);
  expect(dispatched.every(draw => draw.task_id === prepared.admission.task_id)).toBe(true);
  expect(await new FsTaskStore(test.tasksRoot).loadMetadata(prepared.admission.task_id)).toMatchObject({ status: "pending", input: { admission: prepared.admission } });
  expect(await create().mutate(context("default"), { schema_version: 1, action: "set_default", change: { slot: { scope: test.identity.scope, kind: "style", purpose: "video" }, expected_revision: null, target: test.ref }, reason: "An unfinished preview cannot become the default" })).toMatchObject({ status: "error" });
  const forged = structuredClone(current.content); forged.body.rules.caption.background = "#123456";
  expect(await new StyleRepresentativeProjectionService(options).reconcile(context("preview"), forged)).toMatchObject({ status: "error" });
  expect(dispatched).toEqual(originalDispatches);
}, 30_000);

it("pins fixed content cases at all three aspects into separate immutable local preview tasks",async()=>{
 const test=await setup();let index=0;
 for(const id of ["human-short","scene-long-zh","english-numeric","short-drama-presentation"] as const)for(const aspect of ["9:16","16:9","1:1"] as const){
  const sample={schema_version:1 as const,id,aspect},owner=new StyleRepresentativeSceneOwner(test.options).forCase(sample,test.options.taskOwner);
  const prepared=await owner.ensure(context(`matrix${++index}`),test.ref,new AbortController().signal);
  expect(prepared.admission.request.sample).toEqual(sample);expect(prepared.source_policy.id).toContain(id);
  expect(prepared.scene.output).toEqual(aspect==="9:16"?{width:1080,height:1920}:aspect==="16:9"?{width:1920,height:1080}:{width:1080,height:1080});
  expect(prepared.document.brief.output.duration_frames).toBe(180);
  if (id === "short-drama-presentation") {
   expect(prepared.scene).toMatchObject({ title: null, layout: { kind: "short-drama" } });
   expect(prepared.document.shots[0]!.overlays?.map(cue => cue.kind)).toEqual(["opening", "character", "ending"]);
  }
  const original=await owner.readOriginal(context(`matrix${index}`),test.ref,prepared.admission,prepared.source_record,prepared.document_ref,new AbortController().signal);
  expect(original.document_ref).toEqual(prepared.document_ref);
 }
 expect(test.ids()).toBe(12);
});
