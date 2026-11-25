import type {
  ModelDescriptor,
  SafeProviderProfileV4,
  TextGenerationPort,
  TextGenerationRequest,
  TextGenerationResult,
  TextGenerationStreamEvent,
} from "@onepix/model-ports";
import {
  LlmTextAdapter,
  snapshotLlmAdapterDependencies,
  type LlmAdapterDependencies,
} from "../llm/adapter.js";
import {
  normalizeOpenAiCompatibleProfile,
  OPENAI_COMPATIBLE_BINDING,
} from "./binding.js";

export type OpenAiCompatibleAdapterDependencies = LlmAdapterDependencies;

export class OpenAiCompatibleTextAdapter implements TextGenerationPort {
  readonly #delegate: LlmTextAdapter;
  declare readonly generateWithImages?: NonNullable<TextGenerationPort["generateWithImages"]>;

  constructor(
    profile: SafeProviderProfileV4,
    model: ModelDescriptor,
    dependencies: OpenAiCompatibleAdapterDependencies,
  ) {
    let pinnedDependencies: OpenAiCompatibleAdapterDependencies;
    try {
      pinnedDependencies = snapshotLlmAdapterDependencies(dependencies);
    } catch {
      throw new TypeError("OpenAI-compatible adapter configuration is invalid");
    }
    try {
      this.#delegate = new LlmTextAdapter(
        normalizeOpenAiCompatibleProfile(profile),
        model,
        OPENAI_COMPATIBLE_BINDING,
        pinnedDependencies,
      );
      if (this.#delegate.generateWithImages !== undefined) {
        this.generateWithImages = this.#delegate.generateWithImages;
      }
    } catch {
      throw new TypeError("OpenAI-compatible adapter configuration is invalid");
    }
  }

  generate(
    requestValue: TextGenerationRequest,
    signal: AbortSignal,
  ): Promise<TextGenerationResult> {
    return this.#delegate.generate(requestValue, signal);
  }

  stream(
    requestValue: TextGenerationRequest,
    signal: AbortSignal,
  ): AsyncIterable<TextGenerationStreamEvent> {
    return this.#delegate.stream(requestValue, signal);
  }

  testConnection(signal: AbortSignal): Promise<void> {
    return this.#delegate.testConnection(signal);
  }
}
