export {assessCompositionQuality} from "./planning/composition-quality.js";
export {imagePreviewSchema,type ImagePreview,sampledFramesSchema,sceneCutCandidatesSchema,type SampledFrames,type SceneCutCandidates} from "./contracts/timed-extraction.js";
export const mediaPackageVersion = 1 as const;
export { decodedVisualEvidenceSchema,type DecodedVisualEvidence,compositionEvidenceSchema, type CompositionEvidence, compositionLimits, compositionInputsFit, compositionRectSchema, compositionTextMeasurementSchema, historicalCompositionTextMeasurementV1Schema, compositionTextEvidenceSchema, compositionTextIdentity, compositionTextRoleSchema, compositionRasterPlaneSchema, compositionSceneSchema, compositionSourceEvidenceSchema, compositionSourceBindingSchema, compositionSampleBoundary, CompositionError, type CompositionTextMeasurement, type CompositionRasterPlane, type CompositionScene, type CompositionSourceEvidence, type CompositionSourceBinding, type CompositionFailureCode } from "./contracts/composition.js";
export {inspectDecodedLuminance} from "./planning/visual-quality.js";
export { videoCoverage, planComposition, type CompositionPlanInput, type CompositionJob } from "./planning/composition.js";
export {
  exactMediaTimingSchema,
  exactSourceRangeFits,
  type ExactMediaTiming,
} from "./contracts/exact-timing.js";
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
  providerOutputProbeSchema,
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
  missingGlyphMessage,
  parseRenderTextMeasurements,
  renderTextFieldsSchema,
  renderTextMeasurementSchema,
  renderTextMeasurementsSchema,
  type RenderTextMeasurement,
} from "./contracts/render-text.js";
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

export {samplesToFramesCeil,framesToSamplesCeil} from "./planning/measured-speech-clock.js";

export { frameCutJobSchema, type FrameCutJob } from "./contracts/frame-cuts.js";
