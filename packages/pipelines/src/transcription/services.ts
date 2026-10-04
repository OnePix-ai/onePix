import type {
  AudioTranscriptionInputV1,
  Clock,
  PipelineStepRuntime,
} from "@onepix/application";
import type { TaskId } from "@onepix/domain";

import type {
  StandardPersistencePort,
  StandardWorkspacePort,
} from "../standard/services.js";
import type {
  AudioTranscriptionResolvedCapability,
} from "./contracts.js";

export interface AudioTranscriptionCapabilityResolveRequest {
  readonly selection: AudioTranscriptionInputV1["selection"];
  readonly task_id: TaskId;
}

export interface AudioTranscriptionExecutionRequest {
  readonly audio: AudioTranscriptionInputV1["audio"];
  readonly language_hints: AudioTranscriptionInputV1["language_hints"];
  readonly prompt?: string;
  readonly selection: AudioTranscriptionInputV1["selection"];
  readonly task_id: TaskId;
}

export interface AudioTranscriptionServices {
  readonly capabilities: {
    resolve(
      request: AudioTranscriptionCapabilityResolveRequest,
      signal: AbortSignal,
    ): Promise<AudioTranscriptionResolvedCapability>;
  };
  readonly clock: Clock;
  readonly persistence: Pick<StandardPersistencePort, "saveMetadata">;
  readonly transcription: {
    transcribe(
      request: AudioTranscriptionExecutionRequest,
      signal: AbortSignal,
      runtime: PipelineStepRuntime,
    ): Promise<{ readonly transcript: string }>;
  };
  readonly workspace: StandardWorkspacePort;
}
