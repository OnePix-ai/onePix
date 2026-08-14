import { createHash } from "node:crypto";

import {
  agentPlanCandidateV2Schema,
  type AgentContextV2,
  type AgentPlanCandidateV2Result,
  type AgentPlanRequestV2,
  type AgentRunOptionsV2,
  type AgentRuntimePortV2,
} from "@onepix/agent-contracts";
import {
  createOnePixAgentsModelProvider,
  OpenAiAgentsPlanningAdapter,
} from "@onepix/agent-runtime";
import type { AgentAvailabilityV1 } from "@onepix/contracts";
import type {
  ProviderRegistryLease,
  TextGenerationPort,
} from "@onepix/model-ports";

import type { UtilityExecutionMode } from "../../utility-execution-mode.js";

const fixtureProfileId = "provider_profile_00000000000000000000000000";
const fixtureModelDigest = digestSelection("fixture", "fixture-agent-model", "fixture");

export interface AgentRuntimeSelectionV1 {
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
  selection(): Promise<AgentRuntimeSelectionV1 | undefined>;
}

export interface AgentRuntimeFactoryOptions {
  readonly executionMode: UtilityExecutionMode;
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

  const selection = async (): Promise<AgentRuntimeSelectionV1 | undefined> => {
    if (fixtureEnabled) {
      return Object.freeze({
        model_digest: fixtureModelDigest,
        model_id: "fixture-agent-model",
        profile_id: fixtureProfileId,
        provider_id: "fixture",
        snapshot_id: "fixture",
      });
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
        const result = await options.fixtureRuntime!.plan(request, context, runOptions);
        if (result.status !== "candidate") return result;
        return Object.freeze({
          candidate: agentPlanCandidateV2Schema.parse({
            ...result.candidate,
            model_digest: fixtureModelDigest,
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
      const selected = await selection();
      return selected === undefined
        ? { available: false, reason: "provider_unavailable" }
        : { available: true, provider_profile_id: selected.profile_id };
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
    candidate.provider_id === selected.provider_id &&
    candidate.models.some((model) =>
      model.model_id === selected.model_id &&
      model.verified &&
      model.capabilities.includes("text")
    )
  );
  if (profile === undefined) return undefined;
  return Object.freeze({
    model_digest: digestSelection(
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

function digestSelection(providerId: string, modelId: string, snapshotId: string): string {
  return createHash("sha256")
    .update(`${providerId}\u0000${modelId}\u0000${snapshotId}`, "utf8")
    .digest("hex");
}

function defaultRuntimeBuilder(input: AgentRuntimeBuilderInput): AgentRuntimePortV2 {
  const modelProvider = createOnePixAgentsModelProvider({
    max_output_tokens: 32_768,
    model_id: input.model_id,
    provider_id: input.provider_id,
    text_generation: input.text_generation,
  });
  return new OpenAiAgentsPlanningAdapter({
    model_id: input.model_id,
    model_provider: modelProvider,
    prompt_version: input.prompt_version,
  });
}
