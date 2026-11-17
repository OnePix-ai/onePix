import {
  modelIdSchema,
  type ModelDescriptor,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";

import { assertProfileMatchesTemplate } from "../catalog/profile-template.js";
import { providerTemplateById } from "../catalog/provider-templates.js";
import { isUnsupportedModelCatalogId } from "../catalog/unsupported-models.js";
import { executeProviderOperation } from "../core/operation.js";
import type { ProviderHttpRequestInput } from "../http/contracts.js";
import type { LlmProtocolBinding } from "./binding.js";
import { llmProtocolBindingForProfile } from "./catalog.js";
import {
  createAbortableSleeper,
  invalidAdapter,
  LlmProviderOperations,
  PROBE_CORRELATION_ID,
  snapshotLlmAdapterDependencies,
  type LlmAdapterDependencies,
} from "./operations.js";
import { openAiCompatibleLlmBinding } from "./openai-compatible-binding.js";
import { buildLlmModelsRequest } from "./request.js";
import {
  openAiModelsListSchema,
  parseBoundedProviderJson,
  snapshotLlmHttpResponse,
  snapshotLlmHttpResponseMetadata,
} from "./response.js";
import { pinLlmProfile } from "./runtime-snapshot.js";

export function createLlmModelCatalogRefresher(
  profileValue: SafeProviderProfileV4,
  dependencies: LlmAdapterDependencies,
): (signal: AbortSignal) => Promise<readonly ModelDescriptor[]> {
  const profile = assertProfileMatchesTemplate(pinLlmProfile(profileValue));
  const template = providerTemplateById(profile.template_id);
  const binding = profile.template_id === "openai-compatible"
    ? openAiCompatibleLlmBinding
    : llmProtocolBindingForProfile(profile);
  if (template.model_catalog?.mode !== "refreshable" || binding.models_path === null) {
    throw invalidAdapter();
  }
  const catalog = new LlmModelCatalogClient(
    profile,
    binding,
    snapshotLlmAdapterDependencies(dependencies),
  );
  return (signal) => catalog.refreshModels(signal);
}

/** Profile-level reads use the pinned adapter inputs without selecting a text model. */
export class LlmModelCatalogClient {
  readonly #binding: LlmProtocolBinding;
  readonly #dependencies: LlmAdapterDependencies;
  readonly #operations: LlmProviderOperations;
  readonly #profile: SafeProviderProfileV4;

  constructor(
    profile: SafeProviderProfileV4,
    binding: LlmProtocolBinding,
    dependencies: LlmAdapterDependencies,
  ) {
    this.#binding = binding;
    this.#dependencies = dependencies;
    this.#operations = new LlmProviderOperations(profile, dependencies);
    this.#profile = profile;
  }

  async testConnection(signal: AbortSignal): Promise<void> {
    const modelId = this.#profile.models[0]?.model_id;
    if (!this.#profile.enabled) {
      throw this.#operations.failure("CONFIG_INVALID", PROBE_CORRELATION_ID, modelId, "configure", false);
    }
    const ids = new Set(await this.#readModelIds(signal, modelId));
    if (modelId !== undefined && ids.size === 0) {
      throw this.#operations.outputInvalid(PROBE_CORRELATION_ID, modelId);
    }
    const missing = this.#profile.models.find(({ model_id }) => !ids.has(model_id));
    if (missing !== undefined) {
      throw this.#operations.failure(
        "CAPABILITY_UNAVAILABLE", PROBE_CORRELATION_ID, missing.model_id, "configure", false,
      );
    }
  }

  async refreshModels(signal: AbortSignal): Promise<readonly ModelDescriptor[]> {
    const modelId = this.#profile.models[0]?.model_id;
    const ids = await this.#readModelIds(signal, modelId);
    const canonical = providerTemplateById(this.#profile.template_id).profile_defaults.models[0];
    if (canonical === undefined) throw invalidAdapter();
    const {
      capability_observations: _observations,
      context_window_tokens: _context,
      reasoning_capability: _reasoning,
      ...catalogHints
    } = canonical;
    const configuredModels = new Map(this.#profile.models.map(model => [model.model_id, model]));
    return Object.freeze(ids.map((id) => {
      const configured = configuredModels.get(id);
      return Object.freeze({
        ...catalogHints,
        model_id: id,
        ...(configured?.context_window_tokens === undefined ? {} : { context_window_tokens: configured.context_window_tokens }),
        ...(configured?.reasoning_capability === undefined ? {} : { reasoning_capability: configured.reasoning_capability }),
      });
    }));
  }

  async #readModelIds(signal: AbortSignal, modelId: string | undefined): Promise<readonly string[]> {
    try {
      if (this.#binding.models_path === null) {
        throw this.#operations.failure("CONFIG_INVALID", PROBE_CORRELATION_ID, modelId, "configure", false);
      }
      const deadlineAtMs = this.#operations.deadlineAtMs(PROBE_CORRELATION_ID, modelId);
      const { clock, concurrency } = this.#dependencies;
      const limits = this.#profile.limits;
      return await concurrency.run(
        this.#operations.concurrencyKey(),
        limits.concurrency,
        { deadline_at_ms: deadlineAtMs, signal },
        () => executeProviderOperation({
          clock,
          operation: () => this.#readAttempt(signal, deadlineAtMs, modelId),
          policy: {
            deadline_at_ms: deadlineAtMs,
            initial_delay_ms: limits.retry_base_delay_ms,
            max_attempts: limits.max_attempts,
            max_delay_ms: limits.retry_max_delay_ms,
          },
          semantics: "read",
          signal,
          sleeper: createAbortableSleeper(clock),
        }),
      );
    } catch (value) {
      throw this.#operations.remapStopFailure(value, PROBE_CORRELATION_ID, modelId);
    }
  }

  async #readAttempt(
    signal: AbortSignal,
    deadlineAtMs: number,
    modelId: string | undefined,
  ): Promise<readonly string[]> {
    let input: ProviderHttpRequestInput;
    try {
      input = buildLlmModelsRequest(this.#binding, this.#profile, {
        deadline_at_ms: deadlineAtMs,
        now_ms: this.#dependencies.clock.now(),
      });
    } catch {
      throw this.#operations.failure("CONFIG_INVALID", PROBE_CORRELATION_ID, modelId, "configure", false);
    }
    const transportResponse = await this.#operations.request(input, signal, PROBE_CORRELATION_ID, modelId);
    let metadata: ReturnType<typeof snapshotLlmHttpResponseMetadata>;
    try {
      metadata = snapshotLlmHttpResponseMetadata(transportResponse);
    } catch {
      throw this.#operations.outputInvalid(PROBE_CORRELATION_ID, modelId);
    }
    this.#operations.throwForStatus(metadata, PROBE_CORRELATION_ID, modelId);
    try {
      const response = snapshotLlmHttpResponse(transportResponse);
      const parsed = openAiModelsListSchema.parse(parseBoundedProviderJson(response.body));
      const validIds = parsed.data.flatMap(({ id }) => {
        const parsedId = modelIdSchema.safeParse(id);
        return parsedId.success ? [parsedId.data] : [];
      });
      if (parsed.data.length > 0 && validIds.length === 0) {
        throw new TypeError("Invalid model identifiers");
      }
      return [...new Set(validIds.filter(id => !isUnsupportedModelCatalogId(id)))].sort();
    } catch {
      throw this.#operations.outputInvalid(PROBE_CORRELATION_ID, modelId);
    }
  }
}
