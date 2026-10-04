import { z } from "zod";

import {
  approvalPointSchema,
  creativePlanSchema,
  type CreativePlanV1,
} from "./creative-plan.js";
import {
  agentApprovalIdentifierSchema,
  agentTaskIdSchema,
  secretSafeStringSchema,
} from "./safety.js";

export { approvalPointSchema, MAX_APPROVAL_POINTS } from "./creative-plan.js";
export type { ApprovalPointV1 } from "./creative-plan.js";

const safeApprovalReasonSchema = secretSafeStringSchema(
  z.string().min(1).max(1_024),
  "Approval reason contains secret-bearing text",
);

export const approvalDecisionSchema = z.discriminatedUnion("decision", [
  z.object({ approval_id: agentApprovalIdentifierSchema, decision: z.literal("approved") }).strict(),
  z.object({ decision: z.literal("denied"), reason: safeApprovalReasonSchema }).strict(),
  z.object({ checkpoint_id: agentApprovalIdentifierSchema, decision: z.literal("required") }).strict(),
]);

export const approvalRequestSchema = z
  .object({
    approval_point: approvalPointSchema,
    pipeline_task_id: agentTaskIdSchema,
    plan: z.lazy(() => creativePlanSchema),
    schema_version: z.literal(1),
  })
  .strict()
  .superRefine((request, context) => {
    const matchingPoint = request.plan.approval_points.find(
      (approvalPoint) =>
        approvalPoint.checkpoint_id === request.approval_point.checkpoint_id &&
        approvalPoint.description === request.approval_point.description &&
        approvalPoint.stage === request.approval_point.stage,
    );
    if (matchingPoint === undefined) {
      context.addIssue({
        code: "custom",
        message: "Approval point must exactly match a checkpoint declared by the embedded plan",
        path: ["approval_point"],
      });
    }
  });

export interface ApprovalPolicy {
  evaluate(request: ApprovalRequestV1): Promise<ApprovalDecision>;
}

export type ApprovalDecision = z.infer<typeof approvalDecisionSchema>;
export type ApprovalRequestV1 = z.infer<typeof approvalRequestSchema>;

void (undefined as unknown as CreativePlanV1);
