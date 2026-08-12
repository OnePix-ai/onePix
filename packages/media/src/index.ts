export const mediaPackageVersion = 1 as const;
export {
  mediaDiagnosticCodeSchema,
  mediaDiagnosticSchema,
  type MediaDiagnostic,
  type MediaDiagnosticCode,
} from "./contracts/diagnostic.js";
export { imageSummarySchema, type ImageSummary } from "./contracts/image.js";
export {
  canonicalVideo,
  canonicalVideoSchema,
  canonicalDurationToleranceMs,
  canonicalNarrationAudio,
  canonicalNarrationAudioDurationToleranceMs,
  canonicalNarrationAudioSchema,
  deriveAudioConcatDuration,
  intendedArtifactSchema,
  isCanonicalNarrationAudioProbe,
  isCanonicalVideoProbe,
  mediaJobSchema,
  type CanonicalVideo,
  type CanonicalNarrationAudio,
  type IntendedArtifact,
  type MediaJob,
} from "./contracts/media-job.js";
export { mediaLimits } from "./contracts/policy.js";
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
  planAudioConcat,
  planBgm,
  planConcat,
  planExtractFrame,
  planSegment,
  type BgmPlanInput,
  type AudioConcatPlanInput,
  type ConcatPlanInput,
  type ExtractFramePlanInput,
  type SegmentPlanInput,
} from "./planning/index.js";
