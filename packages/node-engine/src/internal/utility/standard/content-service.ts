import { temporaryVideoUploadFailureMessage } from "@onepix/model-ports/temporary-video-upload-failures";
import { safeDashScopeVideoTerminalFailureClass, safeDashScopeVideoSubmitRejection, videoProviderFailureReasons } from "../provider/dashscope-video-failure.js";
import { arkVideoRateLimitReasonSchema, type DirectMediaMaterializationFailureKind } from "@onepix/provider-adapters";
import {
  type CapabilitySelection,
} from "@onepix/application";
import {
  onePixErrorRecordSchema,
  type OnePixErrorRecord,
} from "@onepix/domain";
import {
  ProviderOperationError,
  providerFailureDiagnostic,
  providerFailureErrorCode,
  textGenerationResultSchema,
  type GenerationDiagnostic,
  type ProviderFailure,
  type TextGenerationPort,
  type TextGenerationRequest,
  type TextReasoningMode,
} from "@onepix/model-ports";
import {
  standardCheckpointTitleSchema,
  standardNarrationArraySchema,
  standardVisualPromptArraySchema,
  type StandardContentPort,
  type StandardNarrationPlanRequest,
  type StandardTitlePlanRequest,
  type StandardVisualPromptPlanRequest,
} from "@onepix/pipelines";


const capabilityMissing = Object.freeze(onePixErrorRecordSchema.parse({
  code: "CONFIG_MISSING",
  message: "Standard capability is not configured",
  retryable: false,
}));
const textFailure = Object.freeze(onePixErrorRecordSchema.parse({
  code: "PROVIDER_TRANSIENT",
  message: "Text generation failed",
  retryable: true,
}));

const providerMessages: Readonly<Record<
  ReturnType<typeof providerFailureErrorCode>,
  string
>> = Object.freeze({
  AUTH_FAILED: "Text provider authentication failed",
  CONFIG_MISSING: "Text provider is not configured",
  PROVIDER_RATE_LIMITED: "Text provider rate limit exceeded",
  PROVIDER_REJECTED: "Text provider rejected the request",
  PROVIDER_TRANSIENT: "Text provider is temporarily unavailable",
  TASK_CANCELLED: "Task cancelled",
});

export interface StandardContentServiceDependencies {
  readonly reasoning_mode?: TextReasoningMode;
  readonly ids: {
    nextCorrelationId(): string;
  };
  readonly resolveText?: ((selection: CapabilitySelection) => TextGenerationPort) | undefined;
  readonly selection?: CapabilitySelection | undefined;
  readonly text?: TextGenerationPort | undefined;
}

function sameSelection(
  left: CapabilitySelection | undefined,
  right: CapabilitySelection,
): boolean {
  return left !== undefined &&
    left.model_id === right.model_id &&
    left.profile_id === right.profile_id &&
    left.provider_id === right.provider_id &&
    left.workflow_id === right.workflow_id;
}

export class StandardContentService implements StandardContentPort {
  readonly #dependencies: StandardContentServiceDependencies;

  constructor(dependencies: StandardContentServiceDependencies) {
    this.#dependencies = dependencies;
  }

  async narrations(
    request: StandardNarrationPlanRequest,
    signal: AbortSignal,
  ): Promise<unknown> {
    const response = await this.#generate(
      "json",
      prompt("STANDARD_NARRATIONS_V1", request),
      request.selection,
      request.task_id,
      signal,
    );
    if (response.response_format !== "json") throw textFailure;
    const candidate = Array.isArray(response.response)
      ? response.response
      : response.response !== null &&
          typeof response.response === "object" &&
          "narrations" in response.response
        ? response.response.narrations
        : undefined;
    const parsed = standardNarrationArraySchema.safeParse(candidate);
    if (!parsed.success) throw textFailure;
    return parsed.data;
  }

  async title(
    request: StandardTitlePlanRequest,
    signal: AbortSignal,
  ): Promise<unknown> {
    const response = await this.#generate(
      "text",
      prompt("STANDARD_TITLE_V1", request),
      request.selection,
      request.task_id,
      signal,
    );
    if (response.response_format !== "text") throw textFailure;
    const cleaned = cleanTitle(response.response);
    const parsed = standardCheckpointTitleSchema.safeParse(cleaned);
    if (!parsed.success) throw textFailure;
    return parsed.data;
  }

  async visualPrompts(
    request: StandardVisualPromptPlanRequest,
    signal: AbortSignal,
  ): Promise<unknown> {
    const response = await this.#generate(
      "json",
      prompt("STANDARD_VISUAL_PROMPTS_V1", request),
      request.selection,
      request.task_id,
      signal,
    );
    if (response.response_format !== "json") throw textFailure;
    const candidate = Array.isArray(response.response)
      ? response.response
      : response.response !== null &&
          typeof response.response === "object" &&
          "prompts" in response.response
        ? response.response.prompts
        : undefined;
    const parsed = standardVisualPromptArraySchema.safeParse(candidate);
    if (!parsed.success) throw textFailure;
    return parsed.data;
  }

  async #generate(
    responseFormat: TextGenerationRequest["response_format"],
    promptValue: string,
    selection: CapabilitySelection,
    taskId: TextGenerationRequest["task_id"],
    signal: AbortSignal,
  ) {
    const text = this.#dependencies.resolveText?.(selection) ??
      this.#dependencies.text;
    if (text === undefined) throw capabilityMissing;
    if (
      this.#dependencies.resolveText === undefined &&
      !sameSelection(this.#dependencies.selection, selection)
    ) {
      throw capabilityMissing;
    }
    throwIfAborted(signal);
    const request: TextGenerationRequest = {
      correlation_id: this.#dependencies.ids.nextCorrelationId(),
      max_output_tokens: 32_768,
      prompt: responseFormat === "json"
        ? `Return valid JSON only.\n${promptValue}`
        : promptValue,
      response_format: responseFormat,
      selection,
      task_id: taskId,
      temperature: 0,
      reasoning: {schema_version:1,mode:this.#dependencies.reasoning_mode??"auto",effort:responseFormat==="json"?"high":"low"},
    };
    let providerResult: unknown;
    try {
      providerResult = await text.generate(request, signal);
    } catch (error) {
      if (error instanceof ProviderOperationError) {
        throw mapProviderFailure(error.failure);
      }
      throw new Error("Text provider operation failed");
    }
    throwIfAborted(signal);
    const parsed = textGenerationResultSchema.safeParse(providerResult);
    if (!parsed.success) throw textFailure;
    const diagnostic = parsed.data.diagnostics[0];
    if (diagnostic !== undefined) throw diagnosticFailure(diagnostic);
    return parsed.data;
  }
}

const arkImageRejectionReasons = Object.freeze({
  model_not_found: "selected model or endpoint was not found",
  model_not_open: "selected model is not enabled for this account",
  model_access_disabled: "access by model ID is disabled",
  unsupported_model: "selected model is not supported",
  endpoint_closed: "selected endpoint is closed",
  unsupported_parameter: "a request parameter is not supported",
  invalid_parameter: "a request parameter is invalid",
  input_image_privacy: "input image triggered the privacy policy",
  unknown: "unknown provider reason",
} as const);

const arkVideoLimitMessages = {
  plan_quota: "The video provider reports that the Agent Plan quota is exhausted",
  account_quota: "The video provider reports that the account quota is exhausted",
  daily_quota: "The video provider reports that the daily token quota for this model is exhausted",
  concurrency: "The video provider's concurrent request limit was reached",
  request_rate: "The video provider's request or token rate limit was reached",
  service_capacity: "The video provider is temporarily overloaded",
  usage_cap: "The video provider's configured usage limit was reached",
} satisfies Record<keyof typeof arkVideoRateLimitReasonSchema.enum, string>;

const videoResultMessages = {
  "download-integrity": "The video download failed integrity verification",
  "download-policy-denied": "The result host or download policy denied the video download",
  "download-timeout": "The video download timed out",
  "download-unavailable": "The video download failed. Check the network connection",
  "input-invalid": "The video download request was invalid",
  "output-invalid": "The video download returned invalid data",
  "verification-failed": "Local verification of the downloaded video failed",
  "verification-cleanup-failed": "Local video verification could not clean up temporary files",
  "verification-content-invalid": "The downloaded video has invalid media content",
  "verification-decode-failed": "The downloaded video could not be decoded",
  "verification-input-invalid": "Local video verification received invalid input",
  "verification-integrity-failed": "The downloaded video failed local integrity verification",
  "verification-probe-failed": "FFprobe could not verify the downloaded video metadata",
  "verification-runtime-failed": "The local video verification tools could not be started",
  "verification-storage-failed": "The downloaded video could not be saved locally",
  "verification-workspace-invalid": "The local workspace for verifying the downloaded video is invalid",
} satisfies Record<DirectMediaMaterializationFailureKind, string>;

function videoResultFailureMessage(failure: ProviderFailure): string {
  const prefix = "DASHSCOPE_VIDEO_MATERIALIZATION_FAILED:";
  if (failure.phase === "download" && failure.adapter.version === "1.0.0" &&
      ((failure.provider_id === "dashscope" && failure.adapter.id === "dashscope-media") ||
       (failure.provider_id === "aliyun-token-plan" && failure.adapter.id === "aliyun-token-plan")) &&
      failure.detail.startsWith(prefix)) {
    const kind = failure.detail.slice(prefix.length);
    if (Object.hasOwn(videoResultMessages, kind)) {
      return videoResultMessages[kind as DirectMediaMaterializationFailureKind];
    }
  }
  return "Video result download or validation failed";
}

export function mapProviderFailure(
  failure: ProviderFailure,
  capability: "Speech" | "Text" | "Transcription" | "Video" | "Vision" = "Text",
): OnePixErrorRecord {
  const code = providerFailureErrorCode(failure.code);
  if (capability === "Video" && failure.code === "DOWNLOAD_FAILED") {
    return Object.freeze(onePixErrorRecordSchema.parse({
      code,
      message: videoResultFailureMessage(failure),
      retryable: failure.retryable,
      diagnostic: { provider: providerFailureDiagnostic(failure) },
    }));
  }
  const limitPrefix = "ARK_VIDEO_RATE_LIMIT:";
  const arkVideoLimit = capability === "Video" && failure.code === "RATE_LIMITED" && failure.phase === "submit" &&
    failure.adapter.version === "1.0.0" && failure.detail.startsWith(limitPrefix) &&
    ((failure.provider_id === "volcengine-agent-plan" && failure.adapter.id === "volcengine-agent-plan") ||
     (failure.provider_id === "volcengine-ark" && failure.adapter.id === "volcengine-ark-media"))
    ? arkVideoRateLimitReasonSchema.safeParse(failure.detail.slice(limitPrefix.length)) : undefined;
  const videoTerminalClass = capability === "Video" ? safeDashScopeVideoTerminalFailureClass(failure) : undefined;
  const videoSubmitRejection=capability==="Video"?safeDashScopeVideoSubmitRejection(failure):undefined;
  // Display-only finite diagnostics. Provider-call settlement independently
  // requires the adapter's original, request-bound runtime evidence.
  const arkImageRejection=capability==="Vision"&&failure.adapter.version==="1.0.0"&&
    (failure.adapter.id==="volcengine-agent-plan"&&failure.provider_id==="volcengine-agent-plan"||
     failure.adapter.id==="volcengine-ark-media"&&failure.provider_id==="volcengine-ark")&&
    failure.phase==="submit"&&["UPSTREAM_REJECTED","AUTHENTICATION_FAILED","PERMISSION_DENIED","RATE_LIMITED"].includes(failure.code)
    ? /^ARK_IMAGE_SUBMIT_REJECTION:(400|401|402|403|404|405|413|415|422|429):(invalid_request|permission|quota|content_policy|upstream|unknown):(model_not_found|model_not_open|model_access_disabled|unsupported_model|endpoint_closed|unsupported_parameter|invalid_parameter|input_image_privacy|unknown)$/u.exec(failure.detail):null;
  const videoTerminalReasons = videoProviderFailureReasons;
  const safeHttpStatus = /^HTTP [1-5][0-9]{2}$/u.test(failure.detail)
    ? ` (${failure.detail})`
    : "";
  const responseContentType =
    /^TTS_RESPONSE_DECODE_INVALID:(application\/(?:json|octet-stream)|audio\/(?:mpeg|mp3|wav|x-wav)|missing|other)$/u
      .exec(failure.detail)?.[1];
  const audioUrlSchema =
    /^TTS_JSON_RESPONSE_AUDIO_URL:(output(?:\.audio_url|\.url|\.audio(?:\.url|\.audio_url)?|\.choices\.message\.content\.audio(?:\.url|\.audio_url)?)):(credentials|http|https-nondefault-port|https-valid|invalid|too-long|unsupported-protocol)$/u
      .exec(failure.detail);
  const retrievalPolicyHost = safeSpeechRetrievalPolicyHost(failure.detail);
  const imageMaterialization = safeImageMaterializationFailure(failure.detail);
  const audioFinalizationClass =
    /^TTS_AUDIO_FINALIZATION_FAILED:(input-invalid|output-(?:candidate|duration|integrity|probe-output|probe-process|probe|spec)-invalid|output-invalid|process-failed|storage-failed|timeout)$/u
      .exec(failure.detail)?.[1];
  const responseMetadataClass =
    /^TTS_RESPONSE_METADATA_INVALID:(body|headers|keys|response|status|unknown)$/u
      .exec(failure.detail)?.[1];
  const visualPhase = capability === "Video" || capability === "Vision"
    ? failure.phase
    : undefined;
  const uploadMessage = visualPhase === undefined ? undefined : temporaryVideoUploadFailureMessage(failure);
  const baseMessage = uploadMessage !== undefined ? uploadMessage
    : arkVideoLimit?.success
    ? arkVideoLimitMessages[arkVideoLimit.data]
    : videoSubmitRejection!==undefined
    ? `Video provider rejected the request (HTTP ${videoSubmitRejection.status}; reason: ${videoTerminalReasons[videoSubmitRejection.failure_class]})`
    : arkImageRejection!==null
    ? `Vision provider rejected the request (HTTP ${arkImageRejection[1]}; reason: ${videoTerminalReasons[arkImageRejection[2] as keyof typeof videoTerminalReasons]}; diagnosis: ${arkImageRejectionReasons[arkImageRejection[3] as keyof typeof arkImageRejectionReasons]})`
    : videoTerminalClass !== undefined
    ? `Video provider rejected the task (reason: ${videoTerminalReasons[videoTerminalClass]})`
    : failure.code === "CONFIG_INVALID" && visualPhase !== undefined
    ? `${capability} provider configuration or request is invalid (phase: ${visualPhase})`
    : capability === "Vision" && failure.code === "TIMEOUT"
    ? "Vision provider request timed out"
    : capability === "Vision" && failure.code === "SUBMISSION_UNKNOWN"
    ? "Vision provider request outcome is unknown"
    : imageMaterialization !== undefined
    ? `${capability} result download or validation failed (host: ${imageMaterialization.hostname}${
      imageMaterialization.kind === undefined ? "" : `; kind: ${imageMaterialization.kind}`
    })`
    : failure.detail === "DASHSCOPE_IMAGE_MATERIALIZATION_FAILED"
    ? `${capability} result download or validation failed`
    : failure.detail === "ARK_IMAGE_OUTPUT_INVALID:response"
    ? `${capability} provider response did not contain a valid image payload`
    : failure.detail === "ARK_IMAGE_OUTPUT_INVALID:materialization"
    ? `${capability} provider image could not be decoded or stored`
    : responseContentType !== undefined
    ? `${capability} provider returned invalid output (Content-Type: ${responseContentType})`
    : failure.detail === "TTS_JSON_RESPONSE_AUDIO_DATA"
    ? `${capability} provider returned unsupported JSON audio data`
    : audioUrlSchema !== null
    ? `${capability} provider returned an audio URL instead of audio bytes (schema: ${audioUrlSchema[1]}; URL class: ${audioUrlSchema[2]})`
    : failure.detail === "TTS_JSON_RESPONSE_PROVIDER_ERROR"
    ? `${capability} provider returned an error envelope with HTTP 2xx`
    : failure.detail === "TTS_JSON_RESPONSE_OUTPUT_ENVELOPE"
    ? `${capability} provider returned an unsupported JSON output envelope`
    : failure.detail === "TTS_AUDIO_FINALIZATION_FAILED"
    ? `${capability} audio finalization failed`
    : audioFinalizationClass === "input-invalid"
    ? `${capability} audio finalization received invalid input`
    : audioFinalizationClass === "output-invalid"
    ? `${capability} audio finalization produced invalid output`
    : audioFinalizationClass === "output-candidate-invalid"
    ? `${capability} audio finalization produced an invalid container`
    : audioFinalizationClass === "output-duration-invalid"
    ? `${capability} audio finalization produced invalid duration metadata`
    : audioFinalizationClass === "output-probe-invalid"
    ? `${capability} audio finalization could not verify the output with FFprobe`
    : audioFinalizationClass === "output-probe-process-invalid"
    ? `${capability} audio finalization could not run FFprobe`
    : audioFinalizationClass === "output-probe-output-invalid"
    ? `${capability} audio finalization received invalid FFprobe output`
    : audioFinalizationClass === "output-spec-invalid"
    ? `${capability} audio finalization produced a non-canonical audio format`
    : audioFinalizationClass === "output-integrity-invalid"
    ? `${capability} audio finalization failed output integrity verification`
    : audioFinalizationClass === "process-failed"
    ? `${capability} audio processing failed during finalization`
    : audioFinalizationClass === "storage-failed"
    ? `${capability} audio storage failed during finalization`
    : audioFinalizationClass === "timeout"
    ? `${capability} audio finalization timed out`
    : retrievalPolicyHost !== undefined
    ? `${capability} audio download was blocked by the result-source policy or upstream connection (host: ${retrievalPolicyHost})`
    : failure.detail === "TTS_AUDIO_RETRIEVAL_FAILED:policy-denied"
    ? `${capability} audio download was blocked by the result-source policy or upstream connection`
    : failure.detail === "TTS_AUDIO_RETRIEVAL_FAILED:timeout"
    ? `${capability} audio download timed out`
    : failure.detail === "TTS_AUDIO_RETRIEVAL_FAILED:integrity"
    ? `${capability} audio download failed integrity verification`
    : failure.detail === "TTS_AUDIO_RETRIEVAL_FAILED:input-invalid" ||
        failure.detail === "TTS_AUDIO_RETRIEVAL_FAILED"
    ? `${capability} audio download or validation failed`
    : failure.detail === "TTS_FINALIZED_RESULT_INVALID:duration-budget"
    ? `${capability} audio exceeds the task duration budget`
    : failure.detail === "TTS_FINALIZED_RESULT_INVALID:format"
    ? `${capability} audio format does not match the task request`
    : failure.detail === "TTS_FINALIZED_RESULT_INVALID:task"
    ? `${capability} audio belongs to a different task`
    : failure.detail === "TTS_FINALIZED_RESULT_INVALID:schema"
    ? `${capability} finalized audio metadata is invalid`
    : failure.detail === "SPEECH_WRAPPER_RESULT_INVALID:adapter"
    ? `${capability} result adapter identity does not match the selected provider`
    : failure.detail === "SPEECH_WRAPPER_RESULT_INVALID:duration-budget"
    ? `${capability} result exceeds the task duration budget`
    : failure.detail === "SPEECH_WRAPPER_RESULT_INVALID:format"
    ? `${capability} result format does not match the task request`
    : failure.detail === "SPEECH_WRAPPER_RESULT_INVALID:task"
    ? `${capability} result belongs to a different task`
    : failure.detail === "SPEECH_WRAPPER_RESULT_INVALID:schema"
    ? `${capability} result metadata is invalid`
    : failure.detail === "SPEECH_OUTPUT_FAILURE_CLASS:provider-generic"
    ? `${capability} provider returned invalid output before a specific diagnostic was available`
    : failure.detail === "SPEECH_OUTPUT_FAILURE_CLASS:diagnostic"
    ? `${capability} synthesis reported invalid media output`
    : failure.detail === "SPEECH_OUTPUT_FAILURE_CLASS:tts"
    ? `${capability} TTS adapter returned an unclassified invalid output`
    : failure.detail === "SPEECH_OUTPUT_FAILURE_CLASS:tts-retrieval"
    ? `${capability} TTS audio retrieval returned an unclassified invalid output`
    : failure.detail === "SPEECH_OUTPUT_FAILURE_CLASS:tts-response"
    ? `${capability} TTS response decoding returned an unclassified invalid output`
    : failure.detail === "SPEECH_OUTPUT_FAILURE_CLASS:tts-finalization"
    ? `${capability} TTS audio finalization returned an unclassified invalid output`
    : failure.detail === "SPEECH_OUTPUT_FAILURE_CLASS:workflow"
    ? `${capability} workflow returned an unclassified invalid output`
    : failure.detail === "SPEECH_OUTPUT_FAILURE_CLASS:other"
    ? `${capability} provider returned an unclassified invalid output`
    : responseMetadataClass !== undefined
    ? `${capability} provider returned structurally invalid HTTP response metadata (class: ${responseMetadataClass})`
    : failure.code === "OUTPUT_INVALID"
    ? `${capability} provider returned invalid output${
      visualPhase === undefined ? "" : ` (phase: ${visualPhase})`
    }`
    : providerMessages[code].replace("Text", capability);
  return Object.freeze(onePixErrorRecordSchema.parse({
    code,
    message: code === "TASK_CANCELLED"
      ? providerMessages[code]
      : `${baseMessage}${safeHttpStatus}`,
    retryable: failure.code !== "SUBMISSION_UNKNOWN" && failure.retryable,
    ...((uploadMessage !== undefined || capability === "Vision") && failure.code !== "CANCELLED"
      ? { diagnostic: { provider: providerFailureDiagnostic(failure) } }
      : {}),
  }));
}

function safeSpeechRetrievalPolicyHost(detail: string): string | undefined {
  const prefix = "TTS_AUDIO_RETRIEVAL_FAILED:policy-denied:host=";
  if (!detail.startsWith(prefix)) return undefined;
  const hostname = detail.slice(prefix.length);
  if (
    hostname.length < 1 ||
    hostname.length > 253 ||
    !hostname.includes(".oss-") ||
    !hostname.endsWith(".aliyuncs.com") ||
    !/^[a-z0-9.-]+$/u.test(hostname)
  ) return undefined;
  try {
    return new URL(`https://${hostname}`).hostname === hostname
      ? hostname
      : undefined;
  } catch {
    return undefined;
  }
}

function safeImageMaterializationFailure(
  detail: string,
): { readonly hostname: string; readonly kind?: string } | undefined {
  const prefix = "DASHSCOPE_IMAGE_MATERIALIZATION_FAILED:host=";
  if (!detail.startsWith(prefix)) return undefined;
  const remainder = detail.slice(prefix.length);
  const kindSeparator = ":kind=";
  const kindIndex = remainder.indexOf(kindSeparator);
  const encodedHostname = kindIndex < 0 ? remainder : remainder.slice(0, kindIndex);
  const kind = kindIndex < 0 ? undefined : remainder.slice(kindIndex + kindSeparator.length);
  if (
    kind !== undefined &&
    ![
      "download-integrity",
      "download-policy-denied",
      "download-timeout",
      "download-unavailable",
      "input-invalid",
      "output-invalid",
      "verification-failed",
      "verification-cleanup-failed",
      "verification-content-invalid",
      "verification-decode-failed",
      "verification-input-invalid",
      "verification-integrity-failed",
      "verification-probe-failed",
      "verification-runtime-failed",
      "verification-storage-failed",
      "verification-workspace-invalid",
    ].includes(kind)
  ) return undefined;
  if (!/^[a-z0-9-]+(?:\[\.\][a-z0-9-]+)+$/u.test(encodedHostname)) return undefined;
  const hostname = encodedHostname.replaceAll("[.]", ".");
  if (
    hostname.length < 1 ||
    hostname.length > 253 ||
    !hostname.includes(".oss-") ||
    !hostname.endsWith(".aliyuncs.com") ||
    !/^[a-z0-9.-]+$/u.test(hostname)
  ) return undefined;
  try {
    return new URL(`https://${hostname}`).hostname === hostname
      ? Object.freeze({ hostname, ...(kind === undefined ? {} : { kind }) })
      : undefined;
  } catch {
    return undefined;
  }
}

function prompt(
  operation: string,
  request: object,
): string {
  const outputContract = operation === "STANDARD_NARRATIONS_V1"
    ? 'Return an object with exactly one key named "narrations". Its value must be an array with exactly n_scenes non-empty strings; keep each narration between min_words and max_words. source_text is a creation brief, not a script to read aloud. Return only the actual spoken story or dialogue. Preserve explicitly requested quoted dialogue; do not narrate video specifications, generation requests, research, asset registration, file saving, or other production instructions, unless explicitly requested as story or dialogue content.'
    : operation === "STANDARD_VISUAL_PROMPTS_V1"
    ? 'Return an object with exactly one key named "prompts". Its value must be an array with exactly one non-empty visual prompt per narration; keep each prompt between min_words and max_words. Use source_text for the requested subjects, scene, actions and camera intent. When visual_intents is present, its entries align with narrations by position and name each stable shot_id. Treat nonempty intent values as that shot\'s visual and motion constraints; never use them as narration or on-screen text. Empty intents retain the source_text and narration fallback. When requested as delivery requirements, research, asset registration, file saving and publishing are production operations, not things to draw as text, icons or a final frame. Depict them only when explicitly requested as the story or an on-screen demonstration. Depict only the intended scene; never claim an operation is completed by depicting it. For these bounds, count each Han, Hiragana, Katakana, or Hangul character as one word; count each remaining letter or number token as one word, and do not count punctuation.'
    : "Return only one concise title line without quotes, Markdown, or explanation.";
  return `${operation}\n${outputContract}\nINPUT\n${JSON.stringify(request)}`;
}

function cleanTitle(value: string): string {
  const first = value.trim().split(/\r?\n/u, 1)[0] ?? "";
  return first.replace(/^["'`]+|["'`]+$/gu, "").trim();
}

function diagnosticFailure(
  diagnostic: GenerationDiagnostic,
): OnePixErrorRecord {
  switch (diagnostic.code) {
    case "CANCELLED":
      return cancelled();
    case "INPUT_INVALID":
      return Object.freeze(onePixErrorRecordSchema.parse({
        code: "INPUT_INVALID",
        message: "Text generation input was rejected",
        retryable: false,
      }));
    case "OUTPUT_INVALID":
      return Object.freeze(onePixErrorRecordSchema.parse({
        code: "PROVIDER_REJECTED",
        message: "Text generation returned invalid output",
        retryable: false,
      }));
    case "UNAVAILABLE":
      return textFailure;
  }
}

function cancelled(): OnePixErrorRecord {
  return Object.freeze(onePixErrorRecordSchema.parse({
    code: "TASK_CANCELLED",
    message: "Task cancelled",
    retryable: false,
  }));
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw cancelled();
}
