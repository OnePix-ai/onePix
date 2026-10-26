import {validateProductionProjection,ProductionProjectionViolation} from "@onepix/application";
import {CreationPhaseFeedbackRejection} from "@onepix/agent-execution";
import {compositionDigest} from "../media/creation-composition-authority.js";

/** Classify only this pure validator's fixed rejection after original authority checks. */
export function validateFeedbackCandidate(input:Parameters<typeof validateProductionProjection>[0]) {
  try {
    return validateProductionProjection(input,compositionDigest);
  } catch(error) {
    if(error instanceof ProductionProjectionViolation) {
      throw new CreationPhaseFeedbackRejection(error.reason);
    }
    throw error;
  }
}
