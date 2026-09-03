import {
  agentActivitySnapshotSchema,
  agentApprovalDecisionV1Schema,
  createAgentConfigurationPlan,
  agentGoalRequestSchema,
  agentPlanBundleSchema,
  agentSessionSchema,
  MAX_AGENT_CONTEXT_BYTES,
  type AgentConfigurationPlanningRequestV1,
  type AgentRuntimePortV2,
  type AgentSessionV1,
} from "@onepix/agent-contracts";
import { createHash } from "node:crypto";
import {
  AgentPlanningCoordinator,
  type AgentExecutionRequestV1,
} from "@onepix/agent-planning";
import { createStandardInput } from "@onepix/application";
import {
  agentStatusEventSchema,
  utilityCommandSchema,
  utilityEventSchema,
  type UtilityEvent,
} from "@onepix/contracts";
import {
  templateBundleRefSchema,
  type TaskWorkspaceRecordV1,
} from "@onepix/domain";
import {
  TaskWorkspaceRetryableDeleteError,
  type TaskWorkspaceOwnership,
} from "@onepix/persistence";
import type {
  ManagedTextGenerationPort,
  ProviderRegistryLease,
  TextGenerationPort,
} from "@onepix/model-ports";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  AgentActivityJournal,
  AgentWorkspaceBindingStore,
  AgentUtilityService,
  DesktopAgentPlanningPreparer,
  projectAgentSessionView,
} from "../../src/utility/agent/service.js";
import {
  DesktopAgentExecutionStartPort,
} from "../../src/utility/agent/execution-start-port.js";
import {
  createAgentRuntimeFactory,
} from "../../src/utility/agent/runtime-factory.js";
import {
  desktopAgentPlanningExecutionSchemas,
} from "../../src/utility/agent/planning-schemas.js";
import { createE2eAgentRuntime } from "../../src/utility/agent/e2e-fixture-runtime.js";
import { createE2eConfigurationPlanningFixture } from "../../src/utility/agent/e2e-fixture-configuration-planning.js";
import {
  createUtilityRuntime,
  type UtilityPort,
} from "../../src/utility/runtime.js";

const NOW = "2026-08-05T09:00:00.000Z";
const SESSION_ID = `agt_${"a".repeat(32)}`;
const OWNER_TOKEN = `agt_owner_${"b".repeat(64)}`;
const FIXTURE_SELECTION = {
  model_id: "fixture",
  profile_id: "provider_profile_00000000000000000000000000",
  provider_id: "deterministic",
} as const;
const FIXTURE_CAPABILITY_CATALOG = [{
  alias: "Production",
  capabilities: ["image", "speech", "text", "video", "vision"],
  model_display_name: "fixture",
  model_id: "fixture",
  profile_id: "provider_profile_00000000000000000000000000",
  provider_display_name: "Deterministic",
  provider_id: "deterministic",
}] as const;
const BUDGET = {
  max_approval_points: 0,
  max_cost_microunits: 0,
  max_time_ms: 60_000,
  max_tool_calls: 8,
} as const;
const EMPTY_ASSEMBLY_REPORT = {
  knowledge: { citations: [], retained_count: 0, retrieved_count: 0 },
  memory: { item_count: 0, scopes: [] },
  skills: [],
  tools: [],
} as const;
function startOptions(key: string) {
  return {
    approval: {
      agent_session_id: `agt_${"a".repeat(32)}`,
      approval_id: "approval-desktop-test",
      budget: BUDGET,
      bundle_digest: key,
      context_digest: "c".repeat(64),
      plan_id: `pln_${"d".repeat(32)}`,
    },
    idempotency_key: key,
    provider_invocation_scope: "agent-interactive" as const,
  };
}
const GOAL = agentGoalRequestSchema.parse({
  budget: BUDGET,
  capability_requirements: [],
  constraints: {},
  context_scopes: [],
  desired_artifact_kinds: ["video"],
  goal: "Create a deterministic fixture video.",
  preferred_pipeline: { id: "standard", version: "1.0.0" },
  prompt_version: "1.0.0",
  schema_version: 1,
  skill_set_version: "1.0.0",
});

function workspaceRecorder(
  saved: unknown[],
  hooks: { readonly created?: (record: TaskWorkspaceRecordV1) => void } = {},
) {
  return {
    async createOwned(record: TaskWorkspaceRecordV1) {
      saved.push(record);
      hooks.created?.(record);
      return { ownership: {} as TaskWorkspaceOwnership, status: "created" as const };
    },
    async deleteIfOwned() {
      return true;
    },
  };
}

function internalSession(status: AgentSessionV1["status"] = "planning") {
  return agentSessionSchema.parse({
    agent_session_id: SESSION_ID,
    created_at: NOW,
    goal_request: GOAL,
    revision: status === "idle" ? 0 : 1,
    schema_version: 1,
    status,
    updated_at: NOW,
  });
}

function reviewedSession(modelId: string): AgentSessionV1 {
  const selection = { ...FIXTURE_SELECTION, model_id: modelId };
  const input = createStandardInput({
    mode: "fixed",
    schema_version: 2,
    speech: { mode: "direct", selection },
    text: "Create one concise scene.",
    text_selection: selection,
    visual: selection,
  }, {
    defaultTemplate: templateBundleRefSchema.parse({
      digest: "c".repeat(64),
      id: "onepix.1080x1920.agent",
      version: "1.0.0",
    }),
  });
  const plan = {
    approval_points: [],
    budget: BUDGET,
    capability_requirements: [],
    constraints: {},
    estimates: {
      approval_points: 0,
      cost_microunits: 0,
      time_ms: 100,
      tool_calls: 1,
    },
    max_steps: 1,
    pipeline: { id: "standard", version: "1.0.0" },
    schema_version: 1,
    steps: [{
      description: "Prepare the deterministic request.",
      id: "prepare-request",
      stage: "generate_content",
      tools: [{ id: "content.generate", version: "1.0.0" }],
      version: "1.0.0",
    }],
    target_artifacts: [{
      kind: "video",
      path: `agent/${SESSION_ID}/output.mp4`,
    }],
  } as const;
  const bundle = agentPlanBundleSchema.parse({
    agent_session_id: SESSION_ID,
    bundle_digest: "c".repeat(64),
    citations: [],
    context_digest: "d".repeat(64),
    execution_request: { input, kind: "standard" },
    model_digest: "e".repeat(64),
    plan,
    plan_id: `pln_${"f".repeat(32)}`,
    prompt_digest: "1".repeat(64),
    registry_digest: "2".repeat(64),
    schema_version: 1,
    skill: { id: "script-to-video", version: "1.0.0" },
    skill_set_digest: "3".repeat(64),
    status: "awaiting_approval",
  });
  return agentSessionSchema.parse({
    agent_session_id: SESSION_ID,
    bundle,
    created_at: NOW,
    goal_request: GOAL,
    revision: 2,
    schema_version: 1,
    status: "awaiting_approval",
    updated_at: NOW,
  });
}

function plannedSession() {
  const reviewed = reviewedSession("fixture");
  return agentSessionSchema.parse({
    ...reviewed,
    bundle: {
      ...reviewed.bundle!,
      bundle_digest: "d".repeat(64),
    },
    revision: 3,
  });
}

function batchInput(topics: readonly string[] = ["first", "second"]) {
  return {
    configuration: {
      n_scenes: 3,
      speech: { mode: "direct" as const, selection: FIXTURE_SELECTION },
      text_selection: FIXTURE_SELECTION,
      visual: {
        ...FIXTURE_SELECTION,
        max_prompt_words: 60,
        min_prompt_words: 30,
      },
    },
    schema_version: 2 as const,
    topics: [...topics],
  };
}

function batchPlannedSession(
  bundleDigest: string,
  topics: readonly string[] = ["first", "second"],
) {
  return agentSessionSchema.parse({
    ...plannedSession(),
    bundle: {
      ...plannedSession().bundle!,
      bundle_digest: bundleDigest,
      execution_request: {
        input: batchInput(topics),
        kind: "batch",
      },
    },
  });
}

async function captureFailure(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error) return error;
    throw new Error("expected Error rejection");
  }
  throw new Error("expected promise rejection");
}

const CONFIGURATION_COMMANDS = Object.freeze([{
  command: { id: "render-style.list", version: "1.0.0" as const },
  input_schema: z.object({}).strict(),
}]);

function configurationPlanningRequest(
  agentSessionId = `agt_${"c".repeat(32)}`,
): AgentConfigurationPlanningRequestV1 {
  return {
    agent_session_id: agentSessionId,
    budget: { ...BUDGET, max_tool_calls: 1 },
    catalog: {
      catalog_digest: "a".repeat(64),
      library_records: [],
      query: { library_scope: "global" },
      render_style_builtins: [],
      render_styles: [],
      schema_version: 1,
    },
    commands: [{
      command: { id: "render-style.list", version: "1.0.0" },
      description: "List render styles.",
      input_schema: { additionalProperties: false, properties: {}, type: "object" },
      side_effect: "none",
    }],
    goal: "List render styles.",
    schema_version: 1,
  };
}

async function configurationPlan(request: AgentConfigurationPlanningRequestV1) {
  return createAgentConfigurationPlan({
    budget: request.budget,
    catalog_digest: request.catalog.catalog_digest,
    goal: request.goal,
    schema_version: 1,
    steps: [{
      command: { id: "render-style.list", version: "1.0.0" },
      depends_on: [],
      input: {},
      step_id: `cfgstep_${"0".repeat(31)}1`,
    }],
  });
}

describe("Agent runtime factory", () => {
  it("uses the task conversation planning override instead of the global default", async () => {
    const explicit = {
      model_id: "shared-model",
      profile_id: "provider_profile_01j00000000000000000000001",
      provider_id: "reviewed-provider",
    } as const;
    const resolvedSelections: unknown[] = [];
    const result = {
      adapter: { id: "fixture-text", version: "1.0.0" },
      diagnostics: [],
      response: {
        assistant_message: "请补充视频时长。",
        decision: "continue",
        rolling_summary: "用户要生成视频。",
        schema_version: 1,
      },
      response_format: "json",
    } as const;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          const lease = providerLeaseFixture(() => undefined) as unknown as ProviderRegistryLease;
          return {
            ...lease,
            resolveText(selection: unknown) {
              resolvedSelections.push(selection);
              return {
                async generate() { return result; },
                async *stream() {
                  yield { result, type: "response.completed" as const };
                },
              };
            },
          } as never;
        },
      },
    });

    await expect(factory.conversation().decide({
      context: [],
      latest_user_message: "生成视频",
      planning_intent: "auto",
      recent_turns: [],
      schema_version: 1,
      skills: [],
      task_session_id: `task_session_${"a".repeat(26)}`,
    }, {
      modelOverrides: { planning: explicit, schema_version: 1 },
      signal: new AbortController().signal,
    })).resolves.toMatchObject({ assistant_message: "请补充视频时长。" });
    expect(resolvedSelections).toEqual([explicit]);
  });

  it("publishes the exact trusted desktop planning schema catalog", () => {
    expect(
      Object.keys(desktopAgentPlanningExecutionSchemas).sort(),
    ).toEqual([
      "action-transfer",
      "asset-based",
      "audio-transcription",
      "batch",
      "digital-human",
      "image-to-video",
      "standard",
    ]);
    expect(
      desktopAgentPlanningExecutionSchemas.standard,
    ).toMatchObject({ oneOf: expect.any(Array) });
    expect(
      desktopAgentPlanningExecutionSchemas["asset-based"],
    ).toMatchObject({
      properties: expect.objectContaining({
        assets: expect.any(Object),
      }),
      type: "object",
    });
  });

  it("returns a sparse Standard V2 draft with exact fixture selections", async () => {
    const runtime = createE2eAgentRuntime();
    const result = await runtime.plan({
      ...GOAL,
      agent_session_id: SESSION_ID,
      budget: { ...BUDGET, max_approval_points: 1 },
      pipeline: { id: "standard", version: "1.0.0" },
      schema_version: 2,
      target_artifacts: [{ kind: "video", path: `agent/${SESSION_ID}/output.mp4` }],
    } as never, {
      available_skills: [{ id: "script-to-video", version: "1.0.0" }],
      available_tools: [{ id: "media.render", version: "1.0.0" }],
      capability_catalog: FIXTURE_CAPABILITY_CATALOG,
      context_items: [],
      skill_manifests: [{
        allowed_tools: [{ id: "media.render", version: "1.0.0" }],
        id: "script-to-video",
        version: "1.0.0",
      }],
    } as never, { signal: new AbortController().signal });

    expect(result).toMatchObject({
      candidate: {
        execution_request: {
          input: {
            schema_version: 2,
            speech: { selection: FIXTURE_SELECTION },
            text_selection: FIXTURE_SELECTION,
            visual: expect.objectContaining(FIXTURE_SELECTION),
          },
          kind: "standard",
        },
      },
      status: "candidate",
    });
    if (result.status !== "candidate") throw new Error("fixture candidate expected");
    expect(result.candidate.execution_request.input).not.toHaveProperty("template_params");
  });

  it("selects the bounded Batch fixture from the batch capability", async () => {
    const runtime = createE2eAgentRuntime();
    const result = await runtime.plan({
      ...GOAL,
      agent_session_id: SESSION_ID,
      budget: { ...BUDGET, max_approval_points: 1 },
      capability_requirements: ["batch"],
      goal: "Create a launch series.",
      pipeline: { id: "standard", version: "1.0.0" },
      schema_version: 2,
      target_artifacts: [{ kind: "video", path: `agent/${SESSION_ID}/output.mp4` }],
    } as never, {
      available_skills: [{ id: "batch", version: "1.0.0" }],
      available_tools: [{ id: "media.render", version: "1.0.0" }],
      capability_catalog: FIXTURE_CAPABILITY_CATALOG,
      context_items: [],
      skill_manifests: [{
        allowed_tools: [{ id: "media.render", version: "1.0.0" }],
        id: "batch",
        version: "1.0.0",
      }],
    } as never, { signal: new AbortController().signal });

    expect(result).toMatchObject({
      candidate: {
        execution_request: {
          input: {
            configuration: {
              speech: { selection: FIXTURE_SELECTION },
              text_selection: FIXTURE_SELECTION,
              visual: expect.objectContaining(FIXTURE_SELECTION),
            },
            topics: ["Create a launch series. — 1", "Create a launch series. — 2"],
          },
          kind: "batch",
        },
        plan: { capability_requirements: ["batch"] },
        skill: { id: "batch" },
      },
      status: "candidate",
    });
  });

  it("fails the fixture planner closed when a direct capability selection is ambiguous", async () => {
    const runtime = createE2eAgentRuntime();
    const result = await runtime.plan({
      ...GOAL,
      agent_session_id: SESSION_ID,
      budget: { ...BUDGET, max_approval_points: 1 },
      pipeline: { id: "standard", version: "1.0.0" },
      schema_version: 2,
      target_artifacts: [{ kind: "video", path: `agent/${SESSION_ID}/output.mp4` }],
    } as never, {
      available_skills: [{ id: "script-to-video", version: "1.0.0" }],
      available_tools: [{ id: "media.render", version: "1.0.0" }],
      capability_catalog: [
        ...FIXTURE_CAPABILITY_CATALOG,
        {
          alias: "Alternate",
          capabilities: ["text"],
          model_display_name: "Alternate Agent Model",
          model_id: "alternate-agent-model",
          profile_id: "provider_profile_00000000000000000000000001",
          provider_display_name: "Alternate",
          provider_id: "alternate",
        },
      ],
      context_items: [],
      skill_manifests: [{
        allowed_tools: [{ id: "media.render", version: "1.0.0" }],
        id: "script-to-video",
        version: "1.0.0",
      }],
    } as never, { signal: new AbortController().signal });

    expect(result).toEqual({ reason: "agent_disabled", status: "disabled" });
  });

  it("reports provider_unavailable without resolving Text or invoking a runtime", async () => {
    let resolvedText = 0;
    let runtimeCalls = 0;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          return {
            defaults: {},
            release() {},
            resolveText() {
              resolvedText += 1;
              throw new Error("must not resolve");
            },
            snapshot: { agent_defaults: {}, profiles: [] },
          } as never;
        },
      },
      runtimeBuilder() {
        runtimeCalls += 1;
        throw new Error("must not build");
      },
    });

    expect(await factory.availability()).toEqual({
      available: false,
      reason: "provider_unavailable",
    });
    expect(resolvedText).toBe(0);
    expect(runtimeCalls).toBe(0);
  });

  it("is available from an eligible Agent catalog without a configured planning default", async () => {
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          const lease = providerLeaseFixture(() => undefined) as unknown as ProviderRegistryLease;
          return {
            ...lease,
            defaults: {},
            snapshot: { ...lease.snapshot, agent_defaults: {} },
          } as never;
        },
      },
    });

    const availability = await factory.availability();

    expect(availability).toMatchObject({
      available: true,
      capability_defaults: {},
      capability_catalog: expect.arrayContaining([expect.objectContaining({
        capabilities: ["image", "text"],
        model_id: "shared-model",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "reviewed-provider",
      })]),
    });
    expect(availability).not.toHaveProperty("planning_default");
  });

  it("uses an explicit planning model when no planning default is configured", async () => {
    const explicit = {
      model_id: "shared-model",
      profile_id: "provider_profile_01j00000000000000000000001",
      provider_id: "reviewed-provider",
    } as const;
    const rawText = { async generate() { throw new Error("not used"); } };
    const resolvedSelections: unknown[] = [];
    const runtimeSelections: unknown[] = [];
    let retainedSchemas:
      | Parameters<NonNullable<Parameters<typeof createAgentRuntimeFactory>[0]["runtimeBuilder"]>>[0]["execution_request_schemas"]
      | undefined;
    let releases = 0;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          const lease = providerLeaseFixture(() => { releases += 1; }) as unknown as ProviderRegistryLease;
          return {
            ...lease,
            resolveText(selection: unknown) {
              resolvedSelections.push(selection);
              return rawText;
            },
            snapshot: { ...lease.snapshot, agent_defaults: {} },
          } as never;
        },
      },
      runtimeBuilder(input) {
        retainedSchemas = input.execution_request_schemas;
        runtimeSelections.push({
          model_digest: input.model_digest,
          model_id: input.model_id,
          profile_id: input.profile_id,
          provider_id: input.provider_id,
          snapshot_id: input.snapshot_id,
          text_generation: input.text_generation,
        });
        return {
          async plan() {
            return { reason: "agent_disabled", status: "disabled" };
          },
        };
      },
    });

    await expect(factory.runtime.plan({
      agent_session_id: SESSION_ID,
      model_overrides: { planning: explicit, schema_version: 1 },
      prompt_version: "1.0.0",
    } as never, {} as never, {
      signal: new AbortController().signal,
    } as never)).resolves.toEqual({ reason: "agent_disabled", status: "disabled" });

    expect(resolvedSelections).toEqual([explicit]);
    expect(runtimeSelections).toEqual([expect.objectContaining({
      ...explicit,
      model_digest: "7b691f10205aa8c4d615ce5d8a377ff6200b46dd0421e78e5f3ca190eb5f18ab",
      snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
      text_generation: rawText,
    })]);
    expect(retainedSchemas).toBe(desktopAgentPlanningExecutionSchemas);
    const standardBeforeMutation = structuredClone(retainedSchemas!.standard);
    expect(Reflect.set(retainedSchemas!.standard, "type", "null")).toBe(false);
    expect(retainedSchemas!.standard).toEqual(standardBeforeMutation);
    expect(releases).toBe(1);
  });

  it("uses the trusted prepared planning model when the retained default changes", async () => {
    const preparedPlanning = {
      model_id: "shared-model",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "reviewed-provider",
    } as const;
    const changedDefault = {
      ...preparedPlanning,
      profile_id: "provider_profile_01j00000000000000000000001",
    } as const;
    const resolvedSelections: unknown[] = [];
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          const lease = providerLeaseFixture(() => undefined) as unknown as ProviderRegistryLease;
          return {
            ...lease,
            resolveText(selection: unknown) {
              resolvedSelections.push(selection);
              return { async generate() { throw new Error("not used"); } };
            },
            snapshot: {
              ...lease.snapshot,
              agent_defaults: { planning: changedDefault },
            },
          } as never;
        },
      },
      runtimeBuilder() {
        return {
          async plan() {
            return { reason: "agent_disabled", status: "disabled" };
          },
        };
      },
    });

    await expect(factory.runtime.plan({
      agent_session_id: SESSION_ID,
      prompt_version: "1.0.0",
      resolved_model_policy: {
        execution: {},
        planning: preparedPlanning,
        schema_version: 1,
      },
    } as never, {} as never, {
      signal: new AbortController().signal,
    } as never)).resolves.toEqual({ reason: "agent_disabled", status: "disabled" });
    expect(resolvedSelections).toEqual([preparedPlanning]);
  });

  it("exposes explicit planning resolution through the preparer selection boundary", async () => {
    const explicit = {
      model_id: "shared-model",
      profile_id: "provider_profile_01j00000000000000000000001",
      provider_id: "reviewed-provider",
    } as const;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          const lease = providerLeaseFixture(() => undefined) as unknown as ProviderRegistryLease;
          return {
            ...lease,
            snapshot: { ...lease.snapshot, agent_defaults: {} },
          } as never;
        },
      },
    });

    await expect(factory.selection({ planning: explicit, schema_version: 1 }))
      .resolves.toMatchObject(explicit);
  });

  it("resolves V2 Automatic planning deterministically and records automatic execution", async () => {
    const inheritedPlanning = {
      model_id: "shared-model",
      profile_id: "provider_profile_01j00000000000000000000001",
      provider_id: "reviewed-provider",
    } as const;
    const automaticPlanning = {
      ...inheritedPlanning,
      profile_id: "provider_profile_01j00000000000000000000000",
    } as const;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          const lease = providerLeaseFixture(() => undefined) as unknown as ProviderRegistryLease;
          return {
            ...lease,
            snapshot: {
              ...lease.snapshot,
              agent_defaults: { planning: inheritedPlanning },
            },
          } as never;
        },
      },
    });

    await expect(factory.selection({ schema_version: 2 })).resolves.toMatchObject({
      ...inheritedPlanning,
      resolved_model_policy: {
        automatic_execution: ["image", "speech", "transcription", "video", "vision"],
        execution: { text: automaticPlanning },
        planning: inheritedPlanning,
        schema_version: 2,
      },
    });
    await expect(factory.selection({
      execution: { image: null },
      planning: null,
      schema_version: 2,
    })).resolves.toMatchObject({
      ...automaticPlanning,
      resolved_model_policy: {
        automatic_execution: ["image", "speech", "transcription", "video", "vision"],
        execution: { text: automaticPlanning },
        planning: automaticPlanning,
        schema_version: 2,
      },
    });
  });

  it("binds the resolved execution policy into a stable snapshot model digest", async () => {
    const production = {
      model_id: "shared-model",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "reviewed-provider",
    } as const;
    const staging = {
      ...production,
      profile_id: "provider_profile_01j00000000000000000000001",
    } as const;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          return providerLeaseWithAllExecutionCapabilities(() => undefined);
        },
      },
    });

    const first = await factory.selection({
      execution: { image: production },
      schema_version: 1,
    });
    const repeated = await factory.selection({
      execution: { image: production },
      schema_version: 1,
    });
    const changed = await factory.selection({
      execution: { image: staging },
      schema_version: 1,
    });

    expect(first?.model_digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(repeated?.model_digest).toBe(first?.model_digest);
    expect(changed?.model_digest).not.toBe(first?.model_digest);
  });

  it.each([
    {
      name: "a disabled profile",
      selection: {
        model_id: "shared-model",
        profile_id: "provider_profile_01j00000000000000000000002",
        provider_id: "reviewed-provider",
      },
    },
    {
      name: "a stale model",
      selection: {
        model_id: "missing-model",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "reviewed-provider",
      },
    },
    {
      name: "a workflow identity",
      selection: {
        model_id: "shared-model",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "reviewed-provider",
        workflow_id: "speech-reviewed",
      },
    },
    {
      name: "a non-Text model",
      selection: {
        model_id: "speech-only-model",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "reviewed-provider",
      },
      snapshotModel: {
        capabilities: ["speech"],
        model_id: "speech-only-model",
      },
    },
    {
      name: "a mismatched provider identity",
      selection: {
        model_id: "shared-model",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "other-provider",
      },
    },
    {
      catalog: false,
      name: "a model absent from the retained Agent catalog",
      selection: {
        model_id: "snapshot-only-model",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "reviewed-provider",
      },
      snapshotModel: {
        capabilities: ["text"],
        model_id: "snapshot-only-model",
      },
    },
  ])("rejects explicit planning selection for $name", async ({ catalog = true, selection, snapshotModel }) => {
    let resolved = 0;
    let runtimes = 0;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          const lease = providerLeaseFixture(() => undefined) as unknown as ProviderRegistryLease;
          if (snapshotModel === undefined) {
            return {
              ...lease,
              resolveText() { resolved += 1; throw new Error("must not resolve"); },
            } as never;
          }
          const baseProfile = lease.snapshot.profiles[0]!;
          const baseModel = baseProfile.models[0]!;
          const model = {
            ...baseModel,
            capabilities: snapshotModel.capabilities,
            model_id: snapshotModel.model_id,
          };
          return {
            ...lease,
            catalog: catalog
              ? [...lease.catalog, { alias: baseProfile.alias, model, profile_id: baseProfile.profile_id }]
              : lease.catalog,
            resolveText() { resolved += 1; throw new Error("must not resolve"); },
            snapshot: {
              ...lease.snapshot,
              profiles: [{
                ...baseProfile,
                models: [...baseProfile.models, model],
              }, ...lease.snapshot.profiles.slice(1)],
            },
          } as never;
        },
      },
      runtimeBuilder() {
        runtimes += 1;
        return {
          async plan() {
            return { reason: "agent_disabled", status: "disabled" };
          },
        };
      },
    });

    await expect(factory.runtime.plan({
      agent_session_id: SESSION_ID,
      model_overrides: { planning: selection, schema_version: 1 },
      prompt_version: "1.0.0",
    } as never, {} as never, {
      signal: new AbortController().signal,
    } as never)).resolves.toEqual({ reason: "agent_disabled", status: "disabled" });
    expect(resolved).toBe(0);
    expect(runtimes).toBe(0);
    await expect(factory.selection({ planning: selection, schema_version: 1 }))
      .resolves.toBeUndefined();
  });

  it("derives managed tools from the effective explicit planning model", async () => {
    const explicit = {
      model_id: "managed-agent-model",
      profile_id: "provider_profile_01j00000000000000000000001",
      provider_id: "reviewed-provider",
    } as const;
    const rawManaged = {
      async generate() { throw new Error("not used"); },
      async generateManaged() { throw new Error("not used"); },
    } as ManagedTextGenerationPort;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          const lease = providerLeaseFixture(() => undefined) as unknown as ProviderRegistryLease;
          const staging = lease.snapshot.profiles[1]!;
          const model = {
            ...staging.models[0]!,
            managed_tools: ["web_search"] as const,
            model_id: explicit.model_id,
          };
          return {
            ...lease,
            catalog: [...lease.catalog, {
              alias: staging.alias,
              model,
              profile_id: staging.profile_id,
            }],
            resolveManagedText(selection: unknown) {
              expect(selection).toEqual(explicit);
              return rawManaged;
            },
            resolveText() { throw new Error("ordinary Text must not resolve"); },
            snapshot: {
              ...lease.snapshot,
              profiles: [lease.snapshot.profiles[0]!, {
                ...staging,
                models: [...staging.models, model],
              }, ...lease.snapshot.profiles.slice(2)],
            },
          } as never;
        },
      },
      runtimeBuilder(input) {
        expect(input).toMatchObject({
          ...explicit,
          managed_text_generation: rawManaged,
          managed_tools: ["web_search"],
          text_generation: rawManaged,
        });
        return {
          async plan() {
            return { reason: "agent_disabled", status: "disabled" };
          },
        };
      },
    });

    await expect(factory.runtime.plan({
      agent_session_id: SESSION_ID,
      managed_tools: { max_calls: 1, tools: ["web_search"] },
      model_overrides: { planning: explicit, schema_version: 1 },
      prompt_version: "1.0.0",
    } as never, {} as never, {
      signal: new AbortController().signal,
    } as never)).resolves.toEqual({ reason: "agent_disabled", status: "disabled" });
  });

  it("returns central Harness defaults only for the exact effective planning model", async () => {
    let releases = 0;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          const lease = providerLeaseFixture(
            () => { releases += 1; },
          ) as unknown as ProviderRegistryLease;
          const planning = lease.snapshot.agent_defaults.planning!;
          const production = lease.snapshot.profiles[0]!;
          const managedModel = {
            ...production.models[0]!,
            managed_tools: ["web_search", "web_extractor"] as Array<
              "web_search" | "web_extractor"
            >,
          };
          return {
            ...lease,
            catalog: lease.catalog.map((entry) =>
              entry.profile_id === planning.profile_id &&
                entry.model.model_id === planning.model_id
                ? { ...entry, model: managedModel }
                : entry
            ),
            snapshot: {
              ...lease.snapshot,
              agent_defaults: {
                managed_tools: {
                  max_calls: 2,
                  tools: ["web_search", "web_extractor"],
                },
                planning,
              },
              profiles: [
                { ...production, models: [managedModel] },
                ...lease.snapshot.profiles.slice(1),
              ],
            },
          } as never;
        },
      },
    });
    await expect(factory.managedToolDefaults()).resolves.toEqual({
      max_calls: 2,
      tools: ["web_search", "web_extractor"],
    });
    await expect(factory.managedToolDefaults({
      planning: {
        model_id: "shared-model",
        profile_id: "provider_profile_01j00000000000000000000001",
        provider_id: "reviewed-provider",
      },
      schema_version: 1,
    })).resolves.toBeUndefined();
    await expect(factory.managedToolDefaults({
      planning: null,
      schema_version: 2,
    })).resolves.toBeUndefined();
    expect(releases).toBe(2);
  });

  it("projects exact configured defaults for every supported Agent execution capability", async () => {
    const direct = {
      model_id: "shared-model",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "reviewed-provider",
    } as const;
    const workflowSpeech = { ...direct, workflow_id: "speech-reviewed" } as const;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          const lease = providerLeaseFixture(() => undefined) as unknown as ProviderRegistryLease;
          const mutable = lease as unknown as {
            catalog: Array<{ model: { capabilities: string[] } }>;
            defaults: Record<string, unknown>;
            snapshot: { profiles: Array<{ models: Array<{ capabilities: string[] }> }> };
          };
          for (const entry of mutable.catalog) {
            entry.model.capabilities = [
              "image",
              "speech",
              "realtime-speech",
              "text",
              "transcription",
              "video",
              "vision",
              "workflow",
            ];
          }
          for (const profile of mutable.snapshot.profiles) {
            for (const model of profile.models) {
              model.capabilities = [
                "image",
                "speech",
                "realtime-speech",
                "text",
                "transcription",
                "video",
                "vision",
                "workflow",
              ];
            }
          }
          mutable.defaults = {
            image: direct,
            "realtime-speech": direct,
            speech: workflowSpeech,
            text: direct,
            transcription: direct,
            video: direct,
            vision: direct,
          };
          return lease;
        },
      },
    });

    const availability = await factory.availability();

    expect(availability).toMatchObject({
      available: true,
      capability_defaults: {
        image: direct,
        speech: workflowSpeech,
        text: direct,
        transcription: direct,
        video: direct,
        vision: direct,
      },
    });
    expect(availability.available && availability.capability_defaults)
      .not.toHaveProperty("realtime-speech");
    if (!availability.available) throw new Error("Agent unexpectedly unavailable");
    expect(availability.capability_catalog.flatMap(({ capabilities }) => capabilities))
      .not.toContain("realtime-speech");
  });

  it("omits stale and out-of-scope execution defaults from availability", async () => {
    const direct = {
      model_id: "shared-model",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "reviewed-provider",
    } as const;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          const lease = providerLeaseFixture(() => undefined) as unknown as ProviderRegistryLease;
          return {
            ...lease,
            defaults: {
              image: direct,
              speech: { ...direct, workflow_id: "stale-workflow" },
              text: {
                ...direct,
                profile_id: "provider_profile_01j00000000000000000000002",
              },
              transcription: { ...direct, model_id: "missing-model" },
              video: direct,
              vision: {
                ...direct,
                profile_id: "provider_profile_01j00000000000000000000001",
              },
            },
          } as never;
        },
      },
    });

    const availability = await factory.availability();

    expect(availability).toMatchObject({
      available: true,
      capability_defaults: { image: direct },
    });
    if (!availability.available) throw new Error("Agent unexpectedly unavailable");
    expect(Object.keys(availability.capability_defaults)).toEqual(["image"]);
  });

  it("uses an explicit development fixture but never enables it in packaged mode", async () => {
    const fixtureCalls: unknown[] = [];
    const fixture: AgentRuntimePortV2 = {
      async plan(request, context) {
        fixtureCalls.push({ context, request });
        return { reason: "agent_disabled", status: "disabled" };
      },
    };
    const development = createAgentRuntimeFactory({
      executionMode: "development",
      fixtureRuntime: fixture,
      providerHost: unavailableProviderHost(),
      useFixture: true,
    });
    const packaged = createAgentRuntimeFactory({
      executionMode: "packaged",
      fixtureRuntime: fixture,
      providerHost: unavailableProviderHost(),
      useFixture: true,
    });

    expect(await development.availability()).toEqual({
      available: true,
      capability_defaults: {
        image: FIXTURE_SELECTION,
        speech: FIXTURE_SELECTION,
        text: FIXTURE_SELECTION,
        video: FIXTURE_SELECTION,
        vision: FIXTURE_SELECTION,
      },
      capability_catalog: FIXTURE_CAPABILITY_CATALOG,
      planning_default: {
        model_id: "fixture",
        profile_id: "provider_profile_00000000000000000000000000",
        provider_id: "deterministic",
      },
    });
    expect(await packaged.availability()).toEqual({
      available: false,
      reason: "provider_unavailable",
    });
    expect(fixtureCalls).toHaveLength(0);
  });

  it("lets the deterministic conversation fixture plan from the one-control composer", async () => {
    const factory = createAgentRuntimeFactory({
      executionMode: "development",
      fixtureRuntime: {
        async plan() { return { reason: "agent_disabled", status: "disabled" }; },
      },
      providerHost: unavailableProviderHost(),
      useFixture: true,
    });

    await expect(factory.conversation().decide({
      context: [],
      latest_user_message: "Create a deterministic launch video.",
      planning_intent: "auto",
      recent_turns: [],
      schema_version: 1,
      skills: [],
      task_session_id: `task_session_${"a".repeat(26)}`,
    }, {
      signal: new AbortController().signal,
    })).resolves.toMatchObject({
      assistant_message: "方案已准备好，请确认后执行。",
      decision: "plan",
    });
  });

  it("fails the development fixture closed for a mismatched explicit planning model", async () => {
    let fixtureCalls = 0;
    const factory = createAgentRuntimeFactory({
      executionMode: "development",
      fixtureRuntime: {
        async plan() {
          fixtureCalls += 1;
          return { reason: "agent_disabled", status: "disabled" };
        },
      },
      providerHost: unavailableProviderHost(),
      useFixture: true,
    });

    await expect(factory.runtime.plan({
      agent_session_id: SESSION_ID,
      model_overrides: {
        planning: {
          ...FIXTURE_SELECTION,
          model_id: "stale-fixture-model",
        },
        schema_version: 1,
      },
      prompt_version: "1.0.0",
    } as never, {} as never, {
      signal: new AbortController().signal,
    } as never)).resolves.toEqual({ reason: "agent_disabled", status: "disabled" });
    expect(fixtureCalls).toBe(0);
  });

  it("uses the typed configuration fixture only under the explicit development fixture guard", async () => {
    const request = configurationPlanningRequest();
    const proposed = await configurationPlan(request);
    let developmentRetains = 0;
    const configurationFixture = createE2eConfigurationPlanningFixture();
    const creativeFixture: AgentRuntimePortV2 = {
      async plan() { return { reason: "agent_disabled", status: "disabled" }; },
    };
    const development = createAgentRuntimeFactory({
      configurationPlanningFixture: configurationFixture,
      executionMode: "development",
      fixtureRuntime: creativeFixture,
      providerHost: {
        retainAgentCurrent() {
          developmentRetains += 1;
          throw new Error("development fixture must not retain a provider");
        },
      },
      useFixture: true,
    });
    await expect(development.configurationPlanning(CONFIGURATION_COMMANDS).propose(
      request,
      { signal: new AbortController().signal },
    )).resolves.toEqual(proposed);
    expect(developmentRetains).toBe(0);

    let packagedRetains = 0;
    const packaged = createAgentRuntimeFactory({
      configurationPlanningFixture: configurationFixture,
      executionMode: "packaged",
      fixtureRuntime: creativeFixture,
      providerHost: {
        retainAgentCurrent() {
          packagedRetains += 1;
          throw new Error("packaged provider selected");
        },
      },
      useFixture: true,
    });
    await expect(packaged.configurationPlanning(CONFIGURATION_COMMANDS).propose(
      request,
      { signal: new AbortController().signal },
    )).rejects.toThrow("packaged provider selected");
    expect(packagedRetains).toBe(1);
  });

  it("projects a distinct exact fixture profile when the E2E catalog drifts", async () => {
    let drifted = false;
    const fixture: AgentRuntimePortV2 = {
      async plan() {
        return { reason: "agent_disabled", status: "disabled" };
      },
    };
    const factory = createAgentRuntimeFactory({
      executionMode: "development",
      fixtureCatalogDrifted: () => drifted,
      fixtureRuntime: fixture,
      providerHost: unavailableProviderHost(),
      useFixture: true,
    });

    await expect(factory.availability()).resolves.toEqual({
      available: true,
      capability_defaults: {
        image: FIXTURE_SELECTION,
        speech: FIXTURE_SELECTION,
        text: FIXTURE_SELECTION,
        video: FIXTURE_SELECTION,
        vision: FIXTURE_SELECTION,
      },
      capability_catalog: FIXTURE_CAPABILITY_CATALOG,
      planning_default: {
        model_id: "fixture",
        profile_id: "provider_profile_00000000000000000000000000",
        provider_id: "deterministic",
      },
    });
    const executionSelection = await factory.selection();

    drifted = true;
    await expect(factory.availability()).resolves.toEqual({
      available: true,
      capability_defaults: {
        image: {
          ...FIXTURE_SELECTION,
          profile_id: "provider_profile_00000000000000000000000005",
        },
        speech: {
          ...FIXTURE_SELECTION,
          profile_id: "provider_profile_00000000000000000000000005",
        },
        text: {
          ...FIXTURE_SELECTION,
          profile_id: "provider_profile_00000000000000000000000005",
        },
        video: {
          ...FIXTURE_SELECTION,
          profile_id: "provider_profile_00000000000000000000000005",
        },
        vision: {
          ...FIXTURE_SELECTION,
          profile_id: "provider_profile_00000000000000000000000005",
        },
      },
      capability_catalog: [{
        alias: "Staging",
        capabilities: ["image", "speech", "text", "video", "vision"],
        model_display_name: "fixture",
        model_id: "fixture",
        profile_id: "provider_profile_00000000000000000000000005",
        provider_display_name: "Deterministic",
        provider_id: "deterministic",
      }],
      planning_default: {
        model_id: "fixture",
        profile_id: "provider_profile_00000000000000000000000005",
        provider_id: "deterministic",
      },
    });
    await expect(factory.selection()).resolves.toEqual(executionSelection);
  });

  it("projects every enabled verified model and workflow from one retained lease", async () => {
    let releases = 0;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          return providerLeaseFixture(() => { releases += 1; });
        },
      },
    });

    const availability = await factory.availability();

    expect(availability).toEqual({
      available: true,
      capability_defaults: {
        text: {
          model_id: "shared-model",
          profile_id: "provider_profile_01j00000000000000000000000",
          provider_id: "reviewed-provider",
        },
      },
      capability_catalog: [
        {
          alias: "Production",
          capabilities: ["image", "text"],
          model_display_name: "shared-model",
          model_id: "shared-model",
          profile_id: "provider_profile_01j00000000000000000000000",
          provider_display_name: "Reviewed Provider",
          provider_id: "reviewed-provider",
        },
        {
          alias: "Production",
          capabilities: ["speech"],
          model_display_name: "shared-model",
          model_id: "shared-model",
          profile_id: "provider_profile_01j00000000000000000000000",
          provider_display_name: "Reviewed Provider",
          provider_id: "reviewed-provider",
          workflow: {
            display_name: "Reviewed speech workflow",
            workflow_id: "speech-reviewed",
          },
        },
        {
          alias: "Staging",
          capabilities: ["image", "text"],
          model_display_name: "shared-model",
          model_id: "shared-model",
          profile_id: "provider_profile_01j00000000000000000000001",
          provider_display_name: "Reviewed Provider",
          provider_id: "reviewed-provider",
        },
      ],
      planning_default: {
        model_id: "shared-model",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "reviewed-provider",
      },
    });
    expect(releases).toBe(1);
    const serialized = JSON.stringify(availability);
    for (const forbidden of [
      "credential_ref",
      "secret-value",
      "https://provider.example",
      "provider_snapshot_",
      "/private/",
      "task_inventory",
      "parameter_schema",
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it("fails availability closed when safe catalog projection rejects a display identity", async () => {
    let releases = 0;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          const lease = providerLeaseFixture(() => { releases += 1; }) as never;
          (lease as { snapshot: { profiles: Array<{ alias: string }> } }).snapshot.profiles[0]!.alias =
            "/private/provider.json";
          return lease;
        },
      },
    });

    await expect(factory.availability()).resolves.toEqual({
      available: false,
      reason: "registry_invalid",
    });
    expect(releases).toBe(1);
  });

  it("wraps the selected planning model by Agent session and closes planning", async () => {
    const effects: string[] = [];
    const rawText = { async generate() { throw new Error("not used"); } };
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          const selection = {
            model_id: "agent-model",
            profile_id: "provider_profile_01j00000000000000000000000",
            provider_id: "fixture-provider",
          } as const;
          const model = {
            capabilities: ["text"],
            model_id: selection.model_id,
            provider_id: selection.provider_id,
            verified: true,
          } as const;
          return {
            catalog: [{ alias: "Fixture", model, profile_id: selection.profile_id }],
            defaults: {
              text: selection,
            },
            release() { effects.push("lease:release"); },
            resolveText() { return rawText; },
            snapshot: {
              agent_defaults: { planning: selection },
              profiles: [{
                alias: "Fixture",
                display_name: "Fixture Provider",
                enabled: true,
                models: [model],
                profile_id: selection.profile_id,
                provider_id: selection.provider_id,
              }],
              snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
            },
            snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
            workflow_catalog: [],
          } as never;
        },
      },
      resourceUsage: {
        beginPlanning() {},
        finishPlanning() {},
        async settlePlanning() {},
        wrapManagedText() { throw new Error("managed usage wrapper must not run"); },
        wrapText(sessionId, text) {
          expect(text).toBe(rawText);
          effects.push(`usage:wrap:${sessionId}`);
          return text;
        },
      },
      runtimeBuilder() {
        return {
          async plan() {
            effects.push("runtime:plan");
            return { reason: "agent_disabled", status: "disabled" };
          },
        };
      },
    });

    await expect(factory.runtime.plan({
      agent_session_id: SESSION_ID,
      prompt_version: "1.0.0",
    } as never, {} as never, {
      signal: new AbortController().signal,
    } as never)).resolves.toEqual({ reason: "agent_disabled", status: "disabled" });

    expect(effects).toEqual([
      `usage:wrap:${SESSION_ID}`,
      "runtime:plan",
      "lease:release",
    ]);
  });

  it("resolves provider-managed planning only for an explicit supported Agent request", async () => {
    const effects: string[] = [];
    const selection = {
      model_id: "agent-model",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "fixture-provider",
    } as const;
    const model = {
      capabilities: ["text"],
      managed_tools: ["web_search"],
      model_id: selection.model_id,
      provider_id: selection.provider_id,
      verified: true,
    } as const;
    const rawManaged = {
      async generate() { throw new Error("not used"); },
      async generateManaged() { throw new Error("not used"); },
    } as ManagedTextGenerationPort;
    const wrappedManaged = {
      async generate() { throw new Error("not used"); },
      async generateManaged() { throw new Error("not used"); },
    } as ManagedTextGenerationPort;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          return {
            catalog: [{ alias: "Fixture", model, profile_id: selection.profile_id }],
            defaults: { text: selection },
            release() { effects.push("lease:release"); },
            resolveManagedText() {
              effects.push("provider:resolve-managed");
              return rawManaged;
            },
            resolveText() {
              throw new Error("ordinary text must not resolve for managed planning");
            },
            snapshot: {
              agent_defaults: { planning: selection },
              profiles: [{
                alias: "Fixture",
                display_name: "Fixture Provider",
                enabled: true,
                models: [model],
                profile_id: selection.profile_id,
                provider_id: selection.provider_id,
              }],
              snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
            },
            snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
            workflow_catalog: [],
          } as never;
        },
      },
      resourceUsage: {
        beginPlanning() {},
        finishPlanning() {},
        async settlePlanning() {},
        wrapManagedText(owner: string, port: ManagedTextGenerationPort) {
          effects.push(`usage:wrap-managed:${owner}`);
          expect(port).toBe(rawManaged);
          return wrappedManaged;
        },
        wrapText() { throw new Error("ordinary usage wrapper must not run"); },
      } as never,
      runtimeBuilder(input) {
        const managedInput = input as typeof input & {
          readonly managed_text_generation?: ManagedTextGenerationPort;
        };
        expect(managedInput.managed_text_generation).toBe(wrappedManaged);
        expect(managedInput.text_generation).toBe(wrappedManaged);
        expect(input.capability_catalog[0]).toMatchObject({
          managed_tools: ["web_search"],
        });
        return {
          async plan() {
            effects.push("runtime:plan");
            return { reason: "agent_disabled", status: "disabled" };
          },
        };
      },
    });

    await expect(factory.runtime.plan({
      agent_session_id: SESSION_ID,
      managed_tools: { max_calls: 1, tools: ["web_search"] },
      prompt_version: "1.0.0",
    } as never, {} as never, {
      signal: new AbortController().signal,
    } as never)).resolves.toEqual({ reason: "agent_disabled", status: "disabled" });
    expect(effects).toEqual([
      "provider:resolve-managed",
      `usage:wrap-managed:${SESSION_ID}`,
      "runtime:plan",
      "lease:release",
    ]);
  });

  it("fails unsupported managed planning closed before resolving any provider port", async () => {
    let resolved = 0;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          const lease = providerLeaseFixture(() => {}) as never;
          return {
            ...(lease as object),
            resolveManagedText() { resolved += 1; throw new Error("must not resolve"); },
            resolveText() { resolved += 1; throw new Error("must not resolve"); },
          } as never;
        },
      },
    });

    await expect(factory.runtime.plan({
      agent_session_id: SESSION_ID,
      managed_tools: { max_calls: 1, tools: ["web_search"] },
      prompt_version: "1.0.0",
    } as never, {} as never, {
      signal: new AbortController().signal,
    } as never)).rejects.toThrow("agent_managed_tools_unavailable");
    expect(resolved).toBe(0);
  });

  it.each(["success", "error", "cancel"] as const)(
    "records and settles configuration planning ownership on %s",
    async (outcome) => {
      const effects: string[] = [];
      const settledTaskIds: string[] = [];
      const rawText = { async generate() { throw new Error("raw text must be wrapped"); } };
      const wrappedText = { async generate() { throw new Error("builder controls the fixture result"); } };
      const factory = createAgentRuntimeFactory({
        configurationPlanningBuilder(input: { readonly text_generation: TextGenerationPort }) {
          expect(input.text_generation).toBe(wrappedText);
          return {
            async propose(request, options) {
              effects.push("planner:propose");
              if (outcome === "cancel") options.signal.throwIfAborted();
              if (outcome === "error") throw new Error("configuration planning failed");
              return configurationPlan(request);
            },
          };
        },
        executionMode: "packaged",
        providerHost: {
          retainAgentCurrent() {
            effects.push("provider:retain");
            const lease = providerLeaseFixture(
              () => { effects.push("lease:release"); },
            ) as unknown as Record<string, unknown>;
            return {
              ...lease,
              resolveText() {
                effects.push("provider:resolve");
                return rawText;
              },
            } as never;
          },
        },
        resourceUsage: {
          beginPlanning(owner) { effects.push(`usage:begin:${owner}`); },
          finishPlanning(owner) { effects.push(`usage:finish:${owner}`); },
          async settlePlanning(owner, taskId) {
            effects.push(`usage:settle:${owner}`);
            settledTaskIds.push(taskId);
          },
          wrapManagedText() { throw new Error("managed usage wrapper must not run"); },
          wrapText(owner, text) {
            expect(text).toBe(rawText);
            effects.push(`usage:wrap:${owner}`);
            return wrappedText;
          },
        },
      });
      const request = configurationPlanningRequest();
      const controller = new AbortController();
      if (outcome === "cancel") controller.abort();
      const expected = outcome === "success" ? await configurationPlan(request) : undefined;
      const proposal = factory.configurationPlanning(CONFIGURATION_COMMANDS).propose(
        request,
        { signal: controller.signal },
      );
      if (outcome === "success") await expect(proposal).resolves.toEqual(expected);
      if (outcome === "error") await expect(proposal).rejects.toThrow("configuration planning failed");
      if (outcome === "cancel") await expect(proposal).rejects.toMatchObject({ name: "AbortError" });

      expect(effects).toEqual([
        `usage:begin:${request.agent_session_id}`,
        "provider:retain",
        "provider:resolve",
        `usage:wrap:${request.agent_session_id}`,
        "planner:propose",
        "lease:release",
        `usage:finish:${request.agent_session_id}`,
        `usage:settle:${request.agent_session_id}`,
      ]);
      expect(settledTaskIds).toHaveLength(1);
      expect(settledTaskIds).toEqual([`task_${createHash("sha256")
        .update(request.agent_session_id, "utf8")
        .digest("hex")
        .slice(0, 26)}`]);
    },
  );

  it.each(["success", "planner-error"] as const)(
    "surfaces a fixed configuration usage settlement failure after %s",
    async (outcome) => {
      const effects: string[] = [];
      const factory = createAgentRuntimeFactory({
        configurationPlanningBuilder() {
          return {
            async propose(request) {
              effects.push("planner:propose");
              if (outcome === "planner-error") throw new Error("private planner detail");
              return configurationPlan(request);
            },
          };
        },
        executionMode: "packaged",
        providerHost: {
          retainAgentCurrent() {
            effects.push("provider:retain");
            const lease = providerLeaseFixture(
              () => { effects.push("lease:release"); },
            ) as unknown as Record<string, unknown>;
            return {
              ...lease,
              resolveText() { return { async generate() { throw new Error("unused"); } }; },
            } as never;
          },
        },
        resourceUsage: {
          beginPlanning() { effects.push("usage:begin"); },
          finishPlanning() { effects.push("usage:finish"); },
          async settlePlanning() {
            effects.push("usage:settle");
            throw new Error("private persistence detail");
          },
          wrapManagedText() { throw new Error("managed usage wrapper must not run"); },
          wrapText(_owner, text) { return text; },
        },
      });

      const failure = await captureFailure(factory.configurationPlanning(
        CONFIGURATION_COMMANDS,
      ).propose(configurationPlanningRequest(), {
        signal: new AbortController().signal,
      }));

      expect(failure.message).toBe("Agent configuration usage settlement failed");
      expect(failure.message).not.toContain("private");
      expect(effects).toEqual([
        "usage:begin",
        "provider:retain",
        "planner:propose",
        "lease:release",
        "usage:finish",
        "usage:settle",
      ]);
    },
  );
});

describe("DesktopAgentExecutionStartPort", () => {
  it("creates one immutable workspace for the captured bundle digest", async () => {
    const saved: unknown[] = [];
    const key = "8".repeat(64);
    const session = agentSessionSchema.parse({
      ...plannedSession(),
      bundle: { ...plannedSession().bundle!, bundle_digest: key },
    });
    const binding = new AgentWorkspaceBindingStore({
      clock: { now: () => NOW },
      sessions: { async get() { return session; } },
      workspaces: workspaceRecorder(saved),
    });
    const taskId = `task_${"7".repeat(26)}` as const;
    binding.capturePlan({
      agent_session_id: SESSION_ID,
      bundle_digest: key,
      workspace: {
        display_title: "春季新品短片",
        output_policy: "project",
        project_id: `project_${"6".repeat(26)}`,
      },
    });

    await binding.bindBeforeStart(key, taskId);
    await binding.bindBeforeStart(key, taskId);

    expect(saved).toEqual([{
      created_at: NOW,
      display_title: "春季新品短片",
      output_policy: "project",
      project_id: `project_${"6".repeat(26)}`,
      schema_version: 1,
      task_id: taskId,
      updated_at: NOW,
    }]);
    await expect(binding.bindBeforeStart("9".repeat(64), taskId))
      .rejects.toThrow("agent_workspace_binding_missing");
    await expect(binding.bindBeforeStart(key, `task_${"5".repeat(26)}`))
      .rejects.toThrow("agent_workspace_binding_changed");
  });

  it("binds the Batch root and deterministic children before Batch execution", async () => {
    const effects: string[] = [];
    const saved: unknown[] = [];
    const key = "4".repeat(64);
    const batchSession = agentSessionSchema.parse({
      ...plannedSession(),
      bundle: {
        ...plannedSession().bundle!,
        bundle_digest: key,
        execution_request: {
          input: batchInput(),
          kind: "batch",
        },
      },
    });
    const workspace = new AgentWorkspaceBindingStore({
      clock: { now: () => NOW },
      sessions: { async get() { return batchSession; } },
      workspaces: workspaceRecorder(saved, {
        created(record) {
          effects.push(`workspace:${record.task_id}`);
        },
      }),
    });
    workspace.capturePlan({
      agent_session_id: SESSION_ID,
      bundle_digest: key,
      workspace: { display_title: "批量短片", output_policy: "global" },
    });
    const start = new DesktopAgentExecutionStartPort({
      batches: {
        async start(request) {
          effects.push(`batch:${request.batch_id}`);
          expect(saved.map((record) => (record as { task_id: string }).task_id))
            .toEqual([request.batch_id, ...request.child_task_ids]);
        },
      },
      tasks: { async cancel() {}, async start() {} },
      workspace,
    });
    const request = {
      input: batchInput(),
      kind: "batch",
    } as const satisfies AgentExecutionRequestV1;

    const started = await start.start(request, startOptions(key));

    expect(saved).toHaveLength(3);
    expect(effects.at(-1)).toBe(`batch:${started.pipeline_task_id}`);
  });

  it("rolls back only owned workspace records when a Batch binding partially fails", async () => {
    const key = "3".repeat(64);
    const batchSession = agentSessionSchema.parse({
      ...plannedSession(),
      bundle: {
        ...plannedSession().bundle!,
        bundle_digest: key,
        execution_request: {
          input: batchInput(),
          kind: "batch",
        },
      },
    });
    const created: unknown[] = [];
    const deleted: TaskWorkspaceOwnership[] = [];
    const receipts: TaskWorkspaceOwnership[] = [];
    const workspace = new AgentWorkspaceBindingStore({
      clock: { now: () => NOW },
      sessions: { async get() { return batchSession; } },
      workspaces: {
        async createOwned(record) {
          created.push(record);
          const ownership = {} as TaskWorkspaceOwnership;
          receipts.push(ownership);
          return created.length === 3
            ? { error: new Error("workspace_write_failed"), ownership, status: "failed" as const }
            : { ownership, status: "created" as const };
        },
        async deleteIfOwned(ownership) {
          deleted.push(ownership);
          return true;
        },
      },
    });
    workspace.capturePlan({
      agent_session_id: SESSION_ID,
      bundle_digest: key,
      workspace: { display_title: "批量短片", output_policy: "global" },
    });

    await expect(workspace.bindBeforeStart(key, `task_${"2".repeat(26)}`))
      .rejects.toThrow("agent_workspace_binding_failed");

    expect(created).toHaveLength(3);
    expect(deleted).toEqual([...receipts].reverse());
  });

  it.each([0, 1, 2] as const)(
    "sanitizes a Batch workspace failure at index %i and rolls back through that index",
    async (failureIndex) => {
      const key = (failureIndex + 1).toString().repeat(64);
      const session = batchPlannedSession(key);
      const primary = new Error(`/private/tasks/child-${failureIndex}/workspace.json failed`);
      const ownershipLabels = new Map<TaskWorkspaceOwnership, string>();
      const createdTaskIds: string[] = [];
      const deleted: string[] = [];
      const workspace = new AgentWorkspaceBindingStore({
        clock: { now: () => NOW },
        sessions: { async get() { return session; } },
        workspaces: {
          async createOwned(record) {
            createdTaskIds.push(record.task_id);
            const ownership = Object.freeze({}) as TaskWorkspaceOwnership;
            ownershipLabels.set(ownership, record.task_id);
            return createdTaskIds.length - 1 === failureIndex
              ? { error: primary, ownership, status: "failed" as const }
              : { ownership, status: "created" as const };
          },
          async deleteIfOwned(ownership) {
            deleted.push(ownershipLabels.get(ownership)!);
            return true;
          },
        },
      });
      workspace.capturePlan({
        agent_session_id: SESSION_ID,
        bundle_digest: key,
        workspace: { display_title: "批量短片", output_policy: "global" },
      });

      const failure = await captureFailure(
        workspace.bindBeforeStart(key, `task_${"2".repeat(26)}`),
      );

      expect(failure).toMatchObject({
        cause: primary,
        message: "agent_workspace_binding_failed",
      });
      expect(failure.message).not.toContain("/private/tasks");
      expect(failure.stack).toBe("Error: agent_workspace_binding_failed");
      expect(JSON.stringify(failure)).not.toContain("/private/tasks");
      expect(createdTaskIds).toHaveLength(failureIndex + 1);
      expect(deleted).toEqual(createdTaskIds.slice().reverse());
      expect(workspace.ownsRollback(failure)).toBe(false);
    },
  );

  it("rolls back earlier ownerships when a later child fails without ownership", async () => {
    const key = "a".repeat(64);
    const session = batchPlannedSession(key);
    const primary = new Error("preexisting child workspace");
    const labels = new Map<TaskWorkspaceOwnership, string>();
    const attempts: string[] = [];
    const ownedTaskIds: string[] = [];
    let created = 0;
    const workspace = new AgentWorkspaceBindingStore({
      clock: { now: () => NOW },
      sessions: { async get() { return session; } },
      workspaces: {
        async createOwned(record) {
          created += 1;
          if (created === 3) {
            return { error: primary, status: "failed" as const };
          }
          const ownership = Object.freeze({}) as TaskWorkspaceOwnership;
          labels.set(ownership, record.task_id);
          ownedTaskIds.push(record.task_id);
          return { ownership, status: "created" as const };
        },
        async deleteIfOwned(ownership) {
          attempts.push(labels.get(ownership)!);
          return true;
        },
      },
    });
    workspace.capturePlan({
      agent_session_id: SESSION_ID,
      bundle_digest: key,
      workspace: { display_title: "批量短片", output_policy: "global" },
    });

    const failure = await captureFailure(
      workspace.bindBeforeStart(key, `task_${"2".repeat(26)}`),
    );

    expect(failure).toMatchObject({
      cause: primary,
      message: "agent_workspace_binding_failed",
    });
    expect(attempts).toHaveLength(2);
    expect(attempts).toEqual(ownedTaskIds.slice().reverse());
    expect(workspace.ownsRollback(failure)).toBe(false);
  });

  it("retains only retryable cleanup failures and retries the reduced aggregate in reverse", async () => {
    const key = "7".repeat(64);
    const session = batchPlannedSession(key);
    const primary = new Error("workspace create failed");
    const labels = new Map<TaskWorkspaceOwnership, string>();
    const attempts: string[] = [];
    const failures = new Map<string, number>([
      ["root", 1],
      ["child", 2],
      ["leaf", 1],
    ]);
    let created = 0;
    const workspace = new AgentWorkspaceBindingStore({
      clock: { now: () => NOW },
      sessions: { async get() { return session; } },
      workspaces: {
        async createOwned() {
          const label = ["root", "child", "leaf"][created]!;
          created += 1;
          const ownership = Object.freeze({}) as TaskWorkspaceOwnership;
          labels.set(ownership, label);
          return label === "leaf"
            ? { error: primary, ownership, status: "failed" as const }
            : { ownership, status: "created" as const };
        },
        async deleteIfOwned(ownership) {
          const label = labels.get(ownership)!;
          attempts.push(label);
          const remaining = failures.get(label) ?? 0;
          if (remaining === 0) return true;
          failures.set(label, remaining - 1);
          if (label === "leaf") throw new Error("terminal store failure");
          throw new TaskWorkspaceRetryableDeleteError();
        },
      },
    });
    workspace.capturePlan({
      agent_session_id: SESSION_ID,
      bundle_digest: key,
      workspace: { display_title: "批量短片", output_policy: "global" },
    });

    const rollback = await captureFailure(
      workspace.bindBeforeStart(key, `task_${"2".repeat(26)}`),
    );

    expect(rollback).toMatchObject({
      cause: primary,
      message: "agent_workspace_rollback_failed",
    });
    expect(workspace.ownsRollback(rollback)).toBe(true);
    expect(attempts).toEqual(["leaf", "child", "root"]);

    await expect(workspace.retryRollback(rollback)).rejects.toBe(rollback);
    expect(workspace.ownsRollback(rollback)).toBe(true);
    expect(attempts).toEqual(["leaf", "child", "root", "child", "root"]);

    await expect(workspace.retryRollback(rollback)).resolves.toBeUndefined();
    expect(workspace.ownsRollback(rollback)).toBe(false);
    expect(attempts).toEqual([
      "leaf",
      "child",
      "root",
      "child",
      "root",
      "child",
    ]);
    await expect(workspace.retryRollback(rollback))
      .rejects.toThrow("agent_workspace_rollback_unavailable");
  });

  it("rejects cloned, forged, foreign, and overlapping aggregate rollback use", async () => {
    const key = "6".repeat(64);
    const session = batchPlannedSession(key, ["only"]);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const ownership = Object.freeze({}) as TaskWorkspaceOwnership;
    let deletion = 0;
    let pauseRetry = false;
    const dependencies = {
      clock: { now: () => NOW },
      sessions: { async get() { return session; } },
      workspaces: {
        async createOwned() {
          return {
            error: new Error("create failed"),
            ownership,
            status: "failed" as const,
          };
        },
        async deleteIfOwned() {
          deletion += 1;
          if (deletion === 1) throw new TaskWorkspaceRetryableDeleteError();
          if (pauseRetry) {
            entered.resolve();
            await release.promise;
          }
          return true;
        },
      },
    };
    const workspace = new AgentWorkspaceBindingStore(dependencies);
    const foreign = new AgentWorkspaceBindingStore(dependencies);
    workspace.capturePlan({
      agent_session_id: SESSION_ID,
      bundle_digest: key,
      workspace: { display_title: "批量短片", output_policy: "global" },
    });
    const rollback = await captureFailure(
      workspace.bindBeforeStart(key, `task_${"2".repeat(26)}`),
    );

    await expect(workspace.retryRollback(structuredClone(rollback)))
      .rejects.toThrow("agent_workspace_rollback_unavailable");
    await expect(workspace.retryRollback(new Error("forged")))
      .rejects.toThrow("agent_workspace_rollback_unavailable");
    await expect(foreign.retryRollback(rollback))
      .rejects.toThrow("agent_workspace_rollback_unavailable");

    pauseRetry = true;
    const first = workspace.retryRollback(rollback);
    await entered.promise;
    let overlapStatus: "pending" | "fulfilled" | "rejected" = "pending";
    const overlap = workspace.retryRollback(rollback);
    void overlap.then(
      () => { overlapStatus = "fulfilled"; },
      () => { overlapStatus = "rejected"; },
    );
    try {
      await Promise.resolve();
      expect(overlapStatus).toBe("rejected");
      expect(deletion).toBe(2);
    } finally {
      release.resolve();
    }

    await expect(first).resolves.toBeUndefined();
    await expect(overlap).rejects.toThrow("agent_workspace_rollback_unavailable");
    await expect(workspace.retryRollback(rollback))
      .rejects.toThrow("agent_workspace_rollback_unavailable");
    expect(deletion).toBe(2);
  });

  it("discards deletion authority after a binding is fully accepted", async () => {
    const key = "5".repeat(64);
    const session = batchPlannedSession(key, ["only"]);
    const ownership = Object.freeze({}) as TaskWorkspaceOwnership;
    let creates = 0;
    let deletes = 0;
    const workspace = new AgentWorkspaceBindingStore({
      clock: { now: () => NOW },
      sessions: { async get() { return session; } },
      workspaces: {
        async createOwned() {
          creates += 1;
          return { ownership, status: "created" as const };
        },
        async deleteIfOwned() {
          deletes += 1;
          return true;
        },
      },
    });
    workspace.capturePlan({
      agent_session_id: SESSION_ID,
      bundle_digest: key,
      workspace: { display_title: "批量短片", output_policy: "global" },
    });
    const taskId = `task_${"2".repeat(26)}` as const;

    await workspace.bindBeforeStart(key, taskId);
    await workspace.bindBeforeStart(key, taskId);

    expect(creates).toBe(2);
    expect(deletes).toBe(0);
    expect(workspace.ownsRollback(ownership)).toBe(false);
    await expect(workspace.retryRollback(ownership))
      .rejects.toThrow("agent_workspace_rollback_unavailable");
  });

  it("binds the captured workspace to the deterministic task before execution", async () => {
    const effects: string[] = [];
    const bound: Array<{ key: string; taskId: string }> = [];
    const start = new DesktopAgentExecutionStartPort({
      batches: { async start() { effects.push("batch:start"); } },
      tasks: {
        async cancel() {},
        async start(taskId) { effects.push(`task:start:${taskId}`); },
      },
      resourceUsage: {
        async bindBeforeStart(key, taskId) {
          bound.push({ key, taskId });
          effects.push(`usage:bind:${taskId}`);
        },
      },
      workspace: executionWorkspace(
        async (key, taskId) => {
          bound.push({ key, taskId });
          effects.push(`workspace:bind:${taskId}`);
        },
      ),
    });
    const input = createStandardInput({
      mode: "fixed",
      schema_version: 2,
      speech: { mode: "direct", selection: FIXTURE_SELECTION },
      text: "Create one concise scene.",
      text_selection: FIXTURE_SELECTION,
      visual: FIXTURE_SELECTION,
    }, {
      defaultTemplate: templateBundleRefSchema.parse({
        digest: "c".repeat(64),
        id: "onepix.1080x1920.agent",
        version: "1.0.0",
      }),
    });
    const key = "d".repeat(64);

    const first = await start.start({ input, kind: "standard" }, startOptions(key));
    const replay = await start.start({ input, kind: "standard" }, startOptions(key));

    expect(replay).toEqual(first);
    expect(bound).toEqual([
      { key, taskId: first.pipeline_task_id },
      { key, taskId: first.pipeline_task_id },
    ]);
    expect(effects).toEqual([
      `workspace:bind:${first.pipeline_task_id}`,
      `usage:bind:${first.pipeline_task_id}`,
      `task:start:${first.pipeline_task_id}`,
    ]);
  });

  it("maps a single request to exactly one ordinary Task start", async () => {
    const taskCalls: unknown[] = [];
    const batchCalls: unknown[] = [];
    const start = new DesktopAgentExecutionStartPort({
      batches: { async start(request) { batchCalls.push(request); } },
      tasks: {
        async cancel() {},
        async start(taskId, request) { taskCalls.push({ request, taskId }); },
      },
      workspace: executionWorkspace(),
    });
    const input = createStandardInput({
      mode: "fixed",
      schema_version: 2,
      speech: { mode: "direct", selection: FIXTURE_SELECTION },
      text: "Create one concise scene.",
      text_selection: FIXTURE_SELECTION,
      visual: FIXTURE_SELECTION,
    }, {
      defaultTemplate: templateBundleRefSchema.parse({
        digest: "c".repeat(64),
        id: "onepix.1080x1920.agent",
        version: "1.0.0",
      }),
    });
    const request = {
      input,
      kind: "standard",
    } as const satisfies AgentExecutionRequestV1;

    const first = await start.start(request, startOptions("d".repeat(64)));
    const replay = await start.start(request, startOptions("d".repeat(64)));

    expect(first).toEqual(replay);
    expect(taskCalls).toHaveLength(1);
    expect(batchCalls).toHaveLength(0);
    expect(taskCalls[0]).toMatchObject({
      request: { pipeline_id: "standard", pipeline_version: "1.0.0" },
      taskId: first.pipeline_task_id,
    });
  });

  it("maps a Batch request to exactly one bounded Batch start", async () => {
    const taskCalls: unknown[] = [];
    const batchCalls: unknown[] = [];
    const start = new DesktopAgentExecutionStartPort({
      batches: { async start(request) { batchCalls.push(request); } },
      tasks: {
        async cancel() {},
        async start(taskId, request) { taskCalls.push({ request, taskId }); },
      },
      workspace: executionWorkspace(),
    });
    const request = {
      input: {
        configuration: {
          n_scenes: 3,
          speech: { mode: "direct", selection: FIXTURE_SELECTION },
          text_selection: FIXTURE_SELECTION,
          visual: { ...FIXTURE_SELECTION, max_prompt_words: 60, min_prompt_words: 30 },
        },
        schema_version: 2,
        topics: ["first", "second"],
      },
      kind: "batch",
    } as const satisfies AgentExecutionRequestV1;

    const started = await start.start(request, startOptions("e".repeat(64)));

    expect(taskCalls).toHaveLength(0);
    expect(batchCalls).toHaveLength(1);
    expect(batchCalls[0]).toMatchObject({
      batch_id: started.pipeline_task_id,
      child_task_ids: expect.arrayContaining([expect.stringMatching(/^task_/u)]),
      input: request.input,
    });
  });

  it("acknowledges safely bound Task and Batch work before long execution completes", async () => {
    const taskCompletion = Promise.withResolvers<void>();
    const batchCompletion = Promise.withResolvers<void>();
    const start = new DesktopAgentExecutionStartPort({
      batches: {
        start() {
          return { accepted: Promise.resolve(), completion: batchCompletion.promise };
        },
      },
      tasks: {
        async cancel() {},
        start() {
          return { accepted: Promise.resolve(), completion: taskCompletion.promise };
        },
      },
      workspace: executionWorkspace(),
    });
    const standard = createStandardInput({
      mode: "fixed",
      schema_version: 2,
      speech: { mode: "direct", selection: FIXTURE_SELECTION },
      text: "Create one concise scene.",
      text_selection: FIXTURE_SELECTION,
      visual: FIXTURE_SELECTION,
    }, {
      defaultTemplate: templateBundleRefSchema.parse({
        digest: "c".repeat(64),
        id: "onepix.1080x1920.agent",
        version: "1.0.0",
      }),
    });
    const taskStart = start.start(
      { input: standard, kind: "standard" },
      startOptions("1".repeat(64)),
    );
    const batchStart = start.start(
      { input: batchInput(["first"]), kind: "batch" },
      startOptions("2".repeat(64)),
    );
    let taskCompleted = false;
    let batchCompleted = false;
    void taskCompletion.promise.then(() => { taskCompleted = true; });
    void batchCompletion.promise.then(() => { batchCompleted = true; });

    try {
      const accepted = await Promise.all([taskStart, batchStart]);
      expect(accepted).toHaveLength(2);
      expect({ batchCompleted, taskCompleted }).toEqual({
        batchCompleted: false,
        taskCompleted: false,
      });
    } finally {
      taskCompletion.resolve();
      batchCompletion.resolve();
    }
    await Promise.all([taskStart, batchStart]);
  });

  it("propagates pre-accept Task and Batch failures instead of reporting false starts", async () => {
    const failure = new Error("pipeline failed");
    const start = new DesktopAgentExecutionStartPort({
      batches: {
        start() {
          return { accepted: Promise.reject(failure), completion: Promise.reject(failure) };
        },
      },
      tasks: {
        async cancel() {},
        start() {
          return { accepted: Promise.reject(failure), completion: Promise.reject(failure) };
        },
      },
      workspace: executionWorkspace(),
    });
    const standard = createStandardInput({
      mode: "fixed",
      schema_version: 2,
      speech: { mode: "direct", selection: FIXTURE_SELECTION },
      text: "Create one concise scene.",
      text_selection: FIXTURE_SELECTION,
      visual: FIXTURE_SELECTION,
    }, {
      defaultTemplate: templateBundleRefSchema.parse({
        digest: "c".repeat(64),
        id: "onepix.1080x1920.agent",
        version: "1.0.0",
      }),
    });

    await expect(start.start({ input: standard, kind: "standard" }, {
      ...startOptions("7".repeat(64)),
      idempotency_key: "7".repeat(64),
    })).rejects.toBe(failure);
    await expect(start.start({
      input: batchInput(["first"]),
      kind: "batch",
    }, startOptions("8".repeat(64))))
      .rejects.toBe(failure);
  });

  it("keeps post-accept Task and Batch completion failures behind the accepted boundary", async () => {
    const failure = new Error("pipeline failed after acceptance");
    const start = new DesktopAgentExecutionStartPort({
      batches: {
        start() {
          return { accepted: Promise.resolve(), completion: Promise.reject(failure) };
        },
      },
      tasks: {
        async cancel() {},
        start() {
          return { accepted: Promise.resolve(), completion: Promise.reject(failure) };
        },
      },
      workspace: executionWorkspace(),
    });
    const standard = createStandardInput({
      mode: "fixed",
      schema_version: 2,
      speech: { mode: "direct", selection: FIXTURE_SELECTION },
      text: "Create one concise scene.",
      text_selection: FIXTURE_SELECTION,
      visual: FIXTURE_SELECTION,
    }, {
      defaultTemplate: templateBundleRefSchema.parse({
        digest: "c".repeat(64),
        id: "onepix.1080x1920.agent",
        version: "1.0.0",
      }),
    });

    await expect(start.start(
      { input: standard, kind: "standard" },
      startOptions("9".repeat(64)),
    )).resolves.toMatchObject({ pipeline_task_id: expect.stringMatching(/^task_/u) });
    await expect(start.start(
      { input: batchInput(["first"]), kind: "batch" },
      startOptions("a".repeat(64)),
    )).resolves.toMatchObject({ pipeline_task_id: expect.stringMatching(/^task_/u) });
  });

  it("aborts owned Batch work and cancels owned Tasks when disposed", async () => {
    let batchSignal: AbortSignal | undefined;
    const cancelledTaskIds: string[] = [];
    let finishTask!: () => void;
    const pendingTask = new Promise<void>((resolve) => { finishTask = resolve; });
    const start = new DesktopAgentExecutionStartPort({
      batches: {
        start(_request, signal) {
          batchSignal = signal;
          return new Promise<void>((resolve) => {
            signal.addEventListener("abort", () => resolve(), { once: true });
          });
        },
      },
      tasks: {
        async cancel(taskId) {
          cancelledTaskIds.push(taskId);
          finishTask();
        },
        start() { return pendingTask; },
      },
      workspace: executionWorkspace(),
    });
    const standard = createStandardInput({
      mode: "fixed",
      schema_version: 2,
      speech: { mode: "direct", selection: FIXTURE_SELECTION },
      text: "Create one concise scene.",
      text_selection: FIXTURE_SELECTION,
      visual: FIXTURE_SELECTION,
    }, {
      defaultTemplate: templateBundleRefSchema.parse({
        digest: "c".repeat(64),
        id: "onepix.1080x1920.agent",
        version: "1.0.0",
      }),
    });
    const taskStart = start.start({ input: standard, kind: "standard" }, {
      ...startOptions("a".repeat(64)),
      idempotency_key: "a".repeat(64),
    });
    const batchStart = start.start({
      input: {
        configuration: {
          n_scenes: 3,
          speech: { mode: "direct", selection: FIXTURE_SELECTION },
          text_selection: FIXTURE_SELECTION,
          visual: { ...FIXTURE_SELECTION, max_prompt_words: 60, min_prompt_words: 30 },
        },
        schema_version: 2,
        topics: ["first"],
      },
      kind: "batch",
    }, startOptions("b".repeat(64)));
    await Promise.resolve();

    start.dispose();

    const task = await taskStart;
    await batchStart;
    expect(batchSignal?.aborted).toBe(true);
    expect(cancelledTaskIds).toEqual([task.pipeline_task_id]);
    await expect(start.start({ input: standard, kind: "standard" }, {
      ...startOptions("f".repeat(64)),
      idempotency_key: "f".repeat(64),
    })).rejects.toThrow("agent_start_disposed");
  });
});

describe("AgentUtilityService", () => {
  it("replaces renderer Harness input with the central default before planning persistence", async () => {
    const plannedGoals: unknown[] = [];
    let defaultCalls = 0;
    const service = new AgentUtilityService({
      clock: { now: () => NOW },
      coordinator: {
        async approveAndStart() { return internalSession("failed"); },
        async cancel() { return internalSession("cancelled"); },
        dispose() {},
        async plan(request) {
          plannedGoals.push(request);
          return agentSessionSchema.parse({
            ...internalSession(),
            error: {
              capability: "speech",
              code: "execution_model_unavailable",
              retryable: false,
            },
            goal_request: request,
            revision: 3,
            status: "failed",
          });
        },
        async reject() { return internalSession("rejected"); },
        async replay() { throw new Error("not used"); },
      },
      documents: { async deleteDocument() { return true; } },
      execution: { dispose() {} },
      nextOwnerToken: () => OWNER_TOKEN,
      publish() {},
      runtime: {
        async availability() {
          return {
            available: true,
            capability_defaults: {},
            capability_catalog: FIXTURE_CAPABILITY_CATALOG,
          } as const;
        },
        async managedToolDefaults() {
          defaultCalls += 1;
          return defaultCalls === 1
            ? { max_calls: 2, tools: ["web_search"] as const }
            : undefined;
        },
      },
      sessions: {
        async get() { return undefined; },
        async list() { return []; },
        async save() { return true; },
      },
      workspace: { capturePlan() {} },
    });
    const rendererGoal = agentGoalRequestSchema.parse({
      ...GOAL,
      managed_tools: { max_calls: 1, tools: ["code_interpreter"] },
    });
    const command = (requestId: string) => utilityCommandSchema.parse({
      request: {
        request: rendererGoal,
        workspace: { display_title: "新任务", output_policy: "global" },
      },
      request_id: requestId,
      schema_version: 1,
      timestamp: NOW,
      type: "agent.plan",
    });

    await service.handle(command("agent_request_central_harness"));
    await service.handle(command("agent_request_no_harness"));

    expect(plannedGoals[0]).toEqual({
      ...GOAL,
      managed_tools: { max_calls: 2, tools: ["web_search"] },
    });
    expect(plannedGoals[1]).toEqual(GOAL);
  });

  it("distinguishes a missing legacy activity journal from storage failure", async () => {
    const journal = new AgentActivityJournal({
      clock: { now: () => NOW },
      publish() {},
      store: {
        async append() { throw new Error("not used"); },
        async get() { return undefined; },
        async interruptOpen() { return undefined; },
      },
    });

    await expect(journal.snapshot(SESSION_ID)).resolves.toEqual({
      agent_session_id: SESSION_ID,
      record_status: "missing",
    });
  });

  it("persists Agent activity before publishing and exposes bounded unavailable state", async () => {
    const effects: string[] = [];
    let snapshot = agentActivitySnapshotSchema.parse({
      activities: [],
      agent_session_id: SESSION_ID,
      last_sequence: 0,
      schema_version: 1,
    });
    let failWrites = false;
    const journal = new AgentActivityJournal({
      clock: { now: () => NOW },
      publish(event) {
        effects.push(`publish:${event.type}`);
      },
      store: {
        async append(event) {
          effects.push(`persist:${event.status}`);
          if (failWrites) throw new Error("storage_failed");
          snapshot = agentActivitySnapshotSchema.parse({
            activities: [event],
            agent_session_id: event.agent_session_id,
            last_sequence: event.sequence,
            schema_version: 1,
          });
          return snapshot;
        },
        async get() { return snapshot; },
        async interruptOpen() { return snapshot; },
      },
    });

    await journal.record({
      activity_id: `${SESSION_ID}.plan_generation`,
      agent_session_id: SESSION_ID,
      kind: "plan_generation",
      status: "running",
    });

    expect(effects).toEqual(["persist:running", "publish:agent.activity"]);
    await expect(journal.snapshot(SESSION_ID)).resolves.toEqual({
      record_status: "available",
      snapshot,
    });

    failWrites = true;
    await expect(journal.record({
      activity_id: `${SESSION_ID}.plan_generation`,
      agent_session_id: SESSION_ID,
      detail: { request_count: 1 },
      kind: "plan_generation",
      status: "completed",
    })).rejects.toThrow("storage_failed");
    await expect(journal.snapshot(SESSION_ID)).resolves.toEqual({
      agent_session_id: SESSION_ID,
      record_status: "unavailable",
    });
    expect(effects).toEqual([
      "persist:running",
      "publish:agent.activity",
      "persist:completed",
      "publish:agent.activity-unavailable",
    ]);
  });

  it("keeps the sequence monotonic when an older snapshot read finishes after a write", async () => {
    const oldSnapshot = agentActivitySnapshotSchema.parse({
      activities: [{
        activity_id: `${SESSION_ID}.request_resolution`,
        agent_session_id: SESSION_ID,
        detail: {
          pipeline: { id: "standard", version: "1.0.0" },
          target_artifact_count: 1,
        },
        kind: "request_resolution",
        schema_version: 1,
        sequence: 1,
        status: "completed",
        timestamp: NOW,
      }],
      agent_session_id: SESSION_ID,
      last_sequence: 1,
      schema_version: 1,
    });
    let resolveOldRead!: (snapshot: typeof oldSnapshot) => void;
    const oldRead = new Promise<typeof oldSnapshot>((resolve) => { resolveOldRead = resolve; });
    let reads = 0;
    const appended: number[] = [];
    const journal = new AgentActivityJournal({
      clock: { now: () => NOW },
      publish() {},
      store: {
        async append(event) {
          appended.push(event.sequence);
          return agentActivitySnapshotSchema.parse({
            activities: [event],
            agent_session_id: SESSION_ID,
            last_sequence: event.sequence,
            schema_version: 1,
          });
        },
        async get() {
          reads += 1;
          return reads === 1 ? oldRead : oldSnapshot;
        },
        async interruptOpen() { return oldSnapshot; },
      },
    });

    const staleRead = journal.snapshot(SESSION_ID);
    await journal.record({
      activity_id: `${SESSION_ID}.plan_generation`,
      agent_session_id: SESSION_ID,
      kind: "plan_generation",
      status: "running",
    });
    resolveOldRead(oldSnapshot);
    await staleRead;
    await journal.record({
      activity_id: `${SESSION_ID}.plan_validation`,
      agent_session_id: SESSION_ID,
      kind: "plan_validation",
      status: "running",
    });

    expect(appended).toEqual([2, 3]);
  });

  it("does not mark a persisted journal unavailable when live publication fails", async () => {
    let snapshot = agentActivitySnapshotSchema.parse({
      activities: [],
      agent_session_id: SESSION_ID,
      last_sequence: 0,
      schema_version: 1,
    });
    const journal = new AgentActivityJournal({
      clock: { now: () => NOW },
      publish() { throw new Error("renderer_detached"); },
      store: {
        async append(event) {
          snapshot = agentActivitySnapshotSchema.parse({
            activities: [event],
            agent_session_id: SESSION_ID,
            last_sequence: event.sequence,
            schema_version: 1,
          });
          return snapshot;
        },
        async get() { return snapshot; },
        async interruptOpen() { return snapshot; },
      },
    });

    await expect(journal.record({
      activity_id: `${SESSION_ID}.plan_generation`,
      agent_session_id: SESSION_ID,
      kind: "plan_generation",
      status: "running",
    })).resolves.toBeUndefined();
    await expect(journal.snapshot(SESSION_ID)).resolves.toMatchObject({
      record_status: "available",
      snapshot: { last_sequence: 1 },
    });
  });

  it("recovers activity snapshots and resolves them only by authoritative task ID", async () => {
    const taskId = "task_agent_started";
    const started = agentSessionSchema.parse({
      ...reviewedSession("fixture"),
      pipeline_task_id: taskId,
      revision: 5,
      status: "started",
    });
    const snapshot = agentActivitySnapshotSchema.parse({
      activities: [{
        activity_id: `${SESSION_ID}.task_start`,
        agent_session_id: SESSION_ID,
        detail: { pipeline_task_id: taskId },
        kind: "task_start",
        schema_version: 1,
        sequence: 1,
        status: "completed",
        timestamp: NOW,
      }],
      agent_session_id: SESSION_ID,
      last_sequence: 1,
      schema_version: 1,
    });
    const interrupted: string[] = [];
    const events: UtilityEvent[] = [];
    const service = new AgentUtilityService({
      activities: {
        async interruptSessions(sessionIds) { interrupted.push(...sessionIds); },
        async snapshot(agentSessionId) {
          expect(agentSessionId).toBe(SESSION_ID);
          return { record_status: "available" as const, snapshot };
        },
      },
      clock: { now: () => NOW },
      coordinator: {
        async approveAndStart() { return started; },
        async cancel() { return started; },
        dispose() {},
        async plan() { return started; },
        async reject() { return started; },
        async replay() { throw new Error("terminal sessions are not replayed"); },
      },
      documents: { async deleteDocument() { return true; } },
      execution: { dispose() {} },
      nextOwnerToken: () => OWNER_TOKEN,
      publish(event) { events.push(utilityEventSchema.parse(event)); },
      runtime: {
        async availability() {
          return {
            available: true,
            capability_defaults: {},
            capability_catalog: FIXTURE_CAPABILITY_CATALOG,
          } as const;
        },
      },
      sessions: {
        async get() { return started; },
        async list() { return [started]; },
        async save() { return true; },
      },
      workspace: { capturePlan() {} },
    });

    await service.initialize();
    await service.handle(utilityCommandSchema.parse({
      request_id: "agent_current_activity",
      schema_version: 1,
      timestamp: NOW,
      type: "agent.current",
    }));
    await service.handle(utilityCommandSchema.parse({
      request_id: "agent_activity_for_task",
      schema_version: 1,
      task_id: taskId,
      timestamp: NOW,
      type: "agent.activity-for-task",
    }));
    await service.handle(utilityCommandSchema.parse({
      request_id: "agent_activity_for_unknown_task",
      schema_version: 1,
      task_id: "task_unknown",
      timestamp: NOW,
      type: "agent.activity-for-task",
    }));

    expect(interrupted).toEqual([SESSION_ID]);
    expect(events[0]).toMatchObject({
      current: { activity: { record_status: "available", snapshot } },
      type: "agent.current",
    });
    expect(events[1]).toMatchObject({
      activity: { record_status: "available", snapshot },
      type: "agent.activity-for-task",
    });
    expect(events[2]).toMatchObject({
      activity: null,
      type: "agent.activity-for-task",
    });
  });

  it("returns a capability-specific failed planning session to the initiating request", async () => {
    const failed = agentSessionSchema.parse({
      agent_session_id: SESSION_ID,
      created_at: NOW,
      error: {
        capability: "speech",
        code: "execution_model_unavailable",
        retryable: false,
      },
      goal_request: GOAL,
      revision: 3,
      schema_version: 1,
      status: "failed",
      updated_at: NOW,
    });
    const discarded: string[] = [];
    const events: UtilityEvent[] = [];
    const service = new AgentUtilityService({
      clock: { now: () => NOW },
      coordinator: {
        async approveAndStart() { return failed; },
        async cancel() { return failed; },
        dispose() {},
        async plan() { return failed; },
        async reject() { return failed; },
        async replay() { throw new Error("not used"); },
      },
      documents: { async deleteDocument() { return true; } },
      execution: { dispose() {} },
      nextOwnerToken: () => OWNER_TOKEN,
      publish(event) { events.push(utilityEventSchema.parse(event)); },
      resourceUsage: {
        capturePlan() { throw new Error("failed plans must not be captured"); },
        discard(agentSessionId) { discarded.push(agentSessionId); },
        dispose() {},
        finishPlanning() {},
      },
      runtime: {
        async availability() {
          return {
            available: true,
            capability_defaults: {},
            capability_catalog: FIXTURE_CAPABILITY_CATALOG,
          } as const;
        },
      },
      sessions: {
        async get() { return failed; },
        async list() { return [failed]; },
        async save() { return true; },
      },
      workspace: {
        capturePlan() { throw new Error("failed plans must not bind a workspace"); },
      },
    });

    await service.handle(utilityCommandSchema.parse({
      request: {
        request: GOAL,
        workspace: { display_title: "新任务", output_policy: "global" },
      },
      request_id: "agent_request_capability_failure",
      schema_version: 1,
      timestamp: NOW,
      type: "agent.plan",
    }));

    expect(discarded).toEqual([SESSION_ID]);
    expect(events).toEqual([expect.objectContaining({
      event: expect.objectContaining({
        session: expect.objectContaining({
          error: {
            capability: "speech",
            code: "execution_model_unavailable",
            retryable: false,
          },
          status: "failed",
        }),
      }),
      request_id: "agent_request_capability_failure",
      type: "agent.status",
    })]);
  });

  it("captures the immutable workspace beside the successful plan bundle", async () => {
    const captures: unknown[] = [];
    const usageCaptures: unknown[] = [];
    const usageEffects: string[] = [];
    const events: UtilityEvent[] = [];
    const session = plannedSession();
    const workspace = {
      display_title: "春季新品短片",
      output_policy: "project" as const,
      project_id: `project_${"a".repeat(26)}`,
    };
    let service: AgentUtilityService;
    service = new AgentUtilityService({
      clock: { now: () => NOW },
      coordinator: {
        async approveAndStart() { return session; },
        async cancel() { return internalSession("cancelled"); },
        dispose() {},
        async plan(request) {
          expect(request).toEqual(GOAL);
          service.publishTransition(session);
          return session;
        },
        async reject() { return internalSession("rejected"); },
        async replay() { throw new Error("not used"); },
      },
      documents: { async deleteDocument() { return true; } },
      execution: { dispose() {} },
      nextOwnerToken: () => OWNER_TOKEN,
      publish(event) { events.push(utilityEventSchema.parse(event)); },
      resourceUsage: {
        capturePlan(agentSessionId, bundleDigest) {
          usageEffects.push("capture");
          usageCaptures.push({ agentSessionId, bundleDigest });
        },
        discard() {},
        dispose() {},
        finishPlanning(agentSessionId) {
          expect(agentSessionId).toBe(SESSION_ID);
          usageEffects.push("finish");
        },
      },
      renderStyles: {
        async propose(request, snapshot) {
          expect(request).toEqual({ instruction: "查询样式" });
          expect(snapshot).toEqual({ builtins: [], managed: [], schema_version: 2 });
          return {
            explanation: "当前没有自定义样式",
            kind: "query" as const,
            matches: [],
          };
        },
      },
      runtime: {
        async availability() {
          return {
            available: true,
            capability_defaults: {},
            capability_catalog: FIXTURE_CAPABILITY_CATALOG,
          } as const;
        },
      },
      sessions: {
        async get() { return session; },
        async list() { return []; },
        async save() { return true; },
      },
      workspace: {
        capturePlan(binding) { captures.push(binding); },
      },
    });

    await service.handle(utilityCommandSchema.parse({
      request: { request: GOAL, workspace },
      request_id: "agent_request_plan_project",
      schema_version: 1,
      timestamp: NOW,
      type: "agent.plan",
    }));

    expect(captures).toEqual([{
      agent_session_id: SESSION_ID,
      bundle_digest: "d".repeat(64),
      workspace,
    }]);
    expect(usageCaptures).toEqual([{
      agentSessionId: SESSION_ID,
      bundleDigest: "d".repeat(64),
    }]);
    expect(usageEffects).toEqual(["finish", "capture"]);
    expect(events.at(-1)).toMatchObject({ type: "agent.status" });

    await service.handle(utilityCommandSchema.parse({
      request: { instruction: "查询样式" },
      request_id: "agent_request_render_style",
      schema_version: 1,
      snapshot: { builtins: [], managed: [], schema_version: 2 },
      timestamp: NOW,
      type: "agent.render-style-propose",
    }));
    expect(events.at(-1)).toMatchObject({
      proposal: { kind: "query", matches: [] },
      request_id: "agent_request_render_style",
      type: "agent.render-style-proposed",
    });
  });

  it("persists a safe stale-context failure when a recovered plan cannot bind its workspace", async () => {
    const session = plannedSession();
    const saved: AgentSessionV1[] = [];
    const service = new AgentUtilityService({
      clock: { now: () => NOW },
      coordinator: {
        async approveAndStart() { return session; },
        async cancel() { return internalSession("cancelled"); },
        dispose() {},
        async plan() { return session; },
        async reject() { return internalSession("rejected"); },
        async replay() { return session.bundle! as never; },
      },
      documents: { async deleteDocument() { return true; } },
      execution: { dispose() {} },
      nextOwnerToken: () => OWNER_TOKEN,
      publish() {},
      runtime: {
        async availability() {
          return {
            available: true,
            capability_defaults: {},
            capability_catalog: FIXTURE_CAPABILITY_CATALOG,
          } as const;
        },
      },
      sessions: {
        async get() { return session; },
        async list() { return [session]; },
        async save(next) { saved.push(next); return true; },
      },
      workspace: { capturePlan() {} },
    });

    const recovered = await service.initialize();

    expect(recovered[0]).toMatchObject({
      retryable: false,
      session: {
        error: {
          code: "stale_context",
          diagnostic: {
            reason: "stale_context",
            schema_version: 1,
            stage: "session_recovery",
          },
          retryable: false,
        },
        status: "failed",
      },
      status: "failed",
    });
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      error: {
        code: "stale_context",
        diagnostic: {
          reason: "stale_context",
          schema_version: 1,
          stage: "session_recovery",
        },
        retryable: false,
      },
      status: "failed",
    });
  });

  it("fails closed before planning when the Provider is unavailable", async () => {
    let planCalls = 0;
    const events: UtilityEvent[] = [];
    const service = new AgentUtilityService({
      clock: { now: () => NOW },
      coordinator: {
        async approveAndStart() { return internalSession(); },
        async cancel() { return internalSession("cancelled"); },
        dispose() {},
        async plan() { planCalls += 1; return internalSession(); },
        async reject() { return internalSession("rejected"); },
        async replay() { throw new Error("not used"); },
      },
      documents: { async deleteDocument() { return true; } },
      execution: { dispose() {} },
      nextOwnerToken: () => OWNER_TOKEN,
      publish(event) { events.push(utilityEventSchema.parse(event)); },
      runtime: {
        async availability() {
          return { available: false, reason: "provider_unavailable" } as const;
        },
      },
      sessions: {
        async get() { return undefined; },
        async list() { return []; },
        async save() { return true; },
      },
      workspace: { capturePlan() {} },
    });

    await service.handle(utilityCommandSchema.parse({
      request: {
        request: GOAL,
        workspace: { display_title: "新任务", output_policy: "global" },
      },
      request_id: "agent_request_plan",
      schema_version: 1,
      timestamp: NOW,
      type: "agent.plan",
    }));

    expect(planCalls).toBe(0);
    expect(events).toEqual([expect.objectContaining({
      error: { code: "unavailable", retryable: true },
      type: "agent.failed",
    })]);
  });

  it("rejects approval server-side when the reviewed exact profiles leave the catalog", async () => {
    const reviewed = reviewedSession("fixture");
    const summary = projectAgentSessionView(reviewed, OWNER_TOKEN).plan!;
    let approvalCalls = 0;
    const events: UtilityEvent[] = [];
    const service = new AgentUtilityService({
      clock: { now: () => NOW },
      coordinator: {
        async approveAndStart() { approvalCalls += 1; return reviewed; },
        async cancel() { return reviewed; },
        dispose() {},
        async plan() { return reviewed; },
        async reject() { return reviewed; },
        async replay() { throw new Error("not used"); },
      },
      documents: { async deleteDocument() { return true; } },
      execution: { dispose() {} },
      nextOwnerToken: () => OWNER_TOKEN,
      publish(event) { events.push(utilityEventSchema.parse(event)); },
      runtime: {
        async availability() {
          return {
            available: true,
            capability_defaults: {},
            capability_catalog: [{
              ...FIXTURE_CAPABILITY_CATALOG[0],
              alias: "Staging",
              profile_id: "provider_profile_00000000000000000000000005",
            }],
          } as const;
        },
      },
      sessions: {
        async get() { return reviewed; },
        async list() { return [reviewed]; },
        async save() { return true; },
      },
      workspace: { capturePlan() {} },
    });

    await service.handle(utilityCommandSchema.parse({
      decision: {
        agent_session_id: reviewed.agent_session_id,
        approval_id: `approval-${summary.plan_id}-${String(reviewed.revision)}`,
        budget: summary.budget,
        bundle_digest: summary.bundle_digest,
        context_digest: summary.context_digest,
        decision: "approved",
        owner_token: OWNER_TOKEN,
        plan_id: summary.plan_id,
        schema_version: 1,
      },
      request_id: "agent_request_approve_drifted",
      schema_version: 1,
      timestamp: NOW,
      type: "agent.approve-and-start",
    }));

    expect(approvalCalls).toBe(0);
    expect(events).toEqual([expect.objectContaining({
      error: { code: "unavailable", retryable: true },
      type: "agent.failed",
    })]);
  });

  it("keeps a reviewed Standard video visual available without requiring image capability", async () => {
    const reviewed = reviewedSession("fixture");
    const summary = projectAgentSessionView(reviewed, OWNER_TOKEN).plan!;
    let approvalCalls = 0;
    const events: UtilityEvent[] = [];
    const service = new AgentUtilityService({
      clock: { now: () => NOW },
      coordinator: {
        async approveAndStart() { approvalCalls += 1; return reviewed; },
        async cancel() { return reviewed; },
        dispose() {},
        async plan() { return reviewed; },
        async reject() { return reviewed; },
        async replay() { throw new Error("not used"); },
      },
      documents: { async deleteDocument() { return true; } },
      execution: { dispose() {} },
      nextOwnerToken: () => OWNER_TOKEN,
      publish(event) { events.push(utilityEventSchema.parse(event)); },
      runtime: {
        async availability() {
          return {
            available: true,
            capability_defaults: {},
            capability_catalog: [{
              ...FIXTURE_CAPABILITY_CATALOG[0],
              capabilities: ["speech", "text", "video"],
            }],
          } as const;
        },
      },
      sessions: {
        async get() { return reviewed; },
        async list() { return [reviewed]; },
        async save() { return true; },
      },
      workspace: { capturePlan() {} },
    });

    await service.handle(utilityCommandSchema.parse({
      decision: {
        agent_session_id: reviewed.agent_session_id,
        approval_id: `approval-${summary.plan_id}-${String(reviewed.revision)}`,
        budget: summary.budget,
        bundle_digest: summary.bundle_digest,
        context_digest: summary.context_digest,
        decision: "approved",
        owner_token: OWNER_TOKEN,
        plan_id: summary.plan_id,
        schema_version: 1,
      },
      request_id: "agent_request_approve_video_visual",
      schema_version: 1,
      timestamp: NOW,
      type: "agent.approve-and-start",
    }));

    expect(approvalCalls).toBe(1);
    expect(events.at(-1)).toMatchObject({ type: "agent.status" });
  });

  it("blocks approval before start when a reviewed execution candidate loses every required capability", async () => {
    const reviewed = reviewedSession("fixture");
    const summary = projectAgentSessionView(reviewed, OWNER_TOKEN).plan!;
    let approvalCalls = 0;
    const events: UtilityEvent[] = [];
    const service = new AgentUtilityService({
      clock: { now: () => NOW },
      coordinator: {
        async approveAndStart() { approvalCalls += 1; return reviewed; },
        async cancel() { return reviewed; }, dispose() {}, async plan() { return reviewed; },
        async reject() { return reviewed; }, async replay() { throw new Error("not used"); },
      },
      documents: { async deleteDocument() { return true; } }, execution: { dispose() {} },
      nextOwnerToken: () => OWNER_TOKEN, publish(event) { events.push(utilityEventSchema.parse(event)); },
      runtime: { async availability() { return {
        available: true, capability_defaults: {}, capability_catalog: [{
          ...FIXTURE_CAPABILITY_CATALOG[0], capabilities: ["speech", "text"],
        }],
      } as const; } },
      sessions: { async get() { return reviewed; }, async list() { return [reviewed]; }, async save() { return true; } },
      workspace: { capturePlan() {} },
    });

    await service.handle(utilityCommandSchema.parse({
      decision: {
        agent_session_id: reviewed.agent_session_id,
        approval_id: `approval-${summary.plan_id}-${String(reviewed.revision)}`,
        budget: summary.budget, bundle_digest: summary.bundle_digest,
        context_digest: summary.context_digest, decision: "approved", owner_token: OWNER_TOKEN,
        plan_id: summary.plan_id, schema_version: 1,
      },
      request_id: "agent_request_approve_capability_drift", schema_version: 1,
      timestamp: NOW, type: "agent.approve-and-start",
    }));

    expect(approvalCalls).toBe(0);
    expect(events).toEqual([expect.objectContaining({
      error: { code: "unavailable", retryable: true }, type: "agent.failed",
    })]);
    expect(JSON.stringify(events)).not.toContain("agent_provider_unavailable");
  });

  it("projects the exact goal but no goal request, execution request, paths, or raw output", () => {
    const exactGoal = "  Create a deterministic fixture video.  ";
    const projected = projectAgentSessionView(agentSessionSchema.parse({
      ...internalSession(),
      goal_request: { ...GOAL, goal: exactGoal },
    }), OWNER_TOKEN);
    expect(agentStatusEventSchema.parse({
      schema_version: 1,
      sequence: 0,
      session: projected,
      timestamp: NOW,
    }).session).toEqual(projected);
    expect(projected.goal).toBe(exactGoal);
    const serialized = JSON.stringify(projected);
    expect(serialized).not.toContain("goal_request");
    expect(serialized).not.toContain("execution_request");
    expect(serialized).not.toContain("raw_model_output");
  });

  it("projects only requested exact Skill references for renderer recovery", () => {
    const selectedSkills = [
      { id: "brand-tone", version: "1.2.0" },
      { id: "shot-rhythm", version: "2.0.0" },
    ] as const;
    const session = agentSessionSchema.parse({
      ...internalSession(),
      goal_request: { ...GOAL, selected_skills: selectedSkills },
    });

    const projected = projectAgentSessionView(session, OWNER_TOKEN);

    expect(projected.selected_skills).toEqual(selectedSkills);
    expect(JSON.stringify(projected)).not.toContain("goal_request");
  });

  it("projects the execution kind and only the Batch topics needed by Renderer routing", () => {
    const projected = projectAgentSessionView(
      batchPlannedSession("b".repeat(64), ["first", "second"]),
      OWNER_TOKEN,
    );

    expect(projected.plan?.execution).toEqual({
      kind: "batch",
      topics: ["first", "second"],
    });
    expect(JSON.stringify(projected)).not.toContain("execution_request");
    expect(JSON.stringify(projected)).not.toContain("text_selection");
  });

  it("projects a reviewed slash-delimited model identity without exposing the request", () => {
    const projected = projectAgentSessionView(reviewedSession("org/model-name"), OWNER_TOKEN);

    expect(projected.plan?.capability_selections).toEqual([
      { ...FIXTURE_SELECTION, model_id: "org/model-name", purpose: "text" },
      { ...FIXTURE_SELECTION, model_id: "org/model-name", purpose: "speech" },
      { ...FIXTURE_SELECTION, model_id: "org/model-name", purpose: "visual" },
    ]);
    expect(JSON.stringify(projected)).not.toContain("execution_request");
  });

  it("removes every chunk through the document-level store contract", async () => {
    const removed: string[] = [];
    const events: UtilityEvent[] = [];
    const service = new AgentUtilityService({
      clock: { now: () => NOW },
      coordinator: {
        async approveAndStart() { return internalSession(); },
        async cancel() { return internalSession("cancelled"); },
        dispose() {},
        async plan() { return internalSession(); },
        async reject() { return internalSession("rejected"); },
        async replay() { throw new Error("not used"); },
      },
      documents: {
        async deleteDocument(documentId: string) {
          removed.push(documentId);
          return true;
        },
      },
      execution: { dispose() {} },
      nextOwnerToken: () => OWNER_TOKEN,
      publish(event) { events.push(utilityEventSchema.parse(event)); },
      runtime: {
        async availability() {
          return {
            available: true,
            capability_defaults: {},
            capability_catalog: FIXTURE_CAPABILITY_CATALOG,
          } as const;
        },
      },
      sessions: {
        async get() { return undefined; },
        async list() { return []; },
        async save() { return true; },
      },
      workspace: { capturePlan() {} },
    });

    await service.handle(utilityCommandSchema.parse({
      request: { document_id: "agent-document" },
      request_id: "agent_request_remove_document",
      schema_version: 1,
      timestamp: NOW,
      type: "agent.document-remove",
    }));

    expect(removed).toEqual(["agent-document"]);
    expect(events).toEqual([expect.objectContaining({
      document_id: "agent-document",
      type: "agent.document-removed",
    })]);
  });
});

describe("DesktopAgentPlanningPreparer", () => {
  it("records resolved request and reviewed planning model milestones", async () => {
    const activities: unknown[] = [];
    const preparer = new DesktopAgentPlanningPreparer({
      activities: {
        async record(activity) { activities.push(activity); },
      },
      context: {
        async assemble() {
          return {
            context: { agent_session_id: SESSION_ID } as never,
            report: EMPTY_ASSEMBLY_REPORT,
            serialized_context: "{}",
          };
        },
      },
      pipelines: [{ id: "standard", version: "1.0.0" }],
      promptDigest: "c".repeat(64),
      runtime: {
        async selection() {
          return {
            capability_catalog: FIXTURE_CAPABILITY_CATALOG.map((entry) => ({
              ...entry,
              model_display_name: "org/fixture",
              provider_display_name: "C:\\providers\\reviewed",
            })) as never,
            model_digest: "d".repeat(64),
            model_id: "fixture",
            planning_model_digest: "d".repeat(64),
            profile_id: "provider_profile_00000000000000000000000000",
            provider_id: "deterministic",
            resolved_model_policy: {
              execution: {},
              planning: FIXTURE_SELECTION,
              schema_version: 1,
            },
            snapshot_id: "provider_snapshot_fixture",
          };
        },
      },
      toolMetadata: [],
    });

    const prepared = await preparer.prepare(agentGoalRequestSchema.parse(GOAL), SESSION_ID);

    expect(activities).toEqual([
      expect.objectContaining({ kind: "request_resolution", status: "running" }),
      expect.objectContaining({
        detail: {
          pipeline: { id: "standard", version: "1.0.0" },
          target_artifact_count: 1,
        },
        kind: "request_resolution",
        status: "completed",
      }),
      expect.objectContaining({ kind: "model_selection", status: "running" }),
      expect.objectContaining({
        detail: {
          model_display_name: "Configured model",
          provider_display_name: "Configured provider",
        },
        kind: "model_selection",
        status: "completed",
      }),
    ]);
    expect(prepared.context_report).toBe(EMPTY_ASSEMBLY_REPORT);
  });

  it("projects only actual managed Tool trace entries into safe activities", async () => {
    const activities: unknown[] = [];
    let trace: { record(value: unknown): Promise<void> | void } | undefined;
    let resolvedSkills: unknown;
    const selection = {
      capability_catalog: FIXTURE_CAPABILITY_CATALOG,
      model_digest: "d".repeat(64),
      model_id: "fixture",
      planning_model_digest: "d".repeat(64),
      profile_id: "provider_profile_00000000000000000000000000",
      provider_id: "deterministic",
      resolved_model_policy: {
        execution: {},
        planning: FIXTURE_SELECTION,
        schema_version: 1 as const,
      },
      snapshot_id: "provider_snapshot_fixture",
    };
    const preparer = new DesktopAgentPlanningPreparer({
      activities: {
        async record(activity) { activities.push(activity); },
      },
      context: {
        async assemble(input) {
          resolvedSkills = input.selected_skills;
          return {
            context: { agent_session_id: SESSION_ID } as never,
            report: EMPTY_ASSEMBLY_REPORT,
            serialized_context: "{}",
          };
        },
      },
      pipelines: [{ id: "standard", version: "1.0.0" }],
      promptDigest: "c".repeat(64),
      runtime: {
        async beginPlanning(_overrides, planningTrace?: typeof trace) {
          trace = planningTrace;
          return {
            ...selection,
            release() {},
            runtime: {
              async plan() { return { reason: "agent_disabled", status: "disabled" }; },
            },
          };
        },
        async selection() { return selection; },
      },
      toolMetadata: [],
    });

    await preparer.prepare(agentGoalRequestSchema.parse({
      ...GOAL,
      managed_tools: { max_calls: 2, tools: ["web_search"] },
    }), SESSION_ID);
    expect(resolvedSkills).toEqual([
      { id: "script-to-video", version: "1.0.0" },
      { id: "batch", version: "1.0.0" },
      { id: "workspace-authoring", version: "1.0.0" },
      { id: "web-research", version: "1.0.0" },
      { id: "browser-research", version: "1.0.0" },
      { id: "research-synthesis", version: "1.0.0" },
      { id: "screenplay-writing", version: "1.0.0" },
      { id: "video-production-planning", version: "1.0.0" },
    ]);
    const beforeTrace = activities.length;
    await trace?.record({
      duration_ms: 50,
      input_tokens: 10,
      managed_tool_trace: [{
        citations: [{ title: "C:\\sources\\reviewed.md", url: "https://example.com/source" }],
        elapsed_ms: 25,
        result_count: 2,
        status: "completed",
        tool: "web_search",
      }],
      model_id: "fixture",
      output_tokens: 5,
      prompt_version: "1.0.0",
      requests: 1,
      schema_version: 1,
      status: "success",
      total_tokens: 15,
    });
    await trace?.record({
      duration_ms: 10,
      input_tokens: 1,
      model_id: "fixture",
      output_tokens: 1,
      prompt_version: "1.0.0",
      requests: 1,
      schema_version: 1,
      status: "success",
      total_tokens: 2,
    });

    expect(activities.slice(beforeTrace)).toEqual([
      expect.objectContaining({
        kind: "managed_tool_invocation",
        status: "running",
      }),
      expect.objectContaining({
        detail: {
          citations: [{ title: "Managed source", url: "https://example.com/source" }],
          elapsed_ms: 25,
          result_count: 2,
          tool: "web_search",
        },
        kind: "managed_tool_invocation",
        status: "completed",
      }),
    ]);
  });

  it("selects an enabled external-search Skill without relying on model-managed tools", async () => {
    let resolvedSkills: unknown;
    const preparer = new DesktopAgentPlanningPreparer({
      context: {
        async assemble(input) {
          resolvedSkills = input.selected_skills;
          return {
            context: { agent_session_id: SESSION_ID } as never,
            report: EMPTY_ASSEMBLY_REPORT,
            serialized_context: "{}",
          };
        },
      },
      pipelines: [{ id: "standard", version: "1.0.0" }],
      promptDigest: "c".repeat(64),
      runtime: {
        async selection() {
          return {
            capability_catalog: FIXTURE_CAPABILITY_CATALOG,
            model_digest: "d".repeat(64),
            model_id: "agent-model",
            planning_model_digest: "d".repeat(64),
            profile_id: "provider_profile_01j00000000000000000000000",
            provider_id: "openai-compatible",
            resolved_model_policy: {
              execution: {},
              planning: {
                model_id: "agent-model",
                profile_id: "provider_profile_01j00000000000000000000000",
                provider_id: "openai-compatible",
              },
              schema_version: 1,
            },
            snapshot_id: "provider_snapshot_fixture",
          };
        },
      },
      searchConnectors: { async available() { return ["tavily"] as const; } },
      toolMetadata: [],
    });

    await preparer.prepare(agentGoalRequestSchema.parse({
      ...GOAL,
      goal: "请搜索并调研当前行业资料，为视频脚本提供有来源的事实。",
    }), SESSION_ID);

    expect(resolvedSkills).toEqual([
      { id: "script-to-video", version: "1.0.0" },
      { id: "batch", version: "1.0.0" },
      { id: "workspace-authoring", version: "1.0.0" },
      { id: "web-research", version: "1.0.0" },
      { id: "tavily-search-connector", version: "1.0.0" },
      { id: "browser-research", version: "1.0.0" },
      { id: "research-synthesis", version: "1.0.0" },
      { id: "screenplay-writing", version: "1.0.0" },
      { id: "video-production-planning", version: "1.0.0" },
    ]);
  });

  it("rejects an explicitly selected connector Skill when that connector is unavailable", async () => {
    const preparer = new DesktopAgentPlanningPreparer({
      context: {
        async assemble() {
          throw new Error("context assembly must not run for an unavailable connector");
        },
      },
      pipelines: [{ id: "standard", version: "1.0.0" }],
      promptDigest: "c".repeat(64),
      runtime: {
        async selection() {
          throw new Error("model selection must not run for an unavailable connector");
        },
      },
      searchConnectors: { async available() { return ["tavily"] as const; } },
      toolMetadata: [],
    });

    await expect(preparer.prepare(agentGoalRequestSchema.parse({
      ...GOAL,
      goal: "Search current public sources.",
      selected_skills: [{ id: "exa-search-connector", version: "1.0.0" }],
    }), SESSION_ID)).rejects.toMatchObject({
      diagnostic: { reason: "invalid_planning_input" },
    });
  });

  it("rejects a policy-less persisted bundle carrying new model overrides", async () => {
    const assemblyRequests: unknown[] = [];
    const planningUsage: string[] = [];
    const selectionOverrides: unknown[] = [];
    const preparer = new DesktopAgentPlanningPreparer({
      context: {
        async assemble(input) {
          assemblyRequests.push(input.request);
          return {
            context: {
              agent_session_id: SESSION_ID,
              ...(input.request.resolved_model_policy === undefined
                ? {}
                : { resolved_model_policy: input.request.resolved_model_policy }),
            } as never,
            report: EMPTY_ASSEMBLY_REPORT,
            serialized_context: "{}",
          };
        },
      },
      pipelines: [{ id: "standard", version: "1.0.0" }],
      promptDigest: "c".repeat(64),
      resourceUsage: {
        beginPlanning(sessionId) { planningUsage.push(`begin:${sessionId}`); },
        finishPlanning(sessionId) { planningUsage.push(`finish:${sessionId}`); },
      },
      runtime: {
        async selection(overrides) {
          selectionOverrides.push(overrides);
          return {
            capability_catalog: FIXTURE_CAPABILITY_CATALOG,
            model_digest: "d".repeat(64),
            model_id: FIXTURE_SELECTION.model_id,
            planning_model_digest: "e".repeat(64),
            profile_id: FIXTURE_SELECTION.profile_id,
            provider_id: FIXTURE_SELECTION.provider_id,
            resolved_model_policy: {
              execution: {},
              planning: FIXTURE_SELECTION,
              schema_version: 1,
            },
            snapshot_id: "provider_snapshot_fixture",
          };
        },
      },
      toolMetadata: [],
    });

    const legacySession = reviewedSession("fixture");
    await expect(preparer.current(agentSessionSchema.parse({
      ...legacySession,
      goal_request: {
        ...legacySession.goal_request,
        model_overrides: {
          execution: {
            text: {
              ...FIXTURE_SELECTION,
              model_id: "stale-execution-model",
            },
          },
          planning: FIXTURE_SELECTION,
          schema_version: 1,
        },
      },
    }))).rejects.toThrow("agent_legacy_model_overrides_invalid");

    expect(assemblyRequests).toEqual([]);
    expect(selectionOverrides).toEqual([]);
    expect(planningUsage).toEqual([]);
  });

  it("replays and approves a legacy bundle through current validation but rejects planning drift", async () => {
    let planningDigest = "e".repeat(64);
    const sessions = new Map<string, AgentSessionV1>();
    const legacySession = reviewedSession("fixture");
    sessions.set(SESSION_ID, legacySession);
    const preparer = new DesktopAgentPlanningPreparer({
      context: {
        async assemble(input) {
          return {
            context: {
              agent_session_id: SESSION_ID,
              ...(input.request.resolved_model_policy === undefined
                ? {}
                : { resolved_model_policy: input.request.resolved_model_policy }),
            } as never,
            report: EMPTY_ASSEMBLY_REPORT,
            serialized_context: "{}",
          };
        },
      },
      pipelines: [{ id: "standard", version: "1.0.0" }],
      promptDigest: "c".repeat(64),
      runtime: {
        async selection() {
          return {
            capability_catalog: FIXTURE_CAPABILITY_CATALOG,
            model_digest: "d".repeat(64),
            model_id: FIXTURE_SELECTION.model_id,
            planning_model_digest: planningDigest,
            profile_id: FIXTURE_SELECTION.profile_id,
            provider_id: FIXTURE_SELECTION.provider_id,
            resolved_model_policy: {
              execution: {},
              planning: FIXTURE_SELECTION,
              schema_version: 1,
            },
            snapshot_id: "provider_snapshot_fixture",
          };
        },
      },
      toolMetadata: [],
    });
    const coordinator = new AgentPlanningCoordinator({
      clock: { now: () => NOW },
      ids: { nextSessionId: () => SESSION_ID },
      normalizer: { async normalize() { throw new Error("must not normalize"); } },
      preparer,
      runtime: { async plan() { throw new Error("must not plan"); } },
      sessions: {
        async get(agentSessionId) { return sessions.get(agentSessionId); },
        async save(session, expectedRevision) {
          const current = sessions.get(session.agent_session_id);
          if (current?.revision !== expectedRevision) return false;
          sessions.set(session.agent_session_id, agentSessionSchema.parse(session));
          return true;
        },
      },
      start: {
        async retryPending() { throw new Error("must not retry"); },
        async start() { return { pipeline_task_id: "task_legacy_started" }; },
      },
      trace: { async append() {} },
      validation: { current: (session) => preparer.current(session) },
      validator: {
        async revalidateBundle(rawBundle, validation) {
          const persisted = agentPlanBundleSchema.parse(rawBundle);
          if (
            validation.request.resolved_model_policy !== undefined ||
            validation.context.resolved_model_policy !== undefined ||
            validation.expected_model_digest !== persisted.model_digest
          ) {
            throw new Error("stale legacy bundle");
          }
          return persisted as never;
        },
        async validate() { throw new Error("must not validate a candidate"); },
      },
    });

    await expect(coordinator.replay(SESSION_ID)).resolves.toEqual(legacySession.bundle);
    await expect(coordinator.approveAndStart(agentApprovalDecisionV1Schema.parse({
      agent_session_id: SESSION_ID,
      approval_id: "approval-legacy",
      budget: BUDGET,
      bundle_digest: legacySession.bundle!.bundle_digest,
      context_digest: legacySession.bundle!.context_digest,
      decision: "approved",
      plan_id: legacySession.bundle!.plan_id,
      schema_version: 1,
    }))).resolves.toMatchObject({
      pipeline_task_id: "task_legacy_started",
      status: "started",
    });

    const hybrid = reviewedSession("fixture");
    sessions.set(SESSION_ID, agentSessionSchema.parse({
      ...hybrid,
      goal_request: {
        ...hybrid.goal_request,
        model_overrides: {
          planning: FIXTURE_SELECTION,
          schema_version: 1,
        },
      },
    }));
    await expect(coordinator.replay(SESSION_ID)).rejects.toThrow(/stale/i);
    expect(sessions.get(SESSION_ID)).toMatchObject({ status: "stale" });

    const drifted = reviewedSession("fixture");
    sessions.set(SESSION_ID, drifted);
    planningDigest = "0".repeat(64);
    await expect(coordinator.replay(SESSION_ID)).rejects.toThrow(/stale/i);
    expect(sessions.get(SESSION_ID)).toMatchObject({ status: "stale" });
  });

  it("binds every explicit execution override over retained defaults from one snapshot", async () => {
    const production = {
      model_id: "shared-model",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "reviewed-provider",
    } as const;
    const staging = {
      ...production,
      profile_id: "provider_profile_01j00000000000000000000001",
    } as const;
    const execution = {
      image: staging,
      speech: staging,
      text: staging,
      transcription: staging,
      video: staging,
      vision: staging,
    } as const;
    const assemblyInputs: Array<{ readonly request: unknown }> = [];
    const retainedProviders: Array<{
      readonly before: string;
      readonly defaults: unknown;
      readonly snapshot: unknown;
    }> = [];
    let releases = 0;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          const lease = providerLeaseWithAllExecutionCapabilities(() => { releases += 1; });
          retainedProviders.push({
            before: JSON.stringify({ defaults: lease.defaults, snapshot: lease.snapshot }),
            defaults: lease.defaults,
            snapshot: lease.snapshot,
          });
          return lease;
        },
      },
    });
    const preparer = new DesktopAgentPlanningPreparer({
      context: {
        async assemble(input) {
          assemblyInputs.push(input);
          return {
            context: {
              agent_session_id: SESSION_ID,
              resolved_model_policy: input.request.resolved_model_policy,
            } as never,
            report: EMPTY_ASSEMBLY_REPORT,
            serialized_context: "{}",
          };
        },
      },
      pipelines: [{ id: "standard", version: "1.0.0" }],
      promptDigest: "c".repeat(64),
      runtime: factory,
      toolMetadata: [],
    });
    const goal = agentGoalRequestSchema.parse({
      ...GOAL,
      model_overrides: {
        execution,
        planning: production,
        schema_version: 1,
      },
    });

    const first = await preparer.prepare(goal, SESSION_ID);
    const second = await preparer.prepare(goal, SESSION_ID);

    expect(first.request.resolved_model_policy).toEqual({
      automatic_execution: [],
      execution,
      planning: production,
      schema_version: 2,
    });
    expect(first.request.resolved_model_policy?.execution.text)
      .toEqual(first.request.resolved_model_policy?.execution.vision);
    expect(second.expected_model_digest).toBe(first.expected_model_digest);
    expect(assemblyInputs).toHaveLength(2);
    first.release?.();
    second.release?.();
    expect(releases).toBe(2);
    expect(retainedProviders.map(({ defaults, snapshot }) => JSON.stringify({ defaults, snapshot })))
      .toEqual(retainedProviders.map(({ before }) => before));
  });

  it("preserves a persisted V1 resolved policy during current validation", async () => {
    const selection = {
      model_id: "shared-model",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "reviewed-provider",
    } as const;
    const execution = {
      image: selection,
      speech: selection,
      text: selection,
      transcription: selection,
      video: selection,
      vision: selection,
    } as const;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          return providerLeaseWithAllExecutionCapabilities(() => undefined);
        },
      },
    });
    const preparer = new DesktopAgentPlanningPreparer({
      context: {
        async assemble(input) {
          return {
            context: {
              agent_session_id: input.request.agent_session_id,
              resolved_model_policy: input.request.resolved_model_policy,
            } as never,
            report: EMPTY_ASSEMBLY_REPORT,
            serialized_context: "{}",
          };
        },
      },
      pipelines: [{ id: "standard", version: "1.0.0" }],
      promptDigest: "1".repeat(64),
      runtime: factory,
      toolMetadata: [],
    });
    const goal = agentGoalRequestSchema.parse({
      ...GOAL,
      model_overrides: { execution, planning: selection, schema_version: 1 },
    });
    const initial = await preparer.prepare(goal, SESSION_ID);
    const reviewed = reviewedSession("shared-model");
    const v1Policy = { execution, planning: selection, schema_version: 1 as const };
    const session = agentSessionSchema.parse({
      ...reviewed,
      bundle: {
        ...reviewed.bundle!,
        model_digest: initial.expected_model_digest,
        resolved_model_policy: v1Policy,
      },
      goal_request: goal,
    });

    const validation = await preparer.current(session);

    expect(validation.request.resolved_model_policy).toEqual(v1Policy);
    expect(validation.context.resolved_model_policy).toEqual(v1Policy);
    expect(validation.expected_model_digest).toBe(initial.expected_model_digest);
  });

  it.each([
    {
      capability: "image",
      name: "a stale model",
      selection: {
        model_id: "stale-model",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "reviewed-provider",
      },
    },
    {
      capability: "speech",
      name: "a mismatched Provider identity",
      selection: {
        model_id: "shared-model",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "other-provider",
      },
    },
    {
      capability: "video",
      name: "a workflow with the wrong capability",
      selection: {
        model_id: "shared-model",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "reviewed-provider",
        workflow_id: "speech-reviewed",
      },
    },
  ] as const)("fails closed for $name in an explicit $capability override", async ({
    capability,
    selection,
  }) => {
    let assemblyCalls = 0;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          return providerLeaseWithAllExecutionCapabilities(() => undefined);
        },
      },
    });
    const preparer = new DesktopAgentPlanningPreparer({
      context: {
        async assemble() {
          assemblyCalls += 1;
          throw new Error("invalid execution override must not assemble context");
        },
      },
      pipelines: [{ id: "standard", version: "1.0.0" }],
      promptDigest: "c".repeat(64),
      runtime: factory,
      toolMetadata: [],
    });
    const goal = agentGoalRequestSchema.parse({
      ...GOAL,
      model_overrides: {
        execution: { [capability]: selection },
        schema_version: 1,
      },
    });

    await expect(preparer.prepare(goal, SESSION_ID)).rejects.toMatchObject({
      code: "unavailable",
      diagnostic: {
        reason: "agent_unavailable",
        schema_version: 1,
        stage: "model_planning",
      },
      retryable: true,
    });
    expect(assemblyCalls).toBe(0);
  });

  it("carries an explicit planning model through one retained snapshot", async () => {
    const explicitPlanning = {
      model_id: "shared-model",
      profile_id: "provider_profile_01j00000000000000000000001",
      provider_id: "reviewed-provider",
    } as const;
    const runtimeRequests: unknown[] = [];
    const runtimeContexts: unknown[] = [];
    const resolvedSelections: unknown[] = [];
    const sessions = new Map<string, AgentSessionV1>();
    let releases = 0;
    let retains = 0;
    let runtimeCalls = 0;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          retains += 1;
          if (retains > 1) throw new Error("provider refreshed during planning");
          const lease = providerLeaseFixture(() => { releases += 1; }) as unknown as ProviderRegistryLease;
          return {
            ...lease,
            resolveText(selection: unknown) {
              resolvedSelections.push(selection);
              return { async generate() { throw new Error("not used"); } };
            },
            snapshot: { ...lease.snapshot, agent_defaults: {} },
          } as never;
        },
      },
      runtimeBuilder() {
        runtimeCalls += 1;
        return {
          async plan(request, context) {
            runtimeRequests.push(request);
            runtimeContexts.push(context);
            return { reason: "agent_disabled", status: "disabled" };
          },
        };
      },
    });
    const preparer = new DesktopAgentPlanningPreparer({
      context: {
        async assemble(input) {
          return {
            context: {
              agent_session_id: SESSION_ID,
              resolved_model_policy: input.request.resolved_model_policy,
            } as never,
            report: EMPTY_ASSEMBLY_REPORT,
            serialized_context: "{}",
          };
        },
      },
      pipelines: [{ id: "standard", version: "1.0.0" }],
      promptDigest: "c".repeat(64),
      runtime: factory,
      toolMetadata: [],
    });
    const coordinator = new AgentPlanningCoordinator({
      clock: { now: () => NOW },
      ids: { nextSessionId: () => SESSION_ID },
      normalizer: { async normalize() { throw new Error("must not normalize"); } },
      preparer,
      runtime: {
        async plan() {
          throw new Error("prepared snapshot runtime must be used");
        },
      },
      sessions: {
        async get(agentSessionId) {
          return sessions.get(agentSessionId);
        },
        async save(session, expectedRevision) {
          const current = sessions.get(session.agent_session_id);
          if (
            (expectedRevision === null && current !== undefined) ||
            (expectedRevision !== null && current?.revision !== expectedRevision)
          ) return false;
          sessions.set(session.agent_session_id, agentSessionSchema.parse(session));
          return true;
        },
      },
      start: {
        async retryPending() { throw new Error("must not retry execution"); },
        async start() { throw new Error("must not start execution"); },
      },
      trace: { async append() { throw new Error("must not append a trace"); } },
      validation: { async current() { throw new Error("must not revalidate"); } },
      validator: {
        async revalidateBundle() { throw new Error("must not revalidate a bundle"); },
        async validate() { throw new Error("disabled planning must not validate"); },
      },
    });
    const goal = agentGoalRequestSchema.parse({
      ...GOAL,
      model_overrides: { planning: explicitPlanning, schema_version: 1 },
    });

    await expect(coordinator.plan(goal)).resolves.toMatchObject({ status: "failed" });
    expect(runtimeRequests).toEqual([expect.objectContaining({
      model_overrides: { planning: explicitPlanning, schema_version: 1 },
      resolved_model_policy: {
        automatic_execution: ["image", "speech", "transcription", "video", "vision"],
        execution: {
          text: {
            model_id: "shared-model",
            profile_id: "provider_profile_01j00000000000000000000000",
            provider_id: "reviewed-provider",
          },
        },
        planning: explicitPlanning,
        schema_version: 2,
      },
    })]);
    expect(runtimeContexts).toEqual([expect.objectContaining({
      resolved_model_policy: {
        automatic_execution: ["image", "speech", "transcription", "video", "vision"],
        execution: {
          text: {
            model_id: "shared-model",
            profile_id: "provider_profile_01j00000000000000000000000",
            provider_id: "reviewed-provider",
          },
        },
        planning: explicitPlanning,
        schema_version: 2,
      },
    })]);
    expect(resolvedSelections).toEqual([explicitPlanning]);
    expect(runtimeCalls).toBe(1);
    expect(retains).toBe(1);
    expect(releases).toBe(1);
  });

  it("does not replace an invalid explicit planning model with the retained default", async () => {
    let assemblyCalls = 0;
    const factory = createAgentRuntimeFactory({
      executionMode: "packaged",
      providerHost: {
        retainAgentCurrent() {
          return providerLeaseFixture(() => undefined);
        },
      },
    });
    const preparer = new DesktopAgentPlanningPreparer({
      context: {
        async assemble() {
          assemblyCalls += 1;
          throw new Error("invalid explicit planning must not assemble context");
        },
      },
      pipelines: [{ id: "standard", version: "1.0.0" }],
      promptDigest: "c".repeat(64),
      runtime: factory,
      toolMetadata: [],
    });
    const goal = agentGoalRequestSchema.parse({
      ...GOAL,
      model_overrides: {
        planning: {
          model_id: "stale-agent-model",
          profile_id: "provider_profile_01j00000000000000000000000",
          provider_id: "reviewed-provider",
        },
        schema_version: 1,
      },
    });

    await expect(preparer.prepare(goal, SESSION_ID)).rejects.toMatchObject({
      code: "unavailable",
      diagnostic: {
        reason: "agent_unavailable",
        schema_version: 1,
        stage: "model_planning",
      },
      retryable: true,
    });
    expect(assemblyCalls).toBe(0);
  });

  it("allocates confined targets and binds the selected Pipeline, Skill, and model digest", async () => {
    const assemblyInputs: unknown[] = [];
    const planningSessions: string[] = [];
    const planningSelections: unknown[] = [];
    const explicitPlanning = {
      model_id: "agent-model",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "openai-compatible",
    } as const;
    const preparer = new DesktopAgentPlanningPreparer({
      context: {
        async assemble(input) {
          assemblyInputs.push(input);
          return {
            context: { agent_session_id: SESSION_ID } as never,
            report: EMPTY_ASSEMBLY_REPORT,
            serialized_context: "{}",
          };
        },
      },
      pipelines: [
        { id: "standard", version: "1.0.0" },
        { id: "image-to-video", version: "1.0.0" },
      ],
      promptDigest: "c".repeat(64),
      resourceUsage: {
        beginPlanning(sessionId) { planningSessions.push(sessionId); },
        finishPlanning() {},
      },
      runtime: {
        async selection(overrides) {
          planningSelections.push(overrides);
          return {
            capability_catalog: FIXTURE_CAPABILITY_CATALOG,
            model_digest: "d".repeat(64),
            model_id: "agent-model",
            planning_model_digest: "d".repeat(64),
            profile_id: "provider_profile_01j00000000000000000000000",
            provider_id: "openai-compatible",
            resolved_model_policy: {
              execution: {},
              planning: explicitPlanning,
              schema_version: 1,
            },
            snapshot_id: "provider_snapshot_fixture",
          };
        },
      },
      toolMetadata: [],
    });
    const preferred = agentGoalRequestSchema.parse({
      ...GOAL,
      model_overrides: { planning: explicitPlanning, schema_version: 1 },
      preferred_pipeline: { id: "image-to-video", version: "1.0.0" },
    });

    const prepared = await preparer.prepare(preferred, SESSION_ID);

    expect(prepared.request).toMatchObject({
      agent_session_id: SESSION_ID,
      model_overrides: { planning: explicitPlanning, schema_version: 1 },
      pipeline: { id: "image-to-video", version: "1.0.0" },
      resolved_model_policy: {
        execution: {},
        planning: explicitPlanning,
        schema_version: 1,
      },
      target_artifacts: [{
        kind: "video",
        path: `agent/${SESSION_ID}/output-01.mp4`,
      }],
    });
    expect(prepared.expected_model_digest).toBe("d".repeat(64));
    expect(planningSessions).toEqual([SESSION_ID]);
    expect(planningSelections).toEqual([{
      planning: explicitPlanning,
      schema_version: 1,
    }]);
    expect(assemblyInputs).toEqual([expect.objectContaining({
      capability_catalog: FIXTURE_CAPABILITY_CATALOG,
      max_context_bytes: MAX_AGENT_CONTEXT_BYTES,
      selected_skills: [{ id: "image-to-video", version: "1.0.0" }],
    })]);
    expect(JSON.stringify(prepared)).not.toContain("/tmp/");
  });

  it("offers both single-video and Batch Skills to a standard Agent request", async () => {
    const selectedSkills: unknown[] = [];
    const preparer = new DesktopAgentPlanningPreparer({
      context: {
        async assemble(input) {
          selectedSkills.push(input.selected_skills);
          return {
            context: { agent_session_id: SESSION_ID } as never,
            report: EMPTY_ASSEMBLY_REPORT,
            serialized_context: "{}",
          };
        },
      },
      pipelines: [{ id: "standard", version: "1.0.0" }],
      promptDigest: "c".repeat(64),
      runtime: {
        async selection() {
          return {
            capability_catalog: FIXTURE_CAPABILITY_CATALOG,
            model_digest: "d".repeat(64),
            model_id: "agent-model",
            planning_model_digest: "d".repeat(64),
            profile_id: "provider_profile_01j00000000000000000000000",
            provider_id: "openai-compatible",
            resolved_model_policy: {
              execution: {},
              planning: {
                model_id: "agent-model",
                profile_id: "provider_profile_01j00000000000000000000000",
                provider_id: "openai-compatible",
              },
              schema_version: 1,
            },
            snapshot_id: "provider_snapshot_fixture",
          };
        },
      },
      toolMetadata: [],
    });

    await preparer.prepare(agentGoalRequestSchema.parse(GOAL), SESSION_ID);

    expect(selectedSkills).toEqual([[
      { id: "script-to-video", version: "1.0.0" },
      { id: "batch", version: "1.0.0" },
    ]]);
  });

  it("appends additional exact Skills in stable order without duplicating required Skills", async () => {
    const selectedSkills: unknown[] = [];
    const preparer = new DesktopAgentPlanningPreparer({
      context: {
        async assemble(input) {
          selectedSkills.push(input.selected_skills);
          return {
            context: { agent_session_id: SESSION_ID } as never,
            report: EMPTY_ASSEMBLY_REPORT,
            serialized_context: "{}",
          };
        },
      },
      pipelines: [{ id: "standard", version: "1.0.0" }],
      promptDigest: "c".repeat(64),
      runtime: {
        async selection() {
          return {
            capability_catalog: FIXTURE_CAPABILITY_CATALOG,
            model_digest: "d".repeat(64),
            model_id: "agent-model",
            planning_model_digest: "d".repeat(64),
            profile_id: "provider_profile_01j00000000000000000000000",
            provider_id: "openai-compatible",
            resolved_model_policy: {
              execution: {},
              planning: {
                model_id: "agent-model",
                profile_id: "provider_profile_01j00000000000000000000000",
                provider_id: "openai-compatible",
              },
              schema_version: 1,
            },
            snapshot_id: "provider_snapshot_fixture",
          };
        },
      },
      toolMetadata: [],
    });

    await preparer.prepare(agentGoalRequestSchema.parse({
      ...GOAL,
      selected_skills: [
        { id: "shot-rhythm", version: "2.0.0" },
        { id: "script-to-video", version: "1.0.0" },
        { id: "brand-tone", version: "1.2.0" },
      ],
    }), SESSION_ID);

    expect(selectedSkills).toEqual([[
      { id: "script-to-video", version: "1.0.0" },
      { id: "batch", version: "1.0.0" },
      { id: "brand-tone", version: "1.2.0" },
      { id: "shot-rhythm", version: "2.0.0" },
    ]]);
  });

  it("rejects a required plus additional Skill union above the context limit", async () => {
    let assemblyCalls = 0;
    const preparer = new DesktopAgentPlanningPreparer({
      context: {
        async assemble() {
          assemblyCalls += 1;
          throw new Error("over-limit Skills must not assemble context");
        },
      },
      pipelines: [{ id: "standard", version: "1.0.0" }],
      promptDigest: "c".repeat(64),
      runtime: {
        async selection() {
          return {
            capability_catalog: FIXTURE_CAPABILITY_CATALOG,
            model_digest: "d".repeat(64),
            model_id: "agent-model",
            planning_model_digest: "d".repeat(64),
            profile_id: "provider_profile_01j00000000000000000000000",
            provider_id: "openai-compatible",
            resolved_model_policy: {
              execution: {},
              planning: {
                model_id: "agent-model",
                profile_id: "provider_profile_01j00000000000000000000000",
                provider_id: "openai-compatible",
              },
              schema_version: 1,
            },
            snapshot_id: "provider_snapshot_fixture",
          };
        },
      },
      toolMetadata: [],
    });
    const goal = agentGoalRequestSchema.parse({
      ...GOAL,
      selected_skills: Array.from({ length: 64 }, (_, index) => ({
        id: `additional-skill-${index}`,
        version: "1.0.0",
      })),
    });

    await expect(preparer.prepare(goal, SESSION_ID)).rejects.toMatchObject({
      code: "invalid_request",
      diagnostic: {
        reason: "invalid_planning_input",
        schema_version: 1,
        stage: "context_assembly",
      },
      retryable: false,
    });
    expect(assemblyCalls).toBe(0);
  });

  it.each([
    {
      goal: agentGoalRequestSchema.parse({
        ...GOAL,
        preferred_pipeline: { id: "image-to-video", version: "1.0.0" },
      }),
      name: "an unavailable preferred Pipeline",
    },
    {
      goal: agentGoalRequestSchema.parse({
        ...GOAL,
        selected_skills: Array.from({ length: 64 }, (_, index) => ({
          id: `additional-skill-${index}`,
          version: "1.0.0",
        })),
      }),
      name: "a selected Skill union above the context limit",
    },
  ])("persists $name as the exact safe preparer failure", async ({ goal }) => {
    const sessions = new Map<string, AgentSessionV1>();
    let assemblyCalls = 0;
    let selectionCalls = 0;
    const preparer = new DesktopAgentPlanningPreparer({
      context: {
        async assemble() {
          assemblyCalls += 1;
          throw new Error("invalid planning input must not assemble context");
        },
      },
      pipelines: [{ id: "standard", version: "1.0.0" }],
      promptDigest: "c".repeat(64),
      runtime: {
        async selection() {
          selectionCalls += 1;
          throw new Error("invalid planning input must not select a Provider");
        },
      },
      toolMetadata: [],
    });
    const coordinator = new AgentPlanningCoordinator({
      clock: { now: () => NOW },
      ids: { nextSessionId: () => SESSION_ID },
      normalizer: { async normalize() { throw new Error("must not normalize"); } },
      preparer,
      runtime: { async plan() { throw new Error("must not plan"); } },
      sessions: {
        async get(agentSessionId) { return sessions.get(agentSessionId); },
        async save(session, expectedRevision) {
          const current = sessions.get(session.agent_session_id);
          if (
            (expectedRevision === null && current !== undefined) ||
            (expectedRevision !== null && current?.revision !== expectedRevision)
          ) return false;
          sessions.set(session.agent_session_id, agentSessionSchema.parse(session));
          return true;
        },
      },
      start: {
        async retryPending() { throw new Error("must not retry"); },
        async start() { throw new Error("must not start"); },
      },
      trace: { async append() { throw new Error("must not trace"); } },
      validation: { async current() { throw new Error("must not revalidate"); } },
      validator: {
        async revalidateBundle() { throw new Error("must not revalidate"); },
        async validate() { throw new Error("must not validate"); },
      },
    });

    const failed = await coordinator.plan(goal);

    expect(failed).toMatchObject({
      error: {
        code: "invalid_request",
        diagnostic: {
          reason: "invalid_planning_input",
          schema_version: 1,
          stage: "context_assembly",
        },
        retryable: false,
      },
      status: "failed",
    });
    expect(failed.error).toEqual({
      code: "invalid_request",
      diagnostic: {
        reason: "invalid_planning_input",
        schema_version: 1,
        stage: "context_assembly",
      },
      retryable: false,
    });
    expect(sessions.get(SESSION_ID)?.error).toEqual(failed.error);
    expect(assemblyCalls).toBe(0);
    expect(selectionCalls).toBe(0);
  });
});

describe("Utility Agent routing", () => {
  it("initializes, routes closed Agent commands, and disposes the service", async () => {
    let listener: ((value: unknown) => void) | undefined;
    const posted: UtilityEvent[] = [];
    const port: UtilityPort = {
      onMessage(next) {
        listener = next;
        return () => { listener = undefined; };
      },
      postMessage(event) { posted.push(event); },
    };
    const calls: string[] = [];
    const runtime = createUtilityRuntime(
      port,
      { now: () => new Date(NOW) },
      {
        agentService: {
          dispose() { calls.push("dispose"); },
          async handle(command) { calls.push(`handle:${command.type}`); },
          async initialize() { calls.push("initialize"); },
        },
      },
    );
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(calls).toEqual(["initialize"]);
    expect(posted.at(-1)).toMatchObject({ type: "health.ready" });
    listener?.({
      request_id: "agent_request_current",
      schema_version: 1,
      timestamp: NOW,
      type: "agent.current",
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(calls).toContain("handle:agent.current");

    runtime.dispose();
    expect(calls.at(-1)).toBe("dispose");
  });
});

function unavailableProviderHost() {
  return {
    retainAgentCurrent() {
      return {
        defaults: {},
        release() {},
        snapshot: { agent_defaults: {}, profiles: [] },
      } as never;
    },
  };
}

function providerLeaseFixture(onRelease: () => void) {
  const adapter = { id: "reviewed-adapter", version: "1.0.0" } as const;
  const model = {
    adapter,
    capabilities: ["text", "image", "workflow"],
    input_modalities: ["text"],
    model_id: "shared-model",
    output_modalities: ["text"],
    parameter_schema: { hidden: { type: "string" } },
    provider_id: "reviewed-provider",
    verified: true,
    version: "1.0.0",
  } as const;
  const unverified = { ...model, model_id: "unverified-model", verified: false } as const;
  const production = {
    alias: "Production",
    config: { private_setting: "secret-value" },
    credential_ref: "cred_secret_value",
    display_name: "Reviewed Provider",
    enabled: true,
    endpoint: { kind: "https", origin: "https://provider.example", proxy: null },
    models: [model, unverified],
    profile_id: "provider_profile_01j00000000000000000000000",
    provider_id: "reviewed-provider",
  } as const;
  const staging = {
    ...production,
    alias: "Staging",
    credential_ref: "cred_staging_secret_value",
    models: [model],
    profile_id: "provider_profile_01j00000000000000000000001",
  } as const;
  const disabled = {
    ...production,
    alias: "Disabled",
    enabled: false,
    models: [model],
    profile_id: "provider_profile_01j00000000000000000000002",
  } as const;
  return {
    catalog: [
      { alias: production.alias, model, profile_id: production.profile_id },
      { alias: production.alias, model: unverified, profile_id: production.profile_id },
      { alias: staging.alias, model, profile_id: staging.profile_id },
      { alias: disabled.alias, model, profile_id: disabled.profile_id },
    ],
    defaults: {
      text: {
        model_id: model.model_id,
        profile_id: production.profile_id,
        provider_id: production.provider_id,
      },
    },
    release: onRelease,
    resolveText() { throw new Error("not used"); },
    snapshot: {
      agent_defaults: {
        planning: {
          model_id: model.model_id,
          profile_id: production.profile_id,
          provider_id: production.provider_id,
        },
      },
      profiles: [production, staging, disabled],
      snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
    },
    snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
    workflow_catalog: [{
      alias: production.alias,
      profile_id: production.profile_id,
      workflow: {
        adapter,
        capabilities: ["speech"],
        digest: "b".repeat(64),
        display_name: "Reviewed speech workflow",
        model_id: model.model_id,
        parameter_schema: { hidden: { type: "string" } },
        provider_id: production.provider_id,
        supports_cancel: false,
        version: "1.0.0",
        workflow_id: "speech-reviewed",
      },
    }],
  } as never;
}

function providerLeaseWithAllExecutionCapabilities(onRelease: () => void) {
  const lease = providerLeaseFixture(onRelease) as unknown as ProviderRegistryLease;
  const capabilities = [
    "image",
    "speech",
    "text",
    "transcription",
    "video",
    "vision",
    "workflow",
  ] as const;
  const catalog = lease.catalog.map((entry) => ({
    ...entry,
    model: { ...entry.model, capabilities },
  }));
  const profiles = lease.snapshot.profiles.map((profile) => ({
    ...profile,
    models: profile.models.map((model) => ({ ...model, capabilities })),
  }));
  const production = {
    model_id: "shared-model",
    profile_id: "provider_profile_01j00000000000000000000000",
    provider_id: "reviewed-provider",
  } as const;
  return {
    ...lease,
    catalog,
    defaults: {
      image: production,
      speech: production,
      text: production,
      transcription: production,
      video: production,
      vision: production,
    },
    snapshot: { ...lease.snapshot, profiles },
  } as unknown as ProviderRegistryLease;
}

function executionWorkspace(
  bindBeforeStart: (idempotencyKey: string, taskId: string) => Promise<void> =
    async () => undefined,
) {
  return {
    bindBeforeStart,
    ownsRollback(_value: unknown): _value is object {
      return false;
    },
    retryRollback(): Promise<void> {
      return Promise.reject(new Error("unexpected rollback"));
    },
  };
}
