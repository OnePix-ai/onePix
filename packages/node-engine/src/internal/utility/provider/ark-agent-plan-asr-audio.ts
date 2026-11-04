import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { MediaProcessSupervisor, TaskMediaWorkspace, type MediaProcessRunner, type VerifiedFfmpegRuntime } from "@onepix/media/node";
import {
  ARK_AGENT_PLAN_ASR_MAX_PCM_BYTES,
  ArkAgentPlanAsrError,
  prepareDirectMediaDataUrls,
  type ArkAgentPlanAsrAudioInput,
  type ArkAgentPlanAsrAudioSource,
  type DirectMediaResourceResolver,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";

const MAX_INPUT_BYTES = 10 * 1024 * 1024;
const formats: Readonly<Record<string, string>> = Object.freeze({ "audio/aac": "aac", "audio/mp4": "mov", "audio/mpeg": "mp3", "audio/ogg": "ogg", "audio/wav": "wav", "audio/x-wav": "wav", "audio/webm": "webm" });
export interface UtilityArkAgentPlanAsrAudioSourceDependencies {
  readonly resources: DirectMediaResourceResolver;
  readonly clock: ProviderSemaphoreClock;
  readonly resolveRuntime: () => Promise<VerifiedFfmpegRuntime>;
  readonly utilityRoot: string;
  readonly supervisorFactory?: (workspaceRoot: string, runtime: VerifiedFfmpegRuntime) => MediaProcessRunner;
}

export function createUtilityArkAgentPlanAsrAudioSource(dependencies: UtilityArkAgentPlanAsrAudioSourceDependencies): ArkAgentPlanAsrAudioSource {
  if (!isAbsolute(dependencies.utilityRoot) || typeof dependencies.resources?.resolve !== "function" || typeof dependencies.resolveRuntime !== "function") throw new TypeError("Ark ASR audio source is invalid");
  const supervisorFactory = dependencies.supervisorFactory ?? ((workspaceRoot, runtime) => new MediaProcessSupervisor({ workspaceRoot, runtime }));
  return Object.freeze({
    async prepare(input: ArkAgentPlanAsrAudioInput, signal: AbortSignal) {
      signal.throwIfAborted();
      const dataUrls = await prepareDirectMediaDataUrls({
        build_json: urls => ({ audio: urls[0] ?? "" }),
        clock: dependencies.clock, deadline_at_ms: input.deadline_at_ms,
        inputs: [{ expected_kind: "audio", resource: input.audio }], max_decoded_bytes: MAX_INPUT_BYTES,
        resources: dependencies.resources, signal, task_id: input.task_id,
      });
      const match = /^data:([^;]+);base64,([A-Za-z0-9+/]+={0,2})$/u.exec(dataUrls[0] ?? "");
      const format = match === null ? undefined : formats[match[1]!];
      if (match === null || format === undefined) throw new ArkAgentPlanAsrError("CONFIG_INVALID");
      const bytes = new Uint8Array(Buffer.from(match[2]!, "base64"));
      let workspace: TaskMediaWorkspace | undefined;
      let preserved = false;
      try {
        signal.throwIfAborted();
        const runtime = await dependencies.resolveRuntime();
        signal.throwIfAborted();
        workspace = await TaskMediaWorkspace.create(dependencies.utilityRoot, input.task_id);
        signal.throwIfAborted();
        const candidate = await workspace.createCandidate("pcm");
        const remaining = input.deadline_at_ms - dependencies.clock.now();
        if (remaining <= 0) throw new ArkAgentPlanAsrError("TIMEOUT");
        const runner = supervisorFactory(workspace.root, runtime);
        const result = await runner.run({
          executable: "ffmpeg", argv: ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-protocol_whitelist", "pipe", "-f", format, "-i", "pipe:0", "-map", "0:a:0", "-vn", "-sn", "-dn", "-map_metadata", "-1", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-f", "s16le", "-fs", String(ARK_AGENT_PLAN_ASR_MAX_PCM_BYTES + 2), candidate.path],
          binaryInput: { bytes, maxBytes: MAX_INPUT_BYTES }, candidatePaths: [candidate.path], candidateRoot: candidate.root,
          correlationId: input.correlation_id, cwd: workspace.work, logBudgetBytes: 16 * 1024, signal, timeoutMs: Math.min(120_000, remaining),
        });
        if (!result.ok) {
          if (result.diagnostic.detail === "Media process termination failed") { await workspace.preserveForDeferredRecovery(); preserved = true; }
          throw new ArkAgentPlanAsrError(signal.aborted || result.diagnostic.code === "MEDIA_CANCELLED" ? "CANCELLED" : result.diagnostic.code === "MEDIA_TIMEOUT" ? "TIMEOUT" : "CONFIG_INVALID");
        }
        signal.throwIfAborted();
        return await readPcm(candidate.path, candidate.root);
      } finally {
        bytes.fill(0);
        if (workspace !== undefined && !preserved) await workspace.cleanup();
      }
    },
  });
}

async function readPcm(path: string, root: string): Promise<Uint8Array> {
  const [canonicalRoot, canonicalPath, entry] = await Promise.all([realpath(root), realpath(path), lstat(path)]);
  if (canonicalRoot !== root || canonicalPath !== path || !entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1 || entry.size <= 0 || entry.size % 2 !== 0 || entry.size >= ARK_AGENT_PLAN_ASR_MAX_PCM_BYTES) throw new ArkAgentPlanAsrError("CONFIG_INVALID");
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let output: Uint8Array | undefined;
  let handedOff = false;
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.nlink !== 1 || before.dev !== entry.dev || before.ino !== entry.ino || before.size !== entry.size) throw new ArkAgentPlanAsrError("CONFIG_INVALID");
    output = new Uint8Array(before.size);
    let offset = 0;
    while (offset < output.byteLength) {
      const read = await handle.read(output, offset, output.byteLength - offset, offset);
      if (read.bytesRead === 0) throw new ArkAgentPlanAsrError("CONFIG_INVALID");
      offset += read.bytesRead;
    }
    const extra = await handle.read(new Uint8Array(1), 0, 1, offset);
    const after = await handle.stat();
    const finalEntry = await lstat(path);
    if (extra.bytesRead !== 0 || after.dev !== before.dev || after.ino !== before.ino || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs || after.nlink !== 1 || finalEntry.dev !== after.dev || finalEntry.ino !== after.ino || finalEntry.isSymbolicLink()) throw new ArkAgentPlanAsrError("CONFIG_INVALID");
    handedOff = true;
    return output;
  } finally {
    if (!handedOff) output?.fill(0);
    await handle.close();
  }
}
