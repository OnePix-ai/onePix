import {
  actionTransferContextSchema,
  type ActionTransferContextV1,
  type ActionTransferIntendedVideo,
  type ActionTransferMeasuredPublishedVideo,
  type ActionTransferResolvedCapability,
} from "../contracts.js";

export const actionTransferPlanningStateFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Action Transfer planning state is invalid",
  retryable: false,
});

export const actionTransferGenerationStateFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Action Transfer generation state is invalid",
  retryable: false,
});

export const actionTransferPublicationStateFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Action Transfer publication state is invalid",
  retryable: false,
});

export const actionTransferFinalizationFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Action Transfer finalization failed",
  retryable: false,
});

interface StateRuntime {
  readonly taskId: string;
}

interface ActionTransferStateFailure {
  readonly code: "WORKFLOW_FAILED";
  readonly message: string;
  readonly retryable: false;
}

export type ActionTransferSetupContext = ActionTransferContextV1 & {
  readonly intended: ActionTransferIntendedVideo;
  readonly reference_window_seconds: number;
};
export type ActionTransferResolvedContext = ActionTransferSetupContext & {
  readonly resolved_capability: ActionTransferResolvedCapability;
};
export type ActionTransferGeneratedContext = ActionTransferResolvedContext & {
  readonly candidate: NonNullable<ActionTransferContextV1["candidate"]>;
};
export type ActionTransferPublishedContext = ActionTransferGeneratedContext & {
  readonly final_video: ActionTransferMeasuredPublishedVideo;
};
export type ActionTransferFinalizedContext = ActionTransferPublishedContext;

export function deepFreezeActionTransfer<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreezeActionTransfer(nested);
    Object.freeze(value);
  }
  return value;
}

function parseState(
  value: unknown,
  runtime: StateRuntime,
  completedWork: number,
  failure: ActionTransferStateFailure,
): ActionTransferContextV1 {
  const parsed = actionTransferContextSchema.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.task_id !== runtime.taskId ||
    parsed.data.progress.completed_work !== completedWork
  ) {
    throw failure;
  }
  return deepFreezeActionTransfer(parsed.data);
}

export function parseActionTransferInitialContext(
  value: unknown,
  runtime: StateRuntime,
): ActionTransferContextV1 {
  return parseState(value, runtime, 0, actionTransferPlanningStateFailure);
}

export function parseActionTransferSetupContext(
  value: unknown,
  runtime: StateRuntime,
): ActionTransferSetupContext {
  return parseState(
    value,
    runtime,
    10,
    actionTransferPlanningStateFailure,
  ) as ActionTransferSetupContext;
}

export function parseActionTransferResolvedContext(
  value: unknown,
  runtime: StateRuntime,
): ActionTransferResolvedContext {
  return parseState(
    value,
    runtime,
    20,
    actionTransferPlanningStateFailure,
  ) as ActionTransferResolvedContext;
}

export function parseActionTransferGeneratedContext(
  value: unknown,
  runtime: StateRuntime,
): ActionTransferGeneratedContext {
  return parseState(
    value,
    runtime,
    85,
    actionTransferGenerationStateFailure,
  ) as ActionTransferGeneratedContext;
}

export function parseActionTransferPublishedContext(
  value: unknown,
  runtime: StateRuntime,
): ActionTransferPublishedContext {
  return parseState(
    value,
    runtime,
    95,
    actionTransferPublicationStateFailure,
  ) as ActionTransferPublishedContext;
}

export function parseActionTransferFinalizedContext(
  value: unknown,
  runtime: StateRuntime,
): ActionTransferFinalizedContext {
  return parseState(
    value,
    runtime,
    100,
    actionTransferFinalizationFailure,
  ) as ActionTransferFinalizedContext;
}
