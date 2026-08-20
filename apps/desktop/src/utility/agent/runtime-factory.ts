import { createHash } from "node:crypto";

import {
  agentCapabilityCatalogSchema,
  agentPlanCandidateV2Schema,
  type AgentCapability,
  type AgentCapabilityCatalogV1,
  type AgentContextV2,
  type AgentPlanCandidateV2Result,
  type AgentPlanRequestV2,
  type AgentRunOptionsV2,
  type AgentRuntimePortV2,
  type AgentConfigurationPlanningRequestV1,
  type AgentConfigurationPlanV1,
} from "@onepix/agent-contracts";
import {
  createOnePixAgentsModelProvider,
  OpenAiAgentsConfigurationPlanningAdapter,
  OpenAiAgentsPlanningAdapter,
  type AgentConfigurationPlanningPort,
  type ConfigurationPlanningInputDefinition,
} from "@onepix/agent-runtime";
import type { AgentAvailabilityV1 } from "@onepix/contracts";
import type {
  ProviderRegistryLease,
  TextGenerationPort,
} from "@onepix/model-ports";

import type { UtilityExecutionMode } from "../../utility-execution-mode.js";

const fixtureProfileId = "provider_profile_00000000000000000000000000";
const fixtureDriftProfileId = "provider_profile_00000000000000000000000005";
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
const fixtureModelDigest = digestSelection(
  fixtureProfileId,
  "deterministic",
  "fixture",
  "fixture",
);

export interface AgentRuntimeSelectionV1 {
  readonly capability_catalog: AgentCapabilityCatalogV1;
  readonly model_digest: string;
  readonly model_id: string;
  readonly profile_id: string;
  readonly provider_id: string;
  readonly snapshot_id: string;
}

export interface AgentRuntimeBuilderInput extends AgentRuntimeSelectionV1 {
  readonly prompt_version: string;
  readonly text_generation: TextGenerationPort;
}

export interface AgentRuntimeFactory {
  readonly runtime: AgentRuntimePortV2;
  availability(): Promise<AgentAvailabilityV1>;
  configurationPlanning(
    commands: readonly ConfigurationPlanningInputDefinition[],
  ): AgentConfigurationPlanningPort;
  selection(): Promise<AgentRuntimeSelectionV1 | undefined>;
}

export interface AgentRuntimeFactoryOptions {
  readonly executionMode: UtilityExecutionMode;
  readonly fixtureCatalogDrifted?: (() => boolean) | undefined;
  readonly fixtureRuntime?: AgentRuntimePortV2;
  readonly providerHost: { retainCurrent(): ProviderRegistryLease };
  readonly resourceUsage?: {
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

  const fixtureSelection = (): AgentRuntimeSelectionV1 => {
    return Object.freeze({
      capability_catalog: fixtureCapabilityCatalog,
      model_digest: fixtureModelDigest,
      model_id: "fixture",
      profile_id: fixtureProfileId,
      provider_id: "deterministic",
      snapshot_id: "fixture",
    });
  };

  const selection = async (): Promise<AgentRuntimeSelectionV1 | undefined> => {
    if (fixtureEnabled) {
      return fixtureSelection();
    }
    let lease: ProviderRegistryLease | undefined;
    try {
      lease = options.providerHost.retainCurrent();
      return selectionFromLease(lease);
    } catch {
      return undefined;
    } finally {
      lease?.release();
    }
  };

  const runtime: AgentRuntimePortV2 = Object.freeze({
    async plan(
      request: AgentPlanRequestV2,
      context: AgentContextV2,
      runOptions: AgentRunOptionsV2,
    ): Promise<AgentPlanCandidateV2Result> {
      if (fixtureEnabled) {
        const selected = fixtureSelection();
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
        lease = options.providerHost.retainCurrent();
        const selected = selectionFromLease(lease);
        if (selected === undefined) {
          return { reason: "agent_disabled", status: "disabled" };
        }
        const rawText = lease.resolveText({
          model_id: selected.model_id,
          profile_id: selected.profile_id,
          provider_id: selected.provider_id,
        });
        const text = options.resourceUsage?.wrapText(
          request.agent_session_id,
          rawText,
        ) ?? rawText;
        const adapter = runtimeBuilder({
          ...selected,
          prompt_version: request.prompt_version,
          text_generation: text,
        });
        const result = await adapter.plan(request, context, runOptions);
        if (result.status !== "candidate") return result;
        return Object.freeze({
          candidate: agentPlanCandidateV2Schema.parse({
            ...result.candidate,
            model_digest: selected.model_digest,
          }),
          status: "candidate" as const,
        });
      } finally {
        lease?.release();
      }
    },
  });

  return Object.freeze({
    async availability(): Promise<AgentAvailabilityV1> {
      if (fixtureEnabled) {
        const drifted = options.fixtureCatalogDrifted?.() === true;
        return {
          available: true,
          capability_catalog: drifted
            ? fixtureDriftCapabilityCatalog
            : fixtureCapabilityCatalog,
          provider_profile_id: drifted ? fixtureDriftProfileId : fixtureProfileId,
        };
      }
      let lease: ProviderRegistryLease | undefined;
      try {
        lease = options.providerHost.retainCurrent();
        const selected = selectionFromLease(lease);
        return selected === undefined
          ? { available: false, reason: "provider_unavailable" }
          : {
              available: true,
              capability_catalog: selected.capability_catalog,
              provider_profile_id: selected.profile_id,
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
          request: AgentConfigurationPlanningRequestV1,
          runOptions: { readonly signal: AbortSignal },
        ): Promise<AgentConfigurationPlanV1> {
          let lease: ProviderRegistryLease | undefined;
          try {
            lease = options.providerHost.retainCurrent();
            const selected = selectionFromLease(lease);
            if (selected === undefined) throw new Error("Agent configuration model is unavailable");
            const text = lease.resolveText({
              model_id: selected.model_id,
              profile_id: selected.profile_id,
              provider_id: selected.provider_id,
            });
            const modelProvider = createOnePixAgentsModelProvider({
              max_output_tokens: 32_768,
              model_id: selected.model_id,
              profile_id: selected.profile_id,
              provider_id: selected.provider_id,
              text_generation: text,
            });
            return await new OpenAiAgentsConfigurationPlanningAdapter({
              commands: capturedCommands,
              model_id: selected.model_id,
              model_provider: modelProvider,
            }).propose(request, runOptions);
          } finally {
            lease?.release();
          }
        },
      });
    },
    runtime,
    selection,
  });
}

function selectionFromLease(
  lease: ProviderRegistryLease,
): AgentRuntimeSelectionV1 | undefined {
  const selected = lease.defaults.text;
  if (selected === undefined) return undefined;
  const profile = lease.snapshot.profiles.find((candidate) =>
    candidate.enabled &&
    candidate.profile_id === selected.profile_id &&
    candidate.provider_id === selected.provider_id &&
    candidate.models.some((model) =>
      model.model_id === selected.model_id &&
      model.verified &&
      model.capabilities.includes("text")
    )
  );
  if (profile === undefined) return undefined;
  const capabilityCatalog = capabilityCatalogFromLease(lease);
  return Object.freeze({
    capability_catalog: capabilityCatalog,
    model_digest: digestSelection(
      selected.profile_id,
      selected.provider_id,
      selected.model_id,
      lease.snapshot_id,
    ),
    model_id: selected.model_id,
    profile_id: profile.profile_id,
    provider_id: selected.provider_id,
    snapshot_id: lease.snapshot_id,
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
      .filter((capability): capability is AgentCapability => capability !== "workflow")
      .sort(compareText);
    if (capabilities.length === 0) continue;
    entries.push({
      alias: profile.alias,
      capabilities,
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
): string {
  return createHash("sha256")
    .update(`${profileId}\u0000${providerId}\u0000${modelId}\u0000${snapshotId}`, "utf8")
    .digest("hex");
}

function defaultRuntimeBuilder(input: AgentRuntimeBuilderInput): AgentRuntimePortV2 {
  const modelProvider = createOnePixAgentsModelProvider({
    max_output_tokens: 32_768,
    model_id: input.model_id,
    profile_id: input.profile_id,
    provider_id: input.provider_id,
    text_generation: input.text_generation,
  });
  return new OpenAiAgentsPlanningAdapter({
    model_id: input.model_id,
    model_provider: modelProvider,
    prompt_version: input.prompt_version,
  });
}
