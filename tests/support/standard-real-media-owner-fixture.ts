import "./configure-record-lease.js";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { lstatSync } from "node:fs";
import { mkdir, open, readFile, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import {
  DefaultTaskCoordinator, pipelineRunCompositionIdentitySchema,
  productionPhaseResultSchema, productionPlanSchema,
  type Clock, type PipelineExecutionObserver, type PipelineExecutionOutcome,
  type ProductionPhasePort,
} from "@onepix/application";
import {
  onePixErrorCodeSchema, pipelineRequestSchema, taskIdSchema, taskRunSchema, type PipelineRequestV1,
  type TaskEventPayloadV1, type TaskId,
} from "@onepix/domain";
import { type NormalizedProbe, normalizeProbe } from "@onepix/media";
import { type VerifiedFfmpegRuntime } from "@onepix/media/node";
import { type ProviderConfigSnapshot } from "@onepix/model-ports";
import {
  FsArtifactStore, FsCheckpointStore, FsEventStore, FsProviderSnapshotStore,
  FsTaskStore, FsTaskWorkspaceStore, TaskResourceStore,
  FileCreationAdmissionStore, FileCreationSessionStore,
  FilePipelineRunCompositionStore, FileCompositionExecutionStore,
} from "@onepix/persistence";
import {
  createStandardDefinition, PipelineRunner, standardContextSchema,
  standardOutputSchema, type PipelineCheckpointV1, type StandardServices,
} from "@onepix/pipelines";
import { verifyProviderConfigSnapshot, WorkflowTaskBindingStore } from "@onepix/provider-adapters";
import { CompositeTemplateBundleLoader, ImmutableTemplateCatalog } from "@onepix/resources/node";
import { execFile, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import { NativeExecutionOwnership } from "../../packages/node-engine/src/execution-ownership.js";
import { OwnedTaskCoordinator } from "../../packages/node-engine/src/owned-task-coordinator.js";
import { StandaloneRenderHost } from "../../packages/node-engine/src/render.js";
import { createRenderContentReader } from "../../packages/node-engine/src/internal/main/render-content-reader.js";
import { createOnePixUserDataLayoutFromRoot, onePixPathFlavorForPlatform } from "../../packages/node-engine/src/internal/shared/onepix-user-data-layout.js";
import { nativeFsGuardTarget } from "../../packages/node-engine/src/internal/native-fs-guard/startup.js";
import { createDesktopCompositionHost } from "../../apps/desktop/src/utility/composition/host.js";
import { DesktopSystemStylePreparation } from "../../apps/desktop/src/utility/resources/system-style-preparation.js";
import { createDesktopCreationResourceSources } from "../../apps/desktop/src/utility/resources/sources.js";
import { desktopCreationResourcePolicyKeys } from "../../apps/desktop/src/utility/resources/creation-access.js";
import { DesktopCreationTaskInitializer } from "../../apps/desktop/src/utility/task-session/creation-task-initializer.js";
import { compositionDigest } from "../../apps/desktop/src/utility/media/creation-composition-authority.js";
import { createUtilityStandardServices } from "../../apps/desktop/src/utility/standard/services.js";
import { UtilityPipelineExecutionAdapter } from "../../apps/desktop/src/utility/runtime.js";
import { type UtilityProviderHost } from "../../apps/desktop/src/utility/provider/host.js";
import { DesktopPipelineTerminalOwner } from "../../packages/node-engine/src/internal/utility/composition/pipeline-terminal-owner.js";

const hashBytes = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const execFileAsync = promisify(execFile);
export const standardMediaCaseDeadlineMs = 120_000;

/** Attach immediately after spawning: an abort rejection is earlier than actual child close. */
export async function joinStandardMediaChild<T>(original: Promise<T>, child: ChildProcess): Promise<T> {
  const closed = new Promise<void>(resolve => { child.once("close", () => resolve()); });
  try { return await original; } finally { await closed; }
}

/** Restore suite boundaries only after the original initializer and any late owner have joined. */
export async function joinStandardMediaInitialization(initialization: Promise<unknown> | undefined, close: () => Promise<void>, restore: () => void): Promise<void> {
  const errors: unknown[] = [];
  try { await initialization; } catch (error) { errors.push(error); }
  try { await close(); } catch (error) { errors.push(error); }
  try { restore(); } catch (error) { errors.push(error); }
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, "Original Standard initialization and cleanup failed");
}

export interface StandardRealMediaFixtureOptions {
  readonly home: string;
  readonly repositoryRoot: string;
  readonly resourcesRoot: string;
  readonly runtime: VerifiedFfmpegRuntime;
  readonly clock: Clock;
  readonly fixtureVideoBytes: Uint8Array;
  readonly fixtureVideoDurationSeconds?: number;
  readonly initializationSignal?: AbortSignal;
  /** Actual provider host for the provider suite; Media retains controlled local capabilities. */
  readonly provider?: UtilityProviderHost;
  readonly localSnapshot?: ProviderConfigSnapshot;
  readonly collect?: (request: Parameters<StandardServices["assets"]["collectWorkflow"]>[0], signal: AbortSignal, original: () => ReturnType<StandardServices["assets"]["collectWorkflow"]>) => ReturnType<StandardServices["assets"]["collectWorkflow"]>;
}

export interface StandardOriginalExpectation {
  readonly request: PipelineRequestV1;
  readonly snapshot: ProviderConfigSnapshot;
}
function immutable<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) immutable(nested);
    Object.freeze(value);
  }
  return value;
}
/** Caller-owned, independent observation oracle; never inferred from a recovered checkpoint. */
export function retainStandardOriginalExpectation(request: PipelineRequestV1, snapshot: ProviderConfigSnapshot): StandardOriginalExpectation {
  return immutable({ request: pipelineRequestSchema.parse(structuredClone(request)),
    snapshot: verifyProviderConfigSnapshot(structuredClone(snapshot)) });
}
interface OriginalOracle {
  readonly request: PipelineRequestV1;
  readonly request_sha256: string;
  readonly snapshot_trace: { readonly provider_snapshot_id: string; readonly provider_snapshot_sha256: string };
}
const runRejectionFrameModules = [
  ["packages/node-engine/src/internal/utility/composition/pipeline-recipe-owner.ts", "recipe-owner"],
  ["packages/node-engine/src/internal/utility/composition/full-pipeline-port.ts", "full-pipeline"],
  ["packages/node-engine/src/internal/utility/composition/pipeline-source-owner.ts", "source-owner"],
  ["packages/node-engine/src/internal/utility/resources/system-style-preparation.ts", "style-preparation"],
  ["packages/pipelines/src/standard/steps/setup-environment.ts", "setup-environment"],
  ["packages/pipelines/src/standard/definition.ts", "standard-definition"],
  ["packages/pipelines/src/runner.ts", "pipeline-runner"],
  ["packages/node-engine/src/internal/utility/runtime.ts", "utility-runtime"],
  ["tests/support/standard-real-media-owner-fixture.ts", "media-owner-fixture"],
] as const;
interface SafeRunRejection {
  readonly task_id: TaskId;
  readonly ordinal: number;
  readonly guard: "recipe_bundle_unsupported" | "unclassified" | "observation_unavailable";
  readonly frames: readonly { module: typeof runRejectionFrameModules[number][1]; line: number; column: number }[];
}
// Read data properties only: arbitrary error getters/message/stack never enter the witness.
const ownErrorString = (error: unknown, key: "message" | "stack"): string | undefined => {
  if (typeof error !== "object" || error === null) return undefined;
  const property = Object.getOwnPropertyDescriptor(error, key);
  if (property && "value" in property && typeof property.value === "string") return property.value;
  // Node 25 installs a native lazy stack getter; never invoke a foreign accessor.
  const native = Object.getOwnPropertyDescriptor(new Error(), key);
  if (property?.get && native?.get === property.get) {
    const value: unknown = Reflect.apply(property.get, error, []);
    return typeof value === "string" ? value : undefined;
  }
  return undefined;
};
interface SafeFailureWitness {
  readonly task_id: string;
  incoming_request_sha256?: string;
  expected_snapshot?: OriginalOracle["snapshot_trace"];
  original_snapshot?: { id: string; digest: string };
  checkpoint?: { digest: string; completed_stage: string | null; next_stage: string | null };
  phase?: { phase_id: string; request_digest: string; work_id: string; owner_id?: string };
  publication?: { owner_id: string; execution_id: string; work_id: string; request_digest: string; checkpoint_digest: string };
  outcome?: { status: PipelineExecutionOutcome["status"]; code?: string };
  last_event?: { kind: TaskEventPayloadV1["kind"]; name: string; sequence: number; stage?: string };
}
const safeId = (value: string) => /^[A-Za-z0-9_.:-]{1,128}$/u.test(value) ? value : undefined;
const safeDigest = (value: string) => /^[a-f0-9]{64}$/u.test(value) ? value : undefined;
const safeTraceNames = new Set(["pipeline.started", "pipeline.resumed", "pipeline.completed", "pipeline.failed", "pipeline.cancelled", "stage.attempt.started", "stage.completed", "stage.retry.scheduled"]);
interface PhaseEvidence {
  readonly order: string[];
  readonly events: TaskEventPayloadV1[];
  prepared?: ReturnType<typeof productionPhaseResultSchema.parse>;
  checkpoint?: PipelineCheckpointV1;
  plan?: ReturnType<typeof productionPlanSchema.parse>;
  outcome?: PipelineExecutionOutcome;
}

/** Test assembly only. All work, admission, grants, media and recovery remain current owners. */
export async function createStandardRealMediaOwnerFixture(options: StandardRealMediaFixtureOptions) {
  options.initializationSignal?.throwIfAborted();
  const executablePath = process.env.ONEPIX_STANDARD_CHROMIUM_EXECUTABLE;
  const assetsRoot = process.env.ONEPIX_STANDARD_RENDER_ASSETS_ROOT;
  if (!executablePath || !assetsRoot || !isAbsolute(executablePath) || !isAbsolute(assetsRoot)) {
    throw Error("Standard real media requires an existing Chromium executable and built host assets");
  }
  await mkdir(join(options.home, ".onepix"), { recursive: true, mode: 0o700 });
  options.initializationSignal?.throwIfAborted();
  const root = await realpath(join(options.home, ".onepix"));
  options.initializationSignal?.throwIfAborted();
  const layout = createOnePixUserDataLayoutFromRoot(root, onePixPathFlavorForPlatform(process.platform));
  for (const path of [layout.tasksRoot, layout.agentRoot, layout.mediaCacheRoot, layout.renderStylesRoot]) {
    await mkdir(path, { recursive: true, mode: 0o700 });
    options.initializationSignal?.throwIfAborted();
  }
  const artifacts = new FsArtifactStore(layout.tasksRoot, options.clock);
  const checkpoints = new FsCheckpointStore(layout.tasksRoot);
  const snapshots = new FsProviderSnapshotStore(layout.tasksRoot, { verify: verifyProviderConfigSnapshot });
  const tasks = new FsTaskStore(layout.tasksRoot);
  const workspaces = new FsTaskWorkspaceStore(layout.tasksRoot);
  const resources = new TaskResourceStore(layout.tasksRoot);
  const events = new FsEventStore(layout.tasksRoot);
  const catalog = new ImmutableTemplateCatalog(options.resourcesRoot);
  const bundleLoader = new CompositeTemplateBundleLoader(options.resourcesRoot, layout.renderStylesRoot);
  const renderLifecycle: Array<{ kind: string; request_id?: string }> = [];
  const render = new StandaloneRenderHost({ executablePath, assetsRoot, templateLoader: bundleLoader,
    lifecycle: event => renderLifecycle.push(structuredClone(event)),
    content: createRenderContentReader({ artifacts, resources }) });
  const initializationClosers: Array<() => Promise<void>> = [() => render.close()];
  try {
  if (!await render.available()) throw Error("Standard real media render installation is unavailable");
  options.initializationSignal?.throwIfAborted();
  const renderRequests: Array<{ task_id: string; purpose: string; png_sha256: string; measured: boolean }> = [];
  const bridge = { async render(payload: Parameters<StandaloneRenderHost["render"]>[0], signal: AbortSignal) {
    let result: Awaited<ReturnType<StandaloneRenderHost["render"]>>;
    try { result = await render.render(payload, signal); }
    catch (error) {
      // Observe the original bridge rejection before the pipeline normalizes it. Never emit arbitrary error text.
      try {
        const raw = ownErrorString(error, "message");
        const message = raw !== undefined && raw.length <= 64 * 1024 ? raw : undefined;
        const apis = ["browserType.launch", "browser.newContext", "browserContext.routeWebSocket",
          "browserContext.route", "browserContext.newPage", "page.goto", "page.screenshot"] as const;
        const fixed = ["render_host_unavailable", "render_grant_unavailable", "render_host_failed",
          "render_host_closed", "render_host_readiness_invalid", "Render timed out",
          "Render descriptor does not match the request", "Render grant does not match the request"] as const;
        const api = apis.find(value => message?.startsWith(`${value}:`)) ?? null;
        const guard = fixed.find(value => message === value) ?? null;
        console.info("standard-real-media-render-rejection", JSON.stringify({ schema_version: 1,
          task_id: payload.request.task_id, request_id: payload.request.request_id, api, guard,
          error_text_available: message !== undefined, cancelled: signal.aborted,
          timeout_marker: message?.includes("Timeout") === true || message?.includes("timed out") === true,
          sandbox_marker: message?.includes("Chromium sandboxing failed") === true || message?.includes("No usable sandbox") === true,
          io_denied_marker: message?.includes("External I/O is denied:") === true,
          page_started: renderLifecycle.some(event => event.kind === "render_page_started" && event.request_id === payload.request.request_id),
          page_ready: renderLifecycle.some(event => event.kind === "render_page_ready" && event.request_id === payload.request.request_id),
        }));
      } catch { /* An optional diagnostic must never replace the original rejection. */ }
      throw error;
    }
    renderRequests.push({ task_id: payload.request.task_id, purpose: payload.request.purpose, png_sha256: result.png_sha256, measured: Boolean(result.text_measurements?.length) });
    return result;
  } };
  const ids = createStandardRealMediaFixtureIds(layout.tasksRoot);
  // Match the standalone host: validate system knowledge on use while retaining real resource owners.
  const knowledgeController = new AbortController();
  const deferredKnowledgeSignal = options.initializationSignal === undefined
    ? knowledgeController.signal : AbortSignal.any([options.initializationSignal, knowledgeController.signal]);
  const sourceOwners = await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:options.initializationSignal ?? new AbortController().signal,
    deferredKnowledgeSignal, root: layout.agentRoot,
    resourcesRoot: options.resourcesRoot, policyKeys: desktopCreationResourcePolicyKeys });
  const closeKnowledge = async () => {
    knowledgeController.abort(Error("Standard resource owner closed"));
    await sourceOwners.settleKnowledge();
  };
  initializationClosers.push(closeKnowledge);
  options.initializationSignal?.throwIfAborted();
  const styles = new DesktopSystemStylePreparation({ root: layout.agentRoot, tasksRoot: layout.tasksRoot,
    resourcesRoot: options.resourcesRoot, managedPlaneRoot: layout.renderStylesRoot, sources: sourceOwners,
    tasks, workspaces, checkpoints, artifacts, resources, runtime: options.runtime,
    utilityRoot: layout.mediaCacheRoot, projects: { get: async () => undefined }, bridge, ids, clock: options.clock });
  initializationClosers.push(() => styles.close());
  const composition = createDesktopCompositionHost({ root: layout.agentRoot, tasksRoot: layout.tasksRoot,
    utilityRoot: layout.mediaCacheRoot, tasks, workspaces, checkpoints, artifacts, resources,
    admissions: new FileCreationAdmissionStore(layout.agentRoot), sessions: new FileCreationSessionStore(layout.agentRoot),
    runtime: options.runtime, runtimeResolver: async () => options.runtime,
    styles: sourceOwners.repositories.style, catalog: sourceOwners.catalog, files: sourceOwners.files,
    packagedResourcesRoot: options.resourcesRoot, managedPlaneRoot: layout.renderStylesRoot,
    bridge, ids, clock: options.clock, stylePreparation: styles, recipeBundles: bundleLoader });
  const evidence = new Map<string, PhaseEvidence>();
  const originals = new Map<string, OriginalOracle>();
  const witnesses = new Map<string, SafeFailureWitness>();
  const runRejections = new Map<string, SafeRunRejection>();
  let runOrdinal = 0;
  const observeRunRejection = (value: unknown, ordinal: number | undefined, error: unknown): void => {
    // Diagnostics cannot throw into the original call or its observation Promise branch.
    try {
      if (typeof value !== "object" || value === null || ordinal === undefined) return;
      const property = Object.getOwnPropertyDescriptor(value, "taskId");
      const parsed = taskIdSchema.safeParse(property && "value" in property ? property.value : undefined);
      if (!parsed.success || !safeId(parsed.data) || !witnesses.has(parsed.data)
        || runRejections.has(parsed.data) || runRejections.size >= 16) return;
      const task_id = parsed.data;
      let record: SafeRunRejection = { task_id, ordinal, guard: "observation_unavailable", frames: [] };
      try {
        const guard = ownErrorString(error, "message") === "recipe.bundle.unsupported: choose the caption layout recipe"
          ? "recipe_bundle_unsupported" : "unclassified";
        const frames: { module: typeof runRejectionFrameModules[number][1]; line: number; column: number }[] = [];
        const stack = ownErrorString(error, "stack");
        if (stack !== undefined && stack.length <= 16 * 1024) {
          for (const line of stack.split("\n").slice(1, 17)) {
            if (line.length > 2048) continue;
            const match = /^\s+at (?:async )?(?:[^()\r\n]* \()?(.+):([1-9][0-9]{0,5}):([1-9][0-9]{0,5})\)?$/u.exec(line);
            if (!match) continue;
            const module = runRejectionFrameModules.find(([path]) => {
              const absolute = resolve(options.repositoryRoot, path);
              return match[1] === absolute || match[1] === `file://${absolute}`;
            });
            if (module) frames.push({ module: module[1], line: Number(match[2]), column: Number(match[3]) });
            if (frames.length === 4) break;
          }
        }
        record = { task_id, ordinal, guard, frames };
      } catch { /* Keep the fixed unavailable record, never the original error or arbitrary text. */ }
      if (new TextEncoder().encode(JSON.stringify(record)).byteLength <= 2 * 1024) runRejections.set(task_id, record);
    } catch { /* Invalid/failed diagnostic observation cannot alter a business result. */ }
  };
  const witness = (id: string) => {
    let found = witnesses.get(id);
    if (!found) {
      assert.ok(safeId(id)); assert.ok(witnesses.size < 16, "Finite Standard fixture task bound");
      found = { task_id: id }; witnesses.set(id, found);
    }
    return found;
  };
  const retainOriginal = (id: TaskId, value: StandardOriginalExpectation) => {
    ids.reserveTaskId(id);
    const independent = retainStandardOriginalExpectation(value.request, value.snapshot);
    const expected: OriginalOracle = immutable({ request: independent.request, request_sha256: compositionDigest(independent.request),
      snapshot_trace: { provider_snapshot_id: independent.snapshot.snapshot_id,
        provider_snapshot_sha256: independent.snapshot.snapshot_id.slice("provider_snapshot_".length) } });
    const previous = originals.get(id);
    if (previous) assert.deepEqual(previous, expected, "Original expectation cannot be replaced");
    else originals.set(id, expected);
    const facts = witness(id);
    facts.incoming_request_sha256 = expected.request_sha256;
    facts.expected_snapshot = expected.snapshot_trace;
    return expected;
  };
  const expectedOriginal = (id: string) => {
    const expected = originals.get(id);
    assert.ok(expected, "Independent incoming Standard expectation is required"); return expected;
  };
  const captureCheckpoint = (id: string, checkpoint: PipelineCheckpointV1) => {
    witness(id).checkpoint = { digest: compositionDigest(checkpoint), completed_stage: checkpoint.completed_stage, next_stage: checkpoint.next_stage };
  };
  const assertCheckpoint = (id: string, checkpoint: PipelineCheckpointV1) => {
    captureCheckpoint(id, checkpoint);
    const expected = expectedOriginal(id);
    assert.equal(checkpoint.task_id, id);
    assert.equal(checkpoint.pipeline_id, expected.request.pipeline_id);
    assert.equal(checkpoint.pipeline_version, expected.request.pipeline_version);
    assert.deepEqual(checkpoint.original_request, expected.request);
    assert.equal(checkpoint.request_sha256, expected.request_sha256);
    assert.equal(checkpoint.context.task_id, id);
    assert.deepEqual(checkpoint.context.input, expected.request.input);
    assert.deepEqual(checkpoint.context.provider_snapshot, expected.snapshot_trace);
  };
  const assertWorkingOriginal = async (id: string, signal: AbortSignal) => {
    signal.throwIfAborted();
    const checkpoint = await checkpoints.load(id); assert.ok(checkpoint);
    assertCheckpoint(id, checkpoint);
    const run = await tasks.loadRun(id), workspace = await workspaces.load(id), expected = expectedOriginal(id);
    assert.ok(run); assert.equal(run.task_id, id); assert.equal(run.status, "running");
    assert.equal(run.pipeline_id, expected.request.pipeline_id); assert.equal(run.pipeline_version, expected.request.pipeline_version);
    assert.deepEqual(run.origin, { kind: "standalone" }); assert.equal(run.provider_invocation_scope, "direct");
    assert.ok(workspace); assert.equal(workspace.task_id, id); assert.equal(workspace.output_policy, "global");
    signal.throwIfAborted(); return checkpoint;
  };
  const observeFacts = async (id: TaskId, payload?: TaskEventPayloadV1) => {
    // Called before the adapter's terminal finally removes original recovery snapshots.
    const facts = witness(id);
    const [snapshot, checkpoint] = await Promise.all([snapshots.loadForTask(id), checkpoints.load(id)]);
    if (snapshot && safeId(snapshot.snapshot_id) && safeDigest(snapshot.snapshot_id.slice("provider_snapshot_".length))) {
      facts.original_snapshot ??= { id: snapshot.snapshot_id, digest: snapshot.snapshot_id.slice("provider_snapshot_".length) };
    }
    if (checkpoint) captureCheckpoint(id, checkpoint);
    // Observe only an owner that genuinely exists, including a failure during final compose.
    const run = await tasks.loadRun(id);
    if (run?.origin) {
      const identity = pipelineRunCompositionIdentitySchema.parse({ task_id: run.task_id, created_at: run.created_at,
        pipeline_id: run.pipeline_id, pipeline_version: run.pipeline_version,
        provider_invocation_scope: run.provider_invocation_scope, origin: run.origin });
      const owner = await new FilePipelineRunCompositionStore(layout.agentRoot).get(`pipeline_${compositionDigest(identity)}`);
      if (owner && safeId(owner.id) && safeId(owner.execution_id) && safeId(owner.document.id) && safeDigest(owner.request_digest) && safeDigest(owner.checkpoint_digest)) {
        facts.publication = { owner_id: owner.id, execution_id: owner.execution_id, work_id: owner.document.id,
          request_digest: owner.request_digest, checkpoint_digest: owner.checkpoint_digest };
      }
    }
    if (payload?.kind === "pipeline") {
      facts.last_event = { kind: "pipeline", name: payload.event.type, sequence: payload.event.sequence,
        ...("stage" in payload.event ? { stage: payload.event.stage } : {}) };
      if (payload.event.type === "pipeline.failed" || payload.event.type === "pipeline.cancelled") {
        const code = onePixErrorCodeSchema.parse(payload.event.error.code);
        facts.outcome = { status: payload.event.type === "pipeline.cancelled" ? "cancelled" : "failed", code };
      }
    } else if (payload?.kind === "trace" && safeTraceNames.has(payload.event.name)) {
      facts.last_event = { kind: "trace", name: payload.event.name, sequence: payload.event.sequence };
    }
  };
  const observedObserver = (id: TaskId, downstream: PipelineExecutionObserver): PipelineExecutionObserver => ({
    async onEvent(payload) { await observeFacts(id, payload); await downstream.onEvent(payload); },
  });
  const captureOutcome = (id: TaskId, outcome: PipelineExecutionOutcome) => {
    entry(id).outcome = outcome;
    witness(id).outcome = { status: outcome.status, ...("error" in outcome ? { code: onePixErrorCodeSchema.parse(outcome.error.code) } : {}) };
  };
  let preserveFailureRoot = false;
  let closeState: "open" | "joining" | "joined" | "failed" = "open";
  const emitFailureWitness = () => {
    const safe = { schema_version: 1, close_state: closeState, case_failed: preserveFailureRoot,
      tasks: [...witnesses.values()].map(value => structuredClone(value)) };
    let body = JSON.stringify(safe);
    assert.ok(new TextEncoder().encode(body).byteLength <= 24 * 1024, "Bounded identity witness");
    try {
      const observed = JSON.stringify({ ...safe, tasks: safe.tasks.map(task => {
        const rejection = runRejections.get(task.task_id);
        return rejection ? { ...task, run_rejection: rejection } : task;
      }) });
      // Preserve the original witness if optional diagnostics cannot fit its existing ceiling.
      if (new TextEncoder().encode(observed).byteLength <= 24 * 1024) body = observed;
    } catch { /* Diagnostic serialization cannot replace the original bounded witness. */ }
    console.info("standard-real-media-safe-failure", body);
  };
  const subscriptions = new Map<TaskId, PipelineExecutionObserver>();
  const entry = (id: string) => {
    let found = evidence.get(id);
    if (!found) { found = { order: [], events: [] }; evidence.set(id, found); }
    return found;
  };
  const phase: ProductionPhasePort = {
    async prepare(input, signal) {
      const checkpoint = await assertWorkingOriginal(input.task_id, signal);
      assert.deepEqual(input.context, checkpoint.context);
      const row = entry(input.task_id); row.order.push("prepare");
      const prepared = await composition.productionPhase.prepare(input, signal);
      row.prepared = structuredClone(prepared);
      const phaseId = safeId(prepared.phase_id), workId = safeId(prepared.draft.id), digest = safeDigest(prepared.request_digest);
      if (phaseId && workId && digest) witness(input.task_id).phase = { phase_id: phaseId, request_digest: digest, work_id: workId,
        ...(prepared.status === "ready" && safeId(prepared.owner_id) ? { owner_id: prepared.owner_id } : {}) };
      return prepared;
    },
    async reconcile(checkpoint, signal) {
      const row = entry(checkpoint.task_id), saved = await checkpoints.load(checkpoint.task_id);
      assertCheckpoint(checkpoint.task_id, checkpoint);
      assert.deepEqual(saved, checkpoint); await assertWorkingOriginal(checkpoint.task_id, signal);
      assert.equal(checkpoint.completed_stage, "prepare_production"); assert.equal(checkpoint.next_stage, "produce_assets");
      row.checkpoint = structuredClone(checkpoint); row.order.push("durable-checkpoint", "reconcile");
      return composition.productionPhase.reconcile(checkpoint, signal);
    },
    async resolveProduction(input, signal) {
      await assertWorkingOriginal(input.task_id, signal);
      const row = entry(input.task_id);
      assert.deepEqual(input.context, row.checkpoint?.context);
      const plan = await composition.productionPhase.resolveProduction(input, signal);
      row.plan = structuredClone(plan); row.order.push("resolve"); return plan;
    },
  };
  const assembly = createUtilityStandardServices({ artifactStore: artifacts, bundleLoader,
    clock: options.clock, fixtureCapabilities: true, fixtureVideoBytes: options.fixtureVideoBytes, ids,
    fixtureVideoDurationSeconds: options.fixtureVideoDurationSeconds,
    productionPhase: phase, composition: composition.fullPipeline, renderBridge: bridge,
    resourceBytes: { async resolve(reference, signal) { const actual = await resources.resolve(reference, signal); return { reference: actual.reference, bytes: actual.bytes }; } },
    runtimeResolver: async () => options.runtime, taskStore: tasks, templateCatalog: catalog,
    utilityRoot: layout.mediaCacheRoot });
  const observed = (services: StandardServices): StandardServices => {
    const before = async (id: string, operation: string, signal: AbortSignal) => {
      await assertWorkingOriginal(id, signal); const row = entry(id);
      assert.ok(row.plan && row.checkpoint); assert.ok(row.order.includes("resolve"));
      row.order.push(operation);
    };
    return { ...services, assets: { ...services.assets,
      async synthesizeSpeech(request, signal) { await before(request.task_id, "speech", signal); return services.assets.synthesizeSpeech(request, signal); },
      async generateImage(request, signal) { await before(request.task_id, "image", signal); return services.assets.generateImage(request, signal); },
      async generateVideo(request, signal) { await before(request.task_id, "video", signal); return services.assets.generateVideo(request, signal); },
      ...(services.assets.publishGraphic ? { async publishGraphic(request: Parameters<NonNullable<StandardServices["assets"]["publishGraphic"]>>[0], signal: AbortSignal) {
        await before(request.task_id, "graphic", signal); return services.assets.publishGraphic!(request, signal);
      } } : {}),
      async submitWorkflow(request, signal) { await before(request.task_id, "workflow.submit", signal); return services.assets.submitWorkflow(request, signal); },
      async collectWorkflow(request, signal) {
        await before(request.request.task_id, "workflow.collect", signal);
        const saved = await checkpoints.load(request.request.task_id);
        assert.ok(Object.values(saved?.external_task_refs ?? {}).includes(request.external_task_ref));
        const original = () => services.assets.collectWorkflow(request, signal);
        return options.collect ? options.collect(request, signal, original) : original();
      },
    }, composition: {
      async prepare(id, signal) { await assertWorkingOriginal(id, signal); return composition.fullPipeline.prepare(id, signal); },
      async materialize(request, signal) { await assertWorkingOriginal(request.task_id, signal); return composition.fullPipeline.materialize(request, signal); },
      async compose(request, signal) { await assertWorkingOriginal(request.task_id, signal); entry(request.task_id).order.push("compose"); return composition.fullPipeline.compose(request, signal); },
      async verifyPublication(request, signal) { await assertWorkingOriginal(request.task_id, signal); await composition.fullPipeline.verifyPublication(request, signal); entry(request.task_id).order.push("verify-publication"); },
    } };
  };
  const ownership = new NativeExecutionOwnership({ onePixRoot: root, executionMode: "development",
    nativeFsGuardResourcesRoot: resolve(options.repositoryRoot, ".cache/native-fs-guard", nativeFsGuardTarget(process.platform, process.arch)) });
  initializationClosers.push(() => ownership.settle());
  // Exactly the installed assembly owner. Its genuine presence also enables the runner's
  // initial durable checkpoint before fullPipeline.prepare; no hand-seeded checkpoint.
  const terminalOwner = new DesktopPipelineTerminalOwner({ root: layout.agentRoot, tasksRoot: layout.tasksRoot,
    tasks, workspaces, checkpoints, artifacts });
  const adapter = new UtilityPipelineExecutionAdapter({ clock: options.clock, registry: assembly.registry,
    services: assembly.services, taskRuns: tasks,
    ...(options.provider ? { providerTasks: { bindings: new WorkflowTaskBindingStore(), providers: options.provider,
      snapshots, standardTaskServices: { create(lease: Parameters<typeof assembly.taskServices.create>[0]) {
        const task = assembly.taskServices.create(lease); return { ...task, services: observed(task.services) };
      } } } } : { localTasks: { create(id: string, version: string) {
      if (id !== "standard" || version !== "1.0.0" || !options.localSnapshot) return undefined;
      const snapshot = verifyProviderConfigSnapshot(options.localSnapshot);
      return { definition: createStandardDefinition({ provider_snapshot: {
        provider_snapshot_id: snapshot.snapshot_id, provider_snapshot_sha256: snapshot.snapshot_id.slice("provider_snapshot_".length),
      } }), services: observed(assembly.services) };
    } } }),
    createRunner(observer) {
      const runner = new PipelineRunner({ terminalCapture: terminalOwner, checkpointStore: checkpoints, clock: options.clock,
        requestHasher: { hash: async value => compositionDigest(value) },
        sleeper: { sleep: async () => undefined },
        pipelineEventSink: { emit: event => observer.onEvent({ kind: "pipeline", event }) },
        traceSink: { emit: event => observer.onEvent({ kind: "trace", event }) } });
      const originalRun = runner.run;
      return { run: value => {
        const ordinal = runOrdinal < Number.MAX_SAFE_INTEGER ? ++runOrdinal : undefined;
        let original: ReturnType<PipelineRunner["run"]>;
        try { original = originalRun.call(runner, value as Parameters<PipelineRunner["run"]>[0]); }
        catch (error) { observeRunRejection(value, ordinal, error); throw error; }
        try { void original.then(undefined, error => { observeRunRejection(value, ordinal, error); }); }
        catch { /* Failure to attach observation must not replace the original Promise. */ }
        return original;
      },
        resume: value => runner.resume(value as Parameters<PipelineRunner["resume"]>[0]) };
    } });
  const execution = {
    cancel: adapter.cancel.bind(adapter), interrupt: adapter.interrupt.bind(adapter),
    async start(...args: Parameters<typeof adapter.start>) {
      const result = await adapter.start(args[0], args[1], args[2], observedObserver(args[0], args[3])); captureOutcome(args[0], result); return result;
    },
    async resume(...args: Parameters<typeof adapter.resume>) {
      const result = await adapter.resume(args[0], observedObserver(args[0], args[1]), args[2]); captureOutcome(args[0], result); return result;
    },
  };
  const coordinator = new OwnedTaskCoordinator({ ownership, tasks, clock: options.clock,
    coordinator: new DefaultTaskCoordinator({ clock: options.clock, taskStore: tasks, eventJournal: events,
      initialization: new DesktopCreationTaskInitializer({ root: layout.agentRoot, tasksRoot: layout.tasksRoot }),
      publisher: { async publish(record) {
        entry(record.task_id).events.push(record.kind === "pipeline" ? { kind: "pipeline", event: record.event } : { kind: "trace", event: record.event });
        await subscriptions.get(record.task_id)?.onEvent(record.kind === "pipeline" ? { kind: "pipeline", event: record.event } : { kind: "trace", event: record.event });
      } }, execution }) });
  initializationClosers.push(() => coordinator.close());
  const pending = new Set<Promise<PipelineExecutionOutcome>>();
  let closePromise: Promise<void> | undefined;
  const close = () => closePromise ??= (async () => {
    closeState = "joining";
    const errors: unknown[] = [];
    const join = async (operation: () => Promise<unknown>) => { try { await operation(); } catch (error) { errors.push(error); } };
    await join(() => coordinator.interruptAll());
    await Promise.allSettled([...pending]);
    await join(() => coordinator.close()); await join(() => ownership.settle());
    await join(() => styles.close()); await join(closeKnowledge); await join(() => render.close());
    const started = renderLifecycle.filter(event => event.kind === "render_started").map(event => event.request_id).sort();
    const settled = renderLifecycle.filter(event => event.kind === "render_settled").map(event => event.request_id).sort();
    await join(async () => { assert.deepEqual(settled, started); assert.equal(renderLifecycle.filter(event => event.kind === "browser_closed").length, 1); });
    closeState = errors.length ? "failed" : "joined";
    if (errors.length) preserveFailureRoot = true;
    if (preserveFailureRoot) emitFailureWitness();
    if (errors.length) throw new AggregateError(errors, "Original Standard owner close failed");
  })();
  const workspace = async (taskId: TaskId) => {
    if (!await workspaces.load(taskId)) await workspaces.create({ schema_version: 1, task_id: taskId,
      display_title: "Standard real-media fixture", output_policy: "global",
      created_at: options.clock.now().toISOString(), updated_at: options.clock.now().toISOString() });
  };
  const joinOutcome = async (taskId: TaskId, work: () => Promise<void>) => {
    delete entry(taskId).outcome;
    try { await work(); } catch (error) {
      const outcome = entry(taskId).outcome;
      const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
      if (!(outcome?.status === "interrupted" && code === "TASK_INTERRUPTED" || outcome?.status === "cancelled" && code === "TASK_CANCELLED")) throw error;
    }
    const outcome = entry(taskId).outcome;
    if (!outcome) throw Error("Original adapter outcome missing");
    if (outcome.status === "failed") emitFailureWitness();
    return outcome;
  };
  const retain = (promise: Promise<PipelineExecutionOutcome>) => {
    pending.add(promise); void promise.finally(() => pending.delete(promise)).catch(() => undefined); return promise;
  };
  options.initializationSignal?.throwIfAborted();
  return {
    layout, artifactStore: artifacts, checkpointStore: checkpoints, snapshotStore: snapshots,
    taskStore: tasks, resources, workspaces, assembly, composition, renderRequests, renderLifecycle, evidence,
    async importMedia(taskId: TaskId, path: string, mediaType: string) {
      ids.reserveTaskId(taskId);
      return ownership.withTask(taskId, new AbortController().signal, async signal => {
        await workspace(taskId); const handle = await open(path, "r"), original = await handle.stat();
        const bytes = new Uint8Array(await readFile(path));
        try { return await resources.import(taskId, { handle, expectedDigest: hashBytes(bytes), displayName: basename(path), mediaType,
          assertIdentity: async () => { signal.throwIfAborted(); const current = await handle.stat();
            assert.equal(current.dev, original.dev); assert.equal(current.ino, original.ino); assert.equal(current.size, original.size); },
          admit: () => ownership.verifyTask(taskId) }, signal); }
        finally { await handle.close(); }
      });
    },
    execution: {
      start(taskId: TaskId, raw: PipelineRequestV1, observer?: PipelineExecutionObserver, expectedSnapshot?: ProviderConfigSnapshot) {
        if (closePromise) return Promise.reject(Error("Standard owner ingress closed"));
        const request = pipelineRequestSchema.parse(raw), snapshot = expectedSnapshot ?? options.localSnapshot;
        assert.ok(snapshot, "Independent expected snapshot is required");
        retainOriginal(taskId, { request, snapshot });
        if (observer) subscriptions.set(taskId, observer);
        return retain(joinOutcome(taskId, () => ownership.withTask(taskId, AbortSignal.timeout(standardMediaCaseDeadlineMs), async () => {
          await workspace(taskId);
          if (options.localSnapshot) await snapshots.saveForTask(taskId, verifyProviderConfigSnapshot(options.localSnapshot));
          const operation = coordinator.startWithAcceptance(taskId, request, { provider_invocation_scope: "direct", origin: { kind: "standalone" } });
          await operation.accepted; await operation.completion;
          if (options.localSnapshot) await snapshots.removeForTask(taskId);
        })));
      },
      resume(taskId: TaskId, observer?: PipelineExecutionObserver, expected?: StandardOriginalExpectation) {
        if (closePromise) return Promise.reject(Error("Standard owner ingress closed"));
        ids.reserveTaskId(taskId);
        if (expected) retainOriginal(taskId, expected);
        expectedOriginal(taskId);
        if (observer) subscriptions.set(taskId, observer);
        return retain(joinOutcome(taskId, () => ownership.withTask(taskId, AbortSignal.timeout(standardMediaCaseDeadlineMs), async () => {
          const checkpoint = await checkpoints.load(taskId); assert.ok(checkpoint);
          assertCheckpoint(taskId, checkpoint); await observeFacts(taskId);
          await coordinator.resume(taskId);
        })));
      },
      interrupt(taskId: TaskId) { return coordinator.interrupt(taskId); },
      cancel(taskId: TaskId) { return ownership.withTaskControl(taskId, new AbortController().signal, () => coordinator.cancel(taskId)); },
    },
    /** Intentional negative checkpoint fixture; never used to authorize a positive phase. */
    async seedRecoveryFault(taskId: TaskId, source: PipelineCheckpointV1, snapshot: ProviderConfigSnapshot | undefined, expected: StandardOriginalExpectation) {
      ids.reserveTaskId(taskId);
      return ownership.withTask(taskId, new AbortController().signal, async () => {
        await workspace(taskId); assert.ok(source.original_request);
        const retained = retainOriginal(taskId, expected);
        assert.deepEqual(source.original_request, retained.request);
        const request = retained.request;
        await tasks.saveRun(taskRunSchema.parse({ schema_version: 1, task_id: taskId, pipeline_id: "standard", pipeline_version: "1.0.0",
          origin: { kind: "standalone" }, provider_invocation_scope: "direct", status: "interrupted",
          created_at: options.clock.now().toISOString(), updated_at: options.clock.now().toISOString() }));
        await checkpoints.save({ ...source, task_id: taskId, request_sha256: compositionDigest(request), context: {
          ...source.context, task_id: taskId, workspace_path: `workspaces/${taskId}`,
          ...(snapshot ? { provider_snapshot: { provider_snapshot_id: snapshot.snapshot_id,
            provider_snapshot_sha256: snapshot.snapshot_id.slice("provider_snapshot_".length) } } : {}),
        } });
        if (snapshot) await snapshots.saveForTask(taskId, verifyProviderConfigSnapshot(snapshot));
      });
    },
    async assertPublication(taskId: TaskId, rawOutput: unknown) {
      const output = standardOutputSchema.parse(rawOutput), run = await tasks.loadRun(taskId), row = entry(taskId);
      assert.ok(run); assert.equal(run.status, "completed"); assert.deepEqual(run.origin, { kind: "standalone" });
      assert.equal(run.provider_invocation_scope, "direct");
      assert.ok(row.prepared && row.checkpoint && row.plan); assert.equal(row.prepared.status, "ready");
      assertCheckpoint(taskId, row.checkpoint);
      const expected = expectedOriginal(taskId);
      assert.equal(run.pipeline_id, expected.request.pipeline_id); assert.equal(run.pipeline_version, expected.request.pipeline_version);
      const identity = pipelineRunCompositionIdentitySchema.parse({ task_id: run.task_id, created_at: run.created_at,
        pipeline_id: run.pipeline_id, pipeline_version: run.pipeline_version,
        provider_invocation_scope: run.provider_invocation_scope, origin: run.origin });
      const owner = await new FilePipelineRunCompositionStore(layout.agentRoot).get(`pipeline_${compositionDigest(identity)}`);
      assert.ok(owner);
      if (safeId(owner.id) && safeId(owner.execution_id) && safeId(owner.document.id) && safeDigest(owner.request_digest) && safeDigest(owner.checkpoint_digest)) {
        witness(taskId).publication = { owner_id: owner.id, execution_id: owner.execution_id, work_id: owner.document.id,
          request_digest: owner.request_digest, checkpoint_digest: owner.checkpoint_digest };
      }
      assertCheckpoint(taskId, owner.checkpoint);
      assert.deepEqual(owner.request, expected.request); assert.equal(owner.request_digest, expected.request_sha256);
      assert.deepEqual(owner.checkpoint.context.production_plan, row.plan);
      const context = standardContextSchema.parse(owner.checkpoint.context);
      assert.deepEqual(owner.document.shots.map(shot => shot.id), row.plan.effective.shots.map(shot => shot.id));
      assert.deepEqual(owner.document.shots.map(shot => shot.duration_frames), row.plan.effective.shots.map(shot => shot.duration_frames));
      assert.deepEqual(context.storyboard!.frames.map(frame => frame.index), owner.document.shots.map((_shot, index) => index));
      assert.ok(context.storyboard!.frames.every(frame => frame.video_segment_path === null));
      assert.equal(owner.request_digest, row.checkpoint.request_sha256);
      assert.deepEqual(context.input, expected.request.input); assert.deepEqual(context.provider_snapshot, expected.snapshot_trace);
      assert.deepEqual(owner.snapshots.provider, { id: expected.snapshot_trace.provider_snapshot_id, digest: expected.snapshot_trace.provider_snapshot_sha256 });
      assert.deepEqual(owner.workspace, await workspaces.load(taskId));
      const production = await new FilePipelineRunCompositionStore(layout.agentRoot).getProduction(row.prepared.status === "ready" ? row.prepared.owner_id : "unavailable");
      assert.ok(production); assert.deepEqual(production.plan, row.plan);
      const terminal = await new FilePipelineRunCompositionStore(layout.agentRoot).getPublication(owner.id); assert.ok(terminal);
      assert.equal(terminal.owner_digest, compositionDigest(owner));
      const original = await new FileCompositionExecutionStore(layout.agentRoot).lookup({ execution_id: owner.execution_id,
        owner: { kind: "pipeline-run", admission_id: owner.id, task_id: taskId, run_created_at: run.created_at, request_digest: owner.request_digest } });
      assert.ok(original); assert.deepEqual(original.binding.document, owner.document);
      assert.equal(original.binding.document_digest, compositionDigest(owner.document));
      assert.equal(original.binding.owner_digest, compositionDigest(owner));
      assert.ok(original.attempts.composition?.terminal_ref && original.attempts.thumbnail?.terminal_ref);
      const receipt = await resources.resolve(terminal.receipt_ref);
      assert.deepEqual(JSON.parse(new TextDecoder().decode(receipt.bytes)), {
        schema_version: 1, execution_id: original.binding.intent.execution_id,
        binding_digest: compositionDigest(original.binding),
        video_receipt: original.attempts.composition.terminal_ref, thumbnail_receipt: original.attempts.thumbnail.terminal_ref,
      });
      assert.ok(row.order.indexOf("durable-checkpoint") < row.order.indexOf("resolve"));
      assert.ok(row.order.indexOf("resolve") < row.order.indexOf("compose"));
      assert.ok(row.order.indexOf("compose") < row.order.indexOf("verify-publication"));
      for (const item of output.inventory) {
        const records = (await artifacts.list(taskId)).filter(record => record.path === item.path);
        assert.equal(records.length, 1); const record = records[0]!;
        assert.equal(record.task_id, taskId); assert.equal(record.sha256, item.artifact.digest); assert.equal(record.size, item.size_bytes);
        const bytes = await artifacts.get(taskId, item.path); assert.ok(bytes); assert.equal(hashBytes(bytes), record.sha256);
      }
      const final = output.inventory.find(item => item.operation === "final"); assert.ok(final);
      assert.deepEqual(final.artifact, output.final_video);
      const { stdout } = await execFileAsync(options.runtime.ffprobePath,
        ["-v", "error", "-show_format", "-show_streams", "-of", "json", join(layout.tasksRoot, taskId, final.path)],
        { timeout: 15_000, maxBuffer: 1_048_576, shell: false });
      const probe: NormalizedProbe = normalizeProbe(JSON.parse(stdout));
      assert.deepEqual(probe, output.media_summary);
      const video = probe.streams.find(stream => stream.codec_type === "video"), audio = probe.streams.find(stream => stream.codec_type === "audio");
      assert.equal(video?.codec_name, "h264"); assert.equal(audio?.codec_name, "aac"); assert.equal(video?.r_frame_rate, "30/1");
      assert.equal(video?.width, owner.document.brief.output.width); assert.equal(video?.height, owner.document.brief.output.height);
      const spec = owner.document.brief.output, seconds = spec.duration_frames * spec.fps.denominator / spec.fps.numerator;
      assert.ok(Math.abs(probe.format.duration - seconds) <= Math.max(spec.duration_tolerance_frames * spec.fps.denominator / spec.fps.numerator, 1e-6));
      return { output, owner, context, probe, execution: original.binding };
    },
    get retainFailureRoot() { return preserveFailureRoot; },
    noteCaseFailure() {
      preserveFailureRoot = true;
      if (closeState === "joined" || closeState === "failed") emitFailureWitness();
    },
    close,
  };
  } catch (error) {
    const errors: unknown[] = [error];
    for (const close of initializationClosers.reverse()) {
      try { await close(); } catch (closeError) { errors.push(closeError); }
    }
    if (errors.length > 1) throw new AggregateError(errors, "Original Standard owner initialization failed");
    throw error;
  }
}

export type StandardRealMediaOwnerFixture = Awaited<ReturnType<typeof createStandardRealMediaOwnerFixture>>;

/** Fixture-only synchronous allocation; actual directory ownership still belongs to the real owner. */
export function createStandardRealMediaFixtureIds(tasksRoot: string, nextInternalTaskId: () => string = () => `task_${randomBytes(13).toString("hex")}`) {
  assert.ok(isAbsolute(tasksRoot), "Fixture task root must be absolute");
  let sequence = 0;
  const next = (kind: string) => `${kind}_${String(++sequence).padStart(26, "0")}`;
  const inputs = new Set<TaskId>(), allocated = new Set<TaskId>();
  const nextTaskId = (): TaskId => {
    next("task"); // Retain the old counter consumption for the other fixture ID methods.
    for (let attempt = 0; attempt < 32; attempt++) {
      const candidate = taskIdSchema.parse(nextInternalTaskId());
      if (inputs.has(candidate) || allocated.has(candidate)) continue;
      try { lstatSync(join(tasksRoot, candidate)); }
      catch (error) {
        if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "ENOENT") throw error;
        allocated.add(candidate); return candidate;
      }
    }
    throw Error("Standard fixture task allocation exhausted");
  };
  return { nextArtifactId: () => next("art"), nextTaskId,
    nextCorrelationId: () => next("correlation"), nextRenderRequestId: () => next("render"),
    nextExternalTaskRef: () => `fixture.${sequence++}`,
    reserveTaskId(raw: TaskId): void {
      const taskId = taskIdSchema.parse(raw);
      if (allocated.has(taskId)) throw Error("Standard fixture input task ID is already allocated internally");
      inputs.add(taskId);
    },
  };
}
