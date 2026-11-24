import { createHash } from "node:crypto";

import type { CapabilitySelection, TaskStore } from "@onepix/application";
import { onePixErrorRecordSchema, taskIdSchema } from "@onepix/domain";
import {
  audioTranscriptionRequestSchema,
  audioTranscriptionResultSchema,
  providerSnapshotIdSchema,
  ProviderOperationError,
  type ProviderConfigSnapshot,
  type ProviderRegistryLease,
} from "@onepix/model-ports";
import {
  audioTranscriptionResolvedCapabilitySchema,
  createAudioTranscriptionDefinition,
  type AudioTranscriptionDefinition,
  type AudioTranscriptionServices,
} from "@onepix/pipelines";

import { mapProviderFailure } from "../standard/content-service.js";
import type {
  UtilityStandardTaskServiceFactory,
} from "../standard/services.js";

export interface UtilityAudioTranscriptionTaskContext {
  readonly definition: AudioTranscriptionDefinition;
  readonly lease: ProviderRegistryLease;
  readonly services: AudioTranscriptionServices;
  readonly snapshot: ProviderConfigSnapshot;
}

export interface UtilityAudioTranscriptionTaskServiceFactory {
  create(lease: ProviderRegistryLease): UtilityAudioTranscriptionTaskContext;
}

export interface UtilityAudioTranscriptionTaskServiceDependencies {
  readonly standardTaskServices: UtilityStandardTaskServiceFactory;
  readonly taskRuns: Pick<TaskStore, "loadRun">;
}

const capabilityMissing = Object.freeze(onePixErrorRecordSchema.parse({
  code: "CONFIG_MISSING",
  message: "Audio transcription capability is unavailable",
  retryable: false,
}));
const transcriptionFailure = Object.freeze(onePixErrorRecordSchema.parse({
  code: "PROVIDER_REJECTED",
  message: "Audio transcription returned invalid output",
  retryable: false,
}));

export function createUtilityAudioTranscriptionTaskServiceFactory(
  dependencies: UtilityAudioTranscriptionTaskServiceDependencies,
): UtilityAudioTranscriptionTaskServiceFactory {
  return Object.freeze({
    create(lease: ProviderRegistryLease): UtilityAudioTranscriptionTaskContext {
      const standard = dependencies.standardTaskServices.create(lease);
      if (
        standard.lease !== lease ||
        standard.snapshot.snapshot_id !== lease.snapshot_id
      ) throw new TypeError("Audio transcription Provider task context is invalid");
      const definition = createAudioTranscriptionDefinition({
        provider_snapshot: providerSnapshotTrace(lease.snapshot_id),
      });
      const persistence: AudioTranscriptionServices["persistence"] = {
        async saveMetadata(taskId, value, signal) {
          throwIfAborted(signal);
          const run = await dependencies.taskRuns.loadRun(taskId);
          if (run?.status !== "running" || run.task_id !== taskId ||
              run.pipeline_id !== definition.id || run.pipeline_version !== definition.version) {
            throw Error("transcription_task_run_unavailable");
          }
          await standard.services.persistence.saveMetadata(taskId, { ...value, created_at: run.created_at }, signal);
        },
      };
      const services: AudioTranscriptionServices = Object.freeze({
        capabilities: createCapabilities(lease),
        clock: standard.services.clock,
        persistence,
        transcription: createTranscription(lease),
        workspace: standard.services.workspace,
      });
      return Object.freeze({
        definition,
        lease,
        services,
        snapshot: standard.snapshot,
      });
    },
  });
}

function createCapabilities(
  lease: ProviderRegistryLease,
): AudioTranscriptionServices["capabilities"] {
  return Object.freeze({
    async resolve(request, signal) {
      throwIfAborted(signal);
      taskIdSchema.parse(request.task_id);
      const matches = lease.catalog.filter((entry) =>
        entry.model.capabilities.includes("transcription") &&
        sameSelection(request.selection, {
          model_id: entry.model.model_id,
          profile_id: entry.profile_id,
          provider_id: entry.model.provider_id,
        })
      );
      if (matches.length !== 1) throw capabilityMissing;
      return audioTranscriptionResolvedCapabilitySchema.parse({
        selection: request.selection,
      });
    },
  });
}

function createTranscription(
  lease: ProviderRegistryLease,
): AudioTranscriptionServices["transcription"] {
  return Object.freeze({
    async transcribe(request, signal, runtime) {
      throwIfAborted(signal);
      if (request.task_id !== runtime.taskId) throw transcriptionFailure;
      let port;
      try {
        port = lease.resolveTranscription(request.selection);
      } catch (error) {
        if (error instanceof ProviderOperationError) {
          throw mapProviderFailure(error.failure, "Transcription");
        }
        throw capabilityMissing;
      }
      try {
        const result = audioTranscriptionResultSchema.parse(
          await port.transcribe(audioTranscriptionRequestSchema.parse({
            audio: request.audio,
            correlation_id: correlationId(request.selection, request.task_id),
            language_hints: request.language_hints,
            ...(request.prompt === undefined ? {} : { prompt: request.prompt }),
            selection: request.selection,
            task_id: request.task_id,
          }), signal),
        );
        throwIfAborted(signal);
        if (result.diagnostics.length > 0) throw transcriptionFailure;
        return Object.freeze({ transcript: result.transcript });
      } catch (error) {
        if (error instanceof ProviderOperationError) {
          throw mapProviderFailure(error.failure, "Transcription");
        }
        const safe = onePixErrorRecordSchema.safeParse(error);
        if (safe.success) throw Object.freeze(safe.data);
        throw transcriptionFailure;
      }
    },
  });
}

function sameSelection(
  left: CapabilitySelection,
  right: CapabilitySelection,
): boolean {
  return left.model_id === right.model_id &&
    left.profile_id === right.profile_id &&
    left.provider_id === right.provider_id &&
    left.workflow_id === right.workflow_id;
}

function correlationId(selection: CapabilitySelection, taskId: string): string {
  const hash = createHash("sha256").update(JSON.stringify({
    operation: "audio-transcription",
    selection,
    task_id: taskId,
  })).digest("hex");
  return `correlation_${hash.slice(0, 26)}`;
}

function providerSnapshotTrace(snapshotIdValue: string) {
  const snapshotId = providerSnapshotIdSchema.parse(snapshotIdValue);
  return Object.freeze({
    provider_snapshot_id: snapshotId,
    provider_snapshot_sha256: snapshotId.slice("provider_snapshot_".length),
  });
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new DOMException("Operation cancelled", "AbortError");
  }
}
