import { ProviderOperationError, providerFailureSchema } from "@onepix/model-ports";
import { creationOutputDiagnosticSchema, type CreationOutputDiagnostic } from "./creation-output-feedback.js";

/** Only a received, decoded creation decision may carry corrective feedback. */
export class CreationDecisionOutputFailure extends ProviderOperationError {
  readonly diagnostic: CreationOutputDiagnostic;
  constructor(value: { failure: unknown; diagnostic: unknown }) {
    const failure = providerFailureSchema.parse(value.failure);
    const diagnostic = creationOutputDiagnosticSchema.parse(value.diagnostic);
    if (failure.code !== "OUTPUT_INVALID" || failure.phase !== "decode") throw new TypeError("Invalid creation output failure");
    super(failure);
    for (const entry of diagnostic.issues) { Object.freeze(entry.path); Object.freeze(entry); }
    Object.freeze(diagnostic.issues);
    this.diagnostic = Object.freeze(diagnostic);
  }
}
