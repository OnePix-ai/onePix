export {
  assertRuntimeTarget,
  FfmpegRuntimeError,
  isRuntimeTarget,
  loadFfmpegRuntimeManifest,
  runtimeTargets,
  type FfmpegRuntimeErrorCode,
  type FfmpegRuntimeErrorMetadata,
  type FfmpegRuntimeExecutableRecord,
  type FfmpegRuntimeManifestCapabilities,
  type FfmpegRuntimeManifestRecord,
  type RuntimeProvider,
  type RuntimeTarget,
} from "./runtime-manifest.js";
export {
  FfmpegRuntimeResolver,
  type FfmpegRuntimeResolveContext,
  type FfmpegRuntimeResolverDependencies,
} from "./runtime-resolver.js";
export {
  verifyFfmpegRuntime,
  type RuntimeDirectoryEntry,
  type RuntimeFileMetadata,
  type RuntimeProcessRequest,
  type RuntimeProcessResult,
  type RuntimeVerificationInput,
  type RuntimeVerificationProbes,
  type VerifiedFfmpegCapabilities,
  type VerifiedFfmpegRuntime,
} from "./runtime-verifier.js";
export {
  createWindowsJobProcessScript,
  MediaProcessSupervisor,
  mediaCandidateQuarantinePolicy,
  prepareWindowsJobLauncher,
  terminateProcessTree,
  type MediaProcessExecutable,
  type MediaProcessBinaryInput,
  type MediaProcessFailure,
  type MediaProcessPersistCandidateRoot,
  type MediaProcessPersistQuarantineRename,
  type MediaProcessResult,
  type MediaProcessRenameCandidateRoot,
  type MediaProcessRunRequest,
  type MediaProcessSpawn,
  type MediaProcessSpawnOptions,
  type MediaProcessSpawnPreparation,
  type MediaProcessPrepareSpawn,
  type MediaProcessSuccess,
  type MediaProcessSupervisorDependencies,
  type MediaProcessSupervisorOptions,
  type MediaProcessTerminateTree,
  type SupervisedChild,
} from "./process-supervisor.js";
export {
  redactMediaText,
  type MediaRedactionContext,
} from "./redaction.js";
export {
  FfmpegProbeAdapter,
  isMediaProbeExecutionError,
  type MediaProbeInspection,
  type MediaProbeExecutionError,
  type MediaProbeFailureKind,
  type MediaProcessRunner,
  type MediaStreamTiming,
  type ProbeContext,
} from "./probe-adapter.js";
export {
  FfmpegMediaExecutor,
  MediaExecutionError,
  mediaDiagnostic,
  type FfmpegMediaExecutorOptions,
  type MediaExecutionContext,
  type MediaExecutionResult,
  type MediaInputBytesPort,
  type MediaSupervisorFactory,
  type MediaWorkspaceFactory,
} from "./media-executor.js";
export {
  TaskMediaWorkspace,
  type MediaCandidate,
  type MediaWorkspace,
} from "./workspace.js";
export {
  DownloadExecutionError,
  DownloadRequestError,
  NodeDownloadHttpPort,
  VerifiedDownloadAdapter,
  type CanonicalDownloadTarget,
  type DownloadDnsResolver,
  type DownloadExecutionContext,
  type DownloadGrant,
  type DownloadGrantResolver,
  type DownloadHttpPort,
  type DownloadHttpResponse,
  type DownloadImageDecodeContext,
  type DownloadImageDecoderPort,
  type DownloadImageDimensions,
  type DownloadPolicyPort,
  type DownloadProbePort,
  type DownloadRequest,
  type ProviderOutputMaterializationRequest,
  type ProviderOutputRetrievalRequest,
  type RetrievedProviderOutput,
  type DownloadTimer,
  type DownloadTimerHandle,
  type ReviewedDownloadTarget,
  type VerifiedDownloadAdapterOptions,
  validateImage,
} from "./download-adapter.js";
export {
  MAX_DIRECT_MEDIA_IMAGE_BYTES,
  MAX_DIRECT_MEDIA_VIDEO_BYTES,
  MAX_DIRECT_MEDIA_VIDEO_DURATION_SECONDS,
  VerifiedLocalMediaOutputError,
  VerifiedLocalMediaOutputMaterializer,
  type VerifiedLocalMediaOutputFailureKind,
  type VerifiedLocalMediaOutput,
  type VerifiedLocalMediaOutputContext,
  type VerifiedLocalMediaOutputMaterializerOptions,
  type VerifiedLocalMediaOutputRequest,
} from "./local-output-materializer.js";
export {
  inspectPng,
  inspectStoryboardPng,
  type ExpectedPng,
  type PngInspection,
} from "./png-inspection.js";
export {
  MAX_SPEECH_AUDIO_BYTES,
  MAX_SPEECH_AUDIO_DURATION_SECONDS,
  VerifiedSpeechAudioProcessor,
  type SpeechAudioProcessRequest,
  type VerifiedSpeechAudio,
  type VerifiedSpeechAudioProcessorOptions,
} from "./speech-audio-processor.js";

export { verifiedMediaOutputSchema, type VerifiedMediaOutput, type VerifiedMediaOutputHook } from "./verified-output.js";

export { createGraphicSource, createStoryboardSource } from "./graphic-source.js";
export {AssetImageTransformer} from "./asset-image-transform.js";

export {DialogueDrivingAudioProcessor,encodeDialogueWav,inspectDialogueWav} from "./dialogue-driving-audio.js";
export {ProductionCanvasNormalizer} from "./production-canvas.js";
export { composeFrameCuts, preflightFrameCuts, FrameCutValidationError, type FrameCutPreflight } from "./frame-cuts.js";
