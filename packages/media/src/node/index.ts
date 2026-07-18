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
  createWindowsProcessTreeTerminationScript,
  MediaProcessSupervisor,
  mediaCandidateQuarantinePolicy,
  terminateProcessTree,
  type MediaProcessExecutable,
  type MediaProcessFailure,
  type MediaProcessPersistCandidateRoot,
  type MediaProcessPersistQuarantineRename,
  type MediaProcessResult,
  type MediaProcessRenameCandidateRoot,
  type MediaProcessRunRequest,
  type MediaProcessSpawn,
  type MediaProcessSpawnOptions,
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
