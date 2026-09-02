import { createHash } from "node:crypto";

import {
  agentCapabilityCatalogSchema,
  agentConfigurationPlanningRequestSchema,
  agentManagedToolsSchema,
  agentPlanCandidateV2Schema,
  agentResolvedModelPolicyV2Schema,
  type AgentCapability,
  type AgentCapabilityCatalogV1,
  type AgentExactModelSelectionV1,
  type AgentExecutionModelCapability,
  type AgentExecutionModelSelectionsV1,
  type AgentManagedToolName,
  type AgentManagedToolsV1,
  type AgentModelOverrides,
  type AgentResolvedModelPolicy,
  type AgentContextV2,
  type AgentPlanCandidateV2Result,
  type AgentPlanRequestV2,
  type AgentRunOptionsV2,
  type AgentRuntimePortV2,
  type AgentConfigurationPlanningRequestV1,
  type AgentConfigurationPlanV1,
  type AgentConversationDecisionV1,
  type AgentConversationRequestV1,
} from "@onepix/agent-contracts";
import {
  createOnePixAgentsModelProvider,
  OpenAiAgentsConversationAdapter,
  OpenAiAgentsConfigurationPlanningAdapter,
  OpenAiAgentsPlanningAdapter,
  OpenAiPlanningResearchAdapter,
  type AgentConfigurationPlanningPort,
  type AgentConversationDecisionPort,
  type AgentConversationDecisionOptions,
  type AgentPlanningExecutionKind,
  type AgentPlanningExecutionSchemaCatalog,
  type AgentPlanningRuntimeTracePort,
  type ConfigurationPlanningInputDefinition,
} from "@onepix/agent-runtime";
import type { AgentAvailabilityV1 } from "@onepix/contracts";
import type { AgentPlanningResearchDecisionPort } from "@onepix/agent-planning";
import type {
  ManagedTextGenerationPort,
  ProviderRegistryLease,
  TextGenerationPort,
} from "@onepix/model-ports";
import { taskIdSchema, type TaskId } from "@onepix/domain";

import type { UtilityExecutionMode } from "../../utility-execution-mode.js";
import {
  desktopAgentPlanningExecutionSchemas,
  validateDesktopAgentPlanningExecutionRequest,
} from "./planning-schemas.js";

const fixtureProfileId = "provider_profile_00000000000000000000000000";
const fixtureDriftProfileId = "provider_profile_00000000000000000000000005";
const agentExecutionModelCapabilities = [
  "image",
  "speech",
  "text",
  "transcription",
  "video",
  "vision",
] as const satisfies readonly AgentExecutionModelCapability[];
const agentExecutionModelCapabilitySet = new Set<string>(agentExecutionModelCapabilities);
const fixtureCapabilityCatalog = deepFreeze(agentCapabilityCatalogSchema.parse([{
  alias: "Production",
  capabilities: ["image", "speech", "text", "video", "vision"],
  model_display_name: "fixture",
  model_id: "fixture",
  profile_id: fixtureProfileId,
  provider_display_name: "Deterministic",
  provider_id: "deterministic",
}]));
const fixtureDriftCapabilityCatalog = deepFreeze(agentCapabilityCatalogSchema.parse([{
  alias: "Staging",
  capabilities: ["image", "speech", "text", "video", "vision"],
  model_display_name: "fixture",
  model_id: "fixture",
  profile_id: fixtureDriftProfileId,
  provider_display_name: "Deterministic",
  provider_id: "deterministic",
}]));
const fixtureCapabilityDefaults = fixtureExecutionDefaults(fixtureProfileId);
const fixtureDriftCapabilityDefaults = fixtureExecutionDefaults(fixtureDriftProfileId);
export interface AgentRuntimeSelectionV1 {
  readonly capability_catalog: AgentCapabilityCatalogV1;
  readonly model_digest: string;
  readonly model_id: string;
  readonly planning_model_digest: string;
  readonly managed_tools?: readonly AgentManagedToolName[] | undefined;
  readonly profile_id: string;
  readonly provider_id: string;
  readonly resolved_model_policy: AgentResolvedModelPolicy;
  readonly snapshot_id: string;
}

export interface AgentRuntimePlanningAttemptV1 extends AgentRuntimeSelectionV1 {
  release(): void;
  researchDecisions?(
    request: AgentPlanRequestV2,
  ): AgentPlanningResearchDecisionPort;
  readonly runtime: AgentRuntimePortV2;
}

export interface AgentRuntimeBuilderInput extends Omit<
  AgentRuntimeSelectionV1,
  "planning_model_digest" | "resolved_model_policy"
> {
  readonly execution_request_schemas: AgentPlanningExecutionSchemaCatalog;
  readonly managed_text_generation?: ManagedTextGenerationPort | undefined;
  readonly prompt_version: string;
  readonly text_generation: TextGenerationPort;
  readonly trace?: AgentPlanningRuntimeTracePort | undefined;
  readonly validate_execution_request: (
    kind: AgentPlanningExecutionKind,
    input: unknown,
  ) => boolean;
}

export interface AgentConfigurationPlanningBuilderInput {
  readonly commands: readonly ConfigurationPlanningInputDefinition[];
  readonly model_id: string;
  readonly profile_id: string;
  readonly provider_id: string;
  readonly text_generation: TextGenerationPort;
}

export interface AgentRuntimeFactory {
  readonly runtime: AgentRuntimePortV2;
  availability(): Promise<AgentAvailabilityV1>;
  beginPlanning(
    overrides?: AgentModelOverrides,
    trace?: AgentPlanningRuntimeTracePort,
  ): Promise<AgentRuntimePlanningAttemptV1 | undefined>;
  configurationPlanning(
    commands: readonly ConfigurationPlanningInputDefinition[],
  ): AgentConfigurationPlanningPort;
  conversation(): AgentConversationDecisionPort;
  managedToolDefaults(
    overrides?: AgentModelOverrides,
  ): Promise<AgentManagedToolsV1 | undefined>;
  selection(
    overrides?: AgentModelOverrides,
  ): Promise<AgentRuntimeSelectionV1 | undefined>;
}

export interface AgentRuntimeFactoryOptions {
  readonly configurationPlanningBuilder?: (
    input: AgentConfigurationPlanningBuilderInput,
  ) => AgentConfigurationPlanningPort;
  readonly configurationPlanningFixture?: AgentConfigurationPlanningPort;
  readonly executionMode: UtilityExecutionMode;
  readonly fixtureCatalogDrifted?: (() => boolean) | undefined;
  readonly fixtureRuntime?: AgentRuntimePortV2;
  readonly providerHost: { retainAgentCurrent(): ProviderRegistryLease };
  readonly resourceUsage?: {
    beginPlanning(agentSessionId: string): void;
    finishPlanning(agentSessionId: string): void;
    settlePlanning(agentSessionId: string, taskId: TaskId): Promise<void>;
    wrapManagedText(
      agentSessionId: string,
      port: ManagedTextGenerationPort,
    ): ManagedTextGenerationPort;
    wrapText(agentSessionId: string, port: TextGenerationPort): TextGenerationPort;
  };
  readonly runtimeBuilder?: (input: AgentRuntimeBuilderInput) => AgentRuntimePortV2;
  readonly useFixture?: boolean;
}

export function createAgentRuntimeFactory(
  options: AgentRuntimeFactoryOptions,
): AgentRuntimeFactory {
  const fixtureEnabled = options.executionMode === "development" &&
    options.useFixture === true && options.fixtureRuntime !== undefined;
  const runtimeBuilder = options.runtimeBuilder ?? defaultRuntimeBuilder;
  const configurationPlanningBuilder = options.configurationPlanningBuilder ??
    defaultConfigurationPlanningBuilder;

  const fixtureSelection = (
    overrides?: AgentModelOverrides,
  ): AgentRuntimeSelectionV1 | undefined => {
    const planning = overrides?.planning ?? {
      model_id: "fixture",
      profile_id: fixtureProfileId,
      provider_id: "deterministic",
    };
    if (
      planning.workflow_id !== undefined ||
      planning.model_id !== "fixture" ||
      planning.profile_id !== fixtureProfileId ||
      planning.provider_id !== "deterministic"
    ) return undefined;
    const executionPolicy = resolveExecutionPolicy(
      fixtureCapabilityCatalog,
      fixtureCapabilityDefaults,
      overrides?.execution,
    );
    if (executionPolicy === undefined) return undefined;
    const resolvedModelPolicy = deepFreeze(agentResolvedModelPolicyV2Schema.parse({
      ...executionPolicy,
      planning,
      schema_version: 2,
    }));
    return Object.freeze({
      capability_catalog: fixtureCapabilityCatalog,
      model_digest: digestSelection(
        fixtureProfileId,
        "deterministic",
        "fixture",
        "fixture",
        executionPolicy.execution,
      ),
      model_id: "fixture",
      planning_model_digest: digestSelection(
        fixtureProfileId,
        "deterministic",
        "fixture",
        "fixture",
      ),
      profile_id: fixtureProfileId,
      provider_id: "deterministic",
      resolved_model_policy: resolvedModelPolicy,
      snapshot_id: "fixture",
    });
  };

  const selection = async (
    overrides?: AgentModelOverrides,
  ): Promise<AgentRuntimeSelectionV1 | undefined> => {
    if (fixtureEnabled) {
      return fixtureSelection(overrides);
    }
    let lease: ProviderRegistryLease | undefined;
    try {
      lease = options.providerHost.retainAgentCurrent();
      return resolveRuntimeSelectionFromLease(lease, overrides);
    } catch {
      return undefined;
    } finally {
      lease?.release();
    }
  };

  const managedToolDefaults = async (
    overrides?: AgentModelOverrides,
  ): Promise<AgentManagedToolsV1 | undefined> => {
    if (fixtureEnabled) return undefined;
    if (overrides?.schema_version === 2 && overrides.planning === null) {
      return undefined;
    }
    let lease: ProviderRegistryLease | undefined;
    try {
      lease = options.providerHost.retainAgentCurrent();
      const selected = resolvePlanningSelectionFromLease(
        lease,
        planningResolution(overrides),
      );
      const centralPlanning = lease.snapshot.agent_defaults.planning;
      const centralTools = lease.snapshot.agent_defaults.managed_tools;
      if (
        selected === undefined ||
        centralPlanning === undefined ||
        centralTools === undefined ||
        centralPlanning.workflow_id !== undefined ||
        selected.model_id !== centralPlanning.model_id ||
        selected.profile_id !== centralPlanning.profile_id ||
        selected.provider_id !== centralPlanning.provider_id ||
        selected.managed_tools === undefined ||
        centralTools.tools.some((tool) => !selected.managed_tools!.includes(tool))
      ) return undefined;
      return deepFreeze(agentManagedToolsSchema.parse(centralTools));
    } catch {
      return undefined;
    } finally {
      lease?.release();
    }
  };

  const planWithLease = async (
    lease: ProviderRegistryLease,
    request: AgentPlanRequestV2,
    context: AgentContextV2,
    runOptions: AgentRunOptionsV2,
    trace?: AgentPlanningRuntimeTracePort,
  ): Promise<AgentPlanCandidateV2Result> => {
    const selected = resolvePlanningSelectionFromLease(
      lease,
      planningResolutionForRequest(request),
    );
    if (selected === undefined) {
      return { reason: "agent_disabled", status: "disabled" };
    }
    const selection = {
      model_id: selected.model_id,
      profile_id: selected.profile_id,
      provider_id: selected.provider_id,
    } as const;
    let text: TextGenerationPort;
    let managedText: ManagedTextGenerationPort | undefined;
    if (request.managed_tools === undefined) {
      const rawText = lease.resolveText(selection);
      text = options.resourceUsage?.wrapText(
        request.agent_session_id,
        rawText,
      ) ?? rawText;
    } else {
      if (
        selected.managed_tools === undefined ||
        request.managed_tools.tools.some((tool) =>
          !selected.managed_tools!.includes(tool)
        ) ||
        lease.resolveManagedText === undefined
      ) {
        throw new Error("agent_managed_tools_unavailable");
      }
      const rawManagedText = lease.resolveManagedText(selection);
      managedText = options.resourceUsage?.wrapManagedText(
        request.agent_session_id,
        rawManagedText,
      ) ?? rawManagedText;
      text = managedText;
    }
    const modelDigest = digestSelection(
      selected.profile_id,
      selected.provider_id,
      selected.model_id,
      selected.snapshot_id,
      request.resolved_model_policy?.execution ?? {},
    );
    const adapter = runtimeBuilder({
      ...selected,
      execution_request_schemas: desktopAgentPlanningExecutionSchemas,
      ...(managedText === undefined
        ? {}
        : { managed_text_generation: managedText }),
      model_digest: modelDigest,
      prompt_version: request.prompt_version,
      text_generation: text,
      validate_execution_request: validateDesktopAgentPlanningExecutionRequest,
      ...(trace === undefined ? {} : { trace }),
    });
    const result = await adapter.plan(request, context, runOptions);
    if (result.status !== "candidate") return result;
    return Object.freeze({
      candidate: agentPlanCandidateV2Schema.parse({
        ...result.candidate,
        model_digest: modelDigest,
      }),
      status: "candidate" as const,
    });
  };

  const runtime: AgentRuntimePortV2 = Object.freeze({
    async plan(
      request: AgentPlanRequestV2,
      context: AgentContextV2,
      runOptions: AgentRunOptionsV2,
    ): Promise<AgentPlanCandidateV2Result> {
      if (fixtureEnabled) {
        const selected = fixtureSelection(
          request.resolved_model_policy ?? request.model_overrides,
        );
        if (selected === undefined) {
          return { reason: "agent_disabled", status: "disabled" };
        }
        const requestedPlanning = effectivePlanningSelection(request);
        if (
          requestedPlanning !== undefined &&
          !samePlanningSelection(selected, requestedPlanning)
        ) {
          return { reason: "agent_disabled", status: "disabled" };
        }
        const result = await options.fixtureRuntime!.plan(request, context, runOptions);
        if (result.status !== "candidate") return result;
        return Object.freeze({
          candidate: agentPlanCandidateV2Schema.parse({
            ...result.candidate,
            model_digest: selected.model_digest,
          }),
          status: "candidate" as const,
        });
      }
      let lease: ProviderRegistryLease | undefined;
      try {
        lease = options.providerHost.retainAgentCurrent();
        return planWithLease(lease, request, context, runOptions);
      } finally {
        lease?.release();
      }
    },
  });

  const beginPlanning = async (
    overrides?: AgentModelOverrides,
    trace?: AgentPlanningRuntimeTracePort,
  ): Promise<AgentRuntimePlanningAttemptV1 | undefined> => {
    if (fixtureEnabled) {
      const selected = fixtureSelection(overrides);
      if (selected === undefined) return undefined;
      return Object.freeze({
        ...selected,
        release() {},
        runtime,
      });
    }
    let lease: ProviderRegistryLease | undefined;
    try {
      lease = options.providerHost.retainAgentCurrent();
      const selected = resolveRuntimeSelectionFromLease(lease, overrides);
      if (selected === undefined) {
        lease.release();
        lease = undefined;
        return undefined;
      }
      const retainedLease = lease;
      let released = false;
      const release = (): void => {
        if (released) return;
        released = true;
        retainedLease.release();
      };
      const boundRuntime: AgentRuntimePortV2 = Object.freeze({
        async plan(
          request: AgentPlanRequestV2,
          context: AgentContextV2,
          runOptions: AgentRunOptionsV2,
        ) {
          if (released) throw new Error("agent_provider_snapshot_released");
          return planWithLease(retainedLease, request, context, runOptions, trace);
        },
      });
      const researchDecisions = (
        request: AgentPlanRequestV2,
      ): AgentPlanningResearchDecisionPort => {
        if (released) throw new Error("agent_provider_snapshot_released");
        const planning = resolvePlanningSelectionFromLease(
          retainedLease,
          planningResolutionForRequest(request),
        );
        if (planning === undefined) throw new Error("Agent research model is unavailable");
        const rawText = retainedLease.resolveText({
          model_id: planning.model_id,
          profile_id: planning.profile_id,
          provider_id: planning.provider_id,
        });
        const text = options.resourceUsage?.wrapText(
          request.agent_session_id,
          rawText,
        ) ?? rawText;
        return new OpenAiPlanningResearchAdapter({
          model_id: planning.model_id,
          model_provider: createOnePixAgentsModelProvider({
            max_output_tokens: 16_384,
            model_id: planning.model_id,
            profile_id: planning.profile_id,
            provider_id: planning.provider_id,
            text_generation: text,
          }),
        });
      };
      lease = undefined;
      return Object.freeze({
        ...selected,
        release,
        researchDecisions,
        runtime: boundRuntime,
      });
    } catch {
      lease?.release();
      return undefined;
    }
  };

  return Object.freeze({
    async availability(): Promise<AgentAvailabilityV1> {
      if (fixtureEnabled) {
        const drifted = options.fixtureCatalogDrifted?.() === true;
        return {
          available: true,
          capability_defaults: drifted
            ? fixtureDriftCapabilityDefaults
            : fixtureCapabilityDefaults,
          capability_catalog: drifted
            ? fixtureDriftCapabilityCatalog
            : fixtureCapabilityCatalog,
          planning_default: {
            model_id: "fixture",
            profile_id: drifted ? fixtureDriftProfileId : fixtureProfileId,
            provider_id: "deterministic",
          },
        };
      }
      let lease: ProviderRegistryLease | undefined;
      try {
        lease = options.providerHost.retainAgentCurrent();
        const capabilityCatalog = capabilityCatalogFromLease(lease);
        if (!capabilityCatalog.some((entry) =>
          entry.capabilities.includes("text") && entry.workflow === undefined
        )) {
          return { available: false, reason: "provider_unavailable" };
        }
        const planningDefault = exactCatalogSelection(
          capabilityCatalog,
          lease.snapshot.agent_defaults.planning,
          "text",
        );
        return {
          available: true,
          capability_defaults: capabilityDefaultsFromLease(lease, capabilityCatalog),
          capability_catalog: capabilityCatalog,
          ...(planningDefault === undefined
            ? {}
            : { planning_default: planningDefault }),
        };
      } catch (error) {
        return {
          available: false,
          reason: error instanceof AgentCatalogProjectionError
            ? "registry_invalid"
            : "provider_unavailable",
        };
      } finally {
        lease?.release();
      }
    },
    configurationPlanning(
      commands: readonly ConfigurationPlanningInputDefinition[],
    ): AgentConfigurationPlanningPort {
      const capturedCommands = Object.freeze(commands.map((command: ConfigurationPlanningInputDefinition) => Object.freeze({
        command: Object.freeze({ ...command.command }),
        input_schema: command.input_schema,
      })));
      return Object.freeze({
        async propose(
          rawRequest: AgentConfigurationPlanningRequestV1,
          runOptions: { readonly signal: AbortSignal },
        ): Promise<AgentConfigurationPlanV1> {
          const request = agentConfigurationPlanningRequestSchema.parse(rawRequest);
          if (fixtureEnabled) {
            if (options.configurationPlanningFixture === undefined) {
              throw new Error("Agent configuration planning fixture is unavailable");
            }
            return options.configurationPlanningFixture.propose(request, runOptions);
          }
          const owner = request.agent_session_id;
          const usage = options.resourceUsage;
          usage?.beginPlanning(owner);
          let lease: ProviderRegistryLease | undefined;
          let result: AgentConfigurationPlanV1 | undefined;
          let primaryFailure: { readonly error: unknown } | undefined;
          try {
            lease = options.providerHost.retainAgentCurrent();
            const selected = resolvePlanningSelectionFromLease(lease);
            if (selected === undefined) throw new Error("Agent configuration model is unavailable");
            const rawText = lease.resolveText({
              model_id: selected.model_id,
              profile_id: selected.profile_id,
              provider_id: selected.provider_id,
            });
            const text = usage?.wrapText(owner, rawText) ?? rawText;
            result = await configurationPlanningBuilder({
              commands: capturedCommands,
              model_id: selected.model_id,
              profile_id: selected.profile_id,
              provider_id: selected.provider_id,
              text_generation: text,
            }).propose(request, runOptions);
          } catch (error) {
            primaryFailure = { error };
          } finally {
            let cleanupFailure: { readonly error: unknown } | undefined;
            let settlementFailure: { readonly error: unknown } | undefined;
            try {
              lease?.release();
            } catch (error) {
              cleanupFailure = { error };
            }
            if (usage !== undefined) {
              try {
                usage.finishPlanning(owner);
              } catch (error) {
                cleanupFailure ??= { error };
              }
              try {
                await usage.settlePlanning(owner, configurationPlanningTaskId(owner));
              } catch (error) {
                settlementFailure = { error };
              }
            }
            if (settlementFailure !== undefined) {
              const causes = [
                primaryFailure?.error,
                cleanupFailure?.error,
                settlementFailure.error,
              ].filter((error) => error !== undefined);
              throw new Error("Agent configuration usage settlement failed", {
                cause: causes.length === 1
                  ? causes[0]
                  : new AggregateError(causes, "Agent configuration lifecycle failed"),
              });
            }
            if (primaryFailure !== undefined) throw primaryFailure.error;
            if (cleanupFailure !== undefined) throw cleanupFailure.error;
          }
          if (result === undefined) throw new Error("Agent configuration planning returned no result");
          return result;
        },
      });
    },
    conversation(): AgentConversationDecisionPort {
      if (fixtureEnabled) {
        return Object.freeze({
          async decide(
            request: AgentConversationRequestV1,
            runOptions: AgentConversationDecisionOptions,
          ): Promise<AgentConversationDecisionV1> {
            runOptions.signal.throwIfAborted();
            return {
              assistant_message: request.planning_intent === "user_requested"
                ? "方案已准备好，请确认后执行。"
                : "我已记录这些要求。你可以继续补充，或点击生成方案。",
              decision: request.planning_intent === "user_requested" ? "plan" : "continue",
              rolling_summary: request.rolling_summary ?? request.latest_user_message,
              schema_version: 1,
            };
          },
        });
      }
      return Object.freeze({
        async decide(
          request: AgentConversationRequestV1,
          runOptions: AgentConversationDecisionOptions,
        ): Promise<AgentConversationDecisionV1> {
          let lease: ProviderRegistryLease | undefined;
          try {
            lease = options.providerHost.retainAgentCurrent();
            const selected = resolvePlanningSelectionFromLease(
              lease,
              planningResolution(runOptions.modelOverrides),
            );
            if (selected === undefined) {
              throw new Error("Agent conversation model is unavailable");
            }
            const text = lease.resolveText({
              model_id: selected.model_id,
              profile_id: selected.profile_id,
              provider_id: selected.provider_id,
            });
            return new OpenAiAgentsConversationAdapter({
              model_id: selected.model_id,
              model_provider: createOnePixAgentsModelProvider({
                max_output_tokens: 4_096,
                model_id: selected.model_id,
                profile_id: selected.profile_id,
                provider_id: selected.provider_id,
                text_generation: text,
              }),
            }).decide(request, runOptions);
          } finally {
            lease?.release();
          }
        },
      });
    },
    beginPlanning,
    managedToolDefaults,
    runtime,
    selection,
  });
}

function fixtureExecutionDefaults(
  profileId: string,
): AgentExecutionModelSelectionsV1 {
  const selection = Object.freeze({
    model_id: "fixture",
    profile_id: profileId,
    provider_id: "deterministic",
  });
  return deepFreeze({
    image: selection,
    speech: selection,
    text: selection,
    video: selection,
    vision: selection,
  });
}

function resolvePlanningSelectionFromLease(
  lease: ProviderRegistryLease,
  resolution: PlanningResolution = { skip_global: false },
  capabilityCatalog: AgentCapabilityCatalogV1 = capabilityCatalogFromLease(lease),
): Omit<AgentRuntimeSelectionV1, "resolved_model_policy"> | undefined {
  const selected = resolution.explicit ??
    (resolution.skip_global ? undefined : lease.snapshot.agent_defaults.planning) ??
    firstAutomaticPlanningSelection(capabilityCatalog);
  if (selected === undefined || selected.workflow_id !== undefined) return undefined;
  const model = capabilityCatalog.find((candidate) =>
    candidate.profile_id === selected.profile_id &&
    candidate.provider_id === selected.provider_id &&
    candidate.model_id === selected.model_id &&
    candidate.workflow === undefined &&
    candidate.capabilities.includes("text")
  );
  if (model === undefined) return undefined;
  return deepFreeze({
    capability_catalog: capabilityCatalog,
    model_digest: digestSelection(
      selected.profile_id,
      selected.provider_id,
      selected.model_id,
      lease.snapshot_id,
    ),
    model_id: selected.model_id,
    planning_model_digest: digestSelection(
      selected.profile_id,
      selected.provider_id,
      selected.model_id,
      lease.snapshot_id,
    ),
    ...(model.managed_tools === undefined
      ? {}
      : { managed_tools: [...model.managed_tools] }),
    profile_id: model.profile_id,
    provider_id: selected.provider_id,
    snapshot_id: lease.snapshot_id,
  });
}

function resolveRuntimeSelectionFromLease(
  lease: ProviderRegistryLease,
  overrides?: AgentModelOverrides,
): AgentRuntimeSelectionV1 | undefined {
  const capabilityCatalog = capabilityCatalogFromLease(lease);
  const planning = resolvePlanningSelectionFromLease(
    lease,
    planningResolution(overrides),
    capabilityCatalog,
  );
  if (planning === undefined) return undefined;
  const executionPolicy = resolveExecutionPolicy(
    capabilityCatalog,
    lease.defaults,
    overrides?.execution,
  );
  if (executionPolicy === undefined) return undefined;
  const resolvedModelPolicy = deepFreeze(agentResolvedModelPolicyV2Schema.parse({
    ...executionPolicy,
    planning: {
      model_id: planning.model_id,
      profile_id: planning.profile_id,
      provider_id: planning.provider_id,
    },
    schema_version: 2,
  }));
  return deepFreeze({
    ...planning,
    model_digest: digestSelection(
      planning.profile_id,
      planning.provider_id,
      planning.model_id,
      planning.snapshot_id,
      executionPolicy.execution,
    ),
    resolved_model_policy: resolvedModelPolicy,
  });
}

function resolveExecutionPolicy(
  capabilityCatalog: AgentCapabilityCatalogV1,
  defaults: Readonly<{
    readonly [Capability in AgentExecutionModelCapability]?:
      AgentExactModelSelectionV1 | undefined;
  }>,
  explicit: Partial<Record<
    AgentExecutionModelCapability,
    AgentExactModelSelectionV1 | null | undefined
  >> | undefined,
): Readonly<{
  automatic_execution: readonly AgentExecutionModelCapability[];
  execution: AgentExecutionModelSelectionsV1;
}> | undefined {
  const resolved: Partial<
    Record<AgentExecutionModelCapability, AgentExactModelSelectionV1>
  > = {};
  const automatic: AgentExecutionModelCapability[] = [];
  for (const capability of agentExecutionModelCapabilities) {
    const hasExplicit = explicit !== undefined &&
      Object.prototype.hasOwnProperty.call(explicit, capability);
    const requested = explicit?.[capability];
    if (hasExplicit && requested === null) {
      automatic.push(capability);
      continue;
    }
    const selected = exactCatalogSelection(
      capabilityCatalog,
      requested ?? defaults[capability],
      capability,
    );
    if (hasExplicit && requested !== undefined && selected === undefined) return undefined;
    if (selected === undefined) automatic.push(capability);
    else resolved[capability] = selected;
  }
  return deepFreeze({
    automatic_execution: automatic,
    execution: resolved as AgentExecutionModelSelectionsV1,
  });
}

interface PlanningResolution {
  readonly explicit?: AgentExactModelSelectionV1 | undefined;
  readonly skip_global: boolean;
}

function planningResolution(overrides?: AgentModelOverrides): PlanningResolution {
  if (overrides?.schema_version === 2 && overrides.planning === null) {
    return { skip_global: true };
  }
  const explicit = overrides?.planning;
  return {
    ...(explicit === undefined || explicit === null ? {} : { explicit }),
    skip_global: false,
  };
}

function planningResolutionForRequest(request: AgentPlanRequestV2): PlanningResolution {
  if (request.resolved_model_policy !== undefined) {
    return { explicit: request.resolved_model_policy.planning, skip_global: true };
  }
  return planningResolution(request.model_overrides);
}

function firstAutomaticPlanningSelection(
  capabilityCatalog: AgentCapabilityCatalogV1,
): AgentExactModelSelectionV1 | undefined {
  const entry = capabilityCatalog.find((candidate) =>
    candidate.workflow === undefined && candidate.capabilities.includes("text")
  );
  return entry === undefined
    ? undefined
    : Object.freeze({
        model_id: entry.model_id,
        profile_id: entry.profile_id,
        provider_id: entry.provider_id,
      });
}

function samePlanningSelection(
  selected: AgentRuntimeSelectionV1,
  explicit: AgentExactModelSelectionV1,
): boolean {
  return explicit.workflow_id === undefined &&
    explicit.profile_id === selected.profile_id &&
    explicit.provider_id === selected.provider_id &&
    explicit.model_id === selected.model_id;
}

function effectivePlanningSelection(
  request: AgentPlanRequestV2,
): AgentExactModelSelectionV1 | undefined {
  const selection = request.resolved_model_policy?.planning ?? request.model_overrides?.planning;
  return selection ?? undefined;
}

function capabilityDefaultsFromLease(
  lease: ProviderRegistryLease,
  capabilityCatalog: AgentCapabilityCatalogV1,
): AgentExecutionModelSelectionsV1 {
  const defaults: Partial<
    Record<AgentExecutionModelCapability, AgentExactModelSelectionV1>
  > = {};
  for (const capability of agentExecutionModelCapabilities) {
    const selection = exactCatalogSelection(
      capabilityCatalog,
      lease.defaults[capability],
      capability,
    );
    if (selection !== undefined) defaults[capability] = selection;
  }
  return deepFreeze(defaults) as AgentExecutionModelSelectionsV1;
}

function exactCatalogSelection(
  capabilityCatalog: AgentCapabilityCatalogV1,
  selection: Readonly<{
    model_id: string;
    profile_id: string;
    provider_id: string;
    workflow_id?: string | undefined;
  }> | undefined,
  capability: AgentExecutionModelCapability,
): AgentExactModelSelectionV1 | undefined {
  if (selection === undefined) return undefined;
  const entry = capabilityCatalog.find((candidate) =>
    candidate.profile_id === selection.profile_id &&
    candidate.provider_id === selection.provider_id &&
    candidate.model_id === selection.model_id &&
    candidate.workflow?.workflow_id === selection.workflow_id &&
    candidate.capabilities.includes(capability)
  );
  if (entry === undefined) return undefined;
  return Object.freeze({
    model_id: entry.model_id,
    profile_id: entry.profile_id,
    provider_id: entry.provider_id,
    ...(entry.workflow === undefined
      ? {}
      : { workflow_id: entry.workflow.workflow_id }),
  });
}

function capabilityCatalogFromLease(
  lease: ProviderRegistryLease,
): AgentCapabilityCatalogV1 {
  const profiles = new Map(lease.snapshot.profiles.map((profile) => [profile.profile_id, profile]));
  const entries: unknown[] = [];
  for (const { model, profile_id: profileId } of lease.catalog) {
    const profile = profiles.get(profileId);
    if (
      profile === undefined ||
      !profile.enabled ||
      !model.verified ||
      model.provider_id !== profile.provider_id ||
      !profile.models.some((candidate) =>
        candidate.model_id === model.model_id &&
        candidate.provider_id === model.provider_id &&
        candidate.verified
      )
    ) continue;
    const capabilities = model.capabilities
      .filter((capability): capability is AgentCapability =>
        agentExecutionModelCapabilitySet.has(capability)
      )
      .sort(compareText);
    if (capabilities.length === 0) continue;
    entries.push({
      alias: profile.alias,
      capabilities,
      ...(model.managed_tools === undefined
        ? {}
        : { managed_tools: [...model.managed_tools] }),
      model_display_name: model.model_id,
      model_id: model.model_id,
      profile_id: profile.profile_id,
      provider_display_name: profile.display_name,
      provider_id: profile.provider_id,
    });
  }
  for (const { profile_id: profileId, workflow } of lease.workflow_catalog) {
    const profile = profiles.get(profileId);
    const model = profile?.models.find((candidate) =>
      candidate.model_id === workflow.model_id &&
      candidate.provider_id === workflow.provider_id &&
      candidate.verified &&
      candidate.capabilities.includes("workflow")
    );
    if (profile === undefined || !profile.enabled || model === undefined) continue;
    entries.push({
      alias: profile.alias,
      capabilities: [...workflow.capabilities].sort(compareText),
      model_display_name: model.model_id,
      model_id: model.model_id,
      profile_id: profile.profile_id,
      provider_display_name: profile.display_name,
      provider_id: profile.provider_id,
      workflow: {
        display_name: workflow.display_name,
        workflow_id: workflow.workflow_id,
      },
    });
  }
  entries.sort((left, right) => {
    const a = left as {
      readonly model_id: string;
      readonly profile_id: string;
      readonly workflow?: { readonly workflow_id: string } | undefined;
    };
    const b = right as typeof a;
    return compareText(a.profile_id, b.profile_id) ||
      compareText(a.model_id, b.model_id) ||
      compareText(a.workflow?.workflow_id ?? "", b.workflow?.workflow_id ?? "");
  });
  const parsed = agentCapabilityCatalogSchema.safeParse(entries);
  if (!parsed.success) throw new AgentCatalogProjectionError();
  return deepFreeze(parsed.data);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function deepFreeze<T>(value: T, visited = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || visited.has(value)) return value;
  visited.add(value);
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if ("value" in descriptor) deepFreeze(descriptor.value, visited);
  }
  return Object.freeze(value);
}

class AgentCatalogProjectionError extends Error {}

function digestSelection(
  profileId: string,
  providerId: string,
  modelId: string,
  snapshotId: string,
  execution: AgentExecutionModelSelectionsV1 = {},
): string {
  const hash = createHash("sha256")
    .update(`${profileId}\u0000${providerId}\u0000${modelId}\u0000${snapshotId}`, "utf8");
  for (const capability of agentExecutionModelCapabilities) {
    const selection = execution[capability];
    if (selection === undefined) continue;
    hash.update(
      `\u0000${capability}\u0000${selection.profile_id}\u0000${selection.provider_id}` +
      `\u0000${selection.model_id}\u0000${selection.workflow_id ?? ""}`,
      "utf8",
    );
  }
  return hash.digest("hex");
}

function defaultRuntimeBuilder(input: AgentRuntimeBuilderInput): AgentRuntimePortV2 {
  const modelProvider = createOnePixAgentsModelProvider({
    ...(input.managed_text_generation === undefined
      ? {}
      : { managed_text_generation: input.managed_text_generation }),
    max_output_tokens: 32_768,
    model_id: input.model_id,
    profile_id: input.profile_id,
    provider_id: input.provider_id,
    text_generation: input.text_generation,
  });
  return new OpenAiAgentsPlanningAdapter({
    execution_request_schemas: input.execution_request_schemas,
    model_id: input.model_id,
    model_provider: modelProvider,
    prompt_version: input.prompt_version,
    validate_execution_request: input.validate_execution_request,
    ...(input.trace === undefined ? {} : { trace: input.trace }),
  });
}

function defaultConfigurationPlanningBuilder(
  input: AgentConfigurationPlanningBuilderInput,
): AgentConfigurationPlanningPort {
  const modelProvider = createOnePixAgentsModelProvider({
    max_output_tokens: 32_768,
    model_id: input.model_id,
    profile_id: input.profile_id,
    provider_id: input.provider_id,
    text_generation: input.text_generation,
  });
  return new OpenAiAgentsConfigurationPlanningAdapter({
    commands: input.commands,
    model_id: input.model_id,
    model_provider: modelProvider,
  });
}

function configurationPlanningTaskId(agentSessionId: string): TaskId {
  const digest = createHash("sha256").update(agentSessionId, "utf8").digest("hex");
  return taskIdSchema.parse(`task_${digest.slice(0, 26)}`);
}
