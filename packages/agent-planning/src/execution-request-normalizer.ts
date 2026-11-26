import {normalizeCreationPlanningAssetPreparation,normalizeCreationPlanningWorkAuthoring,normalizeCreationPlanningWorkNativeReference} from "./creation-work-authoring.js";
import {sealSeriesAuthoring,sealSeriesRetryAuthoring,seriesAuthoringIssue,type SeriesAuthoringOwner} from "./series-authoring.js";
import {z} from "zod";
import {executionInputValidationFailure} from "./execution-input-validation.js";
import { planningValidationFeedback } from "./planning-validation-diagnostic.js";
import {
  AgentPlanningFailure,
  agentPlanCandidateV2Schema,
  type AgentPlanCandidateV2,
  type JsonValue,
} from "@onepix/agent-contracts";
import {
  seriesProductionAuthoringInputSchema,seriesProductionInputSchema,seriesRetainedRetryInputSchema,shortDramaPipelineInputSchema,assetPreparationPipelineInputSchema,
  audioTranscriptionInputSchema,
  createActionTransferInput,
  createAssetBasedInput,
  createDigitalHumanInput,
  createImageToVideoInput,
  imageToVideoInputSchema,
  createStandardInput,
  standardDraftInputSchema,
  compositionClockFits, pipelineAuthoredInputsFit,
  type CapabilitySelection,
} from "@onepix/application";
import { desktopBatchCreateInputSchema } from "@onepix/contracts/batch";
import type { TemplateBundleRef } from "@onepix/domain";

import { parseAgentExecutionRequest, type AgentExecutionRequestV1 } from "./execution-request.js";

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
  listNativeTemplates?(): Promise<readonly TemplateBundleRef[]>;
  seriesAuthoringOwner?(agentSessionId:string):Promise<SeriesAuthoringOwner|undefined>;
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

function normalizationFailure(error: unknown): AgentPlanningFailure {
  const feedback = planningValidationFeedback(error, "normalization");
  return new AgentPlanningFailure({
    code: feedback.kind === "unexpected" ? "internal_error" : "invalid_model_output",
    diagnostic: {
      reason: feedback.kind === "unexpected" ? "unexpected_internal_failure" : "model_output_schema_mismatch",
      schema_version: 1,
      stage: "plan_validation",
      planning_feedback: feedback,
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
      const candidate=agentPlanCandidateV2Schema.parse(rawCandidate);
      if(candidateExecutionRequest(candidate.execution_request).kind!==expectedExecutionKind(validation))throw schemaMismatch();
      const seriesOwner=candidateExecutionRequest(candidate.execution_request).kind==="series-production"?await this.dependencies.seriesAuthoringOwner?.(validation.request.agent_session_id):undefined;
      let execution=await this.normalizeExecutionRequest(candidate.execution_request,seriesOwner);
      if(execution.kind==="asset-preparation"&&(validation.request.constraints.native_work!==undefined||validation.request.constraints.current_work_ref!==undefined)){
       execution={kind:"asset-preparation",input:normalizeCreationPlanningAssetPreparation(validation.request.constraints.native_work,validation.request.constraints.current_work_ref,execution.input)};
      }
      if(validation.request.constraints.creation_work!==undefined&&execution.kind==="short-drama"){
       execution={kind:"short-drama",input:normalizeCreationPlanningWorkNativeReference(validation.request.constraints.creation_work,execution.input)};
      }
      if(validation.request.constraints.creation_work!==undefined&&(execution.kind==="standard"||execution.kind==="asset-based")){
       const authoring=normalizeCreationPlanningWorkAuthoring(validation.request.constraints.creation_work,execution.input.authoring,execution.kind);
       if(authoring)execution=execution.kind==="standard"?{kind:"standard",input:{...execution.input,authoring}}:{kind:"asset-based",input:{...execution.input,authoring}};
      }
      if (execution.kind === "standard" && execution.input.authoring?.shots) {
        const { authoring, video_fps, title } = execution.input;
        const shots = authoring.shots!;
        const fps = authoring.output?.fps ?? {numerator:video_fps,denominator:1};
        const frames = authoring.output?.duration_frames ?? shots.reduce((sum, shot) => sum + (shot.duration_frames ?? Math.round(5 * fps.numerator / fps.denominator)), 0);
        const path = !compositionClockFits(frames,fps) ? "output" :
          !pipelineAuthoredInputsFit(shots,authoring.narration,authoring.effect_tracks,title ? 1 : 0) ? "shots" : undefined;
        if (path) throw new z.ZodError([{code:"custom",path:["execution_request","input","authoring",path],message:"Authored composition exceeds capacity"}]);
      }
      return agentPlanCandidateV2Schema.parse({...candidate,execution_request:execution});
    } catch(error) {
      if(error instanceof AgentPlanningFailure)throw error;
      throw normalizationFailure(error);
    }
  }

  /** Shared host normalization before either formal approval or direct command admission. */
  async normalizeExecutionRequest(raw: JsonValue,seriesOwner?:SeriesAuthoringOwner): Promise<AgentExecutionRequestV1> {
    let inputOnly=true;
    try {
      const executionRequest=candidateExecutionRequest(raw);
      const kind=executionRequest.kind;
      let input;
      switch (kind) {
        case "series-production":{
          const series=seriesOwner?.readRetainedRetryInput
            ?await sealSeriesRetryAuthoring(seriesRetainedRetryInputSchema.parse(executionRequest.input),seriesOwner)
            :await sealSeriesAuthoring(seriesProductionAuthoringInputSchema.parse(executionRequest.input),seriesOwner);
          const templates=await this.dependencies.listNativeTemplates?.();
          if(!templates)seriesAuthoringIssue(["episodes"],"series_template_owner_required");
          input=seriesProductionInputSchema.parse({...series,episodes:series.episodes.map((episode,index)=>({...episode,recipe:{...episode.recipe,template:this.nativeTemplate(episode.recipe.template,templates,["episodes",index,"recipe","template"],!seriesOwner?.readRetainedRetryInput)}}))});
          await seriesOwner!.check();break;
        }
        case "short-drama":{
          const drama=shortDramaPipelineInputSchema.parse(executionRequest.input);
          input=this.dependencies.listNativeTemplates?{...drama,template:this.nativeTemplate(drama.template,await this.dependencies.listNativeTemplates(),["template"])}:drama;break;
        }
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
        case "image-to-video": {
          const normalized = imageToVideoInputSchema.safeParse(executionRequest.input);
          input = normalized.success ? normalized.data : createImageToVideoInput(executionRequest.input);
          break;
        }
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
        default: throw schemaMismatch();
      }

      inputOnly=false;return parseAgentExecutionRequest({input,kind});
    } catch (error) {
      if (error instanceof AgentPlanningFailure) throw error;
      if(error instanceof z.ZodError)throw executionInputValidationFailure(error,inputOnly?["input"]:[]);
      throw normalizationFailure(error);
    }
  }
  private nativeTemplate(authored:TemplateBundleRef,templates:readonly TemplateBundleRef[],path:(string|number)[],allowFallback=true):TemplateBundleRef{
    const exact=templates.find(ref=>ref.id===authored.id&&ref.version===authored.version&&ref.digest===authored.digest);
    const template=exact??(allowFallback&&templates.length===1?templates[0]:undefined);
    if(!template)seriesAuthoringIssue(path,"native_template_selection_required");
    return template;
  }
}
