import {
  audioTranscriptionInputSchema,
  type AudioTranscriptionInputV1,
  type JsonObject,
  type PipelineDefinition,
  type PipelineRuntime,
  type PipelineStep,
} from "@onepix/application";

import { defaultRetryPolicy } from "../retry.js";
import {
  standardProviderSnapshotTraceSchema,
  type StandardProviderSnapshotTrace,
} from "../standard/contracts.js";
import {
  audioTranscriptionContextSchema,
  audioTranscriptionOutputSchema,
  type AudioTranscriptionContextV1,
  type AudioTranscriptionOutputV1,
} from "./contracts.js";
import type { AudioTranscriptionServices } from "./services.js";
import {
  audioTranscriptionStateFailure,
  finalizeAudioTranscription,
  resolveAudioTranscriptionCapability,
  setupAudioTranscription,
  transcribeAudio,
} from "./steps.js";

type TranscriptionJsonContext = AudioTranscriptionContextV1 & JsonObject;
type TranscriptionJsonOutput = AudioTranscriptionOutputV1 & JsonObject;
type RunnerDefinition = PipelineDefinition<
  AudioTranscriptionInputV1,
  TranscriptionJsonContext,
  TranscriptionJsonOutput,
  AudioTranscriptionServices
>;

function jsonContext(value: unknown): TranscriptionJsonContext {
  return audioTranscriptionContextSchema.parse(value) as TranscriptionJsonContext;
}

function jsonOutput(value: unknown): TranscriptionJsonOutput {
  return audioTranscriptionOutputSchema.parse(value) as TranscriptionJsonOutput;
}

function step(
  value: PipelineStep<TranscriptionJsonContext, AudioTranscriptionServices>,
): PipelineStep<TranscriptionJsonContext, AudioTranscriptionServices> {
  return Object.freeze(value);
}

const steps = Object.freeze([
  step({
    execute: async (context, services, signal, runtime) =>
      jsonContext(await setupAudioTranscription(
        context,
        services,
        signal,
        runtime,
      )),
    id: "setup_environment",
    retryPolicy: defaultRetryPolicy,
    version: "1.0.0",
  }),
  step({
    execute: async (context, services, signal, runtime) =>
      jsonContext(await resolveAudioTranscriptionCapability(
        context,
        services,
        signal,
        runtime,
      )),
    id: "resolve_capability",
    retryPolicy: defaultRetryPolicy,
    version: "1.0.0",
  }),
  step({
    execute: async (context, services, signal, runtime) =>
      jsonContext(await transcribeAudio(context, services, signal, runtime)),
    id: "transcribe_audio",
    retryPolicy: defaultRetryPolicy,
    version: "1.0.0",
  }),
  step({
    execute: async (context, services, signal, runtime) =>
      jsonContext(await finalizeAudioTranscription(
        context,
        services,
        signal,
        runtime,
      )),
    id: "finalize",
    retryPolicy: defaultRetryPolicy,
    version: "1.0.0",
  }),
]);

export interface AudioTranscriptionDefinitionOptions {
  readonly provider_snapshot: StandardProviderSnapshotTrace;
}

export type AudioTranscriptionDefinition = RunnerDefinition;

export function createAudioTranscriptionDefinition(
  options?: AudioTranscriptionDefinitionOptions,
): AudioTranscriptionDefinition {
  const providerSnapshot = options === undefined
    ? null
    : standardProviderSnapshotTraceSchema.parse(options.provider_snapshot);
  const contextSchema = Object.freeze({
    parse(value: unknown): TranscriptionJsonContext {
      const context = jsonContext(value);
      const actual = context.provider_snapshot;
      const matches = providerSnapshot === null
        ? actual === null
        : actual !== null &&
          actual.provider_snapshot_id === providerSnapshot.provider_snapshot_id &&
          actual.provider_snapshot_sha256 === providerSnapshot.provider_snapshot_sha256;
      if (!matches) throw audioTranscriptionStateFailure;
      return context;
    },
  });
  return Object.freeze({
    async buildResult(contextValue) {
      const context = contextSchema.parse(contextValue);
      if (
        context.progress.completed_work !== 100 ||
        context.result === null ||
        context.resolved_capability === null
      ) throw audioTranscriptionStateFailure;
      return jsonOutput({
        audio: context.input.audio,
        pipeline: { id: "audio-transcription", version: "1.0.0" },
        schema_version: 1,
        selection: context.resolved_capability.selection,
        task_id: context.task_id,
        transcript: context.result.transcript,
      });
    },
    contextSchema,
    async createContext(inputValue, runtime: PipelineRuntime) {
      const input = audioTranscriptionInputSchema.parse(inputValue);
      if (input.audio.task_id !== runtime.taskId) {
        throw audioTranscriptionStateFailure;
      }
      return contextSchema.parse({
        input,
        progress: { completed_work: 0, total_work: 100 },
        provider_snapshot: providerSnapshot,
        resolved_capability: null,
        result: null,
        schema_version: 1,
        task_id: runtime.taskId,
        workspace_path: `workspaces/${runtime.taskId}`,
      });
    },
    id: "audio-transcription",
    inputSchema: audioTranscriptionInputSchema,
    outputSchema: Object.freeze({ parse: jsonOutput }),
    steps,
    version: "1.0.0",
  } satisfies RunnerDefinition);
}
