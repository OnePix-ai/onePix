import {
  assertPublishedAudioArtifact,
  isRetryableSpeechError,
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

const adapter = Object.freeze({ id: "edge", version: "1" });

export interface NetworkCapability {
  probe(signal: AbortSignal): Promise<boolean>;
}

export interface SpeechTransportPort {
  synthesize(
    request: {
      readonly format: SpeechFormat;
      readonly speed: number;
      readonly text: string;
      readonly voice: string;
    },
    signal: AbortSignal,
  ): Promise<{
    readonly bytes: Uint8Array;
    readonly channels: number;
    readonly duration_seconds: number;
    readonly format: SpeechFormat;
    readonly sample_rate: number;
  }>;
}

export class EdgeSpeechAdapter implements SpeechSynthesisPort {
  readonly #artifactWriter: SpeechArtifactWriterPort;
  readonly #network: NetworkCapability;
  readonly #retryAttempts: number;
  readonly #transport: SpeechTransportPort;

  constructor(options: {
    readonly artifactWriter: SpeechArtifactWriterPort;
    readonly network: NetworkCapability;
    readonly retry?: { readonly max_attempts: number };
    readonly transport: SpeechTransportPort;
  }) {
    this.#artifactWriter = options.artifactWriter;
    this.#network = options.network;
    this.#retryAttempts = Math.max(1, Math.min(3, Math.floor(options.retry?.max_attempts ?? 1)));
    this.#transport = options.transport;
  }

  async synthesize(
    untrustedRequest: SpeechSynthesisRequest,
    signal: AbortSignal,
  ): Promise<SpeechSynthesisResult> {
    const request = parseSpeechRequest(untrustedRequest);
    throwIfSpeechAborted(request, adapter, signal);
    if (!(await this.#network.probe(signal))) {
      throw new SpeechSynthesisError(
        speechDiagnostic(request, adapter, "SPEECH_UNAVAILABLE", "Edge speech network capability is unavailable"),
      );
    }

    const diagnostics = [];
    let response: Awaited<ReturnType<SpeechTransportPort["synthesize"]>> | undefined;
    for (let attempt = 1; attempt <= this.#retryAttempts; attempt += 1) {
      throwIfSpeechAborted(request, adapter, signal);
      try {
        response = await this.#transport.synthesize({
          format: request.format,
          speed: request.speed,
          text: request.text,
          voice: request.voice,
        }, signal);
        break;
      } catch (error) {
        if (!isRetryableSpeechError(error) || attempt === this.#retryAttempts) {
          throw new SpeechSynthesisError(
            speechDiagnostic(request, adapter, "SPEECH_UNAVAILABLE", error instanceof Error ? error.message : "Edge speech failed"),
          );
        }
        diagnostics.push(speechDiagnostic(
          request,
          adapter,
          "SPEECH_UNAVAILABLE",
          error instanceof Error ? error.message : "Edge speech retry failed",
          true,
        ));
      }
    }
    if (response === undefined || response.format !== request.format || response.bytes.byteLength === 0) {
      throw new SpeechSynthesisError(
        speechDiagnostic(request, adapter, "SPEECH_UNAVAILABLE", "Edge speech response is unavailable"),
      );
    }
    throwIfSpeechAborted(request, adapter, signal);
    const artifact = assertPublishedAudioArtifact(
      await this.#artifactWriter.write({
        bytes: response.bytes,
        format: response.format,
        kind: "audio",
        task_id: request.task_id,
      }, signal),
      request.task_id,
    );
    return Object.freeze({
      adapter,
      artifact,
      channels: positiveInteger(response.channels),
      diagnostics,
      duration_seconds: positiveNumber(response.duration_seconds),
      format: response.format,
      sample_rate: positiveInteger(response.sample_rate),
    });
  }
}

function positiveInteger(value: number): number {
  if (!Number.isInteger(value) || value <= 0) throw new TypeError("Edge speech response is invalid");
  return value;
}

function positiveNumber(value: number): number {
  if (!Number.isFinite(value) || value <= 0) throw new TypeError("Edge speech response is invalid");
  return value;
}
