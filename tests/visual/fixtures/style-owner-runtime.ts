import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { canonicalCreationValue, unwrapResource, type ResourceMutationContext, type ResourceOwnedCurrent, type ResourceOwnedVersion } from "@onepix/application";
import { resourceRefSchema, resourceRevisionRefSchema, styleProfileBodySchema, type ResourceDefaultBinding, type StyleProfileBody } from "@onepix/domain";
import { styleRepresentativeManifestSchema } from "../../../packages/library-management/src/style-preview-task.js";
import { StyleResourceOwner } from "../../../packages/library-management/src/style-owner.js";
import { FileCompositionExecutionStore, FileResourceAttachmentStore, FileResourceCatalog, FileResourceIntentAdmissionStore, FileResourceOwnerRepository, FileStylePreviewTaskOwner, FileStyleRenderAttemptStore, FsArtifactStore, FsProjectRepository, FsTaskStore, TaskResourceStore } from "@onepix/persistence";
import { FfmpegRuntimeResolver } from "@onepix/media/node";
import { CompositeTemplateBundleLoader, ContentAddressedBlobStore, StyleFontLoader, StylePlanePublisher, StyleSourceValidator } from "@onepix/resources/node";
import { TemplateRenderService } from "../../../apps/desktop/src/utility/media/template-render-service.js";
import type { UtilityRenderBridgePort } from "../../../apps/desktop/src/utility/media/preview-service.js";
import { StyleRepresentativeSceneOwner } from "../../../apps/desktop/src/utility/media/style-representative-owner.js";
import { StyleSceneRenderService } from "../../../apps/desktop/src/utility/media/style-scene-render-service.js";
import { StyleRepresentativeCompositionAuthority, representativeCompositionIntent } from "../../../apps/desktop/src/utility/media/style-representative-composition.js";
import { CompositionExecutionService, type VerifiedCompositionPublication } from "../../../apps/desktop/src/utility/media/composition-execution-service.js";
import { StyleRepresentativeProjectionService } from "../../../apps/desktop/src/utility/media/style-representative-projection.js";
import { source } from "../../../packages/resources/test/style-profile-fixture.js";

/** An actual Electron fixture: real owners and renderer, no generated provider or permissive production adapter. */
export async function renderRepresentativeFixture(options: { resourcesRoot: string; managedRoot: string; outputRoot: string; replay: boolean; compose?: boolean; bridge: UtilityRenderBridgePort }) {
  const protectedRoot = join(options.outputRoot, "protected"), tasksRoot = join(options.outputRoot, "tasks");
  const context = (id: string): ResourceMutationContext => ({ actor: "user", task_scope: { kind: "global" }, allow_global: true, operation_id: `resource_operation_${id}`, timestamp: "2026-09-08T00:00:00Z" });
  const files = new FileResourceAttachmentStore({ root: protectedRoot, isSystemId: () => false });
  const fonts = new StyleFontLoader({ packagedRoot: options.resourcesRoot, files });
  const dependencies = {
    repository: new FileResourceOwnerRepository({ root: protectedRoot, kind: "style", body: styleProfileBodySchema, isSystemId: () => false }),
    admissions: new FileResourceIntentAdmissionStore({ root: protectedRoot, kind: "style", body: styleProfileBodySchema, isSystemId: () => false }),
    digests: { digest: async (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex") },
    bytesDigest: { digest: async (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex") },
    isSystemId: () => false, files, validation: new StyleSourceValidator({ files, fonts }),
  };
  const styles = new StyleResourceOwner(dependencies);
  const identity = { kind: "style" as const, scope: { kind: "global" as const }, id: "style.representative" };
  unwrapResource(await styles.mutate(context("save"), { schema_version: 1, action: "create", identity, fields: { name: "实际样式预览", summary: "独立中文图层", applicability: { stages: [], languages: [], tags: [], condition: "" } }, body: source().body, reason: "Create a test-owned source for actual renderer verification" }));
  const current = unwrapResource(await styles.get(context("read"), identity))!;
  const originalPath = join(options.outputRoot, "style-original-ref.json");
  const ref = options.replay ? resourceRevisionRefSchema.parse(JSON.parse(await readFile(originalPath, "utf8"))) : current.content.metadata.ref;
  if (!options.replay) await writeFile(originalPath, JSON.stringify(ref));
  const artifacts = new FsArtifactStore(tasksRoot, { now: () => new Date(context("clock").timestamp) });
  const resources = new TaskResourceStore(tasksRoot);
  const taskOwner = new FileStylePreviewTaskOwner({ root: protectedRoot, tasksRoot, projects: new FsProjectRepository(join(protectedRoot, "projects")), ids: { nextTaskId: () => `task_${randomBytes(16).toString("hex").slice(0, 26)}` } });
  const sceneOwner = new StyleRepresentativeSceneOwner({
    styles, artifacts, resources, blobs: new ContentAddressedBlobStore(options.resourcesRoot),
    taskOwner,
  });
  const controller = new AbortController();
  const prepared = await sceneOwner.ensure(context("preview"), ref, controller.signal);
  let dispatches = 0;
  const render = new TemplateRenderService({
    bundleLoader: new CompositeTemplateBundleLoader(options.resourcesRoot, options.managedRoot),
    ids: { nextRenderRequestId: () => `render_${randomBytes(16).toString("hex").slice(0, 26)}`, nextCorrelationId: () => `correlation_${randomBytes(16).toString("hex").slice(0, 26)}` },
    bridge: { render: async (payload, signal) => {
      if (options.replay) throw new Error("A restarted host must reuse the original capture");
      dispatches++;
      return options.bridge.render(payload, signal);
    } },
  });
  const sceneOptions = { fonts, publisher: new StylePlanePublisher(options.managedRoot), render, attempts: new FileStyleRenderAttemptStore(protectedRoot) };
  let resource: ResourceOwnedCurrent<StyleProfileBody> | undefined;
  let effective_version: ResourceOwnedVersion<StyleProfileBody> | undefined;
  let default_binding: ResourceDefaultBinding | undefined;
  let executionOptions: Pick<ConstructorParameters<typeof CompositionExecutionService>[0], "store" | "utilityRoot" | "runtime"> | undefined;
  if (options.compose) {
    const utilityRoot = join(options.outputRoot, "media-runtime");
    await mkdir(utilityRoot, { recursive: true, mode: 0o700 });
    executionOptions = { store: new FileCompositionExecutionStore(protectedRoot), utilityRoot, runtime: await new FfmpegRuntimeResolver().resolve({ isPackaged: false, repositoryRoot: dirname(options.resourcesRoot) }) };
    const projections = new StyleRepresentativeProjectionService({ owner: sceneOwner, taskOwner, scene: sceneOptions, execution: executionOptions, artifacts, resources, clock: { now: () => new Date("2026-09-08T00:01:00Z") } });
    const projectingStyles = new StyleResourceOwner({ ...dependencies, projections });
    const mutate = async (id: string, intent: unknown) => {
      const path = join(options.outputRoot, `${id}-intent.json`);
      const original = options.replay ? JSON.parse(await readFile(path, "utf8")) : intent;
      if (!options.replay) await writeFile(path, JSON.stringify(original));
      const settled = unwrapResource(await projectingStyles.mutate(context(id), original));
      if (settled.settlement !== "settled" && settled.settlement !== "not_required") throw new Error(`Style ${id} remains ${settled.settlement}`);
    };
    for (const action of ["validate", "rebuild_projection"] as const) {
      const latest = unwrapResource(await projectingStyles.get(context("read"), identity))!;
      await mutate(action === "validate" ? "validate" : "preview", {
        schema_version: 1, action, identity, expected_revision: latest.content.metadata.ref.revision,
        expected_state_revision: latest.state.state_revision, reason: "Validate and preview this exact saved style",
      });
    }
    const slot = { scope: identity.scope, kind: identity.kind, purpose: "video" };
    await mutate("default", { schema_version: 1, action: "set_default", change: { slot, expected_revision: null, target: ref }, reason: "Use this rendered custom style as the default" });
    const original = unwrapResource(await projectingStyles.readRevision(context("original"), ref))!;
    const body = structuredClone(original.body);
    const font = unwrapResource(await files.put(context("broken-font"), identity, { media_type: "font/woff2", bytes: new TextEncoder().encode("wOF2") }));
    body.rules.fonts = [{ kind: "attachment", family: "Broken", file: font }];
    await mutate("edit", { schema_version: 1, action: "update", identity, expected_revision: ref.revision,
      fields: { name: original.metadata.name, summary: original.metadata.summary, applicability: original.metadata.applicability }, body,
      reason: "Keep a diagnostic candidate while the original default remains usable" });
    const edited = unwrapResource(await projectingStyles.get(context("read"), identity))!;
    await mutate("validate-edit", { schema_version: 1, action: "validate", identity,
      expected_revision: edited.content.metadata.ref.revision, expected_state_revision: edited.state.state_revision, reason: "Validate the candidate using its actual font bytes" });
    resource = unwrapResource(await projectingStyles.get(context("read"), identity))!;
    if (!resource.state.status.effective_ref) throw new Error("Candidate erased the original effective style");
    effective_version = unwrapResource(await projectingStyles.readVersion(context("history"), resource.state.status.effective_ref));
    const catalog = new FileResourceCatalog({ root: protectedRoot, describe: () => { throw new Error("This fixture only reads the actual default binding"); } });
    default_binding = unwrapResource(await catalog.getDefault(context("default-read"), slot));
  }
  const scene = new StyleSceneRenderService({ ...sceneOptions, authority: sceneOwner.sceneAuthority(context("preview"), ref), artifacts, resources });
  const intent = { budget_id: prepared.budget.id, shot_id: prepared.scene.shot_id };
  const savedPath = join(options.outputRoot, "style-scene-receipt.json");
  const result = options.replay
    ? await scene.verify(intent, resourceRefSchema.parse(JSON.parse(await readFile(savedPath, "utf8"))), controller.signal)
    : await scene.reconcile(intent, controller.signal);
  if (result.status !== "ready") throw new Error(`Real style scene remains ${result.reason}`);
  if (!options.replay) await writeFile(savedPath, JSON.stringify(result.manifest_ref));
  const verified = await scene.verify(intent, result.manifest_ref, controller.signal);
  let composition: VerifiedCompositionPublication | undefined;
  if (executionOptions) {
    const service = new CompositionExecutionService({
      authority: new StyleRepresentativeCompositionAuthority({ owner: sceneOwner, context: context("preview"), style: ref, scene, scene_manifest: result.manifest_ref, artifacts, resources }),
      artifacts, resources, ...executionOptions,
    });
    const compositionIntent = representativeCompositionIntent(prepared.admission), compositionPath = join(options.outputRoot, "composition-receipt.json");
    const composed = options.replay
      ? await service.verify(compositionIntent, resourceRefSchema.parse(JSON.parse(await readFile(compositionPath, "utf8"))), controller.signal)
      : await service.reconcile(compositionIntent, controller.signal);
    if (composed.status !== "ready") throw new Error(`Representative composition remains ${composed.stage}/${composed.reason}`);
    composition = composed;
    if (!options.replay) await writeFile(compositionPath, JSON.stringify(composed.receipt_ref));
  }
  const projection = effective_version?.recorded_state.status.projection;
  const manifest = projection?.manifest_ref ? styleRepresentativeManifestSchema.parse(JSON.parse(new TextDecoder().decode((await resources.resolve(projection.manifest_ref)).bytes))) : undefined;
  const metadata = await new FsTaskStore(tasksRoot).loadMetadata(prepared.admission.task_id);
  return { result: verified, dispatches, document_ref: prepared.document_ref, admission: prepared.admission, style: ref, source_record: prepared.source_record, ...(composition ? { composition, resource, effective_version, default_binding, projection, manifest, metadata } : {}) };
}
