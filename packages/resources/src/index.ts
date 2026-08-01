export const resourcesPackageVersion = 1 as const;

export * from "./legacy-template-import/index.js";
export * from "./template-bundle/index.js";
export {
  GenericDownloadPolicy,
  RunningHubOutputDownloadPolicy,
  classifyDownloadTarget,
  runningHubReviewedOutputOrigins,
  type CanonicalDownloadTarget,
  type DownloadPolicyDenialReason,
  type DownloadTargetClassification,
  type LocalServiceCapability,
  type ReviewedDownloadTarget,
} from "./resource-policy/download.js";
