import type {
  ModelDescriptor,
  SafeProviderProfileV4,
} from "@onepix/model-ports";

import type {
  ProviderAdapterContext,
  ProviderAdapterRegistration,
} from "../core/registry.js";
import { createLlmLocalValidationRegistration } from "../llm/registration.js";
import { snapshotLlmAdapterDependencies } from "../llm/adapter.js";
import {
  normalizeOpenAiCompatibleProfile,
  OPENAI_COMPATIBLE_BINDING,
} from "./binding.js";
import {
  OpenAiCompatibleTextAdapter,
  type OpenAiCompatibleAdapterDependencies,
} from "./text-adapter.js";

export type OpenAiCompatibleRegistration = ProviderAdapterRegistration;

export function createOpenAiCompatibleRegistration(
  profileValue: SafeProviderProfileV4,
  dependencies: OpenAiCompatibleAdapterDependencies,
): OpenAiCompatibleRegistration {
  try {
    const pinnedDependencies = snapshotLlmAdapterDependencies(dependencies);
    const profile = normalizeOpenAiCompatibleProfile(profileValue);
    if (profile.endpoint.kind !== "https") throw invalidRegistration();
    const shared = createLlmLocalValidationRegistration(
      profile,
      OPENAI_COMPATIBLE_BINDING,
      pinnedDependencies,
    );
    const createSharedText = shared.createText;
    if (createSharedText === undefined) return shared;
    const createSharedVision = shared.createVision;
    const normalizeContext = (context: ProviderAdapterContext) => Object.freeze({
      ...context, profile: normalizeOpenAiCompatibleProfile(context.profile),
    });
    return Object.freeze({
      ...shared,
      ...(createSharedVision && {
        createVision(model: ModelDescriptor, context: ProviderAdapterContext) {
          return createSharedVision(model, normalizeContext(context));
        },
      }),
      createText(model: ModelDescriptor, context: ProviderAdapterContext) {
        try {
          createSharedText(model, normalizeContext(context));
          return new OpenAiCompatibleTextAdapter(context.profile, model, {
            clock: pinnedDependencies.clock,
            concurrency: context.concurrency,
            http: context.http,
            ...(pinnedDependencies.resources ? { resources: pinnedDependencies.resources } : {}),
            snapshot_id: context.snapshot_id,
          });
        } catch {
          throw invalidRegistration();
        }
      },
    });
  } catch {
    throw invalidRegistration();
  }
}

function invalidRegistration(): TypeError {
  return new TypeError("OpenAI-compatible registration configuration is invalid");
}
