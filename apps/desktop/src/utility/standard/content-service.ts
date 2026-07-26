import {
  type CapabilitySelection,
} from "@onepix/application";
import {
  onePixErrorRecordSchema,
  type OnePixErrorRecord,
} from "@onepix/domain";
import {
  textGenerationResultSchema,
  type GenerationDiagnostic,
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

export interface StandardContentServiceDependencies {
  readonly ids: {
    nextCorrelationId(): string;
  };
  readonly selection: CapabilitySelection;
  readonly text?: TextGenerationPort | undefined;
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
    signal: AbortSignal,
  ) {
    const text = this.#dependencies.text;
    if (text === undefined) throw capabilityMissing;
    throwIfAborted(signal);
    try {
      const request: TextGenerationRequest = {
        correlation_id: this.#dependencies.ids.nextCorrelationId(),
        max_output_tokens: 32_768,
        prompt: promptValue,
        response_format: responseFormat,
        selection: this.#dependencies.selection,
        task_id: planningTaskId,
        temperature: 0,
      };
      const result = textGenerationResultSchema.parse(
        await text.generate(request, signal),
      );
      throwIfAborted(signal);
      const diagnostic = result.diagnostics[0];
      if (diagnostic !== undefined) throw diagnosticFailure(diagnostic);
      return result;
    } catch (error) {
      if (signal.aborted) throw cancelled();
      const parsed = onePixErrorRecordSchema.safeParse(error);
      if (parsed.success) throw Object.freeze(parsed.data);
      throw textFailure;
    }
  }
}

function prompt(
  operation: string,
  request: object,
): string {
  return `${operation}\n${JSON.stringify(request)}`;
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
