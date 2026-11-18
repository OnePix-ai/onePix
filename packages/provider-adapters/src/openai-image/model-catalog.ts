import type { ModelDescriptor, SafeProviderProfileV4 } from "@onepix/model-ports";

import { providerTemplateById } from "../catalog/provider-templates.js";
import { createModelCatalogIdsReader } from "../llm/model-catalog.js";
import type { LlmAdapterDependencies } from "../llm/operations.js";
import { isReviewedOpenAiImageModel } from "./configuration.js";
import { buildOpenAiImageModelsRequest } from "./request.js";

export function createOpenAiImageModelCatalogRefresher(
  profile: SafeProviderProfileV4,
  dependencies: LlmAdapterDependencies,
): (signal: AbortSignal) => Promise<readonly ModelDescriptor[]> {
  const template = providerTemplateById("openai-image");
  const [prototype] = template.profile_defaults.models;
  if (prototype === undefined) throw new TypeError("OpenAI Image model descriptor is unavailable");
  const readModelIds = createModelCatalogIdsReader(profile, dependencies, ({ deadline_at_ms, now_ms }) => {
    if (
      profile.template_id !== template.template_id ||
      profile.template_version !== template.template_version ||
      profile.provider_id !== template.provider_id ||
      profile.adapter.id !== prototype.adapter.id ||
      profile.adapter.version !== prototype.adapter.version ||
      profile.endpoint.origin !== template.profile_defaults.endpoint.origin
    ) throw new TypeError("OpenAI Image model catalog profile is invalid");
    return buildOpenAiImageModelsRequest(profile, deadline_at_ms - now_ms);
  }, "image");
  return async (signal) => Object.freeze((await readModelIds(signal))
    .filter(isReviewedOpenAiImageModel)
    .map((model_id) => Object.freeze({ ...prototype, model_id })));
}
