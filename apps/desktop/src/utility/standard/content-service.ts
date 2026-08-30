import {
  type CapabilitySelection,
} from "@onepix/application";
import {
  onePixErrorRecordSchema,
  type OnePixErrorCode,
  type OnePixErrorRecord,
} from "@onepix/domain";
import {
  ProviderOperationError,
  textGenerationResultSchema,
  type GenerationDiagnostic,
  type ProviderFailure,
  type ProviderFailureCode,
  type TextGenerationPort,
  type TextGenerationRequest,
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

const planningTaskId = "task_standard_planning";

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

type ProviderOnePixErrorCode = Extract<
  OnePixErrorCode,
  | "AUTH_FAILED"
  | "CONFIG_MISSING"
  | "PROVIDER_RATE_LIMITED"
  | "PROVIDER_REJECTED"
  | "PROVIDER_TRANSIENT"
  | "TASK_CANCELLED"
>;

const providerCodeMap: Readonly<Record<
  ProviderFailureCode,
  ProviderOnePixErrorCode
>> = Object.freeze({
  AUTHENTICATION_FAILED: "AUTH_FAILED",
  CANCELLED: "TASK_CANCELLED",
  CANCEL_UNSAFE: "PROVIDER_REJECTED",
  CAPABILITY_UNAVAILABLE: "CONFIG_MISSING",
  CONFIG_INVALID: "CONFIG_MISSING",
  DOWNLOAD_FAILED: "PROVIDER_TRANSIENT",
  NETWORK_UNAVAILABLE: "PROVIDER_TRANSIENT",
  OUTPUT_INVALID: "PROVIDER_REJECTED",
  OUTPUT_REJECTED: "PROVIDER_REJECTED",
  PERMISSION_DENIED: "PROVIDER_REJECTED",
  QUOTA_EXCEEDED: "PROVIDER_REJECTED",
  RATE_LIMITED: "PROVIDER_RATE_LIMITED",
  SUBMISSION_UNKNOWN: "PROVIDER_REJECTED",
  TIMEOUT: "PROVIDER_TRANSIENT",
  UPSTREAM_REJECTED: "PROVIDER_REJECTED",
  UPSTREAM_UNAVAILABLE: "PROVIDER_TRANSIENT",
});

const providerMessages: Readonly<Record<
  ProviderOnePixErrorCode,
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
      task_id: planningTaskId,
      temperature: 0,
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

export function mapProviderFailure(
  failure: ProviderFailure,
  capability: "Speech" | "Text" | "Transcription" | "Video" | "Vision" = "Text",
): OnePixErrorRecord {
  const code = providerCodeMap[failure.code];
  return Object.freeze(onePixErrorRecordSchema.parse({
    code,
    message: code === "TASK_CANCELLED"
      ? providerMessages[code]
      : providerMessages[code].replace("Text", capability),
    retryable: failure.retryable,
  }));
}

function prompt(
  operation: string,
  request: object,
): string {
  const outputContract = operation === "STANDARD_NARRATIONS_V1"
    ? 'Return an object with exactly one key named "narrations". Its value must be an array with exactly n_scenes non-empty strings; keep each narration between min_words and max_words.'
    : operation === "STANDARD_VISUAL_PROMPTS_V1"
    ? 'Return an object with exactly one key named "prompts". Its value must be an array with exactly one non-empty visual prompt per narration; keep each prompt between min_words and max_words.'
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
