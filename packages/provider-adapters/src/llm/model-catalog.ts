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
import { buildLlmModelsRequest, type LlmRequestDeadline } from "./request.js";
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
  readonly #operations: LlmProviderOperations;
  readonly #profile: SafeProviderProfileV4;
  readonly #readModelIds: (signal: AbortSignal) => Promise<readonly string[]>;

  constructor(
    profile: SafeProviderProfileV4,
    binding: LlmProtocolBinding,
    dependencies: LlmAdapterDependencies,
  ) {
    this.#operations = new LlmProviderOperations(profile, dependencies);
    this.#profile = profile;
    this.#readModelIds = binding.models_path === null
      ? async () => {
        throw this.#operations.failure(
          "CONFIG_INVALID", PROBE_CORRELATION_ID, profile.models[0]?.model_id, "configure", false,
        );
      }
      : createModelCatalogIdsReader(profile, dependencies, (deadline) =>
        buildLlmModelsRequest(binding, profile, deadline)
      );
  }

  async testConnection(signal: AbortSignal): Promise<void> {
    const modelId = this.#profile.models[0]?.model_id;
    if (!this.#profile.enabled) {
      throw this.#operations.failure("CONFIG_INVALID", PROBE_CORRELATION_ID, modelId, "configure", false);
    }
    const listedIds = await this.#readModelIds(signal);
    const ids = new Set(this.#profile.template_id === "openai"
      ? listedIds
      : listedIds.filter(id => !isUnsupportedModelCatalogId(id)));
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
    const listedIds = await this.#readModelIds(signal);
    const ids = this.#profile.template_id === "openai"
      ? listedIds.filter(isOpenAiChatModelId)
      : listedIds.filter(id => !isUnsupportedModelCatalogId(id));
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
}

/** Reads an OpenAI-format catalog using the requesting profile's transport authority. */
export function createModelCatalogIdsReader(
  profile: SafeProviderProfileV4,
  dependencies: LlmAdapterDependencies,
  buildRequest: (deadline: LlmRequestDeadline) => ProviderHttpRequestInput,
  capability: "text" | "image" = "text",
): (signal: AbortSignal) => Promise<readonly string[]> {
  const operations = new LlmProviderOperations(profile, dependencies);
  const modelId = profile.models[0]?.model_id;
  return async (signal) => {
    try {
      const deadlineAtMs = operations.deadlineAtMs(PROBE_CORRELATION_ID, modelId);
      const { clock, concurrency, snapshot_id } = dependencies;
      const { limits } = profile;
      return await concurrency.run(
        `${snapshot_id}:${profile.profile_id}:${capability}`,
        limits.concurrency,
        { deadline_at_ms: deadlineAtMs, signal },
        () => executeProviderOperation({
          clock,
          operation: () => readAttempt(signal, deadlineAtMs),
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
      throw operations.remapStopFailure(value, PROBE_CORRELATION_ID, modelId);
    }
  };

  async function readAttempt(
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<readonly string[]> {
    let input: ProviderHttpRequestInput;
    try {
      input = buildRequest({
        deadline_at_ms: deadlineAtMs,
        now_ms: dependencies.clock.now(),
      });
    } catch {
      throw operations.failure("CONFIG_INVALID", PROBE_CORRELATION_ID, modelId, "configure", false);
    }
    const transportResponse = await operations.request(input, signal, PROBE_CORRELATION_ID, modelId);
    let metadata: ReturnType<typeof snapshotLlmHttpResponseMetadata>;
    try {
      metadata = snapshotLlmHttpResponseMetadata(transportResponse);
    } catch {
      throw operations.outputInvalid(PROBE_CORRELATION_ID, modelId);
    }
    operations.throwForStatus(metadata, PROBE_CORRELATION_ID, modelId);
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
      return [...new Set(validIds)].sort();
    } catch {
      throw operations.outputInvalid(PROBE_CORRELATION_ID, modelId);
    }
  }
}

// GET /v1/models does not describe model capabilities. Match reviewed Chat Completions
// families and their dated snapshots. The service still controls which IDs are returned.
const openAiChatModelFamilies = [
  /^(?:chat-latest|chatgpt-4o-latest|codex-mini-latest)$/u,
  /^gpt-(?:[456](?:\.\d+)?|4o)(?:-(?:astra|sol|terra|luna|mini|nano|codex(?:-mini|-max)?|chat-latest))?(?:-\d{4}-\d{2}-\d{2})?$/u,
  /^gpt-4(?:-(?:turbo(?:-preview)?|vision-preview|32k|preview))?(?:-\d{4}(?:-\d{2}-\d{2})?(?:-preview)?)?$/u,
  /^gpt-3\.5-turbo(?:-16k)?(?:-\d{4})?$/u,
  /^(?:gpt-4o(?:-mini)?-search-preview|gpt-5-search-api|o[134](?:-mini|-preview)?)(?:-\d{4}-\d{2}-\d{2})?$/u,
];

function isOpenAiChatModelId(id: string): boolean {
  const fineTuned = /^ft:([^:]+):[\w.-]+:[\w.-]*:[\w.-]+(?::ckpt-step-\d+)?$/u.exec(id);
  const baseId = fineTuned?.[1] ?? id;
  return openAiChatModelFamilies.some((family) => family.test(baseId));
}
