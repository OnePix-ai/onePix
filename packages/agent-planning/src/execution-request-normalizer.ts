import {
  AgentPlanningFailure,
  agentPlanCandidateV2Schema,
  type AgentPlanCandidateV2,
  type JsonValue,
} from "@onepix/agent-contracts";
import {
  audioTranscriptionInputSchema,
  createActionTransferInput,
  createAssetBasedInput,
  createDigitalHumanInput,
  createImageToVideoInput,
  createStandardInput,
  standardDraftInputSchema,
  type CapabilitySelection,
} from "@onepix/application";
import { desktopBatchCreateInputSchema } from "@onepix/contracts/batch";
import type { TemplateBundleRef } from "@onepix/domain";

import type {
  AgentExecutionRequestNormalizerPort,
} from "./ports.js";
import type { PlanValidationContext } from "./plan-validator.js";

type AgentExecutionKind =
  | "action-transfer"
  | "asset-based"
  | "audio-transcription"
  | "batch"
  | "digital-human"
  | "image-to-video"
  | "standard";

export interface AgentExecutionRequestNormalizerDependencies {
  resolveDefaultTemplate(
    kind: "standard" | "asset-based",
  ): Promise<TemplateBundleRef>;
  resolveTemplateCategory(
    template: TemplateBundleRef,
  ): Promise<"static" | "image" | "video">;
  resolveSpeechVoiceId(
    selection: CapabilitySelection,
    requestedVoiceId: string | undefined,
  ): Promise<string | undefined>;
}

async function resolveTemplateCategory(
  dependencies: AgentExecutionRequestNormalizerDependencies,
  template: TemplateBundleRef,
): Promise<"static" | "image" | "video"> {
  try {
    return await dependencies.resolveTemplateCategory(template);
  } catch (error) {
    if (error instanceof AgentPlanningFailure) throw error;
    throw unexpectedInternalFailure();
  }
}

function sameSelection(
  selection: CapabilitySelection,
  candidate: {
    readonly model_id: string;
    readonly profile_id: string;
    readonly provider_id: string;
    readonly workflow?: { readonly workflow_id: string } | undefined;
  },
): boolean {
  return selection.model_id === candidate.model_id &&
    selection.profile_id === candidate.profile_id &&
    selection.provider_id === candidate.provider_id &&
    selection.workflow_id === candidate.workflow?.workflow_id;
}

function normalizeStandardVisualSelection(
  visual: ReturnType<typeof standardDraftInputSchema.parse>["visual"],
  category: "static" | "image" | "video",
  validation: PlanValidationContext,
): ReturnType<typeof standardDraftInputSchema.parse>["visual"] {
  if (category === "static") {
    return {
      mode: "none",
      ...(visual.max_prompt_words === undefined
        ? {}
        : { max_prompt_words: visual.max_prompt_words }),
      ...(visual.min_prompt_words === undefined
        ? {}
        : { min_prompt_words: visual.min_prompt_words }),
    };
  }
  if ("mode" in visual) throw schemaMismatch();
  const context = validation.context;
  const selected = context.capability_catalog.find((candidate) =>
    sameSelection(visual, candidate)
  );
  if (selected?.capabilities.includes(category) === true) return visual;

  const automatic = context.resolved_model_policy?.schema_version === 2 &&
    context.resolved_model_policy.automatic_execution.includes(category);
  if (!automatic) throw schemaMismatch();
  const replacement = context.capability_catalog.find((candidate) =>
    candidate.capabilities.includes(category)
  );
  if (replacement === undefined) throw schemaMismatch();
  return {
    ...(visual.max_prompt_words === undefined
      ? {}
      : { max_prompt_words: visual.max_prompt_words }),
    ...(visual.min_prompt_words === undefined
      ? {}
      : { min_prompt_words: visual.min_prompt_words }),
    model_id: replacement.model_id,
    profile_id: replacement.profile_id,
    provider_id: replacement.provider_id,
    ...(replacement.workflow === undefined
      ? {}
      : { workflow_id: replacement.workflow.workflow_id }),
  };
}

function schemaMismatch(): AgentPlanningFailure {
  return new AgentPlanningFailure({
    code: "invalid_model_output",
    diagnostic: {
      reason: "model_output_schema_mismatch",
      schema_version: 1,
      stage: "plan_validation",
    },
    retryable: true,
  });
}

function unexpectedInternalFailure(): AgentPlanningFailure {
  return new AgentPlanningFailure({
    code: "internal_error",
    diagnostic: {
      reason: "unexpected_internal_failure",
      schema_version: 1,
      stage: "plan_validation",
    },
    retryable: true,
  });
}

async function resolveDefaultTemplate(
  dependencies: AgentExecutionRequestNormalizerDependencies,
  kind: "standard" | "asset-based",
): Promise<TemplateBundleRef> {
  try {
    return await dependencies.resolveDefaultTemplate(kind);
  } catch (error) {
    if (error instanceof AgentPlanningFailure) throw error;
    throw unexpectedInternalFailure();
  }
}

async function resolveSpeechVoiceId(
  dependencies: AgentExecutionRequestNormalizerDependencies,
  selection: CapabilitySelection,
  requestedVoiceId: string | undefined,
): Promise<string> {
  try {
    const voiceId = await dependencies.resolveSpeechVoiceId(
      selection,
      requestedVoiceId,
    );
    if (voiceId === undefined) throw schemaMismatch();
    return voiceId;
  } catch (error) {
    if (error instanceof AgentPlanningFailure) throw error;
    throw unexpectedInternalFailure();
  }
}

function candidateExecutionRequest(
  value: JsonValue,
): { readonly input: JsonValue; readonly kind: string } {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    typeof value.kind !== "string" ||
    !("input" in value)
  ) {
    throw schemaMismatch();
  }
  return { input: value.input, kind: value.kind };
}

function expectedExecutionKind(
  validation: PlanValidationContext,
): AgentExecutionKind {
  const kind = validation.request.capability_requirements.includes("batch")
    ? "batch"
    : validation.request.pipeline.id;
  switch (kind) {
    case "action-transfer":
    case "asset-based":
    case "audio-transcription":
    case "batch":
    case "digital-human":
    case "image-to-video":
    case "standard":
      return kind;
    default:
      throw schemaMismatch();
  }
}

export class DeterministicAgentExecutionRequestNormalizer
  implements AgentExecutionRequestNormalizerPort {
  private readonly dependencies: AgentExecutionRequestNormalizerDependencies;

  constructor(
    dependencies: AgentExecutionRequestNormalizerDependencies,
  ) {
    this.dependencies = dependencies;
  }

  async normalize(
    rawCandidate: AgentPlanCandidateV2,
    validation: PlanValidationContext,
  ): Promise<AgentPlanCandidateV2> {
    try {
      const candidate = agentPlanCandidateV2Schema.parse(rawCandidate);
      const executionRequest = candidateExecutionRequest(
        candidate.execution_request,
      );
      const kind = expectedExecutionKind(validation);
      if (executionRequest.kind !== kind) throw schemaMismatch();

      let input;
      switch (kind) {
        case "standard": {
          const draft = standardDraftInputSchema.parse(executionRequest.input);
          const defaultTemplate = await resolveDefaultTemplate(
            this.dependencies,
            "standard",
          );
          const currentDraft = draft.template?.id === defaultTemplate.id
            ? { ...draft, template: defaultTemplate }
            : draft;
          const template = currentDraft.template ?? defaultTemplate;
          const templateCategory = await resolveTemplateCategory(
            this.dependencies,
            template,
          );
          const visual = normalizeStandardVisualSelection(
            currentDraft.visual,
            templateCategory,
            validation,
          );
          const resolvedDraft = {
            ...currentDraft,
            visual,
            ...(currentDraft.speech.mode === "direct"
              ? {
                speech: {
                  ...currentDraft.speech,
                  speed: currentDraft.speech.speed ?? 1,
                  voice_id: await resolveSpeechVoiceId(
                    this.dependencies,
                    currentDraft.speech.selection,
                    currentDraft.speech.voice_id,
                  ),
                },
              }
              : {}),
          };
          input = createStandardInput(resolvedDraft, {
            defaultTemplate,
          });
          break;
        }
        case "asset-based":
          input = createAssetBasedInput(executionRequest.input, {
            defaultTemplate:
              await resolveDefaultTemplate(this.dependencies, "asset-based"),
          });
          break;
        case "digital-human":
          input = createDigitalHumanInput(executionRequest.input);
          break;
        case "image-to-video":
          input = createImageToVideoInput(executionRequest.input);
          break;
        case "action-transfer":
          input = createActionTransferInput(executionRequest.input);
          break;
        case "audio-transcription":
          input = audioTranscriptionInputSchema.parse(executionRequest.input);
          break;
        case "batch":
          input = desktopBatchCreateInputSchema.parse(executionRequest.input);
          break;
      }

      return agentPlanCandidateV2Schema.parse({
        ...candidate,
        execution_request: { input, kind },
      });
    } catch (error) {
      if (error instanceof AgentPlanningFailure) throw error;
      throw schemaMismatch();
    }
  }
}
