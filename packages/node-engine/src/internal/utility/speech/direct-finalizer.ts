import { isProxy } from "node:util/types";

import type { ArtifactStore } from "@onepix/application";
import {
  MAX_SPEECH_AUDIO_BYTES,
  MediaExecutionError,
  type VerifiedSpeechAudio,
  type VerifiedSpeechAudioProcessor,
} from "@onepix/media/node";
import {
  speechBudgetSchema,
  speechFormatSchema,
} from "@onepix/model-ports";
import {
  DirectSpeechAudioFinalizationError,
  type DirectSpeechAudioFinalizationFailureKind,
  type DirectSpeechAudioFinalizerPort,
} from "@onepix/provider-adapters";

import type { UtilityStandardIds } from "../standard/services.js";
import { createUtilitySpeechArtifactWriter } from "./artifacts.js";

const FINALIZATION_FAILED = "Direct Speech audio finalization failed";
const correlationIdPattern = /^correlation_[a-z0-9]{26}$/u;
const taskIdPattern = /^task_[a-z0-9]{26}$/u;
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;
const typedArrayBuffer = Object.getOwnPropertyDescriptor(
  typedArrayPrototype,
  "buffer",
)?.get;
const typedArrayByteLength = Object.getOwnPropertyDescriptor(
  typedArrayPrototype,
  "byteLength",
)?.get;

export interface UtilityDirectSpeechFinalizerOptions {
  readonly artifactStore: ArtifactStore;
  readonly ids: Pick<UtilityStandardIds, "nextArtifactId">;
  readonly processor: VerifiedSpeechAudioProcessor;
}

interface PinnedVerifiedSpeechAudio extends VerifiedSpeechAudio {
  readonly source_bytes: Uint8Array;
}

export function createUtilityDirectSpeechFinalizer(
  options: UtilityDirectSpeechFinalizerOptions,
): DirectSpeechAudioFinalizerPort {
  if (
    options === null ||
    typeof options !== "object" ||
    options.processor === null ||
    typeof options.processor !== "object" ||
    typeof options.processor.process !== "function"
  ) {
    throw new TypeError("Direct Speech finalizer options are invalid");
  }
  const processor = options.processor;
  const process = processor.process;
  const writer = createUtilitySpeechArtifactWriter(options.artifactStore, options.ids);

  return Object.freeze({
    async finalize(
      untrustedInput: Parameters<DirectSpeechAudioFinalizerPort["finalize"]>[0],
      signal: Parameters<DirectSpeechAudioFinalizerPort["finalize"]>[1],
    ) {
      let source: Uint8Array | undefined;
      let normalized: Uint8Array | undefined;
      let processorOwned: Uint8Array | undefined;
      let failureKind: DirectSpeechAudioFinalizationFailureKind = "input-invalid";
      try {
        throwIfAborted(signal);
        const input = snapshotInput(untrustedInput);
        source = input.bytes;
        failureKind = "process-failed";
        const verified = await Reflect.apply(process, processor, [{
          budget: {
            max_bytes: MAX_SPEECH_AUDIO_BYTES,
            max_duration_seconds: input.budget.max_duration_seconds,
          },
          bytes: source,
          correlation_id: input.correlation_id,
          format: input.requested_format,
          input_format: input.source_audio_format,
          task_id: input.task_id,
        }, signal]);
        throwIfAborted(signal);
        failureKind = "output-invalid";
        const output = snapshotVerified(verified, input);
        processorOwned = output.source_bytes;
        normalized = output.bytes;
        failureKind = "storage-failed";
        const artifact = await writer.write({
          bytes: normalized,
          format: output.format,
          kind: "audio",
          task_id: input.task_id,
        }, signal);
        throwIfAborted(signal);
        return Object.freeze({
          artifact,
          channels: output.channels,
          duration_seconds: output.duration_seconds,
          format: output.format,
          sample_rate: output.sample_rate,
        });
      } catch (error) {
        if (signal instanceof AbortSignal && signal.aborted) {
          throw signal.reason ?? new DOMException("Cancelled", "AbortError");
        }
        throw new DirectSpeechAudioFinalizationError(
          mediaFinalizationFailureKind(error, failureKind),
        );
      } finally {
        source?.fill(0);
        normalized?.fill(0);
        processorOwned?.fill(0);
      }
    },
  });
}

function mediaFinalizationFailureKind(
  error: unknown,
  fallback: DirectSpeechAudioFinalizationFailureKind,
): DirectSpeechAudioFinalizationFailureKind {
  if (!(error instanceof MediaExecutionError)) return fallback;
  const outputClass =
    /^Speech audio output is invalid:(candidate|duration|integrity|probe-output|probe-process|spec)$/u
      .exec(error.diagnostic.detail)?.[1];
  if (outputClass !== undefined) {
    return `output-${outputClass}-invalid` as DirectSpeechAudioFinalizationFailureKind;
  }
  switch (error.diagnostic.code) {
    case "MEDIA_INPUT_INVALID":
      return "input-invalid";
    case "MEDIA_OUTPUT_INVALID":
      return "output-invalid";
    case "MEDIA_TIMEOUT":
      return "timeout";
    default:
      return "process-failed";
  }
}

function snapshotInput(
  value: unknown,
): Parameters<DirectSpeechAudioFinalizerPort["finalize"]>[0] {
  const record = exactRecord(value, [
    "budget",
    "bytes",
    "correlation_id",
    "requested_format",
    "source_audio_format",
    "task_id",
  ]);
  const budget = speechBudgetSchema.parse(exactRecord(record.budget, [
    "max_duration_seconds",
    "max_text_characters",
  ]));
  const requestedFormat = speechFormatSchema.parse(record.requested_format);
  const sourceFormat = record.source_audio_format;
  if (
    (sourceFormat !== "auto" && sourceFormat !== "pcm-s16le-24000-mono") ||
    typeof record.correlation_id !== "string" ||
    !correlationIdPattern.test(record.correlation_id) ||
    typeof record.task_id !== "string" ||
    !taskIdPattern.test(record.task_id)
  ) {
    throw new TypeError(FINALIZATION_FAILED);
  }
  return Object.freeze({
    budget: Object.freeze(budget),
    bytes: copyBytes(record.bytes),
    correlation_id: record.correlation_id,
    requested_format: requestedFormat,
    source_audio_format: sourceFormat,
    task_id: record.task_id,
  });
}

function snapshotVerified(
  value: unknown,
  input: Parameters<DirectSpeechAudioFinalizerPort["finalize"]>[0],
): PinnedVerifiedSpeechAudio {
  const record = exactRecord(value, [
    "bytes",
    "channels",
    "duration_seconds",
    "format",
    "sample_rate",
  ]);
  const sourceBytes = checkedBytes(record.bytes);
  try {
    if (
      record.channels !== 1 ||
      typeof record.duration_seconds !== "number" ||
      !Number.isFinite(record.duration_seconds) ||
      record.duration_seconds <= 0 ||
      record.duration_seconds > input.budget.max_duration_seconds ||
      record.format !== input.requested_format ||
      record.sample_rate !== 24_000
    ) {
      throw new TypeError(FINALIZATION_FAILED);
    }
    return Object.freeze({
      bytes: new Uint8Array(sourceBytes),
      channels: 1,
      duration_seconds: record.duration_seconds,
      format: input.requested_format,
      sample_rate: 24_000,
      source_bytes: sourceBytes,
    });
  } catch (error) {
    sourceBytes.fill(0);
    throw error;
  }
}

function copyBytes(value: unknown): Uint8Array {
  return new Uint8Array(checkedBytes(value));
}

function checkedBytes(value: unknown): Uint8Array {
  if (
    isProxy(value) ||
    !(value instanceof Uint8Array) ||
    Object.getPrototypeOf(value) !== Uint8Array.prototype ||
    typedArrayBuffer === undefined ||
    typedArrayByteLength === undefined
  ) {
    throw new TypeError(FINALIZATION_FAILED);
  }
  const buffer = Reflect.apply(typedArrayBuffer, value, []) as ArrayBufferLike;
  const byteLength = Reflect.apply(typedArrayByteLength, value, []) as unknown;
  if (
    (typeof SharedArrayBuffer === "function" && buffer instanceof SharedArrayBuffer) ||
    typeof byteLength !== "number" ||
    !Number.isSafeInteger(byteLength) ||
    byteLength < 1 ||
    byteLength > MAX_SPEECH_AUDIO_BYTES
  ) {
    throw new TypeError(FINALIZATION_FAILED);
  }
  return value;
}

function exactRecord(
  value: unknown,
  keys: readonly string[],
): Readonly<Record<string, unknown>> {
  if (
    value === null ||
    typeof value !== "object" ||
    isProxy(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new TypeError(FINALIZATION_FAILED);
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (
    Reflect.ownKeys(descriptors).length !== keys.length ||
    keys.some((key) => {
      const descriptor = descriptors[key];
      return descriptor === undefined ||
        !("value" in descriptor) ||
        !descriptor.enumerable;
    })
  ) {
    throw new TypeError(FINALIZATION_FAILED);
  }
  return Object.freeze(Object.fromEntries(keys.map((key) => [
    key,
    (descriptors[key] as PropertyDescriptor & { readonly value: unknown }).value,
  ])));
}

function throwIfAborted(signal: AbortSignal): void {
  if (!(signal instanceof AbortSignal)) {
    throw new TypeError(FINALIZATION_FAILED);
  }
  if (signal.aborted) {
    throw signal.reason ?? new DOMException("Cancelled", "AbortError");
  }
}
