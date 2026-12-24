import {taskResourceApi} from "../task-resource-fixtures.js";
// @vitest-environment happy-dom
import { pasteDraft } from "./composer-input.js";

import {
  agentPlanCandidateV2Schema,
  agentSessionSchema,
  agentToolMetadataSchema,
  type AgentContextV2,
  type AgentPlanRequestV2,
  type AgentSessionV1,
} from "@onepix/agent-contracts";
import {
  AgentPlanningCoordinator,
  ContextAssembler,
  DeterministicAgentExecutionRequestNormalizer,
  PlanValidator,
  canonicalJson,
} from "@onepix/agent-planning";
import {
  agentIpcChannels,
  type AgentIpcChannel,
  type UtilityCommand,
  type UtilityEvent,
} from "@onepix/contracts";
import { templateBundleRefSchema } from "@onepix/domain";
import type { ProviderRegistryLease } from "@onepix/model-ports";
import { createProviderConfigSnapshot } from "@onepix/provider-adapters";
import type { TaskWorkspaceOwnership } from "@onepix/persistence";
import {
  DeterministicTokenRetriever,
} from "@onepix/retrieval";
import { SkillRegistry } from "@onepix/skills";
import { ToolRegistry, type ToolDefinition } from "@onepix/tools";
import { cleanup, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it as originalIt } from "vitest";
import { createCleanupPlanningOwner } from "../../../../tests/support/configuration-cleanup-planning-owner.js";
import { CleanupProducerTracker, retainCleanupOriginalShutdown } from "../../../../tests/support/configuration-cleanup-producer-tracking.js";
import { installCleanupNativeEvidence, runCleanupOwnerOperation } from "../../../../tests/support/configuration-cleanup-native-evidence.js";
import { describeResource, SkillResourceOwner } from "@onepix/library-management";
import { unwrapResource } from "@onepix/application";
import type { ResourceDescriptor } from "@onepix/domain";
import { provenEvaluationProfile } from "../utility/evaluation-model-capability-fixture.js";
interface ConnectedFixtureState {
  readonly root: string;
  readonly signal: AbortSignal;
  readonly harnesses: ConnectedAgentHarness[];
  closed: boolean;
  stop: () => Promise<void>;
}
let currentFixture: ConnectedFixtureState | undefined;
const it = originalIt.extend<{ ownerEvidence: Awaited<ReturnType<typeof installCleanupNativeEvidence>> }>({
  ownerEvidence: [async ({}, use) => {
    const evidence = await installCleanupNativeEvidence("connected-renderer-planning");
    let fixture: ConnectedFixtureState | undefined;
    // This cold fixture validates package resources before running the Renderer flow.
    await runCleanupOwnerOperation(evidence, async signal => {
      fixture = { root: evidence.path, signal, harnesses: [], closed: false, stop: async () => undefined };
      const original = fixture;
      original.stop = retainCleanupOriginalShutdown(() => stopConnectedProducers(original));
      currentFixture = original;
      await use(evidence);
    }, { deadline_ms: 220_000, shutdown: () => fixture?.stop() });
  }, { auto: true }],
});
import { z } from "zod";
import { SettingsProvider } from "../../src/renderer/src/settings/SettingsProvider.js";
import { appendFile } from "node:fs/promises";
import { appendFileSync } from "node:fs";
import { join } from "node:path";

import {
  AgentIpcHandlers,
} from "../../src/main/agent-ipc-handlers.js";
import {
  AgentUtilityClient,
  type AgentUtilityClientSupervisor,
} from "../../src/main/agent-utility-client.js";
import type {
  IpcInvokeEvent,
  IpcSender,
  SenderLifecycleAdapter,
} from "../../src/main/ipc-handlers.js";
import type {
  ResolvedFrame,
} from "../../src/main/sender-policy.js";
import {
  createAgentApi,
  type AgentApi,
} from "../../src/preload/agent-api.js";
import type {
  IpcEventChannel,
  IpcRendererPort,
} from "../../src/preload/ipc-renderer-port.js";
import { AgentPlanningWorkspace } from "../../src/renderer/src/features/tasks/AgentPlanningWorkspace.js";
import {
  DesktopAgentExecutionStartPort,
} from "../../src/utility/agent/execution-start-port.js";
import {
  createAgentRuntimeFactory,
} from "../../src/utility/agent/runtime-factory.js";
import {
  AgentUtilityService,
  AgentWorkspaceBindingStore,
  DesktopAgentPlanningPreparer,
} from "../../src/utility/agent/service.js";
import {
  createUtilityRuntime,
  type UtilityPort,
} from "../../src/utility/runtime.js";

const NOW = "2026-08-05T09:00:00.000Z";
const SESSION_ID = `agt_${"a".repeat(32)}`;
const OWNER_TOKEN = `agt_owner_${"b".repeat(64)}`;
const PRODUCTION_PROFILE_ID = "provider_profile_01j00000000000000000000000";
const STAGING_PROFILE_ID = "provider_profile_01j00000000000000000000001";
const PROVIDER_ID = "connected-provider";
const MODEL_ID = "connected-model";
const RAW_PROVIDER_TEXT = "raw-provider-diagnostic-value";
const RAW_MODEL_TEXT = "raw-model-diagnostic-value";
const RAW_ENDPOINT = "https://raw-provider-endpoint.invalid";
const RAW_CREDENTIAL = `credential_${"e".repeat(26)}`;
const PIPELINE = { id: "standard", version: "1.0.0" } as const;
const SKILL = { id: "script-to-video", version: "1.0.0" } as const;
const TOOL = { id: "media.render", version: "1.0.0" } as const;
const TEMPLATE = templateBundleRefSchema.parse({
  digest: "d".repeat(64),
  id: "onepix.1080x1920.connected-agent",
  version: "1.0.0",
});

const productionSelection = {
  model_id: MODEL_ID,
  profile_id: PRODUCTION_PROFILE_ID,
  provider_id: PROVIDER_ID,
} as const;
const stagingSelection = {
  ...productionSelection,
  profile_id: STAGING_PROFILE_ID,
} as const;

async function stopConnectedProducers(fixture: ConnectedFixtureState) {
  fixture.closed = true;
  appendFileSync(join(fixture.root, "planning-boundary.jsonl"), JSON.stringify({ boundary: "shutdown_ingress", at: new Date().toISOString() }) + "\n");
  cleanup();
  for (const harness of fixture.harnesses.splice(0).reverse()) await harness.dispose();
}

// Keep the original stop awaited through the owner's deadline and actual finally paths.
afterEach(() => currentFixture?.stop(), 240_000);

describe("connected Renderer to Utility Agent creation", () => {
  it("carries typed guidance from the real planning UI through Preload/Main/service/preparer into the actual model request",async()=>{
    appendFileSync(join(currentFixture!.root, "planning-boundary.jsonl"), JSON.stringify({ boundary: "test_body_begin", at: new Date().toISOString() }) + "\n");
    const harness=await createConnectedAgentHarness();await planFromRenderedWorkspace(harness,true);
    const capture=harness.runtimePlans[0]!;
    expect(capture.context.source_guidance).toEqual(expect.arrayContaining([expect.objectContaining({ref:harness.descriptor.ref,text:expect.stringContaining("Use measured facts."),source:{kind:"skill_file",path:"SKILL.md"}})]));
    expect(capture.context.planning_methods).toEqual(expect.arrayContaining([expect.objectContaining({ ref: harness.descriptor.ref, role: "method" })]));
    const command=harness.supervisor.commands.find(command=>command.type==="agent.plan");expect(command).toMatchObject({request:{request:{source_guidance:{knowledge:[],skills:[harness.descriptor.ref]}}}});
    if(command?.type!=="agent.plan")throw Error("plan missing");expect(command.request.request.selected_skills).toBeUndefined();
  }, 240_000);
  it("binds explicit Renderer overrides only after strict Preload and Main ingress", async () => {
    const harness = await createConnectedAgentHarness();
    const before = canonicalJson({
      defaults: harness.provider.stableLease.defaults,
      snapshot: harness.provider.stableLease.snapshot,
    });

    await planFromRenderedWorkspace(harness);

    expect(harness.runtimePlans).toHaveLength(1);
    expect(harness.runtimePlans[0]?.request.resolved_model_policy).toEqual({
      automatic_execution: [],
      execution: {
        image: productionSelection,
        speech: productionSelection,
        text: productionSelection,
        transcription: productionSelection,
        video: stagingSelection,
        vision: productionSelection,
      },
      planning: stagingSelection,
      reasoning_mode: "auto",
      schema_version: 2,
    });
    expect(harness.runtimePlans[0]?.context.resolved_model_policy)
      .toEqual(harness.runtimePlans[0]?.request.resolved_model_policy);
    expect(canonicalJson({
      defaults: harness.provider.stableLease.defaults,
      snapshot: harness.provider.stableLease.snapshot,
    })).toBe(before);

    const planCommand = harness.supervisor.commands.find((command) => command.type === "agent.plan");
    expect(planCommand).toBeDefined();
    if (planCommand?.type !== "agent.plan") throw new Error("connected plan command missing");
    expect(planCommand.request.request.model_overrides).toEqual({
      execution: { video: stagingSelection },
      planning: stagingSelection,
      schema_version: 2,
    });
    expect(planCommand.request.request).not.toHaveProperty("resolved_model_policy");

    const malicious = {
      ...planCommand.request,
      request: {
        ...planCommand.request.request,
        resolved_model_policy: {
          execution: {},
          planning: productionSelection,
          schema_version: 1,
        },
      },
    };
    const forwardedPlans = () => harness.supervisor.commands.filter(
      (command) => command.type === "agent.plan",
    ).length;
    const beforeMalicious = forwardedPlans();

    await expect(harness.api.plan(malicious as never)).rejects.toMatchObject({
      code: "invalid_request",
      retryable: false,
    });
    await expect(harness.rendererPort.invoke(agentIpcChannels.plan, malicious)).resolves.toEqual({
      error: { code: "invalid_request", retryable: false },
      ok: false,
    });
    expect(forwardedPlans()).toBe(beforeMalicious);
  }, 240_000);

  it("shows a localized safe failure when a reviewed execution capability disappears before start", async () => {
    const harness = await createConnectedAgentHarness();
    const { container } = await planFromRenderedWorkspace(harness);
    const approve = await screen.findByRole("button", { name: "Approve and run" }, { timeout: 150_000 });

    await waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false), { timeout: 30_000 });
    harness.provider.removeStagingVisualCapability();
    await userEvent.click(approve);

    await waitFor(() => expect(harness.supervisor.commands.filter(command => command.type === "agent.approve-and-start")).toHaveLength(1));
    expect(await screen.findByText("Agent planning failed", { selector: "[role='alert']" }, { timeout: 10_000 }))
      .toBeDefined();
    expect(harness.pipelineStarts).toEqual([]);
    await expect(harness.api.current()).resolves.toMatchObject({
      session: { status: "awaiting_approval" },
    });
    for (const raw of [
      PROVIDER_ID,
      RAW_PROVIDER_TEXT,
      RAW_MODEL_TEXT,
      RAW_ENDPOINT,
      RAW_CREDENTIAL,
    ]) {
      expect(container.textContent).not.toContain(raw);
    }
  }, 240_000);
});

async function planFromRenderedWorkspace(harness: ConnectedAgentHarness,withGuidance=false) {
  const user = userEvent.setup();
  const settings = { get: async () => ({}), update: async (value: Record<string, unknown>) => value };
  const rendered = render(
    <SettingsProvider settings={settings}><AgentPlanningWorkspace
      api={harness.api}
      resourceApi={taskResourceApi(withGuidance?[harness.descriptor]:[])}
      onExecutionStarted={() => undefined}
      utilityReady
      workspace={{ display_title: "Connected task", output_policy: "global" }}
    /></SettingsProvider>,
  );

  await user.click(await within(rendered.container).findByRole("button", { name: "Model settings" }, { timeout: 15_000 }));
  await selectProfile(user, "Planning", STAGING_PROFILE_ID);
  await selectProfile(user, "Video", STAGING_PROFILE_ID);
  await pasteDraft(
    screen.getByRole("textbox", { name: "Describe what you want to create" }),
    "Create a connected launch video.",
  );
  if(withGuidance){await user.click(screen.getByRole("button",{name:"Add skill"}));await user.click(await screen.findByRole("checkbox",{name:/Brand tone/}));await user.keyboard("{Escape}");}
  await user.click(screen.getByRole("button", { name: "Start" }));
  const failed = () => {
    const originalPlan = harness.supervisor.commands.findLast(command => command.type === "agent.plan");
    if (!originalPlan) return undefined;
    return harness.supervisor.events.findLast(event => event.request_id === originalPlan.request_id && (
      event.type === "agent.failed" || event.type === "agent.status" && event.event.session.status === "failed"
    ));
  };
  await waitFor(() => expect(failed() ?? screen.queryByRole("button", { name: "Approve and run" })).toBeTruthy(), { timeout: 150_000 });
  if (failed()) {
    appendFileSync(join(harness.fixtureRoot, "planning-boundary.jsonl"), JSON.stringify({ boundary: "test_body_observed_failure", at: new Date().toISOString(), failed: failed() }) + "\n");
    throw Error(`Original planning failed: ${JSON.stringify(failed())}`);
  }
  expect(screen.getByRole("button", { name: "Approve and run" })).toBeTruthy();
  return rendered;
}

async function selectProfile(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
  profileId: string,
): Promise<void> {
  const select = screen.getByRole("combobox", { name: label });
  const option = within(select).getAllByRole("option").find((candidate) => {
    const value = candidate.getAttribute("value");
    if (value === null || value.length === 0) return false;
    try {
      return (JSON.parse(value) as { profile_id?: string }).profile_id === profileId;
    } catch {
      return false;
    }
  });
  if (option === undefined) throw new Error(`Profile option not found for ${label}`);
  await user.selectOptions(select, option);
}

interface RuntimePlanCapture {
  readonly context: AgentContextV2;
  readonly request: AgentPlanRequestV2;
}

interface ConnectedAgentHarness {
  readonly descriptor: ResourceDescriptor;
  readonly api: AgentApi;
  readonly fixtureRoot: string;
  dispose(): Promise<void>;
  readonly pipelineStarts: unknown[];
  readonly provider: ConnectedProviderHost;
  readonly rendererPort: ConnectedRendererPort;
  readonly runtimePlans: RuntimePlanCapture[];
  readonly supervisor: ConnectedSupervisor;
}

async function createConnectedAgentHarness(): Promise<ConnectedAgentHarness> {
  const fixture = currentFixture;
  if (!fixture || fixture.closed) throw Error("Connected fixture ingress is closed");

  const producers = new CleanupProducerTracker();
  const supervisor = new ConnectedSupervisor(fixture.root);
  const provider = new ConnectedProviderHost();
  const runtimePlans: RuntimePlanCapture[] = [];
  const pipelineStarts: unknown[] = [];
  const tools = new ToolRegistry([renderTool(), { ...renderTool(), id: "media.process" }, { ...renderTool(), id: "speech.synthesize" }]);
  const skills = new SkillRegistry(tools, [scriptToVideoSkill, batchSkill]);

  const sessions = new Map<string, AgentSessionV1>();
  const sessionRepository = {
    async get(agentSessionId: string) {
      return sessions.get(agentSessionId);
    },
    async list() {
      return [...sessions.values()];
    },
    async save(session: AgentSessionV1, expectedRevision: number | null) {
      const current = sessions.get(session.agent_session_id);
      if (
        (expectedRevision === null && current !== undefined) ||
        (expectedRevision !== null && current?.revision !== expectedRevision)
      ) return false;
      sessions.set(session.agent_session_id, agentSessionSchema.parse(session));
      return true;
    },
  };
  const owner = await createCleanupPlanningOwner(fixture.root, sessionRepository, fixture.signal);
  await owner.main.beginDraft({ workspace: { display_title: "Connected task", output_policy: "global" } }, fixture.signal);
  const documents = owner.documents;
  const access = { actor: "user" as const, task_scope: { kind: "global" as const }, allow_global: true, timestamp: NOW };
  const skillOwner = new SkillResourceOwner({ ...owner.sources.ownerDependencies.skill, files: owner.sources.files, bytesDigest: owner.sources.bytesDigest,
    runtime: { snapshot: async () => ({ tools, commands: [], skills: [], capabilities: ["text"], permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] } }) },
    evaluation: { reconcile: async (_context, evaluation) => ({ status: "ok", value: { ...evaluation.binding, state: "completed", cases: evaluation.examples.map(example => ({ id: example.id, checks: example.criteria.map(criterion => ({ id: criterion.id, passed: true, evidence: "Controlled existing text readiness" })) })) } }) },
  });
  const identity = { kind: "skill" as const, id: "brand-tone", scope: access.task_scope };
  unwrapResource(await skillOwner.mutate({ ...access, operation_id: "resource_operation_connected_method" }, {
    schema_version: 1, action: "create", identity,
    fields: { name: "Brand tone", summary: "Original selected guidance", applicability: { stages: [], tags: [], languages: [], condition: "" } },
    body: { schema_version: 1, manifest: { schema_version: 2, id: identity.id, version: "1.0.0", description: "Use measured facts", capabilities: ["text"], dependencies: { commands: [], skills: [] }, permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] }, execution: { worker_role: "text-editor", max_turns: 1, max_retries: 0, completion_artifact_kinds: ["text"] } }, markdown: "---\nname: brand-tone\ndescription: Use measured facts\n---\nUse measured facts.", files: [], resource_dependencies: [], examples: [{ id: "measured", input: "Source is amber", execution: { kind: "text" }, criteria: [{ id: "exact", instruction: "Retain amber" }] }] },
    reason: "Original explicit human source fixture",
  }));
  const originalMethod = unwrapResource(await skillOwner.get(access, identity))!;
  unwrapResource(await skillOwner.mutate({ ...access, operation_id: "resource_operation_connected_validate" }, {
    schema_version: 1, action: "validate", identity,
    expected_revision: originalMethod.state.ref.revision,
    expected_state_revision: originalMethod.state.state_revision,
    reason: "Original human readiness before planning",
  }));
  const currentMethod = unwrapResource(await skillOwner.get(access, identity))!;
  const descriptor = describeResource({ metadata: currentMethod.content.metadata, state: currentMethod.state, defaults: [] }, access, { system_protected: false });
  const runtimeFactory = createAgentRuntimeFactory({
    executionMode: "packaged",
    providerHost: provider,
    runtimeBuilder: () => ({
      async plan(request, context, options) {
        options.signal.throwIfAborted();
        runtimePlans.push({ context, request });
        const execution = request.resolved_model_policy?.execution;
        if (
          execution?.text === undefined ||
          execution.speech === undefined ||
          execution.video === undefined
        ) return { reason: "agent_disabled", status: "disabled" };
        return {
          candidate: agentPlanCandidateV2Schema.parse({
            citations: [],
            execution_request: {
              input: {
                authoring: { schema_version: 1, narration: true, visual_kind: "video" },
                mode: "fixed",
                schema_version: 2,
                speech: { mode: "direct", selection: execution.speech },
                text: request.goal,
                text_selection: execution.text,
                visual: execution.video,
              },
              kind: "standard",
            },
            model_digest: "0".repeat(64),
            plan: {
              approval_points: [{
                checkpoint_id: "review-render",
                description: "Approve the reviewed local render request.",
                stage: "finalize",
              }],
              budget: request.budget,
              capability_requirements: request.capability_requirements,
              constraints: request.constraints,
              estimates: {
                approval_points: 1,
                cost_microunits: 0,
                time_ms: 1_000,
                tool_calls: 1,
              },
              max_steps: 1,
              pipeline: request.pipeline,
              schema_version: 1,
              steps: [{
                description: "Render the connected video.",
                id: "render-video",
                stage: "finalize",
                tools: [TOOL],
                version: "1.0.0",
              }],
              target_artifacts: request.target_artifacts,
            },
            schema_version: 2,
            skill: SKILL,
          }),
          status: "candidate",
        };
      },
    }),
  });
  const context = new ContextAssembler({
    documents,
    retriever: new DeterministicTokenRetriever(documents),
    skills,
    tools,
  });
  const originalLoad = owner.guidance.load.bind(owner.guidance);
  owner.guidance.load = async (...args) => {
    try {
      return await originalLoad(...args);
    } catch (error) {
      await appendFile(join(fixture.root, "planning-boundary.jsonl"), JSON.stringify({ boundary: "guidance", error: String(error) }) + "\n");
      throw error;
    }
  };
  const originalAssemble = context.assemble.bind(context);
  context.assemble = async (...args) => {
    try {
      return await originalAssemble(...args);
    } catch (error) {
      await appendFile(join(fixture.root, "planning-boundary.jsonl"), JSON.stringify({ boundary: "assemble", error: String(error) }) + "\n");
      throw error;
    }
  };
  const preparer = new DesktopAgentPlanningPreparer({
    builtinSkills: skills.list(),
    sourceGuidance: owner.guidance,
    context,
    pipelines: [PIPELINE],
    promptDigest: "c".repeat(64),
    runtime: runtimeFactory,
    toolMetadata: [renderToolMetadata, { ...renderToolMetadata, id: "media.process" }, { ...renderToolMetadata, id: "speech.synthesize" }],
  });
  const workspace = new AgentWorkspaceBindingStore({
    clock: { now: () => NOW },
    sessions: sessionRepository,
    workspaces: {
      async createOwned(record) {
        return {
          ownership: { record } as unknown as TaskWorkspaceOwnership,
          status: "created" as const,
        };
      },
      async deleteIfOwned() {
        return true;
      },
    },
  });
  const execution = new DesktopAgentExecutionStartPort({
    batches: {
      async start(request) {
        pipelineStarts.push(request);
      },
    },
    tasks: {
      async cancel() {},
      async start(taskId, request, options) {
        pipelineStarts.push({ options, request, taskId });
      },
    },
    workspace,
  });
  let service: AgentUtilityService;
  const validator = new PlanValidator();
  const originalValidate = validator.validate.bind(validator);
  validator.validate = async (...args) => {
    try {
      return await originalValidate(...args);
    } catch (error) {
      await appendFile(join(fixture.root, "planning-boundary.jsonl"), JSON.stringify({ boundary: "validator", error: String(error) }) + "\n");
      throw error;
    }
  };
  const coordinator = new AgentPlanningCoordinator({
    clock: { now: () => NOW },
    ids: { nextSessionId: () => SESSION_ID },
    normalizer: new DeterministicAgentExecutionRequestNormalizer({
      async resolveDefaultTemplate() {
        return TEMPLATE;
      },
      async resolveTemplateCategory() {
        return "video";
      },
      async resolveSpeechVoiceId(_selection, requestedVoiceId) {
        return requestedVoiceId ?? "zh-CN-YunjianNeural";
      },
    }),
    onTransition: (session) => service.publishTransition(session),
    preparer,
    runtime: runtimeFactory.runtime,
    sessions: sessionRepository,
    start: execution,
    trace: { async append() {} },
    validation: { current: (session) => preparer.current(session) },
    validator,
  });
  const originalDispose = coordinator.dispose.bind(coordinator);
  coordinator.dispose = () => {
    appendFileSync(join(fixture.root, "planning-boundary.jsonl"), JSON.stringify({
      boundary: "original_coordinator_dispose", at: new Date().toISOString(), stack: new Error("Original dispose caller").stack,
    }) + "\n");
    return originalDispose();
  };
  const originalCancel = coordinator.cancel.bind(coordinator);
  coordinator.cancel = (...args) => producers.track(originalCancel(...args));
  service = new AgentUtilityService({
    sourceGuidance: owner.guidance,
    clock: { now: () => NOW },
    coordinator,
    documents: { deleteDocument: (documentId) => documents.delete(documentId) },
    execution,
    nextOwnerToken: () => OWNER_TOKEN,
    publish: (event) => supervisor.port.postMessage(event),
    runtime: runtimeFactory,
    sessions: sessionRepository,
    workspace,
  });

  const originalInitialize = service.initialize.bind(service);
  service.initialize = async (...args) => {
    appendFileSync(join(fixture.root, "planning-boundary.jsonl"), JSON.stringify({ boundary: "initialize_begin", at: new Date().toISOString() }) + "\n");
    try {
      const result = await originalInitialize(...args);
      appendFileSync(join(fixture.root, "planning-boundary.jsonl"), JSON.stringify({ boundary: "initialize_complete", at: new Date().toISOString() }) + "\n");
      return result;
    } catch (error) {
      appendFileSync(join(fixture.root, "planning-boundary.jsonl"), JSON.stringify({ boundary: "initialize_failure", error: String(error), stack: error instanceof Error ? error.stack : null }) + "\n");
      throw error;
    }
  };
  const originalHandle = service.handle.bind(service);
  service.handle = (...args) => producers.track(originalHandle(...args));
  const originalPlanForTask = service.planForTask.bind(service);
  service.planForTask = async (...args) => {
    try { return await originalPlanForTask(...args); }
    catch (error) {
      await appendFile(join(fixture.root, "planning-boundary.jsonl"), JSON.stringify({ boundary: "planForTask", error: String(error) }) + "\n");
      throw error;
    }
  };

  let requestSequence = 0;
  const client = new AgentUtilityClient({
    clock: { now: () => new Date(NOW) },
    nextRequestId: () => `agent_request_connected_${String(++requestSequence).padStart(4, "0")}`,
    requestTimeoutMs: 180_000,
    supervisor,
    timer: {
      clearTimeout(handle) {
        globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
      },
      setTimeout(callback, delayMs) {
        return globalThis.setTimeout(callback, delayMs);
      },
    },
  });
  const frame = new ConnectedFrame();
  const rawFrame = {};
  const lifecycle = new ConnectedLifecycle();
  const handlers = new AgentIpcHandlers({
    appOrigin: "onepix://app",
    client,
    documentImport: owner.main,
    frameResolver: {
      resolveCurrent(candidate) {
        return candidate === rawFrame ? frame : undefined;
      },
    },
    senderLifecycle: lifecycle,
  });
  handlers.activate();
  const rendererPort = new ConnectedRendererPort(handlers, rawFrame);
  const api = createAgentApi(rendererPort);
  const utilityRuntime = createUtilityRuntime(
    supervisor.port,
    { now: () => new Date(NOW) },
    { agentService: service },
  );
  await supervisor.healthReady;
  supervisor.generationReady();

  const harness = {
    fixtureRoot: fixture.root,
    descriptor,
    api,
    async dispose() {
      rendererPort.closeIngress();
      lifecycle.destroy();
      handlers.dispose();
      client.dispose();
      utilityRuntime.dispose();
      await rendererPort.waitForQuiescence();
      await producers.waitForQuiescence();
      await appendFile(join(fixture.root, "planning-boundary.jsonl"), JSON.stringify({ boundary: "producer_quiescence", main_pending: rendererPort.pendingCount, utility_pending: producers.pendingCount }) + "\n");
    },
    pipelineStarts,
    provider,
    rendererPort,
    runtimePlans,
    supervisor,
  } satisfies ConnectedAgentHarness;
  if (fixture.closed) {
    await harness.dispose();
    throw Error("Connected fixture ingress closed during construction");
  }
  fixture.harnesses.push(harness);
  return harness;
}

class ConnectedSupervisor implements AgentUtilityClientSupervisor {
  readonly commands: UtilityCommand[] = [];
  readonly events: UtilityEvent[] = [];
  readonly healthReady: Promise<void>;
  readonly port: UtilityPort;
  readonly #disposed = new Set<() => void>();
  readonly #eventListeners = new Set<(event: UtilityEvent) => void>();
  readonly #ready = new Set<() => void>();
  #utilityListener: ((value: unknown) => void) | undefined;

  constructor(readonly fixtureRoot: string) {
    const health = Promise.withResolvers<void>();
    this.healthReady = health.promise;
    this.port = {
      onMessage: (listener) => {
        this.#utilityListener = listener;
        return () => {
          if (this.#utilityListener === listener) this.#utilityListener = undefined;
        };
      },
      postMessage: (event) => {
        this.events.push(event);
        appendFileSync(join(this.fixtureRoot, "utility-events.jsonl"), JSON.stringify({ event, observed_at: new Date().toISOString() }) + "\n");
        if (event.type === "health.ready") health.resolve();
        for (const listener of [...this.#eventListeners]) listener(event);
      },
    };
  }

  generationReady(): void {
    for (const listener of [...this.#ready]) listener();
  }

  onGenerationDisposed(listener: () => void): () => void {
    this.#disposed.add(listener);
    return () => this.#disposed.delete(listener);
  }

  onGenerationReady(listener: () => void): () => void {
    this.#ready.add(listener);
    return () => this.#ready.delete(listener);
  }

  request(command: UtilityCommand): void {
    this.commands.push(command);
    appendFileSync(join(this.fixtureRoot, "utility-commands.jsonl"), JSON.stringify({ command, observed_at: new Date().toISOString() }) + "\n");
    if (this.#utilityListener === undefined) throw new Error("Utility listener is unavailable");
    this.#utilityListener(command);
  }

  subscribe(listener: (event: UtilityEvent) => void): () => void {
    this.#eventListeners.add(listener);
    return () => this.#eventListeners.delete(listener);
  }
}

class ConnectedProviderHost {
  readonly stableLease = providerLease(true);
  readonly #driftedLease = providerLease(false);
  #drifted = false;

  removeStagingVisualCapability(): void {
    this.#drifted = true;
  }

  retainAgentCurrent(): ProviderRegistryLease {
    return this.#drifted ? this.#driftedLease : this.stableLease;
  }
}

function providerLease(stagingVisual: boolean): ProviderRegistryLease {
  const adapter = { id: "raw-adapter", version: "1.0.0" } as const;
  const capabilities = [
    "image",
    "speech",
    "text",
    "transcription",
    "video",
    "vision",
  ] as const;
  const stagingCapabilities = stagingVisual
    ? capabilities
    : (["speech", "text", "transcription", "vision"] as const);
  const model = (selectedCapabilities: readonly (typeof capabilities)[number][]) => ({
    adapter,
    capabilities: selectedCapabilities,
    input_modalities: ["text"] as const,
    model_id: MODEL_ID,
    output_modalities: ["text", "json"] as const,
    parameter_schema: {
      internal_model_note: RAW_MODEL_TEXT,
      raw_model_setting: { type: "string" },
    },
    provider_id: PROVIDER_ID,
    verified: true,
    version: "1.0.0",
  });
  const profile = (
    alias: string,
    profileId: string,
    selectedCapabilities: readonly (typeof capabilities)[number][],
  ) => provenEvaluationProfile({
    adapter,
    alias,
    config: {
      raw_private_setting: "raw-private-value",
      raw_provider_note: RAW_PROVIDER_TEXT,
    },
    credential_kind: "bearer",
    credential_ref: RAW_CREDENTIAL,
    display_name: "Reviewed Provider",
    enabled: true,
    endpoint: { kind: "https", origin: RAW_ENDPOINT, proxy: null },
    limits: {
      concurrency: 1, connect_timeout_ms: 5_000, first_byte_timeout_ms: 30_000,
      idle_timeout_ms: 30_000, max_attempts: 1, retry_base_delay_ms: 250,
      retry_max_delay_ms: 250, total_timeout_ms: 60_000,
    },
    models: [model(selectedCapabilities)],
    profile_id: profileId,
    provider_id: PROVIDER_ID,
    result_origins: [RAW_ENDPOINT],
    template_id: "openai-compatible",
    template_version: 1,
  });
  const production = profile("Production", PRODUCTION_PROFILE_ID, capabilities);
  const staging = profile("Staging", STAGING_PROFILE_ID, stagingCapabilities);
  const snapshot = createProviderConfigSnapshot({
    agent_defaults: { planning: productionSelection },
    defaults: {
      image: productionSelection, speech: productionSelection, text: productionSelection,
      transcription: productionSelection, video: productionSelection, vision: productionSelection,
    },
    profiles: [production, staging],
    revision: stagingVisual ? 1 : 2,
    schema_version: 6,
  });
  const unrelated = (): never => { throw new Error("Unrelated provider capability"); };
  return {
    catalog: [
      { alias: production.alias, model: production.models[0]!, profile_id: production.profile_id },
      { alias: staging.alias, model: staging.models[0]!, profile_id: staging.profile_id },
    ],
    defaults: snapshot.defaults,
    retain() { return this; },
    release() {},
    resolveText() {
      return { async generate() { throw new Error("Provider generation is deterministic in this test"); } };
    },
    resolveTranscription: unrelated,
    resolveVision: unrelated,
    resolveImage: unrelated,
    videoInputRoles: unrelated,
    resolveVideo: unrelated,
    resolveSpeech: unrelated,
    resolveWorkflow: unrelated,
    snapshot,
    snapshot_id: snapshot.snapshot_id,
    workflow_catalog: [],
  };
}

const scriptToVideoSkill = {
  allowed_tools: [TOOL],
  execution: {
    allowed_commands: [TOOL],
    completion_artifact_kinds: ["video"],
    max_retries: 1,
    max_turns: 4,
    worker_role: "connected-video-worker",
  },
  id: SKILL.id,
  input_schema: { additionalProperties: false, properties: {}, type: "object" },
  instructions: "Plan one reviewed video and require approval before local rendering.",
  output_schema: { additionalProperties: false, properties: {}, type: "object" },
  retrieval_scopes: ["user"],
  schema_version: 1,
  version: SKILL.version,
} as const;

const batchSkill = {
  ...scriptToVideoSkill,
  execution: {
    ...scriptToVideoSkill.execution,
    worker_role: "connected-batch-worker",
  },
  id: "batch",
  instructions: "Plan one reviewed ordered Batch and require approval before local rendering.",
} as const;

function renderTool(): ToolDefinition<{ value: string }, { value: string }> {
  return {
    approval: "conditional",
    async execute(input) { return input; },
    id: TOOL.id,
    idempotency: "keyed",
    inputSchema: z.object({ value: z.string() }).strict(),
    outputSchema: z.object({ value: z.string() }).strict(),
    sideEffect: "local-write",
    version: TOOL.version,
  };
}

const renderToolMetadata = agentToolMetadataSchema.parse({
  approval: "conditional",
  description: "Render the approved connected video.",
  id: TOOL.id,
  idempotency: "keyed",
  input_schema_digest: "e".repeat(64),
  output_schema_digest: "f".repeat(64),
  side_effect: "local-write",
  stages: ["finalize"],
  version: TOOL.version,
});

class ConnectedFrame implements ResolvedFrame {
  detached = false;
  frameToken = "connected-agent-frame";
  origin = "onepix://app";
  parent: ResolvedFrame | null = null;
  processId = 17;
  routingId = 23;
  top: ResolvedFrame | null = this;
  url = "onepix://app/index.html";
  isDestroyed(): boolean { return false; }
}

class ConnectedLifecycle implements SenderLifecycleAdapter {
  #destroyed = false;
  readonly #listeners = new Set<() => void>();
  isDestroyed(): boolean { return this.#destroyed; }
  onDestroyed(_sender: IpcSender, listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  onNavigated(): () => void { return () => undefined; }
  destroy(): void {
    this.#destroyed = true;
    for (const listener of [...this.#listeners]) listener();
  }
}

class ConnectedRendererPort implements IpcRendererPort {
  readonly #eventListeners = new Map<IpcEventChannel, Set<(value: unknown) => void>>();
  readonly #event: IpcInvokeEvent;
  readonly #handlers: AgentIpcHandlers;
  readonly #teardown = new Set<() => void>();
  readonly #producers = new CleanupProducerTracker();
  #closed = false;

  constructor(handlers: AgentIpcHandlers, rawFrame: unknown) {
    this.#handlers = handlers;
    const sender: IpcSender = {
      send: (channel, value) => {
        for (const listener of [...(this.#eventListeners.get(channel as IpcEventChannel) ?? [])]) {
          listener(value);
        }
      },
    };
    this.#event = { sender, senderFrame: rawFrame };
  }

  invoke(channel: AgentIpcChannel, request: unknown): Promise<unknown> {
    if (this.#closed) return Promise.reject(Error("Connected renderer ingress is closed"));
    const route = this.#handlers.routes.get(channel);
    if (route === undefined) return Promise.reject(new Error("Agent IPC route is unavailable"));
    return this.#producers.track(Promise.resolve(route(this.#event, request)));
  }

  get pendingCount(): number { return this.#producers.pendingCount; }

  closeIngress(): void {
    this.#closed = true;
    for (const listener of [...this.#teardown]) listener();
    this.#eventListeners.clear();
  }

  waitForQuiescence(): Promise<void> { return this.#producers.waitForQuiescence(); }

  onTeardown(listener: () => void): () => void {
    this.#teardown.add(listener);
    return () => this.#teardown.delete(listener);
  }

  subscribe(channel: IpcEventChannel, listener: (value: unknown) => void): () => void {
    const listeners = this.#eventListeners.get(channel) ?? new Set();
    listeners.add(listener);
    this.#eventListeners.set(channel, listeners);
    return () => listeners.delete(listener);
  }
}
