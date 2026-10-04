type DigitalHumanStepId =
  | "compose_presenter"
  | "finalize"
  | "generate_talking_video"
  | "resolve_script"
  | "setup_environment"
  | "synthesize_speech";

export const digitalHumanProgress: Readonly<
  Record<DigitalHumanStepId, readonly [number, number]>
> = Object.freeze({
  compose_presenter: Object.freeze([25, 50] as const),
  finalize: Object.freeze([95, 100] as const),
  generate_talking_video: Object.freeze([70, 95] as const),
  resolve_script: Object.freeze([10, 25] as const),
  setup_environment: Object.freeze([0, 10] as const),
  synthesize_speech: Object.freeze([50, 70] as const),
});
