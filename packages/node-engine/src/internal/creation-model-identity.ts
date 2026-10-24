import { createHash } from "node:crypto";
import { z } from "zod";
import { verifyProviderConfigSnapshot } from "@onepix/provider-adapters/snapshot";
import { textReasoningModeSchema, isModelCapabilityCandidate, providerConfigSnapshotSchema, providerSnapshotIdSchema } from "@onepix/model-ports";
import { agentExactModelSelectionSchema } from "@onepix/agent-contracts";
import { taskIdSchema } from "@onepix/domain";
/** Durable model identity; the evaluation owner separately authorizes its task and budget. */
const creationModelIdentityBaseSchema = z.object({
  schema_version: z.literal(1),
  reasoning_mode: textReasoningModeSchema.optional(),
  selection: agentExactModelSelectionSchema.refine(value => value.workflow_id === undefined, "Evaluation requires a direct text model"),
  provider_snapshot: providerConfigSnapshotSchema,
  snapshot_id: providerSnapshotIdSchema,
  model_digest: z.string().regex(/^[a-f0-9]{64}$/u),
}).strict();
function validateModelIdentity<T extends z.infer<typeof creationModelIdentityBaseSchema>>(value: T, context: z.RefinementCtx) {
  try {
    const snapshot = verifyProviderConfigSnapshot(value.provider_snapshot), selected = value.selection;
    const profile = snapshot.profiles.find(profile => profile.profile_id === selected.profile_id && profile.provider_id === selected.provider_id && profile.enabled);
    if (snapshot.snapshot_id !== value.snapshot_id ||
      value.model_digest !== createHash("sha256").update(`${selected.profile_id}\0${selected.provider_id}\0${selected.model_id}\0${snapshot.snapshot_id}${value.reasoning_mode === undefined || value.reasoning_mode === "auto" ? "" : `\0reasoning:${value.reasoning_mode}`}`, "utf8").digest("hex") ||
      !profile?.models.some(model => model.model_id === selected.model_id && model.provider_id === selected.provider_id && isModelCapabilityCandidate(model, "text"))) {
      throw Error("Evaluation model identity differs");
    }
    return deepFreeze({ ...value, provider_snapshot: snapshot });
  } catch {
    context.addIssue({ code: "custom", message: "Evaluation model identity or provider snapshot differs" });
    return z.NEVER;
  }
}
export const creationModelIdentitySchema = creationModelIdentityBaseSchema.transform(validateModelIdentity);
export type CreationModelIdentityV1 = z.infer<typeof creationModelIdentitySchema>;
export const skillEvaluationModelIdentitySchema = creationModelIdentityBaseSchema.extend({ task_id: taskIdSchema }).transform(validateModelIdentity);

function deepFreeze<T>(value:T):T { if(value!==null&&typeof value==="object"){Object.freeze(value);for(const child of Object.values(value))deepFreeze(child);}return value;}
