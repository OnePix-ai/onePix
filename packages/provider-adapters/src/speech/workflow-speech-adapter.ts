import { capabilitySelectionSchema, type CapabilitySelection } from "@onepix/application";
import {
  adapterIdentitySchema,
  ProviderOperationError,
  speechRequestSchema,
  speechSynthesisResultSchema,
  workflowExecutionResultSchema,
  workflowSubmissionSchema,
  type AdapterIdentity,
  type ProviderFailureCode,
  type ProviderFailurePhase,
  type SpeechSynthesisPort,
  type SpeechSynthesisRequest,
  type SpeechSynthesisResult,
  type WorkflowExecutionPort,
  type WorkflowSubmission,
} from "@onepix/model-ports";

import { createProviderFailure } from "../core/failure.js";
import type { WorkflowSpeechArtifactFinalizerPort } from "./contracts.js";
// Keep the type-only finalizer contract in sealed build-input provenance.
import "./contracts.js";

export interface WorkflowSpeechAdapterOptions {
  readonly adapter: AdapterIdentity;
  readonly finalizer: WorkflowSpeechArtifactFinalizerPort;
  readonly port: WorkflowExecutionPort;
  readonly selection: CapabilitySelection;
}

export class WorkflowSpeechAdapter implements SpeechSynthesisPort {
  readonly #adapter: AdapterIdentity;
  readonly #finalizer: WorkflowSpeechArtifactFinalizerPort;
  readonly #port: WorkflowExecutionPort;
  readonly #selection: CapabilitySelection & { readonly workflow_id: string };

  constructor(options: WorkflowSpeechAdapterOptions) {
    const adapter = adapterIdentitySchema.safeParse(options?.adapter);
    const selection = capabilitySelectionSchema.safeParse(options?.selection);
    if (
      !adapter.success ||
      !selection.success ||
      selection.data.workflow_id === undefined ||
      options.finalizer === null ||
      typeof options.finalizer !== "object" ||
      typeof options.finalizer.finalize !== "function" ||
      options.port === null ||
      typeof options.port !== "object" ||
      typeof options.port.submit !== "function" ||
      typeof options.port.collect !== "function" ||
      typeof options.port.cancel !== "function"
    ) {
      throw new TypeError("Workflow Speech adapter options are invalid");
    }
    this.#adapter = Object.freeze(adapter.data);
    this.#finalizer = options.finalizer;
    this.#port = options.port;
    this.#selection = Object.freeze({
      ...selection.data,
      workflow_id: selection.data.workflow_id,
    });
  }

  async synthesize(
    untrustedRequest: SpeechSynthesisRequest,
    signal: AbortSignal,
  ): Promise<SpeechSynthesisResult> {
    const parsed = speechRequestSchema.safeParse(untrustedRequest);
    const correlationId = parsed.success
      ? parsed.data.correlation_id
      : "correlation_00000000000000000000000000";
    if (!parsed.success || !(signal instanceof AbortSignal)) {
      throw this.#failure(
        "CONFIG_INVALID",
        correlationId,
        "configure",
        false,
        "Workflow speech request is invalid",
      );
    }
    const request = parsed.data;
    if (request.reference_audio !== undefined) {
      throw this.#failure(
        "CONFIG_INVALID",
        request.correlation_id,
        "configure",
        false,
        "Workflow speech reference audio is unsupported",
      );
    }
    if (signal.aborted) throw this.#cancelled(request.correlation_id);

    let submission: WorkflowSubmission | undefined;
    let terminal = false;
    let phase: "download" | "poll" | "submit" = "submit";
    try {
      const submittedResult = workflowSubmissionSchema.safeParse(await this.#port.submit({
        artifacts: [],
        correlation_id: request.correlation_id,
        parameters: {
          speed: request.speed,
          text: request.text,
          voice: request.voice,
        },
        resources: [],
        selection: this.#selection,
        task_id: request.task_id,
      }, signal));
      if (!submittedResult.success) {
        throw this.#outputInvalid(request.correlation_id);
      }
      const submitted = submittedResult.data;
      if (
        submitted.adapter.id !== this.#adapter.id ||
        submitted.adapter.version !== this.#adapter.version
      ) {
        throw this.#outputInvalid(request.correlation_id);
      }
      submission = submitted;
      if (signal.aborted) throw this.#cancelled(request.correlation_id);
      phase = "poll";
      const rawResult = await this.#port.collect({
        correlation_id: request.correlation_id,
        external_task_ref: submission.external_task_ref,
        profile_id: this.#selection.profile_id,
        task_id: request.task_id,
      }, signal);
      terminal = true;
      if (signal.aborted) throw this.#cancelled(request.correlation_id);
      const collectedResult = workflowExecutionResultSchema.safeParse(rawResult);
      if (!collectedResult.success) {
        throw this.#outputInvalid(request.correlation_id);
      }
      const collected = collectedResult.data;
      const artifact = collected.artifacts[0];
      if (
        collected.adapter.id !== this.#adapter.id ||
        collected.adapter.version !== this.#adapter.version ||
        collected.external_task_ref !== submission.external_task_ref ||
        collected.task_id !== request.task_id ||
        collected.diagnostics.length !== 0 ||
        collected.artifacts.length !== 1 ||
        artifact?.kind !== "audio" ||
        artifact.task_id !== request.task_id
      ) {
        throw this.#outputInvalid(request.correlation_id);
      }
      phase = "download";
      let finalized;
      try {
        finalized = await this.#finalizer.finalize({
          artifact,
          budget: request.budget,
          correlation_id: request.correlation_id,
          format: request.format,
          task_id: request.task_id,
        }, signal);
      } catch (error) {
        if (signal.aborted) throw this.#cancelled(request.correlation_id);
        if (error instanceof ProviderOperationError) throw error;
        throw this.#failure(
          "DOWNLOAD_FAILED",
          request.correlation_id,
          "download",
          false,
          "Workflow speech finalization failed",
        );
      }
      if (signal.aborted) throw this.#cancelled(request.correlation_id);
      const result = speechSynthesisResultSchema.safeParse({
        adapter: this.#adapter,
        diagnostics: [],
        ...finalized,
      });
      if (
        !result.success ||
        result.data.artifact.task_id !== request.task_id ||
        result.data.format !== request.format ||
        result.data.duration_seconds > request.budget.max_duration_seconds
      ) {
        throw this.#outputInvalid(request.correlation_id);
      }
      return Object.freeze(result.data);
    } catch (error) {
      if (signal.aborted) {
        if (submission !== undefined && !terminal) {
          await this.#cancelBestEffort(request, submission);
        }
        throw this.#cancelled(request.correlation_id);
      }
      if (error instanceof ProviderOperationError) throw error;
      throw this.#failure(
        phase === "download" ? "DOWNLOAD_FAILED" : "UPSTREAM_UNAVAILABLE",
        request.correlation_id,
        phase,
        phase !== "download",
        phase === "download"
          ? "Workflow speech finalization failed"
          : "Workflow speech operation failed",
      );
    }
  }

  async #cancelBestEffort(
    request: SpeechSynthesisRequest,
    submission: WorkflowSubmission,
  ): Promise<void> {
    try {
      await this.#port.cancel({
        correlation_id: request.correlation_id,
        external_task_ref: submission.external_task_ref,
        profile_id: this.#selection.profile_id,
        task_id: request.task_id,
      }, AbortSignal.timeout(5_000));
    } catch {
      // Cancellation remains best-effort after the caller has already stopped.
    }
  }

  #cancelled(correlationId: string): ProviderOperationError {
    return this.#failure(
      "CANCELLED",
      correlationId,
      "cancel",
      false,
      "Workflow speech operation cancelled",
    );
  }

  #outputInvalid(correlationId: string): ProviderOperationError {
    return this.#failure(
      "OUTPUT_INVALID",
      correlationId,
      "decode",
      false,
      "Workflow speech output is invalid",
    );
  }

  #failure(
    code: ProviderFailureCode,
    correlationId: string,
    phase: ProviderFailurePhase,
    retryable: boolean,
    detail: string,
  ): ProviderOperationError {
    return new ProviderOperationError(createProviderFailure({
      adapter: this.#adapter,
      code,
      correlation_id: correlationId,
      detail,
      model_id: this.#selection.model_id,
      phase,
      provider_id: this.#selection.provider_id,
      retryable,
    }));
  }
}
