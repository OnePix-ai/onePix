export const mediaPackageVersion = 1 as const;
export {
  m3DiagnosticCodeSchema,
  m3DiagnosticSchema,
  type M3Diagnostic,
  type M3DiagnosticCode,
} from "./contracts/diagnostic.js";
export { imageSummarySchema, type ImageSummary } from "./contracts/image.js";
export {
  canonicalVideo,
  canonicalVideoSchema,
  canonicalDurationToleranceMs,
  intendedArtifactSchema,
  isCanonicalVideoProbe,
  mediaJobSchema,
  type CanonicalVideo,
  type IntendedArtifact,
  type MediaJob,
} from "./contracts/media-job.js";
export { m3Limits } from "./contracts/policy.js";
export {
  normalizedAudioStreamSchema,
  normalizedProbeSchema,
  normalizedVideoStreamSchema,
  type NormalizedAudioStream,
  type NormalizedProbe,
  type NormalizedVideoStream,
} from "./contracts/probe.js";
export {
  renderBundleIdentitySchema,
  renderCanvasSchema,
  renderGrantReferenceSchema,
  renderImageSummarySchema,
  renderRequestSchema,
  renderResultSchema,
  type RenderBundleIdentity,
  type RenderCanvas,
  type RenderRequest,
  type RenderResult,
} from "./contracts/render.js";
export {
  normalizeProbe,
  planBgm,
  planConcat,
  planSegment,
  type BgmPlanInput,
  type ConcatPlanInput,
  type SegmentPlanInput,
} from "./planning/index.js";
