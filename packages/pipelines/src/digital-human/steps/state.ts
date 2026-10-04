import {
  digitalHumanContextSchema,
  type DigitalHumanContextV1,
} from "../contracts.js";

export const digitalHumanPlanningStateFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Digital Human planning state is invalid",
  retryable: false,
});

export const digitalHumanAssetStateFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Digital Human asset state is invalid",
  retryable: false,
});

export const digitalHumanVideoStateFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Digital Human video state is invalid",
  retryable: false,
});

export const digitalHumanFinalizationFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Digital Human finalization failed",
  retryable: false,
});

export function deepFreezeDigitalHuman<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreezeDigitalHuman(nested);
    Object.freeze(value);
  }
  return value;
}

interface StateRuntime {
  readonly taskId: string;
}

interface DigitalHumanStateFailure {
  readonly code: "WORKFLOW_FAILED";
  readonly message: string;
  readonly retryable: false;
}

function parseState(
  value: unknown,
  runtime: StateRuntime,
  completedWork: number,
  failure: DigitalHumanStateFailure,
): DigitalHumanContextV1 {
  const parsed = digitalHumanContextSchema.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.task_id !== runtime.taskId ||
    parsed.data.progress.completed_work !== completedWork
  ) {
    throw failure;
  }
  return parsed.data;
}

export function parseDigitalHumanInitialContext(
  value: unknown,
  runtime: StateRuntime,
): DigitalHumanContextV1 {
  return parseState(value, runtime, 0, digitalHumanPlanningStateFailure);
}

export function parseDigitalHumanSetupContext(
  value: unknown,
  runtime: StateRuntime,
): DigitalHumanContextV1 {
  return parseState(value, runtime, 10, digitalHumanPlanningStateFailure);
}

export function parseDigitalHumanScriptedContext(
  value: unknown,
  runtime: StateRuntime,
): DigitalHumanContextV1 {
  return parseState(value, runtime, 25, digitalHumanPlanningStateFailure);
}

export function parseDigitalHumanPresentedContext(
  value: unknown,
  runtime: StateRuntime,
): DigitalHumanContextV1 {
  return parseState(value, runtime, 50, digitalHumanAssetStateFailure);
}

export function parseDigitalHumanNarratedContext(
  value: unknown,
  runtime: StateRuntime,
): DigitalHumanContextV1 {
  return parseState(value, runtime, 70, digitalHumanAssetStateFailure);
}

export function parseDigitalHumanVideoContext(
  value: unknown,
  runtime: StateRuntime,
): DigitalHumanContextV1 {
  return parseState(value, runtime, 95, digitalHumanVideoStateFailure);
}

export function parseDigitalHumanFinalizedContext(
  value: unknown,
  runtime: StateRuntime,
): DigitalHumanContextV1 {
  return parseState(value, runtime, 100, digitalHumanFinalizationFailure);
}
