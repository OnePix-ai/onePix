import {
  parseSpeechOutputMetadata,
  parseSpeechRequest,
  parseSpeechSynthesisResult,
  publishSpeechArtifact,
  speechDiagnostic,
  SpeechSynthesisError,
  throwIfSpeechAborted,
  type SpeechArtifactWriterPort,
  type SpeechSynthesisPort,
  type SpeechSynthesisRequest,
  type SpeechSynthesisResult,
} from "./contracts.js";

const adapter = Object.freeze({ id: "deterministic", version: "1" });
const sampleRate = 16_000;
const channels = 1;

export class DeterministicSpeechAdapter implements SpeechSynthesisPort {
  readonly #artifactWriter: SpeechArtifactWriterPort;

  constructor(options: { readonly artifactWriter: SpeechArtifactWriterPort }) {
    this.#artifactWriter = options.artifactWriter;
  }

  async synthesize(
    untrustedRequest: SpeechSynthesisRequest,
    signal: AbortSignal,
  ): Promise<SpeechSynthesisResult> {
    const request = parseSpeechRequest(untrustedRequest);
    throwIfSpeechAborted(request, adapter, signal);
    if (request.format !== "wav") {
      throw new SpeechSynthesisError(
        speechDiagnostic(request, adapter, "SPEECH_UNAVAILABLE", "Deterministic speech supports WAV only"),
      );
    }

    const samples = calculatePcmSamples(request);
    const metadata = parseSpeechOutputMetadata(request, adapter, {
      channels,
      duration_seconds: samples / sampleRate,
      sample_rate: sampleRate,
    });
    const bytes = createPcmWav(request, samples, signal);
    throwIfSpeechAborted(request, adapter, signal);
    const artifact = await publishSpeechArtifact(
      request,
      adapter,
      this.#artifactWriter,
      {
        bytes,
        format: request.format,
        kind: "audio",
        task_id: request.task_id,
      },
      signal,
    );
    const diagnostics = request.reference_audio === undefined
      ? []
      : [speechDiagnostic(
          request,
          adapter,
          "MEDIA_INPUT_INVALID",
          `reference_seed=${referenceSeed(request.reference_audio.digest)}`,
        )];
    return parseSpeechSynthesisResult(request, adapter, {
      adapter,
      artifact,
      channels: metadata.channels,
      diagnostics,
      duration_seconds: metadata.duration_seconds,
      format: request.format,
      sample_rate: metadata.sample_rate,
    });
  }
}

function createPcmWav(
  request: SpeechSynthesisRequest,
  samples: number,
  signal: AbortSignal,
): Uint8Array {
  const data = new Uint8Array(44 + samples * 2);
  const view = new DataView(data.buffer);
  view.setUint32(0, 0x52494646, false);
  view.setUint32(4, data.byteLength - 8, true);
  view.setUint32(8, 0x57415645, false);
  view.setUint32(12, 0x666d7420, false);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(36, 0x64617461, false);
  view.setUint32(40, samples * 2, true);
  for (let index = 0; index < samples; index += 1) {
    if ((index & 1023) === 0) throwIfSpeechAborted(request, adapter, signal);
    const schedule = index % 1_600 < 1_200;
    const amplitude = schedule ? Math.round(Math.sin((index * Math.PI * 2 * 220) / sampleRate) * 8_000) : 0;
    view.setInt16(44 + index * 2, amplitude, true);
  }
  return data;
}

function calculatePcmSamples(request: SpeechSynthesisRequest): number {
  const textBytes = new TextEncoder().encode(request.text).byteLength;
  return Math.max(1, Math.ceil((textBytes * sampleRate) / (20 * request.speed)));
}

function referenceSeed(digest: string): string {
  let high = 0x811c9dc5;
  let low = 0x01000193;
  for (let index = 0; index < digest.length; index += 1) {
    const code = digest.charCodeAt(index);
    high = Math.imul(high ^ code, 0x01000193) >>> 0;
    low = Math.imul(low ^ (code << 1), 0x01000193) >>> 0;
  }
  return `${high.toString(16).padStart(8, "0")}${low.toString(16).padStart(8, "0")}`;
}
