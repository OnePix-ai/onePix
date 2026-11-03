import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import { verifyPipelineSourceInventory } from "../../../apps/desktop/src/utility/composition/full-pipeline-port.js";
import { DesktopPipelineSourceOwner } from "../../../apps/desktop/src/utility/composition/pipeline-source-owner.js";
import { UtilityGenerationMediaStore } from "../../../apps/desktop/src/utility/asset-based/generation-media-store.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { sourcePage } from "../../../packages/agent-contracts/test/creation-source-fixture.js";
import { createCreationCompositionDefinition, creationCompositionOutputSchema } from "@onepix/pipelines/creation-composition";
import { batchCreateInputSchema } from "@onepix/application/batch";
import { createUtilityBatchService } from "../../../apps/desktop/src/utility/batch/service.js";
import { agentGoalRequestSchema, agentPlanBundleSchema, agentSessionSchema } from "@onepix/agent-contracts";
import { DesktopCreationPlanEntry, approvedTaskId } from "../../../apps/desktop/src/utility/task-session/creation-plan-entry.js";
import { DesktopAgentExecutionStartPort } from "../../../apps/desktop/src/utility/agent/execution-start-port.js";
import { DesktopCreationEntry } from "../../../apps/desktop/src/utility/task-session/creation-entry.js";
import { DesktopCreationTaskInitializer } from "../../../apps/desktop/src/utility/task-session/creation-task-initializer.js";
import { DesktopProducerCheckpointStore } from "../../../apps/desktop/src/utility/composition/producer-checkpoint-store.js";
import { CompositionExecutionService } from "../../../apps/desktop/src/utility/media/composition-execution-service.js";
import { PNG } from "pngjs";
import { open, mkdir, writeFile, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createStandardInput, createAssetBasedInput, assetBasedInputSchema, DefaultTaskCoordinator, selectedCompositionArtifacts, qualityRenderInputs } from "@onepix/application";
import { artifactRefSchema, videoCreationDocumentSchema, pipelineRequestSchema, templateBundleRefSchema } from "@onepix/domain";
import { FsBatchSummaryStore, FileAgentSessionStore, FileTaskSessionStore, FsEventStore, FileProducerCheckpointStore, FsArtifactStore, FsTaskStore, FsTaskWorkspaceStore, FsCheckpointStore, TaskResourceStore, FileCreationAdmissionStore, FileCreationSessionStore, FilePipelineRunCompositionStore, FileCompositionExecutionStore } from "@onepix/persistence";
import { PipelineRunner, assetBasedContextSchema } from "@onepix/pipelines";
import { FfmpegRuntimeResolver } from "@onepix/media/node";
import { CompositeTemplateBundleLoader, ImmutableTemplateBundleLoader } from "@onepix/resources/node";
import { createProviderConfigSnapshot } from "@onepix/provider-adapters";
import type { ProviderRegistryLease } from "@onepix/model-ports";
import { createUtilityStandardServices } from "../../../apps/desktop/src/utility/standard/services.js";
import { StandardArtifactManifestRegistry } from "../../../apps/desktop/src/utility/standard/media-service.js";
import { createUtilityAssetBasedTaskServiceFactory } from "../../../apps/desktop/src/utility/asset-based/services.js";
import { createDesktopCompositionHost } from "../../../apps/desktop/src/utility/composition/host.js";
import {createDesktopCreationResourceAccess,desktopCreationResourcePolicyKeys} from "../../../apps/desktop/src/utility/resources/creation-access.js";
import {authenticateCreationPreparationOwner} from "../../../apps/desktop/src/utility/resources/creation-preparation-owner.js";
import {DesktopSystemKnowledgePreparation} from "../../../apps/desktop/src/utility/resources/system-knowledge-preparation.js";
import { DesktopSystemStylePreparation } from "../../../apps/desktop/src/utility/resources/system-style-preparation.js";
import { DesktopPipelineTerminalOwner } from "../../../apps/desktop/src/utility/composition/pipeline-terminal-owner.js";
import { createDesktopCreationResourceSources } from "../../../apps/desktop/src/utility/resources/sources.js";
import { compositionDigest } from "../../../apps/desktop/src/utility/media/creation-composition-authority.js";
import type { UtilityRenderBridgePort } from "../../../apps/desktop/src/utility/media/preview-service.js";
export async function runFullPipelineFixture(options: { resourcesRoot: string; managedRoot: string; outputRoot: string; bridge: UtilityRenderBridgePort }) {
  const fix1 = process.env.ONEPIX_FULL_PIPELINE_FIX1 === "1";
  const packagedPair = process.env.ONEPIX_PACKAGED_STYLE_PAIR === "1";
  const progressStarted = performance.now(), completedExecutions: { kind: string; task_id: string; elapsed_ms: number }[] = [];
  const elapsed = () => Math.round(performance.now() - progressStarted);
  const progress = async (current: { kind: string; task_id: string; stage: "start" | "completed" }) => {
    if (!fix1 && !packagedPair) await writeFile(join(options.outputRoot, "factory-progress.json"),
      JSON.stringify({ schema_version: 1, current, elapsed_ms: elapsed(), completed: completedExecutions.slice(-8) }));
  };
  const reconcile = CompositionExecutionService.prototype.reconcile;
  CompositionExecutionService.prototype.reconcile = async function (...args) {
    try { return await reconcile.apply(this, args); } catch (error) { await writeFile(join(options.outputRoot, "composition-error.txt"), error instanceof Error ? error.stack ?? error.message : JSON.stringify(error)); throw error; }
  };
  const captures: { file: string; measurements: unknown }[] = [];
  const bridge: UtilityRenderBridgePort = { render: async (payload, signal) => {
    const result = await options.bridge.render(payload, signal);
    const file = `render-${captures.length}.png`; await writeFile(join(options.outputRoot, file), new Uint8Array(result.png));
    captures.push({ file, measurements: result.text_measurements }); return result;
  } };
  const root = join(options.outputRoot, "owners"), tasksRoot = join(options.outputRoot, "tasks"), utilityRoot = join(options.outputRoot, "media");
  await mkdir(utilityRoot, { recursive: true, mode: 0o700 });
  const clock = { now: () => new Date("2026-09-19T00:00:00Z") }, tasks = new FsTaskStore(tasksRoot), workspaces = new FsTaskWorkspaceStore(tasksRoot), checkpoints = new FsCheckpointStore(tasksRoot), artifacts = new FsArtifactStore(tasksRoot, clock), resources = new TaskResourceStore(tasksRoot);
  let seq = 0; const next = (kind: string) => `${kind}_${String(++seq).padStart(26, "0")}`;
  const ids = { nextArtifactId: () => next("art"), nextTaskId: () => next("task"), nextRenderRequestId: () => next("render"), nextCorrelationId: () => next("correlation"), nextExternalTaskRef: () => `fixture.${seq++}` };
  const runtime = await new FfmpegRuntimeResolver().resolve({ isPackaged: false, repositoryRoot: dirname(options.resourcesRoot) });
  const sources = await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal, root, resourcesRoot: options.resourcesRoot, policyKeys: packagedPair?desktopCreationResourcePolicyKeys:{ knowledge: "a".repeat(64), style: "b".repeat(64), skill: "c".repeat(64) } });
  const stylePreparation = new DesktopSystemStylePreparation({ root, tasksRoot, resourcesRoot: options.resourcesRoot, sources, tasks, workspaces, checkpoints, artifacts, resources, projects: { get: async () => undefined }, runtime, utilityRoot, managedPlaneRoot: options.managedRoot, clock, ids, bridge, creationAuthority: { resolveProducerOwner: (id, signal) => host.sourceAuthority.resolveProducerOwner(id, signal) } });
  const host = createDesktopCompositionHost({ root, tasksRoot, utilityRoot, tasks, workspaces, checkpoints, artifacts, resources, runtime, runtimeResolver: async () => runtime, styles: sources.repositories.style, catalog: sources.catalog, files: sources.files, packagedResourcesRoot: options.resourcesRoot, managedPlaneRoot: options.managedRoot, bridge, ids, clock, stylePreparation, recipeBundles: new ImmutableTemplateBundleLoader(options.resourcesRoot), admissions: new FileCreationAdmissionStore(root), sessions: new FileCreationSessionStore(root) });
  const prepareOriginal = host.fullPipeline.prepare.bind(host.fullPipeline);
  host.fullPipeline.prepare = async (...args) => {
    try { return await prepareOriginal(...args); } catch (error) {
      try { await writeFile(join(options.outputRoot, "pipeline-prepare-error.txt"),
        (error instanceof Error ? error.stack ?? error.message : String(error)).slice(0, 64 * 1024), { flag: "wx" }); } catch { /* Preserve the original refusal. */ }
      throw error;
    }
  };
  const sourceDependencyChecks: string[] = [];
  const composeOriginal = host.fullPipeline.compose.bind(host.fullPipeline);
  host.fullPipeline.compose = async (request, signal) => {
    if (fix1 && request.phase !== "storyboard" && request.pipeline_id === "asset-based" && !sourceDependencyChecks.includes(request.task_id)) {
      const context = assetBasedContextSchema.parse(request.context);
      const input = assetBasedInputSchema.parse(context.input);
      const inventory = context.inventory;
      const originals = inventory.filter(item => item.operation === "materialized");
      const dependency = originals[1]!, other = originals[0]!;
      assert.ok(dependency.source_receipt && other.source_receipt);
      assert.ok(!selectedCompositionArtifacts(request.document).some(artifact => artifact.digest === dependency.artifact.digest));
      const verifier = new DesktopPipelineSourceOwner(host.fullPipeline.options);
      const original = await verifier.verifyReceipt(dependency.source_receipt, signal);
      const verify = (ref: import("@onepix/domain").ResourceRef) => verifier.verifyReceipt(ref, signal);
      await verifyPipelineSourceInventory(inventory, input, original, verify);
      await assert.rejects(verifyPipelineSourceInventory(inventory.map(item => item === dependency ? { ...item, source_receipt: undefined } : item), input, original, verify), /materialized_receipt_missing/);
      await assert.rejects(verifyPipelineSourceInventory(inventory, input, { ...original, workspace: { ...original.workspace, output_policy: "project", project_id: `project_${"p".repeat(26)}` } }, verify), /source_materialization_mismatch/);
      await assert.rejects(verifyPipelineSourceInventory(inventory.map(item => item === dependency ? { ...item, source_receipt: other.source_receipt } : item), input, original, verify), /source_materialization_mismatch/);
      sourceDependencyChecks.push(request.task_id);
    }
    try { return await composeOriginal(request, signal); } catch (error) {
      try { await writeFile(join(options.outputRoot, "composition-port-error.txt"),
        (error instanceof Error ? error.stack ?? error.message : String(error)).slice(0, 64 * 1024), { flag: "wx" }); } catch { /* Preserve the original refusal. */ }
      throw error;
    }
  };
  const bundle = templateBundleRefSchema.parse({ id: "onepix.1080x1920.video-default", version: "1.0.0", digest: "8d1fceaeacc456fe69592d2e11341c95c02e455ca58eabc9049e1d4dd1a12bfc" });
  const selection = { model_id: "fixture-text", profile_id: "provider_profile_00000000000000000000000000", provider_id: "fixture" };
  const speechSelection = { ...selection, model_id: "fixture-speech" }, animationSelection = { ...selection, model_id: "fixture-animation" };
  const model = (model_id: string, capabilities: import("@onepix/model-ports").ProviderCapability[]) => ({ adapter: { id: "fixture", version: "1.0.0" }, capabilities, input_modalities: ["text" as const], output_modalities: ["text" as const], model_id, provider_id: "fixture", parameter_schema: {}, verified: true, version: "1.0.0" });
  const models = [model(selection.model_id, ["text", "vision"]), model(speechSelection.model_id, ["speech"]), model(animationSelection.model_id, ["video"])];
  const profile = { adapter: { id: "fixture", version: "1.0.0" }, alias: "Bounded fixture", config: {}, credential_kind: "bearer" as const, credential_ref: "credential_01j00000000000000000000000", display_name: "Fixture", enabled: true, endpoint: { kind: "https" as const, origin: "https://fixture.example", proxy: null }, limits: { concurrency: 1, connect_timeout_ms: 1000, first_byte_timeout_ms: 1000, idle_timeout_ms: 1000, max_attempts: 1, retry_base_delay_ms: 1, retry_max_delay_ms: 1, total_timeout_ms: 1000 }, models, profile_id: selection.profile_id, provider_id: "fixture", result_origins: ["https://fixture.example"], template_id: "fixture-provider", template_version: 1 };
  const defaults = fix1 ? { text: selection, vision: selection, speech: speechSelection, video: animationSelection } : {};
  const snapshot = createProviderConfigSnapshot({ defaults, profiles: fix1 ? [profile] : [], revision: 1, agent_defaults: {}, schema_version: 6 });
  const generationCalls: unknown[] = [], speechCalls: unknown[] = [];
  const audioBytes = (frequency: number) => {
    const bytes = Buffer.alloc(44 + 48000 * 2); bytes.write("RIFF", 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write("WAVEfmt ", 8); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(48000, 24); bytes.writeUInt32LE(96000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write("data", 36); bytes.writeUInt32LE(96000, 40);
    for (let i = 0; i < 48000; i++) bytes.writeInt16LE(Math.round(4096 * Math.sin(2 * Math.PI * frequency * i / 48000)), 44 + i * 2);
    return bytes;
  };
  if (fix1) {
    await writeFile(join(options.outputRoot, "narration.wav"), audioBytes(880)); await writeFile(join(options.outputRoot, "effect.wav"), audioBytes(1320));
    await promisify(execFile)(runtime.ffmpegPath, ["-v", "error", "-y", "-i", join(dirname(options.resourcesRoot), "tests/fixtures/media/input.mp4"), "-vf", "scale=1080:1920", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "copy", join(options.outputRoot, "generated.mp4")]);
  }
  let textCalls = 0, visionCalls = 0;
  const forbidden = () => { throw Error("unused_generation_or_legacy_final"); };
  const lease = { catalog: fix1 ? models.map(model => ({ alias: "Bounded fixture", model, profile_id: selection.profile_id })) : [], defaults, workflow_catalog: [], snapshot, snapshot_id: snapshot.snapshot_id, release() {}, retain() { return lease; }, resolveImage: forbidden, resolveSpeech: () => ({ synthesize: async (request: import("@onepix/model-ports").SpeechSynthesisRequest) => {
      speechCalls.push(request); const bytes = audioBytes(880); bytes.writeInt16LE(speechCalls.length, 44); const record = await artifacts.put({ task_id: request.task_id, path: `provider/${ids.nextArtifactId()}.wav`, kind: "audio", bytes });
      return { adapter: { id: "fixture", version: "1.0.0" }, artifact: artifactRefSchema.parse({ schema_version: 1, id: ids.nextArtifactId(), task_id: request.task_id, kind: "audio", digest: record.sha256 }), diagnostics: [], duration_seconds: 1, channels: 1, sample_rate: 48000, format: "wav" };
    } }), resolveVideo: () => ({ generate: async (request: import("@onepix/model-ports").VideoGenerationRequest) => {
      generationCalls.push(request); const record = await artifacts.put({ task_id: request.task_id, path: `provider/${ids.nextArtifactId()}.mp4`, kind: "video", bytes: new Uint8Array(await readFile(join(options.outputRoot, "generated.mp4"))) });
      return { adapter: { id: "fixture", version: "1.0.0" }, artifact: artifactRefSchema.parse({ schema_version: 1, id: ids.nextArtifactId(), task_id: request.task_id, kind: "video", digest: record.sha256 }), diagnostics: [], duration_seconds: 1, task_id: request.task_id, width: request.width, height: request.height, mime_type: "video/mp4" };
    } }), resolveWorkflow: forbidden, resolveTranscription: forbidden, videoInputRoles: candidate => {
      if (compositionDigest(candidate) !== compositionDigest(animationSelection)) return forbidden();
      return ["first_frame", "driving_audio"] as const;
    },
    resolveVision: () => ({ analyze: async () => { visionCalls++; return { adapter: { id: "fixture", version: "1.0.0" }, diagnostics: [], response_format: "text", response: "A selected real local source" }; } }),
    resolveText: () => ({ generate: async (request: { prompt: string; response_format: string }) => { textCalls++; if (request.prompt.includes("STANDARD_NARRATIONS_V1")) return { adapter: { id: "fixture", version: "1.0.0" }, diagnostics: [], response_format: "json", response: ["批量图文字幕"] }; const marker = "\nINPUT_JSON\n", start = request.prompt.indexOf(marker); if (!request.prompt.startsWith("ASSET_BASED_SCRIPT_V1\n") || start < 0) throw Error("fixture_unexpected_text_prompt"); const parsed = JSON.parse(request.prompt.slice(start + marker.length)) as { assets: { asset_id: string }[] }; return { adapter: { id: "fixture", version: "1.0.0" }, diagnostics: [], response_format: "json", response: { scenes: parsed.assets.map((asset, index) => ({ asset_path: asset.asset_id, scene_number: index + 1, duration: 1, narrations: ["真实原始素材"] })) } }; } }),
  } as ProviderRegistryLease;
  const manifest = new StandardArtifactManifestRegistry();
  const standard = createUtilityStandardServices({ productionPhase: host.productionPhase, composition: host.fullPipeline, artifactStore: artifacts, artifactManifest: manifest, taskStore: tasks, bundleLoader: new CompositeTemplateBundleLoader(options.resourcesRoot, options.managedRoot), templateCatalog: { list: async () => [bundle] }, clock, ids, utilityRoot, renderBridge: bridge, runtimeResolver: async () => runtime, fixtureCapabilities: false });
  const assetFactory = createUtilityAssetBasedTaskServiceFactory({ artifactManifest: manifest, artifactStore: artifacts, generationMedia: new UtilityGenerationMediaStore({ artifactManifest: manifest, artifactStore: artifacts, resourceStore: resources }), ids, media: standard.media, standardTaskServices: standard.taskServices });
  const events = new FsEventStore(tasksRoot), metadata = new FileTaskSessionStore(root);
  const completions: Promise<void>[] = [],kernelSubmissions:string[]=[];
  const directResults = new Map<string, import("@onepix/pipelines").PipelineRunResult<import("@onepix/application").JsonValue>>();
  const kernel = new DefaultTaskCoordinator({ clock, taskStore: tasks, eventJournal: events,
    initialization: new DesktopCreationTaskInitializer({ root, tasksRoot }), publisher: { publish: async () => {} },
    execution: { cancel: async () => {}, interrupt: async () => { throw Error("Unexpected targeted interruption"); }, resume: forbidden, start: async (taskId, request, _scope, observer) => {
      const runner = new PipelineRunner({ checkpointStore: new DesktopProducerCheckpointStore({ checkpoints, captures: new FileProducerCheckpointStore(root), authority: host.sourceAuthority }), clock,
        terminalCapture: new DesktopPipelineTerminalOwner({ root, tasksRoot, tasks, workspaces, checkpoints, artifacts, creationAuthority: host.sourceAuthority }),
        requestHasher: { hash: async value => compositionDigest(value) }, sleeper: { sleep: forbidden },
        pipelineEventSink: { emit: event => observer.onEvent({ kind: "pipeline", event }) }, traceSink: { emit: event => observer.onEvent({ kind: "trace", event }) } });
      if (request.pipeline_id === "creation.compose") {
        const result = await runner.run({ taskId, input: request.input, definition: createCreationCompositionDefinition(), services: { composition: host.pipeline }, signal: new AbortController().signal });
        directResults.set(taskId, result); return result.status === "awaiting_review" ? { status: result.status, review: result.review } : { status: "completed", output: result.output };
      }
      const task = request.pipeline_id === "asset-based" ? assetFactory.create(lease) : standard.taskServices.create(lease);
      const services = { ...task.services, media: { ...task.services.media, concat: forbidden, mixBgm: forbidden } };
      const result = request.pipeline_id === "asset-based"
        ? await runner.run({ taskId, input: request.input, definition: assetFactory.create(lease).definition, services: services as ReturnType<typeof assetFactory.create>["services"], signal: new AbortController().signal })
        : await runner.run({ taskId, input: request.input, definition: standard.taskServices.create(lease).definition, services: services as ReturnType<typeof standard.taskServices.create>["services"], signal: new AbortController().signal });
      directResults.set(taskId, result);
      return result.status === "awaiting_review" ? { status: result.status, review: result.review } : { status: "completed", output: result.output };
    } }
  });
  const entry = new DesktopCreationEntry({ root, clock, metadata, workspaces, tasks, artifacts, events,
    kernel: { cancel: kernel.cancel.bind(kernel), startWithAcceptance: (...args) => { kernelSubmissions.push(args[0]);const operation = kernel.startWithAcceptance(...args); completions.push(operation.completion); return operation; } },
    snapshots: { retainForTasks: async () => ({ snapshot, activate: async () => {}, release: async () => {} }) },
    productionPhase: { verifyVoice: (admission,state,input,signal) => host.phaseFeedback.verifyVoice(admission,state,input,signal),
      verify: (admission,state,mode,signal) => host.phaseFeedback.verifyProduction(admission,state,mode,signal) },
    savedSnapshots: { loadForTask: async () => snapshot }, ...(fix1 ? { resources: { resolve: async () => ({ pages: [sourcePage("Original knowledge", "knowledge"), sourcePage("Original memory", "memory"), sourcePage("Original skill", "skill")], diagnostics: [] }) } } : {}), quality:host.quality, composition: host.completed, completedWork: (id,signal) => host.fullPipeline.readCompletedWork(id,signal), compositionPreparation: host.preparation,
  });
  const knowledgePreparation=packagedPair?new DesktopSystemKnowledgePreparation({root,sources,clock}):undefined;
  const creatorPreparations:{trigger:unknown;admission:unknown}[]=[];
  if(packagedPair){
    const access=createDesktopCreationResourceAccess({root,resourcesRoot:options.resourcesRoot,metadata,sessions:entry.sessions,now:()=>clock.now().toISOString(),preparation:{
      owner:(task,signal,operation)=>authenticateCreationPreparationOwner(entry,metadata,task,signal,operation),
      prepare:async(trigger,context,signal,check)=>{const admission=await entry.admissions.get(trigger.owner.operation_id);assert.ok(admission);assert.equal(admission.source.kind,"direct");assert.equal((await entry.sessions.get(trigger.task_session_id))!.operations.length,0);creatorPreparations.push({trigger,admission});if(trigger.ref.kind==="style")await stylePreparation.prepareCreator(trigger,context,signal,check);else await knowledgePreparation!.prepareCreator(trigger,context,signal,check);},
      verify:(trigger,context,signal,check)=>trigger.ref.kind==="style"?stylePreparation.verifyCreator(trigger,context,signal,check):knowledgePreparation!.verifyCreator(trigger,context,signal,check)
    }});
    entry.dependencies.resources=access;
  }
  try {
  const agentSessions = new FileAgentSessionStore(root);
  const bindWorkspace = async (_key: string, taskId: string) => {
    if (!await workspaces.load(taskId)) await workspaces.create({ schema_version: 1, task_id: taskId, display_title: "Approved graphic", output_policy: "global", created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() });
  };
  const delegate = new DesktopAgentExecutionStartPort({ batches: { start: forbidden }, tasks: { cancel: entry.cancel.bind(entry), start: (id, request, scope) => {
    // The original completion includes terminal adoption and quality publication.
    const operation=entry.startApprovedKernel(id,request,scope);completions.push(operation.completion);return operation;
  } }, workspace: { bindBeforeStart: bindWorkspace, ownsRollback: (_value): _value is object => false, retryRollback: forbidden } });
  const planEntry = new DesktopCreationPlanEntry({ entry, sessions: agentSessions, revalidate: async value => value.bundle!, workspace: { bindBeforeStart: bindWorkspace }, delegate, batch: { lookup: forbidden, cancel: forbidden } });
  const summaries = [];
  let repair: unknown;
  for (const kind of (packagedPair ? ["style-neutral","style-editorial"] : fix1 ? (process.env.ONEPIX_FIX1_CASES?.split(",") ?? ["standard-fix1", "asset-direct", "asset-approved"]) : process.env.ONEPIX_FULL_PIPELINE_CASES?.split(",") ?? ["standard", "asset-based", "graphic", "approved", "asset-direct", "asset-approved"]) as readonly string[]) {
    const graphic = kind === "graphic" || kind === "approved", isAsset = kind.startsWith("asset"), approved = kind.includes("approved"), owned = packagedPair || fix1 || graphic || kind === "asset-direct" || approved;
    const approvedDigest = (isAsset ? "8" : "9").repeat(64), approvedId = approvedTaskId(approvedDigest);
    const taskId = approved ? approvedId : ids.nextTaskId(), pipeline = isAsset ? "asset-based" : "standard";
    await progress({ kind, task_id: taskId, stage: "start" });
    const modelCallsBefore = { textCalls, visionCalls };
    const run = { schema_version: 1 as const, task_id: taskId, pipeline_id: pipeline, pipeline_version: "1.0.0", origin: { kind: "standalone" as const }, provider_invocation_scope: "direct" as const, status: "running" as const, created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() };
    if (!owned) await tasks.saveRun(run);
    await workspaces.create({ schema_version: 1, task_id: taskId, display_title: kind, output_policy: "global", created_at: run.created_at, updated_at: run.created_at });
    const sourcePath = join(options.outputRoot, "source.png"); const local = new PNG({ width: 160, height: 90 });
    for (let i = 0; i < local.data.length; i += 4) { const x = (i / 4) % 160; local.data[i] = x < 80 ? 230 : 30; local.data[i + 1] = x < 80 ? 90 : 180; local.data[i + 2] = 60; local.data[i + 3] = 255; }
    await writeFile(sourcePath, PNG.sync.write(local));
    const handle = await open(sourcePath, "r"); const source = await resources.import(taskId, { handle, assertIdentity: async () => undefined, displayName: "source.png", mediaType: "image/png" }); await handle.close();
    const importLocal = async (name: string, mediaType: string) => {
      const file = await open(join(dirname(options.resourcesRoot), "tests/fixtures/media", name), "r");
      try { return await resources.import(taskId, { handle: file, assertIdentity: async () => undefined, displayName: name, mediaType }); } finally { await file.close(); }
    };
    let video = graphic ? undefined : await importLocal("input.mp4", "video/mp4");
    if (fix1 && isAsset) { local.data[0] = 90; const path = join(options.outputRoot, "second.png"); await writeFile(path, PNG.sync.write(local)); const file = await open(path, "r"); try { video = await resources.import(taskId, { handle: file, assertIdentity: async () => undefined, displayName: "second.png", mediaType: "image/png" }); } finally { await file.close(); } }
    let effect: import("@onepix/domain").ResourceRef | undefined;
    if (fix1) { const file = await open(join(options.outputRoot, "effect.wav"), "r"); try { effect = await resources.import(taskId, { handle: file, assertIdentity: async () => undefined, displayName: "effect.wav", mediaType: "audio/wav" }); } finally { await file.close(); } }
    const music = graphic ? undefined : await importLocal("bgm.wav", "audio/wav");
    const bgm = music ? { mode: fix1 || kind === "standard" ? "loop" : "truncate", music, volume: 0.3 } : { mode: "none" };
    const selectedStyleId = packagedPair ? kind === "style-neutral" ? "onepix-neutral" : "onepix.1080x1920.image-default"
      : !graphic && kind !== "asset-direct" ? "onepix.1080x1920.image-default" : undefined;
    const selectedStyle = selectedStyleId ? (await sources.inventory.headers()).find(item=>item.metadata.ref.kind==="style" && item.metadata.ref.id===selectedStyleId)?.metadata.ref : undefined;
    if(selectedStyleId&&!selectedStyle)throw Error("fixture_explicit_style_missing");
    const authoring = { schema_version: 1, ...(selectedStyle?{style:selectedStyle}:{}), narration: fix1, ...(effect ? { effect_tracks: [{ id: "hits", locked: true, clips: [{ id: "hit_first", source: effect, start_frame: 9, duration_frames: 9, source_in_frame: 3, gain: 0.4 }, { id: "hit_second", source: effect, start_frame: 39, duration_frames: 9, source_in_frame: 6, gain: 0.4 }] }] } : {}), visual_kind: graphic ? "graphic" : "image", output: { schema_version: 1, width: 1080, height: 1920, fps: { numerator: 30, denominator: 1 }, duration_frames: graphic ? 30 : 60, duration_tolerance_frames: 0 }, ...(graphic ? {} : { ...(kind === "asset-direct" || packagedPair ? {} : { recipe: { bundle, parameters: { title: "山河 · 一素", text: "真实字幕" } } }), shots: [{ id: "source", visual_kind: "image", source, duration_frames: 30 }, { id: "video", visual_kind: "video", source: video, duration_frames: 30, ...(fix1 && isAsset ? { animation: { mode: "provider", selection: animationSelection, parameters: { use_narration_audio_as_driving_audio: true }, reference: "source" } } : {}), source_audio: { gain: 0.6, locked: true } }] }) };
    const input = isAsset ? createAssetBasedInput({ schema_version: 2, title: "原作品标题", intent: "真实本地素材成片", assets: [{ resource: source, display_name: "source.png", kind: "image" }, { resource: video, display_name: fix1 ? "second.png" : "input.mp4", kind: fix1 ? "image" : "video" }], ...(fix1 ? { speech: { mode: "direct", selection: speechSelection, speed: 1, voice_id: "fixture" } } : {}), bgm, analysis_selection: selection, text_selection: selection, authoring }, { defaultTemplate: bundle }) : createStandardInput({ schema_version: 2, mode: "fixed", title: "原作品标题", text: graphic ? "真实字幕" : "真实字幕\n真实视频", split_mode: "line", ...(fix1 ? { speech: { mode: "direct", selection: speechSelection, speed: 1, voice_id: "fixture" } } : {}), bgm, visual: { mode: "none" }, text_selection: selection, authoring }, { defaultTemplate: bundle });
    if (!owned) await new DesktopCreationTaskInitializer({ root, tasksRoot }).prepare({ run, request: pipelineRequestSchema.parse({ schema_version: 1, pipeline_id: pipeline, pipeline_version: "1.0.0", input }) });
    const terminalCapture = new DesktopPipelineTerminalOwner({ root, tasksRoot, tasks, workspaces, checkpoints, artifacts });
    const runner = new PipelineRunner({ checkpointStore: checkpoints, clock, terminalCapture, pipelineEventSink: { emit: async event => { if (event.type === "pipeline.completed") await tasks.saveRun({ ...run, status: "completed" }); } }, requestHasher: { hash: async value => compositionDigest(value) }, sleeper: { sleep: async () => undefined }, traceSink: { emit: async () => undefined } });
    const task = isAsset ? assetFactory.create(lease) : standard.taskServices.create(lease);
    // Existing media service remains present, but no old final assembly is permitted.
    const services = { ...task.services, media: { ...task.services.media, concat: forbidden, mixBgm: forbidden } };
    const result = owned ? await (async () => {
      if (approved) {
        if (isAsset) {
          // Declare these unrelated shots on the original work before plan review.
          // Approval must retain this graph rather than repair it after admission.
          const workspace = await workspaces.load(taskId); assert.ok(workspace);
          const task_session_id = await entry.bind(taskId, workspace);
          await entry.sessions.create({ task_session_id, scope: "global", resource_catalog_revision: 0,
            execution_policy: { schema_version: 1, mode: "plan_review", approved_plan_revision: null },
            document: videoCreationDocumentSchema.parse({ schema_version: 2, work_kind: "video", id: next("work"), revision: 0,
              brief: { title: workspace.display_title, objective: workspace.display_title, language: "zh-CN", output: authoring.output },
              shots: [], artifacts: [], timeline: { clips: [] }, audio_tracks: [], resource_bindings: [],
              continuity: { schema_version: 1, requirements: [], visual_pins: [], voice_pins: [] } }) });
        }
        const budget = { max_approval_points: 1, max_cost_microunits: 5000000, max_time_ms: 300000, max_tool_calls: 3 };
        const agentId = `agt_${(isAsset ? "b" : "a").repeat(32)}`;
        const goal = agentGoalRequestSchema.parse({ schema_version: 1, budget, capability_requirements: [], constraints: {}, context_scopes: [], desired_artifact_kinds: ["video"], goal: "Approved graphic", preferred_pipeline: { id: pipeline, version: "1.0.0" }, prompt_version: "1.0.0", skill_set_version: "1.0.0" });
        const plan = { schema_version: 1, approval_points: [], budget, capability_requirements: [], constraints: {}, estimates: { approval_points: 0, cost_microunits: 0, time_ms: 100, tool_calls: 1 }, max_steps: 1, pipeline: { id: pipeline, version: "1.0.0" }, steps: [{ description: "Create authorized graphic", id: "prepare-request", stage: "generate_content", tools: [{ id: "content.generate", version: "1.0.0" }], version: "1.0.0" }], target_artifacts: [{ kind: "video", path: `agent/${agentId}/output.mp4` }] };
        const reviewed = agentPlanBundleSchema.parse({ schema_version: 1, agent_session_id: agentId, bundle_digest: approvedDigest, citations: [], context_digest: "d".repeat(64), execution_request: { kind: pipeline, input }, model_digest: "e".repeat(64), plan, plan_id: `pln_${"f".repeat(32)}`, prompt_digest: "1".repeat(64), registry_digest: "2".repeat(64), skill: { id: "script-to-video", version: "1.0.0" }, skill_set_digest: "3".repeat(64), status: "awaiting_approval" });
        await agentSessions.save(agentSessionSchema.parse({ schema_version: 1, agent_session_id: agentId, bundle: reviewed, created_at: clock.now().toISOString(), updated_at: clock.now().toISOString(), revision: 0, status: "awaiting_approval", goal_request: goal }), null);
        const decision = { schema_version: 1 as const, decision: "approved" as const, agent_session_id: agentId, approval_id: "approval_factory_1", budget, bundle_digest: reviewed.bundle_digest, context_digest: reviewed.context_digest, plan_id: reviewed.plan_id };
        await planEntry.approve(decision);
        await planEntry.approve(decision);
      } else await entry.start(taskId, pipelineRequestSchema.parse({ schema_version: 1, pipeline_id: pipeline, pipeline_version: "1.0.0", input }), undefined,
        fix1 ? { creation_authorization: { schema_version: 1, execution_policy: { mode: "direct" }, capabilities: [pipeline],
          budget: { max_calls: 8, cost_policy: { kind: "unknown_allowed" } } } } : {});
      await Promise.all(completions);
      const value = directResults.get(taskId); if (!value) throw Error("direct_factory_result_missing"); return value;
    })() : isAsset ? await runner.run({ taskId, input, definition: assetFactory.create(lease).definition, services: services as ReturnType<typeof assetFactory.create>["services"], signal: new AbortController().signal }) : await runner.run({ taskId, input, definition: standard.taskServices.create(lease).definition, services: services as ReturnType<typeof standard.taskServices.create>["services"], signal: new AbortController().signal });
    if (result.status !== "completed") throw Error("Fixture requires a completed pipeline");
    const final = result.output;
    const completedRun = await tasks.loadRun(taskId); if (!completedRun) throw Error("completed_run_missing");
    const settledOriginal=owned?await entry.originalAdmission(taskId):undefined;
    if(owned){
      assert.ok(completedRun.status==="completed"&&completedRun.origin?.kind==="creation");
      assert.ok(settledOriginal);assert.equal(settledOriginal.task_id,taskId);
      assert.equal(settledOriginal.task_session_id,completedRun.origin.task_session_id);assert.equal(settledOriginal.operation_id,completedRun.origin.operation_id);
      const settled=await entry.sessions.get(settledOriginal.task_session_id),operation=settled?.operations.find(item=>item.id===settledOriginal.operation_id);
      assert.ok(operation?.status==="succeeded"&&operation.outcome?.status==="succeeded");
      assert.deepEqual(settled!.operations.map(item=>item.id),[settledOriginal.operation_id]);
      assert.equal(kernelSubmissions.filter(id=>id===taskId).length,1);
    }
    const identity = { task_id: taskId, created_at: completedRun.created_at, pipeline_id: pipeline, pipeline_version: completedRun.pipeline_version, origin: completedRun.origin, provider_invocation_scope: completedRun.provider_invocation_scope };
    const session = completedRun.origin?.kind === "creation" ? await entry.sessions.get(completedRun.origin.task_session_id) : undefined;
    if (owned && (completedRun.origin?.kind !== "creation" || !session || session.session.confirmations.length !== 0)) throw Error("direct_original_authorization_missing");
    const owner = await new FilePipelineRunCompositionStore(root).get(`pipeline_${compositionDigest(identity)}`);
    if (!owner || owner.document.brief.title !== "原作品标题" || owner.run.origin.kind !== (owned ? "creation" : "standalone") || await checkpoints.load(taskId)) throw Error("factory_original_owner_missing");
    const restored = await host.fullPipeline.compose({ task_id: taskId, pipeline_id: pipeline, document: owner.document, context: owner.checkpoint.context }, new AbortController().signal);
    const bytes = await artifacts.get(taskId, restored.path); if (!bytes) throw Error("factory_output_missing");
    if(session){
      const quality=await host.quality.current(session.session.task_session_id,new AbortController().signal);
      assert.ok(quality?.status==="current"&&quality.report.subject==="video");
      assert.deepEqual(quality.publication,session.current_quality);
      assert.deepEqual(quality.report.work,{id:session.document.id,revision:session.document.revision,digest:compositionDigest(session.document),render_input_digest:compositionDigest(qualityRenderInputs(videoCreationDocumentSchema.parse(session.document)))});
      assert.equal(quality.report.stage,"final");assert.equal(quality.report.origin.publication?.owner_id,owner.id);
      assert.equal(quality.publication.output.task_id,taskId);assert.equal(quality.publication.output.digest,createHash("sha256").update(bytes).digest("hex"));
      assert.equal((await entry.sessions.get(session.session.task_session_id))?.revision,session.revision);
    }
    await writeFile(join(options.outputRoot, `${kind}.mp4`), bytes);
    const admission = session ? await entry.admissions.get(session.operations[0]!.id) : undefined;
    if(owned){assert.deepEqual(admission,settledOriginal);assert.deepEqual(await tasks.loadRun(taskId),completedRun);assert.equal(kernelSubmissions.filter(id=>id===taskId).length,1);}
    if (approved && (admission?.source.kind !== "approved_plan" || admission.source.approval_id !== "approval_factory_1" || session?.operations.length !== 1)) throw Error("approved_original_authorization_missing");
    const execution = await new FileCompositionExecutionStore(root).lookup({ execution_id: owner.execution_id, owner: { kind: "pipeline-run", admission_id: owner.id, task_id: taskId, run_created_at: owner.run.created_at, request_digest: owner.request_digest } });
    summaries.push({ kind, model_calls: { before: modelCallsBefore, after: { textCalls, visionCalls } }, admission, owner_record: owner, source_dependency_checks: sourceDependencyChecks.includes(taskId), snapshots: owner.snapshots, media_budget: owner.budget, execution: execution?.binding, checkpoint: owner.checkpoint, generationCalls: generationCalls.filter(value => (value as { task_id: string }).task_id === taskId), approval: admission?.source, origin: completedRun.origin, confirmations: session?.session.confirmations.length, task_id: taskId, final, owner: owner.id, styles: owner.styles, document: owner.document, probe: restored.probe, source_audio_preserved: fix1 && isAsset || !video || compositionDigest(new Uint8Array(await readFile(join(dirname(options.resourcesRoot), "tests/fixtures/media/input.mp4")))) === compositionDigest((await resources.resolve(video)).bytes), music_preserved: !music || compositionDigest(new Uint8Array(await readFile(join(dirname(options.resourcesRoot), "tests/fixtures/media/bgm.wav")))) === compositionDigest((await resources.resolve(music)).bytes), source_preserved: compositionDigest(new Uint8Array(await readFile(sourcePath))) === compositionDigest((await resources.resolve(source)).bytes), completed: result.status });
    if (fix1) await writeFile(join(options.outputRoot, `${kind}-completed.json`), JSON.stringify({ summary: summaries.at(-1), textCalls, visionCalls, captures, generationCalls, speechCalls }, null, 2));
    completedExecutions.push({ kind, task_id: taskId, elapsed_ms: elapsed() });
    await progress({ kind, task_id: taskId, stage: "completed" });
    if (!fix1 && kind === "asset-direct") {
      if (!session || !admission) throw Error("repair_original_session_missing");
      const callsBefore = { textCalls, visionCalls }, originalWorkDigest = compositionDigest(owner.document);
      const replacement = owner.document.shots[1]!.selected_visual;
      const revised = videoCreationDocumentSchema.parse({ ...owner.document, id: session.document.id, revision: session.document.revision + 1,
        artifacts: [...session.document.artifacts.filter(item => !owner.document.artifacts.some(source => source.id === item.id)), ...owner.document.artifacts],
        shots: owner.document.shots.map((shot, index) => index ? shot : { ...shot, candidates: [...shot.candidates, replacement], selected_visual: replacement, visual_motion: { kind: "native_video" } }),
        timeline: { clips: owner.document.timeline.clips.map((clip, index) => index ? clip : { ...clip, artifact: replacement }) },
      });
      await entry.sessions.reviseDocument({ task_session_id: admission.task_session_id, expected_revision: session.revision, operation_id: "replace_visual_preserve_audio", document: revised });
      const repairTask = ids.nextTaskId(), operationId = `direct_${compositionDigest(repairTask).slice(0, 40)}`;
      await progress({ kind: "visual-repair", task_id: repairTask, stage: "start" });
      await bindWorkspace("visual-only", repairTask);
      const capture = await new FileProducerCheckpointStore(root).getFinal(taskId);
      if (!capture) throw Error("repair_original_checkpoint_missing");
      const prepared = await host.preparation.prepare({ schema_version: 1, id: `repair_${compositionDigest(repairTask).slice(0, 40)}`, task_id: repairTask, task_session_id: admission.task_session_id, operation_id: operationId, scope: { kind: "global" }, document: revised,
        variant: { id: "authored", revision: 0, kind: "authored", purpose: "export", policy_version: "composition-v1", title_policy: "first_visual_shot" },
        styles: revised.resource_bindings.map(binding => ({ ref: binding.ref, selection: { kind: "authored" } })),
        origins: selectedCompositionArtifacts(revised).map(artifact => ({ artifact: { id: artifact.id, revision: artifact.revision }, producer_operation_id: admission.operation_id, checkpoint_digest: capture.checkpoint_digest })),
      });
      await entry.start(repairTask, pipelineRequestSchema.parse({ schema_version: 1, pipeline_id: "creation.compose", pipeline_version: "1.0.0", input: prepared.input }), admission.task_session_id);
      const repairResult = directResults.get(repairTask);
      if (repairResult?.status !== "completed") throw Error("Fixture requires completed repair");
      const outcome = creationCompositionOutputSchema.parse(repairResult.output);
      const finalRecord = (await artifacts.list(repairTask)).find(record => record.sha256 === outcome.final_video.digest);
      if (!finalRecord) throw Error("repair_final_record_missing");
      await writeFile(join(options.outputRoot, "visual-repair.mp4"), (await artifacts.get(repairTask, finalRecord.path))!);
      if (compositionDigest(revised.audio_tracks) !== compositionDigest(owner.document.audio_tracks) || compositionDigest(callsBefore) !== compositionDigest({ textCalls, visionCalls }) || compositionDigest((await new FilePipelineRunCompositionStore(root).get(owner.id))!.document) !== originalWorkDigest) throw Error("repair_changed_protected_original");
      repair = { task_id: repairTask, source_task_id: taskId, before_audio: owner.document.audio_tracks, after_audio: revised.audio_tracks, callsBefore, callsAfter: { textCalls, visionCalls }, originalWorkDigest, revision: revised.revision, final: outcome };
      completedExecutions.push({ kind: "visual-repair", task_id: repairTask, elapsed_ms: elapsed() });
      await progress({ kind: "visual-repair", task_id: repairTask, stage: "completed" });
    }
  }
  if (fix1 || packagedPair) { return { summaries, creatorPreparations, textCalls, visionCalls, captures, generationCalls, speechCalls }; }
  const batchId = ids.nextTaskId(), childId = ids.nextTaskId();
  await bindWorkspace("batch", childId);
  await progress({ kind: "batch", task_id: childId, stage: "start" });
  const modelCallsBeforeBatch = { textCalls, visionCalls };
  const batch = createUtilityBatchService({ defaultTemplate: bundle, coordinator: kernel, taskStore: tasks,
    creation: { prepare: (ids, saved, scope, id) => entry.prepareBatchChildren(ids, saved, scope, id), start: (id, request, grant) => entry.startBatchChild(id, request, grant), cancel: id => entry.cancel(id) },
    providerSnapshots: { retainForTasks: () => ({ snapshot, activate: async () => {}, release: async () => {} }) },
    runIndex: { put: async () => {} }, summaries: new FsBatchSummaryStore(join(root, "batches")),
  });
  const batchResult = await batch.execute({ batchId, childTaskIds: [childId], input: batchCreateInputSchema.parse({ schema_version: 2, topics: ["批量原作品标题"], configuration: { n_scenes: 1, text_selection: selection, visual: selection, authoring: { schema_version: 1, narration: false, visual_kind: "graphic", output: { schema_version: 1, width: 1080, height: 1920, fps: { numerator: 30, denominator: 1 }, duration_frames: 30, duration_tolerance_frames: 0 } } } }) }, new AbortController().signal, { itemStarted() {}, itemSettled() {}, summaryReady() {} });
  const batchRun = await tasks.loadRun(childId);
  if (batchResult.items[0]?.status !== "succeeded" || batchRun?.origin?.kind !== "creation") throw Error(`batch_factory_incomplete:${JSON.stringify(batchResult)}`);
  const batchSession = await entry.sessions.get(batchRun.origin.task_session_id);
  if (!batchSession || batchSession.session.confirmations.length !== 0 || batchSession.operations.length !== 1) throw Error("batch_original_authorization_missing");
  if (compositionDigest(modelCallsBeforeBatch) !== compositionDigest({ textCalls, visionCalls })) throw Error("silent_batch_unexpected_model_call");
  completedExecutions.push({ kind: "batch", task_id: childId, elapsed_ms: elapsed() });
  await progress({ kind: "batch", task_id: childId, stage: "completed" });
  return { summaries, repair, batch: { result: batchResult, origin: batchRun.origin, confirmations: batchSession.session.confirmations.length, model_calls: { before: modelCallsBeforeBatch, after: { textCalls, visionCalls } } }, textCalls, visionCalls, captures };
  } finally { await stylePreparation.close();await knowledgePreparation?.close();await Promise.allSettled(completions);CompositionExecutionService.prototype.reconcile=reconcile; }
}
