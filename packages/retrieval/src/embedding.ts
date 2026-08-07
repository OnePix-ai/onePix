import { tokenizeRetrievalText } from "./retriever.js";

const DEFAULT_EMBEDDING_DIMENSIONS = 256;
const MAX_EMBEDDING_DIMENSIONS = 4_096;
const MAX_EMBEDDING_INPUTS = 64;
const MAX_EMBEDDING_TEXT_BYTES = 65_536;
const encoder = new TextEncoder();

export class EmbeddingError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
    this.name = "EmbeddingError";
  }
}

export interface EmbeddingOptions {
  readonly signal?: AbortSignal;
}

export interface EmbeddingPort {
  embed(
    texts: readonly string[],
    options?: EmbeddingOptions,
  ): Promise<readonly (readonly number[])[]>;
}

export class HashedTokenEmbedding implements EmbeddingPort {
  readonly #dimensions: number;

  constructor(dimensions = DEFAULT_EMBEDDING_DIMENSIONS) {
    if (
      !Number.isSafeInteger(dimensions) ||
      dimensions < 1 ||
      dimensions > MAX_EMBEDDING_DIMENSIONS
    ) {
      throw new EmbeddingError("invalid_embedding_dimensions");
    }
    this.#dimensions = dimensions;
  }

  async embed(
    rawTexts: readonly string[],
    options: EmbeddingOptions = {},
  ): Promise<readonly (readonly number[])[]> {
    const texts = snapshotTexts(rawTexts);
    const signal = parseSignal(options);
    throwIfAborted(signal);
    const vectors = texts.map((text) => {
      throwIfAborted(signal);
      const counts = new Array<number>(this.#dimensions).fill(0);
      for (const token of tokenizeRetrievalText(text)) {
        const index = djb2Xor(token) % this.#dimensions;
        counts[index] = counts[index]! + 1;
      }
      const magnitude = Math.sqrt(counts.reduce((sum, value) => sum + value * value, 0));
      const normalized = magnitude === 0
        ? counts
        : counts.map((value) => roundVectorComponent(value / magnitude));
      return validateEmbeddingVector(normalized, this.#dimensions);
    });
    throwIfAborted(signal);
    return Object.freeze(vectors);
  }
}

export function validateEmbeddingVector(
  value: unknown,
  expectedDimensions: number,
): readonly number[] {
  if (
    !Number.isSafeInteger(expectedDimensions) ||
    expectedDimensions < 1 ||
    expectedDimensions > MAX_EMBEDDING_DIMENSIONS ||
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    value.length !== expectedDimensions ||
    Object.getOwnPropertySymbols(value).length !== 0
  ) {
    throw new EmbeddingError("invalid_embedding_vector");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Object.keys(descriptors).length !== value.length + 1) {
    throw new EmbeddingError("invalid_embedding_vector");
  }
  const snapshot: number[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = descriptors[String(index)];
    if (
      descriptor === undefined ||
      !("value" in descriptor) ||
      !descriptor.enumerable ||
      typeof descriptor.value !== "number" ||
      !Number.isFinite(descriptor.value)
    ) {
      throw new EmbeddingError("invalid_embedding_vector");
    }
    snapshot.push(descriptor.value);
  }
  return Object.freeze(snapshot);
}

function snapshotTexts(value: unknown): readonly string[] {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    value.length > MAX_EMBEDDING_INPUTS ||
    Object.getOwnPropertySymbols(value).length !== 0
  ) {
    throw new EmbeddingError("invalid_embedding_input");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Object.keys(descriptors).length !== value.length + 1) {
    throw new EmbeddingError("invalid_embedding_input");
  }
  const texts: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = descriptors[String(index)];
    if (
      descriptor === undefined ||
      !("value" in descriptor) ||
      !descriptor.enumerable ||
      typeof descriptor.value !== "string" ||
      encoder.encode(descriptor.value).byteLength > MAX_EMBEDDING_TEXT_BYTES
    ) {
      throw new EmbeddingError("invalid_embedding_input");
    }
    texts.push(descriptor.value);
  }
  return Object.freeze(texts);
}

function parseSignal(value: unknown): AbortSignal | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new EmbeddingError("invalid_embedding_options");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Object.keys(descriptors);
  if (keys.length === 0) return undefined;
  const descriptor = descriptors.signal;
  if (
    keys.length !== 1 ||
    keys[0] !== "signal" ||
    descriptor === undefined ||
    !("value" in descriptor) ||
    !descriptor.enumerable ||
    !(descriptor.value instanceof AbortSignal)
  ) {
    throw new EmbeddingError("invalid_embedding_options");
  }
  return descriptor.value;
}

function djb2Xor(value: string): number {
  let hash = 5_381;
  for (const byte of encoder.encode(value)) {
    hash = (Math.imul(hash, 33) ^ byte) >>> 0;
  }
  return hash;
}

function roundVectorComponent(value: number): number {
  const rounded = Math.round(value * 1_000_000) / 1_000_000;
  if (!Number.isFinite(rounded)) throw new EmbeddingError("invalid_embedding_vector");
  return rounded;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted !== true) return;
  throw signal.reason instanceof Error
    ? signal.reason
    : new DOMException("Operation cancelled", "AbortError");
}
