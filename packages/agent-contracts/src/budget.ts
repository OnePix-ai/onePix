import { z } from "zod";

export const MAX_COST_MICROUNITS = 1_000_000_000_000;
export const MAX_TIME_MS = 31_536_000_000;
export const MAX_TOOL_CALLS = 256;
export const MAX_APPROVAL_REQUESTS = 32;

const costMicrounitsSchema = z.number().int().min(0).max(MAX_COST_MICROUNITS);
const timeMsSchema = z.number().int().min(0).max(MAX_TIME_MS);
const toolCallsSchema = z.number().int().min(0).max(MAX_TOOL_CALLS);
const approvalRequestsSchema = z.number().int().min(0).max(MAX_APPROVAL_REQUESTS);

export const budgetPolicySchema = z
  .object({
    max_approval_points: approvalRequestsSchema,
    max_cost_microunits: costMicrounitsSchema,
    max_time_ms: timeMsSchema,
    max_tool_calls: toolCallsSchema,
  })
  .strict();

export const budgetConsumptionSchema = z
  .object({
    approval_requests: approvalRequestsSchema,
    cost_microunits: costMicrounitsSchema,
    time_ms: timeMsSchema,
    tool_calls: toolCallsSchema,
  })
  .strict();

export type BudgetPolicy = z.infer<typeof budgetPolicySchema>;
export type BudgetConsumption = z.infer<typeof budgetConsumptionSchema>;

export function validateBudgetConsumptionAgainstPolicy(
  policy: BudgetPolicy,
  consumption: BudgetConsumption,
): BudgetConsumption {
  const parsedPolicy = budgetPolicySchema.parse(policy);
  const parsedConsumption = budgetConsumptionSchema.parse(consumption);
  const overages: string[] = [];
  if (parsedConsumption.approval_requests > parsedPolicy.max_approval_points) {
    overages.push("approval_requests");
  }
  if (parsedConsumption.cost_microunits > parsedPolicy.max_cost_microunits) {
    overages.push("cost_microunits");
  }
  if (parsedConsumption.time_ms > parsedPolicy.max_time_ms) {
    overages.push("time_ms");
  }
  if (parsedConsumption.tool_calls > parsedPolicy.max_tool_calls) {
    overages.push("tool_calls");
  }
  if (overages.length > 0) {
    throw new z.ZodError(
      overages.map((dimension) => ({
        code: "custom",
        message: `Budget consumption exceeds policy for ${dimension}`,
        path: [dimension],
      })),
    );
  }
  return parsedConsumption;
}
