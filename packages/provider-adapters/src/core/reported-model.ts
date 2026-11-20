import { reportedModelIdSchema } from "@onepix/domain";

/** This observation is independent of the model selected for the request. */
export function readReportedModelId(value: unknown): string | undefined {
  return reportedModelIdSchema.parse(value);
}
