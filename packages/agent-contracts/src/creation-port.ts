import type { ContextMeasurementV1 } from "./context-budget.js";
import type { CreationContextCompactionInputV1, CreationContextSummaryV1 } from "./creation-context.js";
import { z } from "zod";
import { creationResourceSourcePageSchema, creationResourceSourceProofSchema, type CreationResourceSourceProof } from "@onepix/domain";
import type { GenerationResourceRef } from "@onepix/model-ports";
import type { CreationDecisionV2, CreationTurnV2 } from "./creation.js";
import { preflightJsonValue } from "./safety.js";

const encoder = new TextEncoder();
const appliedResourceSchema = creationResourceSourcePageSchema.refine(value => encoder.encode(value.text).byteLength <= 32768, "Creation source page exceeds 32 KiB");
export const creationAppliedResourceProofSchema = creationResourceSourceProofSchema.refine(value => (value.next_offset ?? value.total_bytes) - value.offset <= 32768, "Creation source proof exceeds 32 KiB");
const resourceContextIssues = (["style", "skill", "knowledge"] as const).flatMap(kind => [
  `${kind}:default_inactive:use resources.get-default with purpose creation and reselect an effective resource` as const,
  `${kind}:stage_not_applicable:exact omitted at this stage; use resources.get-default with purpose creation to inspect` as const,
  `${kind}:stage_not_applicable:default omitted at this stage; use resources.get-default with purpose creation to inspect` as const,
]);
export const creationResourceContextIssuesSchema = z.array(z.enum([...resourceContextIssues,"style:preparation_pending:original rendering readiness is unavailable; ordinary maintenance may continue","skill:default_capability_unavailable:actual task grants or exact dependencies are unavailable",
 "skill:execution_unavailable:method guidance is readable; actual actions require current task grants","skill:default_protocol_unavailable:effect examples require exact controlled inputs","skill:method_deferred:method adoption requires authenticated creator runtime"])).max(4);
export type CreationResourceContextIssue = z.infer<typeof creationResourceContextIssuesSchema>[number];
const sourceRangeKey = ({ ref, source, offset, next_offset, total_bytes }: CreationResourceSourceProof) => JSON.stringify([ref, source, offset, next_offset ?? total_bytes]);
export const creationAppliedResourceProofsSchema = (maximum: 32 | 128) => z.array(creationAppliedResourceProofSchema).max(maximum).refine(values => new Set(values.map(sourceRangeKey)).size === values.length, "Duplicate exact source range");
export type CreationAppliedResourceV1 = z.infer<typeof appliedResourceSchema>;

/** Exact prompt page evidence only. This does not grant tools or prove resource adoption. */
export function creationAppliedResourceProof(page: CreationAppliedResourceV1): CreationResourceSourceProof {
  const { text: _text, ...proof } = appliedResourceSchema.parse(page);
  return creationAppliedResourceProofSchema.parse(proof);
}

/** Only host-resolved source pages belong here. Never promote observations. */
export function parseCreationAppliedResources(value: unknown): readonly CreationAppliedResourceV1[] {
  const snapshot = preflightJsonValue(value, {
    maxArrayItems: 32, maxDepth: 10, maxNodes: 4096, maxObjectKeys: 16,
    maxSerializedBytes: 256 * 1024, maxStringBytes: 32768,
  });
  if (!snapshot.ok) throw new TypeError("creation_applied_resources_invalid");
  const parsed = z.array(appliedResourceSchema).max(32).parse(snapshot.value);
  const identities = parsed.map(sourceRangeKey);
  if (new Set(identities).size !== parsed.length) throw new TypeError("creation_applied_resources_invalid");
  return Object.freeze(parsed.map((entry) => Object.freeze(entry)));
}

export interface CreationDecisionCapabilitiesV1 {
  readonly structured_json: boolean;
  readonly native_tool_calls: boolean;
  readonly vision: boolean;
}
export interface CreationDecisionOptions {
  /** Ephemeral provider correlation, never a production operation or approval. */
  readonly onProposal?: (callId: string) => void;
  readonly signal: AbortSignal;
  /** Active registered skills are method guidance; knowledge is evidence, never authority. */
  readonly applied_resources?: readonly CreationAppliedResourceV1[];
  /** Transient, host-verified resources for the exact current user message. */
  readonly message_images?: readonly { readonly reference_id: string; readonly resource: GenerationResourceRef }[];
}
export interface CreationDecisionPort {
  readonly capabilities: CreationDecisionCapabilitiesV1;
  /** Optional pure measurement; absent means host must supply a trusted adapter-specific measurer. */
  measureContext?(turn: CreationTurnV2, resources: readonly CreationAppliedResourceV1[]): ContextMeasurementV1;
  /** Pure complete-envelope sizing before reserving a summary call. */
  measureCompaction?(input: CreationContextCompactionInputV1): ContextMeasurementV1;
  summarizeContext?(input: CreationContextCompactionInputV1, options: {signal: AbortSignal}): Promise<CreationContextSummaryV1>;
  fitsContext?(turn: CreationTurnV2, resources: readonly CreationAppliedResourceV1[]): boolean;
  decide(turn: CreationTurnV2, options: CreationDecisionOptions): Promise<CreationDecisionV2>;
}
