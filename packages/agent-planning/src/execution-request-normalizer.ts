import {
  AgentPlanningFailure,
  agentPlanCandidateV2Schema,
  type AgentPlanCandidateV2,
  type JsonValue,
} from "@onepix/agent-contracts";
import {
  seriesProductionInputSchema,shortDramaPipelineInputSchema,assetPreparationPipelineInputSchema,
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
  | "series-production"
  | "short-drama"
  | "asset-preparation"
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
    case "series-production":
    case "short-drama":
    case "asset-preparation":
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
        case "series-production":input=seriesProductionInputSchema.parse(executionRequest.input);break;
        case "short-drama":input=shortDramaPipelineInputSchema.parse(executionRequest.input);break;
        case "asset-preparation":input=assetPreparationPipelineInputSchema.parse(executionRequest.input);break;
        case "standard": {
          const draft = standardDraftInputSchema.parse(executionRequest.input);
          const defaultTemplate = await resolveDefaultTemplate(
            this.dependencies,
            "standard",
          );
          const currentDraft = draft;
          const resolvedDraft = {
            ...currentDraft,
            ...(currentDraft.authoring?.narration !== false && currentDraft.speech?.mode === "direct"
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
        case "batch": {
          const batch=desktopBatchCreateInputSchema.parse(executionRequest.input);
          input=desktopBatchCreateInputSchema.parse({...batch,configuration:{...batch.configuration,template:batch.configuration.template??await resolveDefaultTemplate(this.dependencies,"standard")}});
          break;
        }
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
