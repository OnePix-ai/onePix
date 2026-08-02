export const resourcesPackageVersion = 1 as const;

export * from "./legacy-template-import/index.js";
export * from "./template-bundle/index.js";
export {
  DirectMediaOutputDownloadPolicy,
  GenericDownloadPolicy,
  RunningHubOutputDownloadPolicy,
  classifyDownloadTarget,
  computeDirectMediaOutputPolicyDigest,
  directMediaOutputPolicyRuleManifest,
  runningHubReviewedOutputOrigins,
  type CanonicalDownloadTarget,
  type DirectMediaOutputHostRule,
  type DirectMediaOutputPolicyId,
  type DirectMediaOutputPolicyInput,
  type DirectMediaOutputPolicyRule,
  type DownloadPolicyDenialReason,
  type DownloadTargetClassification,
  type LocalServiceCapability,
  type ReviewedDownloadTarget,
} from "./resource-policy/download.js";
