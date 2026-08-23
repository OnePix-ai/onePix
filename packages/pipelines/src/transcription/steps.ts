import type { PipelineStepRuntime } from "@onepix/application";
import { onePixErrorRecordSchema, taskMetadataSchema } from "@onepix/domain";

import {
  cancellationError,
  isCancellation,
  throwIfCancelled,
} from "../cancellation.js";
import {
  audioTranscriptionContextSchema,
  audioTranscriptionResolvedCapabilitySchema,
  audioTranscriptionResultSchema,
  type AudioTranscriptionContextV1,
} from "./contracts.js";
import type { AudioTranscriptionServices } from "./services.js";

export const audioTranscriptionStateFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Audio transcription state is invalid",
  retryable: false,
});

function parseState(
  value: unknown,
  runtime: { readonly taskId: string },
  completedWork: 0 | 10 | 20 | 90 | 100,
): AudioTranscriptionContextV1 {
  const parsed = audioTranscriptionContextSchema.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.task_id !== runtime.taskId ||
    parsed.data.progress.completed_work !== completedWork
  ) throw audioTranscriptionStateFailure;
  return deepFreeze(parsed.data);
}

export async function setupAudioTranscription(
  value: unknown,
  services: Pick<AudioTranscriptionServices, "workspace">,
  signal: AbortSignal,
  runtime: { readonly taskId: string },
): Promise<AudioTranscriptionContextV1> {
  const context = parseState(value, runtime, 0);
  try {
    throwIfCancelled(signal);
    await services.workspace.prepare(context.task_id, signal);
    throwIfCancelled(signal);
    return parseNext({
      ...context,
      progress: { completed_work: 10, total_work: 100 },
    });
  } catch (error) {
    throw normalizeStepFailure(error, signal);
  }
}

export async function resolveAudioTranscriptionCapability(
  value: unknown,
  services: Pick<AudioTranscriptionServices, "capabilities">,
  signal: AbortSignal,
  runtime: { readonly taskId: string },
): Promise<AudioTranscriptionContextV1> {
  const context = parseState(value, runtime, 10);
  try {
    throwIfCancelled(signal);
    const resolved = audioTranscriptionResolvedCapabilitySchema.parse(
      await services.capabilities.resolve({
        selection: context.input.selection,
        task_id: context.task_id,
      }, signal),
    );
    if (!sameSelection(resolved.selection, context.input.selection)) {
      throw audioTranscriptionStateFailure;
    }
    throwIfCancelled(signal);
    return parseNext({
      ...context,
      progress: { completed_work: 20, total_work: 100 },
      resolved_capability: resolved,
    });
  } catch (error) {
    throw normalizeStepFailure(error, signal);
  }
}

export async function transcribeAudio(
  value: unknown,
  services: Pick<AudioTranscriptionServices, "transcription">,
  signal: AbortSignal,
  runtime: PipelineStepRuntime,
): Promise<AudioTranscriptionContextV1> {
  const context = parseState(value, runtime, 20);
  try {
    throwIfCancelled(signal);
    const result = audioTranscriptionResultSchema.parse(
      await services.transcription.transcribe({
        audio: context.input.audio,
        language_hints: context.input.language_hints,
        ...(context.input.prompt === undefined
          ? {}
          : { prompt: context.input.prompt }),
        selection: context.resolved_capability!.selection,
        task_id: context.task_id,
      }, signal, runtime),
    );
    throwIfCancelled(signal);
    return parseNext({
      ...context,
      progress: { completed_work: 90, total_work: 100 },
      result,
    });
  } catch (error) {
    throw normalizeStepFailure(error, signal);
  }
}

export async function finalizeAudioTranscription(
  value: unknown,
  services: Pick<AudioTranscriptionServices, "clock" | "persistence">,
  signal: AbortSignal,
  runtime: { readonly taskId: string },
): Promise<AudioTranscriptionContextV1> {
  const context = parseState(value, runtime, 90);
  try {
    throwIfCancelled(signal);
    const completedAt = services.clock.now().toISOString();
    const metadata = taskMetadataSchema.parse({
      completed_at: completedAt,
      config: {
        pipeline_id: "audio-transcription",
        pipeline_version: "1.0.0",
        ...(context.provider_snapshot ?? {}),
      },
      created_at: completedAt,
      input: context.input,
      result: {
        audio: context.input.audio,
        selection: context.input.selection,
        transcript: context.result!.transcript,
      },
      status: "completed",
      task_id: context.task_id,
    });
    await services.persistence.saveMetadata(context.task_id, metadata, signal);
    throwIfCancelled(signal);
    return parseNext({
      ...context,
      progress: { completed_work: 100, total_work: 100 },
    });
  } catch (error) {
    throw normalizeStepFailure(error, signal);
  }
}

function parseNext(value: unknown): AudioTranscriptionContextV1 {
  const parsed = audioTranscriptionContextSchema.safeParse(value);
  if (!parsed.success) throw audioTranscriptionStateFailure;
  return deepFreeze(parsed.data);
}

function normalizeStepFailure(error: unknown, signal: AbortSignal) {
  if (isCancellation(error, signal)) return cancellationError();
  const safe = onePixErrorRecordSchema.safeParse(error);
  return safe.success ? Object.freeze(safe.data) : audioTranscriptionStateFailure;
}

function sameSelection(
  left: AudioTranscriptionContextV1["input"]["selection"],
  right: AudioTranscriptionContextV1["input"]["selection"],
): boolean {
  return left.model_id === right.model_id &&
    left.profile_id === right.profile_id &&
    left.provider_id === right.provider_id &&
    left.workflow_id === right.workflow_id;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}
