import {
  actionTransferCapabilityEntrySchema,
  type ActionTransferCapabilityEntry,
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

export type ActionTransferDurationPolicy =
  | {
      readonly kind: "enum";
      readonly values: readonly number[];
    }
  | {
      readonly kind: "integer";
      readonly maximum: number;
      readonly minimum: number;
    };

export interface ActionTransferCapabilityRecord
  extends ActionTransferCapabilityEntry {
  readonly duration_policy: ActionTransferDurationPolicy | null;
}

export function isActionTransferRoles(
  roles: readonly VideoGenerationInput["kind"][],
): boolean {
  return roles.length === 2 &&
    new Set(roles).size === 2 &&
    roles.includes("first_clip") &&
    roles.includes("reference_image");
}

export function parseActionTransferDurationPolicy(
  parameterSchema: unknown,
): ActionTransferDurationPolicy | undefined {
  const root = asRecord(parameterSchema);
  const properties = asRecord(root?.properties);
  const duration = asRecord(properties?.duration);
  if (duration === undefined) return undefined;

  if (Array.isArray(duration.enum)) {
    const values = duration.enum;
    if (
      values.length === 0 ||
      values.some((value) =>
        typeof value !== "number" ||
        !Number.isSafeInteger(value) ||
        value < 0
      )
    ) {
      return undefined;
    }
    const positive = values.filter((value): value is number =>
      typeof value === "number" && value > 0
    );
    if (positive.length === 0 || new Set(positive).size !== positive.length) {
      return undefined;
    }
    return deepFreeze({
      kind: "enum",
      values: [...positive].sort((left, right) => left - right),
    });
  }

  if (duration.type !== "integer") return undefined;
  const minimum = duration.minimum;
  const maximum = duration.maximum;
  if (
    typeof minimum !== "number" ||
    typeof maximum !== "number" ||
    !Number.isSafeInteger(minimum) ||
    !Number.isSafeInteger(maximum) ||
    minimum <= 0 ||
    minimum > maximum
  ) {
    return undefined;
  }
  return deepFreeze({ kind: "integer", maximum, minimum });
}

export function providerDurationSeconds(
  policy: ActionTransferDurationPolicy,
  referenceWindowSeconds: number,
): number {
  if (
    !Number.isSafeInteger(referenceWindowSeconds) ||
    referenceWindowSeconds < 1 ||
    referenceWindowSeconds > 30
  ) {
    throw new TypeError("Action Transfer reference duration is invalid");
  }
  if (policy.kind === "integer") {
    if (
      !Number.isSafeInteger(policy.minimum) ||
      !Number.isSafeInteger(policy.maximum) ||
      policy.minimum <= 0 ||
      policy.minimum > policy.maximum
    ) {
      throw new TypeError("Action Transfer duration policy is invalid");
    }
    return Math.min(
      Math.max(referenceWindowSeconds, policy.minimum),
      policy.maximum,
    );
  }
  if (
    policy.values.length === 0 ||
    policy.values.some((value) => !Number.isSafeInteger(value) || value <= 0)
  ) {
    throw new TypeError("Action Transfer duration policy is invalid");
  }
  return [...policy.values].sort((left, right) =>
    Math.abs(left - referenceWindowSeconds) -
      Math.abs(right - referenceWindowSeconds) ||
    left - right
  )[0]!;
}

export function createActionTransferCapabilityCatalog(
  registry: ProviderRegistrySnapshot,
  workflows?: UtilityWorkflowCatalog,
): readonly ActionTransferCapabilityEntry[] {
  return deepFreeze(createActionTransferCapabilityRecords(registry, workflows)
    .map(({ duration_policy: _durationPolicy, ...entry }) =>
      actionTransferCapabilityEntrySchema.parse(entry)
    ));
}

export function createActionTransferCapabilityRecords(
  registry: ProviderRegistrySnapshot,
  workflows?: UtilityWorkflowCatalog,
): readonly ActionTransferCapabilityRecord[] {
  const entries: ActionTransferCapabilityRecord[] = [];
  for (const model of registry.catalog) {
    if (!model.verified || !model.capabilities.includes("video")) continue;
    const selection = {
      model_id: model.model_id,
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
    if (!isActionTransferRoles(roles)) continue;
    const durationPolicy = parseActionTransferDurationPolicy(
      model.parameter_schema,
    );
    if (durationPolicy === undefined) continue;
    const profile = registry.snapshot.profiles.find(
      (candidate) => candidate.enabled && candidate.provider_id === model.provider_id,
    );
    if (profile === undefined) continue;
    entries.push(parseRecord({
      display_name: `${model.model_id} (${profile.display_name})`,
      duration_policy: durationPolicy,
      selection,
      source: "direct",
    }));
  }

  if (workflows !== undefined) {
    for (const descriptor of registry.workflow_catalog) {
      if (!isActionTransferWorkflowDescriptor(descriptor)) continue;
      const bundle = findExactBundle(descriptor, workflows);
      if (bundle === undefined || !isCanonicalActionTransferBundle(bundle)) {
        continue;
      }
      entries.push(parseRecord({
        display_name: `${descriptor.display_name} (${descriptor.provider_id})`,
        duration_policy: null,
        selection: {
          model_id: descriptor.model_id,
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

function isActionTransferWorkflowDescriptor(
  descriptor: WorkflowDescriptor,
): boolean {
  return descriptor.capabilities.includes("video") &&
    /^af-[a-z0-9-]*[a-z0-9]$/u.test(descriptor.workflow_id);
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

function isCanonicalActionTransferBundle(
  bundle: ComfyUiWorkflowBundle | RunningHubWorkflowBundle,
): boolean {
  if (
    bundle.outputs.length !== 1 ||
    bundle.outputs[0]?.media_kind !== "video" ||
    bundle.inputs.some((input) => input.source === "artifact")
  ) {
    return false;
  }
  const resources = bundle.inputs.filter((input) => input.source === "resource");
  if (resources.length !== 2 || resources.some((input) => !input.required)) {
    return false;
  }
  const video = resources.find((input) => input.parameter === "video");
  const image = resources.find((input) => input.parameter === "image");
  if (video === undefined || image === undefined) return false;
  if (
    bundle.kind === "runninghub" &&
    (
      bundle.inputs.find((input) => input.parameter === "video")?.media_kind !==
        "video" ||
      bundle.inputs.find((input) => input.parameter === "image")?.media_kind !==
        "image"
    )
  ) {
    return false;
  }
  const requiredParameters = bundle.inputs
    .filter((input) => input.source === "parameter" && input.required)
    .map((input) => input.parameter)
    .sort();
  return requiredParameters.length === 2 &&
    requiredParameters[0] === "prompt" &&
    requiredParameters[1] === "second";
}

function compareEntries(
  left: ActionTransferCapabilityRecord,
  right: ActionTransferCapabilityRecord,
): number {
  return left.source.localeCompare(right.source) ||
    left.display_name.localeCompare(right.display_name) ||
    left.selection.provider_id.localeCompare(right.selection.provider_id) ||
    left.selection.model_id.localeCompare(right.selection.model_id) ||
    (left.selection.workflow_id ?? "").localeCompare(
      right.selection.workflow_id ?? "",
    );
}

function parseRecord(value: ActionTransferCapabilityRecord): ActionTransferCapabilityRecord {
  const { duration_policy: durationPolicy, ...rendererEntry } = value;
  const entry = actionTransferCapabilityEntrySchema.parse(rendererEntry);
  return deepFreeze({ ...entry, duration_policy: durationPolicy });
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}
