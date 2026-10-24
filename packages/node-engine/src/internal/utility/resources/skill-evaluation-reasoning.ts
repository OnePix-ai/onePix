import type { ProviderConfigSnapshot, TextReasoningMode, TextReasoningRequestV1 } from "@onepix/model-ports";

/** Evaluation evidence binds the original model intent before reserving a call. */
export function skillEvaluationReasoning(identity: {
  readonly reasoning_mode?: TextReasoningMode | undefined;
  readonly provider_snapshot: ProviderConfigSnapshot;
}): TextReasoningRequestV1 {
  return {
    schema_version: 1,
    mode: identity.reasoning_mode ?? identity.provider_snapshot.agent_defaults.reasoning_mode ?? "auto",
    effort: "high",
  };
}
