import { createHash } from "node:crypto";
import type { VideoGenerationRequest } from "@onepix/model-ports";
import type { DirectMediaResourceResolver, DirectMediaResolvedResource } from "../direct-media/materialization.js";
import { MAX_PROVIDER_MEDIA_AUDIO_BYTES, MAX_PROVIDER_MEDIA_IMAGE_BYTES } from "../node/media-http-transport.js";

/** Resolve and validate every local input before requesting any upload ticket. */
export async function prepareWaveSpeedInputs(request: VideoGenerationRequest, durationSeconds: number, resources: DirectMediaResourceResolver, signal: AbortSignal): Promise<ReadonlyMap<string, DirectMediaResolvedResource>> {
  const resolved = new Map<string, DirectMediaResolvedResource>();
  const measures: {
    samples: number;
    rate: number;
  }[] = [];
  for (const kind of ["first_frame", "driving_audio_left", "driving_audio_right"] as const) {
    signal.throwIfAborted();
    const input = request.inputs.find(item => item.kind === kind);
    if (!input) throw new TypeError("WaveSpeed input is missing");
    const image = kind === "first_frame";
    const value = await resources.resolve({
      expected_kind: image ? "image" : "audio",
      resource: input.resource,
      task_id: request.task_id
    }, signal);
    if (!Number.isSafeInteger(value.size) || value.size <= 0 || value.size > (image ? MAX_PROVIDER_MEDIA_IMAGE_BYTES : MAX_PROVIDER_MEDIA_AUDIO_BYTES) || value.size !== value.grant.byte_length || value.content_type !== value.grant.content_type || value.filename !== value.grant.filename || !(image ? ["image/png", "image/jpeg", "image/webp"] : ["audio/wav", "audio/x-wav"]).includes(value.content_type)) throw new TypeError("WaveSpeed resource is invalid");
    if (!image) {
      const chunks: Uint8Array[] = [];
      let length = 0;
      for await (const chunk of value.grant.open(signal)) {
        signal.throwIfAborted();
        if (!(chunk instanceof Uint8Array) || chunk.buffer instanceof SharedArrayBuffer) throw new TypeError("Invalid audio stream");
        length += chunk.byteLength;
        if (length > value.size) throw new TypeError("Audio stream too large");
        chunks.push(new Uint8Array(chunk));
      }
      if (length !== value.size) throw new TypeError("Audio size mismatch");
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
        chunk.fill(0);
      }
      try {
        if (createHash("sha256").update(bytes).digest("hex") !== input.resource.digest) throw new TypeError("Audio digest mismatch");
        const measure = measurePcmWav(bytes);
        if (Math.ceil(measure.samples / measure.rate) !== durationSeconds) throw new TypeError("Audio duration mismatch");
        measures.push(measure);
      } finally {
        bytes.fill(0);
      }
    }
    resolved.set(kind, value);
  }
  if (measures[0]!.samples * measures[1]!.rate !== measures[1]!.samples * measures[0]!.rate) throw new TypeError("Audio tracks must span the same shot");
  return resolved;
}
function measurePcmWav(bytes: Uint8Array): {
  samples: number;
  rate: number;
} {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (start: number) => String.fromCharCode(...bytes.subarray(start, start + 4));
  if (bytes.length < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE" || view.getUint32(4, true) !== bytes.length - 8) throw new TypeError("Invalid WAV");
  let offset = 12,
    rate = 0,
    dataBytes = 0,
    hasFormat = false;
  while (offset + 8 <= bytes.length) {
    const name = tag(offset),
      size = view.getUint32(offset + 4, true),
      start = offset + 8,
      end = start + size;
    if (end > bytes.length) throw new TypeError("Invalid WAV chunk");
    if (name === "fmt ") {
      if (hasFormat || size < 16 || view.getUint16(start, true) !== 1 || view.getUint16(start + 2, true) !== 1 || view.getUint16(start + 14, true) !== 16 || view.getUint16(start + 12, true) !== 2) throw new TypeError("Expected mono PCM16 WAV");
      rate = view.getUint32(start + 4, true);
      if (rate < 8000 || rate > 192000 || view.getUint32(start + 8, true) !== rate * 2) throw new TypeError("Invalid WAV rate");
      hasFormat = true;
    } else if (name === "data") {
      if (dataBytes !== 0 || size === 0 || size % 2 !== 0) throw new TypeError("Invalid WAV samples");
      dataBytes = size;
    }
    offset = end + size % 2;
  }
  if (offset !== bytes.length || !hasFormat || !dataBytes) throw new TypeError("Invalid WAV structure");
  return {
    samples: dataBytes / 2,
    rate
  };
}
