// @vitest-environment happy-dom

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
import { InMemoryMemoryStore } from "@onepix/memory";
import type { ProviderRegistryLease } from "@onepix/model-ports";
import type { TaskWorkspaceOwnership } from "@onepix/persistence";
import {
  DeterministicTokenRetriever,
  InMemoryDocumentStore,
} from "@onepix/retrieval";
import { SkillRegistry } from "@onepix/skills";
import { ToolRegistry, type ToolDefinition } from "@onepix/tools";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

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
const RAW_CREDENTIAL = "credential_raw_secret_value";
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

const activeHarnesses: ConnectedAgentHarness[] = [];

afterEach(() => {
  cleanup();
  for (const harness of activeHarnesses.splice(0).reverse()) harness.dispose();
});

describe("connected Renderer to Utility Agent creation", () => {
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
  });

  it("shows a localized safe failure when a reviewed execution capability disappears before start", async () => {
    const harness = await createConnectedAgentHarness();
    const { container } = await planFromRenderedWorkspace(harness);
    const approve = await screen.findByRole("button", { name: "Approve and run" });

    harness.provider.removeStagingVisualCapability();
    await userEvent.click(approve);

    expect(await screen.findByText("Agent planning failed", { selector: "[role='alert']" }))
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
  });
});

async function planFromRenderedWorkspace(harness: ConnectedAgentHarness) {
  const user = userEvent.setup();
  const rendered = render(
    <AgentPlanningWorkspace
      api={harness.api}
      libraryApi={{
        list: async () => ({ items: [], schema_version: 1, total: 0 }),
      }}
      onExecutionStarted={() => undefined}
      utilityReady
      workspace={{ display_title: "Connected task", output_policy: "global" }}
    />,
  );

  await user.click(await screen.findByRole("button", { name: "Model settings" }));
  await selectProfile(user, "Planning", STAGING_PROFILE_ID);
  await selectProfile(user, "Video", STAGING_PROFILE_ID);
  await user.type(
    screen.getByRole("textbox", { name: "Describe what you want to create" }),
    "Create a connected launch video.",
  );
  await user.click(screen.getByRole("button", { name: "Start" }));
  await screen.findByRole("button", { name: "Approve and run" });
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
  readonly api: AgentApi;
  dispose(): void;
  readonly pipelineStarts: unknown[];
  readonly provider: ConnectedProviderHost;
  readonly rendererPort: ConnectedRendererPort;
  readonly runtimePlans: RuntimePlanCapture[];
  readonly supervisor: ConnectedSupervisor;
}

async function createConnectedAgentHarness(): Promise<ConnectedAgentHarness> {
  const supervisor = new ConnectedSupervisor();
  const provider = new ConnectedProviderHost();
  const runtimePlans: RuntimePlanCapture[] = [];
  const pipelineStarts: unknown[] = [];
  const tools = new ToolRegistry([renderTool()]);
  const skills = new SkillRegistry(tools, [scriptToVideoSkill, batchSkill]);
  const documents = new InMemoryDocumentStore();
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
    memory: new InMemoryMemoryStore(),
    retriever: new DeterministicTokenRetriever(documents),
    skills,
    tools,
  });
  const preparer = new DesktopAgentPlanningPreparer({
    context,
    pipelines: [PIPELINE],
    promptDigest: "c".repeat(64),
    runtime: runtimeFactory,
    toolMetadata: [renderToolMetadata],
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
  const coordinator = new AgentPlanningCoordinator({
    clock: { now: () => NOW },
    ids: { nextSessionId: () => SESSION_ID },
    normalizer: new DeterministicAgentExecutionRequestNormalizer({
      async resolveDefaultTemplate() {
        return TEMPLATE;
      },
      async resolveTemplateCategory() {
        return "image";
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
    validator: new PlanValidator(),
  });
  service = new AgentUtilityService({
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

  let requestSequence = 0;
  const client = new AgentUtilityClient({
    clock: { now: () => new Date(NOW) },
    nextRequestId: () => `agent_request_connected_${String(++requestSequence).padStart(4, "0")}`,
    requestTimeoutMs: 5_000,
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
  const handlers = new AgentIpcHandlers({
    appOrigin: "onepix://app",
    client,
    documentImport: { async importSelectedDocument() { return undefined; } },
    frameResolver: {
      resolveCurrent(candidate) {
        return candidate === rawFrame ? frame : undefined;
      },
    },
    senderLifecycle: new ConnectedLifecycle(),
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
    api,
    dispose() {
      handlers.dispose();
      client.dispose();
      utilityRuntime.dispose();
    },
    pipelineStarts,
    provider,
    rendererPort,
    runtimePlans,
    supervisor,
  } satisfies ConnectedAgentHarness;
  activeHarnesses.push(harness);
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

  constructor() {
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
  const model = (selectedCapabilities: readonly string[]) => ({
    adapter,
    capabilities: selectedCapabilities,
    input_modalities: ["text"],
    model_id: MODEL_ID,
    output_modalities: ["text"],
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
    selectedCapabilities: readonly string[],
  ) => ({
    alias,
    config: {
      raw_private_setting: "raw-private-value",
      raw_provider_note: RAW_PROVIDER_TEXT,
    },
    credential_ref: RAW_CREDENTIAL,
    display_name: "Reviewed Provider",
    enabled: true,
    endpoint: { kind: "https", origin: RAW_ENDPOINT, proxy: null },
    models: [model(selectedCapabilities)],
    profile_id: profileId,
    provider_id: PROVIDER_ID,
  });
  const production = profile("Production", PRODUCTION_PROFILE_ID, capabilities);
  const staging = profile("Staging", STAGING_PROFILE_ID, stagingCapabilities);
  return {
    catalog: [
      { alias: production.alias, model: production.models[0]!, profile_id: production.profile_id },
      { alias: staging.alias, model: staging.models[0]!, profile_id: staging.profile_id },
    ],
    defaults: {
      image: productionSelection,
      speech: productionSelection,
      text: productionSelection,
      transcription: productionSelection,
      video: productionSelection,
      vision: productionSelection,
    },
    release() {},
    resolveText() {
      return { async generate() { throw new Error("Provider generation is deterministic in this test"); } };
    },
    snapshot: {
      agent_defaults: { planning: productionSelection },
      profiles: [production, staging],
      snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
    },
    snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
    workflow_catalog: [],
  } as unknown as ProviderRegistryLease;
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
  isDestroyed(): boolean { return false; }
  onDestroyed(): () => void { return () => undefined; }
  onNavigated(): () => void { return () => undefined; }
}

class ConnectedRendererPort implements IpcRendererPort {
  readonly #eventListeners = new Map<IpcEventChannel, Set<(value: unknown) => void>>();
  readonly #event: IpcInvokeEvent;
  readonly #handlers: AgentIpcHandlers;
  readonly #teardown = new Set<() => void>();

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
    const route = this.#handlers.routes.get(channel);
    if (route === undefined) return Promise.reject(new Error("Agent IPC route is unavailable"));
    return Promise.resolve(route(this.#event, request));
  }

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
