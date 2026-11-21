import {
  imageToVideoCapabilityEntrySchema,
  type ImageToVideoCapabilityEntry,
} from "@onepix/contracts";
import {
  ProviderOperationError,
  type ProviderRegistrySnapshot,
  type VideoGenerationInput,
  type WorkflowDescriptor,
} from "@onepix/model-ports";
import type {
  ComfyUiWorkflowBundle,
  RunningHubWorkflowBundle,
} from "@onepix/provider-adapters";

import type { UtilityWorkflowCatalog } from "./workflow-catalog.js";

const referenceVideoRoles = new Set<VideoGenerationInput["kind"]>([
  "reference_audio",
  "reference_image",
  "reference_video",
]);

export function isFirstFrameImageToVideoRoles(
  roles: readonly VideoGenerationInput["kind"][],
): boolean {
  return roles.includes("first_frame") &&
    !roles.some((role) => referenceVideoRoles.has(role));
}

export function createImageToVideoCapabilityCatalog(
  registry: ProviderRegistrySnapshot,
  workflows?: UtilityWorkflowCatalog,
): readonly ImageToVideoCapabilityEntry[] {
  const entries: ImageToVideoCapabilityEntry[] = [];
  for (const { alias, model, profile_id } of registry.catalog) {
    if (!model.capabilities.includes("video")) continue;
    const selection = {
      model_id: model.model_id,
      profile_id,
      provider_id: model.provider_id,
    };
    let roles: readonly VideoGenerationInput["kind"][];
    try {
      roles = registry.videoInputRoles(selection);
    } catch (error) {
      if (
        error instanceof ProviderOperationError &&
        error.failure.code === "CAPABILITY_UNAVAILABLE"
      ) {
        continue;
      }
      throw error;
    }
    if (!isFirstFrameImageToVideoRoles(roles)) {
      if (!roles.includes("first_frame")) continue;
      // Mixed input roles are usable only when the provider declares a route
      // for the single frame and landscape canvas this pipeline sends.
      const production = registry.productionCapabilities?.(selection, "video");
      if (!production?.routes.some((route) =>
        route.output_sizes?.some(({ width, height }) => width === 1280 && height === 720) &&
        route.inputs.some(({ role, min, max }) => role === "first_frame" && min <= 1 && max >= 1) &&
        route.inputs.every(({ role, min }) => role === "first_frame" || min === 0)
      )) continue;
    }
    entries.push(parseEntry({
      display_name: `${model.model_id} (${alias})`,
      selection,
      source: "direct",
    }));
  }

  if (workflows !== undefined) {
    for (const { alias, profile_id, workflow: descriptor } of registry.workflow_catalog) {
      if (!isImageToVideoWorkflowDescriptor(descriptor)) continue;
      const bundle = findExactBundle(descriptor, workflows);
      if (bundle === undefined || !isCanonicalImageToVideoBundle(bundle)) {
        continue;
      }
      entries.push(parseEntry({
        display_name: `${descriptor.display_name} (${alias})`,
        selection: {
          model_id: descriptor.model_id,
          profile_id,
          provider_id: descriptor.provider_id,
          workflow_id: descriptor.workflow_id,
        },
        source: "workflow",
      }));
    }
  }

  entries.sort(compareEntries);
  return deepFreeze(entries);
}

function isImageToVideoWorkflowDescriptor(
  descriptor: WorkflowDescriptor,
): boolean {
  return descriptor.capabilities.includes("video") &&
    /^i2v-[a-z0-9-]*[a-z0-9]$/u.test(descriptor.workflow_id);
}

function findExactBundle(
  descriptor: WorkflowDescriptor,
  catalog: UtilityWorkflowCatalog,
): ComfyUiWorkflowBundle | RunningHubWorkflowBundle | undefined {
  return [
    ...catalog.comfyUiBundles,
    ...catalog.runningHubMappings,
  ].find((bundle) => sameWorkflowIdentity(bundle.descriptor, descriptor));
}

function sameWorkflowIdentity(
  left: WorkflowDescriptor,
  right: WorkflowDescriptor,
): boolean {
  return left.adapter.id === right.adapter.id &&
    left.adapter.version === right.adapter.version &&
    left.digest === right.digest &&
    left.model_id === right.model_id &&
    left.provider_id === right.provider_id &&
    left.version === right.version &&
    left.workflow_id === right.workflow_id;
}

function isCanonicalImageToVideoBundle(
  bundle: ComfyUiWorkflowBundle | RunningHubWorkflowBundle,
): boolean {
  if (
    bundle.outputs.length !== 1 ||
    bundle.outputs[0]?.media_kind !== "video"
  ) {
    return false;
  }
  const resources = bundle.inputs.filter((input) => input.source === "resource");
  if (resources.length !== 1) return false;
  const image = resources[0];
  if (
    image === undefined ||
    image.input_field !== "image" ||
    !image.required
  ) {
    return false;
  }
  if (
    bundle.kind === "runninghub" &&
    bundle.inputs.find((input) => input.source === "resource")?.media_kind !==
      "image"
  ) {
    return false;
  }
  const requiredParameters = bundle.inputs.filter(
    (input) => input.source === "parameter" && input.required,
  );
  return requiredParameters.length === 1 &&
    requiredParameters[0]?.input_field === "prompt";
}

function compareEntries(
  left: ImageToVideoCapabilityEntry,
  right: ImageToVideoCapabilityEntry,
): number {
  return left.source.localeCompare(right.source) ||
    left.display_name.localeCompare(right.display_name) ||
    left.selection.provider_id.localeCompare(right.selection.provider_id) ||
    left.selection.model_id.localeCompare(right.selection.model_id) ||
    (left.selection.workflow_id ?? "").localeCompare(
      right.selection.workflow_id ?? "",
    );
}

function parseEntry(value: unknown): ImageToVideoCapabilityEntry {
  return imageToVideoCapabilityEntrySchema.parse(value);
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}
