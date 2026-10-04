const checkpoints = new Set([0, 10, 20, 85, 95, 100]);

export type ActionTransferCheckpoint = 0 | 10 | 20 | 85 | 95 | 100;
export type ActionTransferStepId =
  | "finalize"
  | "generate_video"
  | "resolve_capability"
  | "setup_environment"
  | "verify_and_publish";

export const actionTransferProgressRanges: Readonly<
  Record<ActionTransferStepId, readonly [ActionTransferCheckpoint, ActionTransferCheckpoint]>
> = Object.freeze({
  finalize: Object.freeze([95, 100] as const),
  generate_video: Object.freeze([20, 85] as const),
  resolve_capability: Object.freeze([10, 20] as const),
  setup_environment: Object.freeze([0, 10] as const),
  verify_and_publish: Object.freeze([85, 95] as const),
});

export function actionTransferProgress(completedWork: number): Readonly<{
  completed_work: ActionTransferCheckpoint;
  total_work: 100;
}> {
  if (!Number.isSafeInteger(completedWork) || !checkpoints.has(completedWork)) {
    throw new TypeError("Invalid Action Transfer checkpoint");
  }
  return Object.freeze({
    completed_work: completedWork as ActionTransferCheckpoint,
    total_work: 100 as const,
  });
}
