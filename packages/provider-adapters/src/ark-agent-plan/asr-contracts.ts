import type { AudioTranscriptionRequest, CredentialRequest, ProviderFailureCode } from "@onepix/model-ports";

export const ARK_AGENT_PLAN_ASR_MODEL = "doubao-seed-asr-2.0";
export const ARK_AGENT_PLAN_ASR_RESOURCE = "volc.seedasr.sauc.duration";
export const ARK_AGENT_PLAN_ASR_URL = "wss://openspeech.bytedance.com/api/v3/plan/sauc/bigmodel_nostream";
export const ARK_AGENT_PLAN_ASR_MAX_PCM_BYTES = 64 * 1024 * 1024;

export interface ArkAgentPlanAsrAudioInput {
  readonly audio: AudioTranscriptionRequest["audio"];
  readonly correlation_id: string;
  readonly deadline_at_ms: number;
  readonly task_id: AudioTranscriptionRequest["task_id"];
}

export interface ArkAgentPlanAsrAudioSource {
  /** Returns owned 16 kHz, mono signed 16-bit little endian PCM bytes. */
  prepare(input: ArkAgentPlanAsrAudioInput, signal: AbortSignal): Promise<Uint8Array>;
}

export interface ArkAgentPlanAsrTransportInput {
  readonly language?: string;
  readonly context?: string;
  readonly audio: Uint8Array;
  readonly connect_timeout_ms: number;
  readonly credential: CredentialRequest;
  readonly deadline_at_ms: number;
  readonly first_byte_timeout_ms: number;
  readonly idle_timeout_ms: number;
}

export interface ArkAgentPlanAsrTransport {
  /** Resolves only after all audio is sent and a valid terminal server packet arrives. */
  recognize(input: ArkAgentPlanAsrTransportInput, signal: AbortSignal): Promise<unknown>;
}

export class ArkAgentPlanAsrError extends Error {
  constructor(readonly code: ProviderFailureCode) {
    super("Ark Agent Plan ASR operation failed");
    this.name = "ArkAgentPlanAsrError";
  }
}
