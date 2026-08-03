type ImageToVideoStepId =
  | "finalize"
  | "generate_video"
  | "resolve_capability"
  | "setup_environment"
  | "verify_and_publish";

export const imageToVideoProgress: Readonly<
  Record<ImageToVideoStepId, readonly [number, number]>
> = Object.freeze({
  finalize: Object.freeze([95, 100] as const),
  generate_video: Object.freeze([20, 85] as const),
  resolve_capability: Object.freeze([10, 20] as const),
  setup_environment: Object.freeze([0, 10] as const),
  verify_and_publish: Object.freeze([85, 95] as const),
});
