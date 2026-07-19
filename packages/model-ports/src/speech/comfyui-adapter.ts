import { z } from "zod";

import {
  assertPublishedAudioArtifact,
  parseSpeechRequest,
  speechDiagnostic,
  SpeechSynthesisError,
  throwIfSpeechAborted,
  type SpeechArtifactWriterPort,
  type SpeechFormat,
  type SpeechSynthesisPort,
  type SpeechSynthesisRequest,
  type SpeechSynthesisResult,
} from "./contracts.js";

const adapter = Object.freeze({ id: "comfyui", version: "1" });
const outputRefSchema = z.string().regex(/^comfy_output_[a-z0-9]{8,64}$/u).brand<"ComfyUiOutputRef">();
const workflowIdSchema = z.string().regex(/^workflow_[a-z0-9]{8,64}$/u);
type ComfyUiOutputRef = z.infer<typeof outputRefSchema>;

export interface LocalServiceCapability {
  readonly allows: unknown;
  readonly host: unknown;
  readonly port: unknown;
  readonly protocol: unknown;
}

export interface ExactLocalServiceCapabilityPort {
  isExact(value: unknown): value is LocalServiceCapability;
}

export interface ComfyUiSpeechTransportPort {
  synthesize(
    request: {
      readonly format: SpeechFormat;
      readonly local_service: LocalServiceCapability;
      readonly speed: number;
      readonly text: string;
      readonly voice: string;
    },
    signal: AbortSignal,
  ): Promise<{ readonly output_ref: string; readonly workflow_id: string }>;
}

export interface VerifiedSpeechDownloadPort {
  (output: ComfyUiOutputRef, signal: AbortSignal): Promise<Uint8Array>;
}

export interface VerifiedSpeechProbePort {
  (
    bytes: Uint8Array,
    expectedFormat: SpeechFormat,
    signal: AbortSignal,
  ): Promise<{ readonly channels: number; readonly duration_seconds: number; readonly sample_rate: number }>;
}

export class ComfyUiSpeechAdapter implements SpeechSynthesisPort {
  readonly #artifactWriter: SpeechArtifactWriterPort;
  readonly #download: VerifiedSpeechDownloadPort | undefined;
  readonly #localServiceCapability: ExactLocalServiceCapabilityPort;
  readonly #localService: unknown;
  readonly #probe: VerifiedSpeechProbePort | undefined;
  readonly #transport: ComfyUiSpeechTransportPort;

  constructor(options: {
    readonly artifactWriter: SpeechArtifactWriterPort;
    readonly download?: VerifiedSpeechDownloadPort;
    readonly localServiceCapability: ExactLocalServiceCapabilityPort;
    readonly localService: unknown;
    readonly probe?: VerifiedSpeechProbePort;
    readonly transport: ComfyUiSpeechTransportPort;
  }) {
    this.#artifactWriter = options.artifactWriter;
    this.#download = options.download;
    this.#localServiceCapability = options.localServiceCapability;
    this.#localService = options.localService;
    this.#probe = options.probe;
    this.#transport = options.transport;
  }

  async synthesize(
    untrustedRequest: SpeechSynthesisRequest,
    signal: AbortSignal,
  ): Promise<SpeechSynthesisResult> {
    const request = parseSpeechRequest(untrustedRequest);
    throwIfSpeechAborted(request, adapter, signal);
    if (
      !this.#localServiceCapability.isExact(this.#localService) ||
      this.#download === undefined ||
      this.#probe === undefined
    ) {
      throw new SpeechSynthesisError(
        speechDiagnostic(request, adapter, "SPEECH_UNAVAILABLE", "ComfyUI local service capability is unavailable"),
      );
    }
    const localService = this.#localService;
    const response = await this.#transport.synthesize({
      format: request.format,
      local_service: localService,
      speed: request.speed,
      text: request.text,
      voice: request.voice,
    }, signal);
    const output = outputRefSchema.safeParse(response.output_ref);
    if (!output.success || !workflowIdSchema.safeParse(response.workflow_id).success) {
      throw new SpeechSynthesisError(
        speechDiagnostic(request, adapter, "SPEECH_UNAVAILABLE", "ComfyUI speech output is invalid"),
      );
    }
    throwIfSpeechAborted(request, adapter, signal);
    const bytes = await this.#download(output.data, signal);
    const probe = await this.#probe(bytes, request.format, signal);
    const artifact = assertPublishedAudioArtifact(
      await this.#artifactWriter.write({
        bytes,
        format: request.format,
        kind: "audio",
        task_id: request.task_id,
      }, signal),
      request.task_id,
    );
    return Object.freeze({
      adapter,
      artifact,
      channels: positiveInteger(probe.channels),
      diagnostics: [],
      duration_seconds: positiveNumber(probe.duration_seconds),
      format: request.format,
      sample_rate: positiveInteger(probe.sample_rate),
    });
  }
}

function positiveInteger(value: number): number {
  if (!Number.isInteger(value) || value <= 0) throw new TypeError("ComfyUI speech probe is invalid");
  return value;
}

function positiveNumber(value: number): number {
  if (!Number.isFinite(value) || value <= 0) throw new TypeError("ComfyUI speech probe is invalid");
  return value;
}
