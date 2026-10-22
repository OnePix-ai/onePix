export {
  createResourceOwnerSchemas,
  resourceCatalogQuerySchema,
  resourceDefaultChangeSchema,
  resourceHistoryCursorSchema,
  resourceHistoryPageSchema,
  resourceLifecycleIntentSchema,
  type ResourceAccessContext,
  type ResourceCatalogPort,
  type ResourceCatalogQuery,
  type ResourceCommitContext,
  type ResourceDefaultChange,
  type ResourceFailure,
  type ResourceHistoryCursor,
  type ResourceHistoryPage,
  type ResourceLifecycleIntent,
  type ResourceOwnedCurrent,
  type ResourceOwnedVersion,
  type ResourceOwnedRevision,
  type ResourceOwnedState,
  type ResourceOwnerCommit,
  type ResourceOwnerRepository,
  type ResourcePrimaryCommit,
  type ResourceReceiptLookup,
  type ResourceResult,
} from "./contracts.js";
export {
  type ResourceAttachmentSource,
  type ResourceAttachmentRange,
  type ResourceAttachmentStore,
} from "./attachments.js";
export { createResourceIntentAdmissionSchema, type ResourceMutationContext, type ResourceIntentAdmission, type ResourceIntentAdmissionInput, type ResourceIntentAdmissionStore } from "./admissions.js";
export { TypedResourceOwner, ResourceOwnerError, requireOwnerScope, requireOwnerWriteScope, unwrapResource, type ResourceDigestPort, type ResourceMutationOutcome, type ResourceValidationOutcome, type ResourceProjectionOutcome, type TypedResourceOwnerPolicy, type TypedResourceOwnerDependencies } from "./owner-service.js";
export { snapshotResourceOwnerInput, snapshotResourceAccessContext, resourceOwnerResult } from "./owner-service.js";

export { resourceRevisionPublicationSchema, type ResourceRevisionPublication, type ResourceRevisionPublicationPort } from "./publication.js";
export { readStyleDependencies } from "./style-resolution.js";
