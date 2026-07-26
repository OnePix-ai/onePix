import {
  standardContextSchema,
  type StandardContextV1,
} from "../contracts.js";
import type { StandardTemplateDescriptor } from "../descriptors.js";

export const standardPlanningStateFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Standard planning state is invalid",
  retryable: false,
});

export type StandardSetupContext = StandardContextV1 & {
  readonly template: StandardTemplateDescriptor;
  readonly template_category: StandardTemplateDescriptor["category"];
};

export function requireStandardSetupContext(
  context: StandardContextV1,
): asserts context is StandardSetupContext {
  if (
    context.template === null ||
    context.template_category === null ||
    context.template.category !== context.template_category
  ) {
    throw standardPlanningStateFailure;
  }
}

export function parseStandardSetupContext(
  value: unknown,
): StandardSetupContext {
  const parsed = standardContextSchema.safeParse(value);
  if (!parsed.success) throw standardPlanningStateFailure;
  requireStandardSetupContext(parsed.data);
  return parsed.data;
}
