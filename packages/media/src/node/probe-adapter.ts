import type { NormalizedProbe } from "../contracts/probe.js";
import type {
  MediaProcessBinaryInput,
  MediaProcessResult,
  MediaProcessRunRequest,
} from "./process-supervisor.js";
import { MediaExecutionError, mediaDiagnostic } from "./media-executor.js";

const probeTimeoutMs = 15_000;
const probeLogBytes = 1024 * 1024 / 4;

export interface MediaProcessRunner {
  run(request: MediaProcessRunRequest): Promise<MediaProcessResult>;
}

export interface ProbeContext {
  readonly binaryInput?: MediaProcessBinaryInput;
  readonly candidatePath?: string;
  readonly candidateRoot?: string;
  readonly correlationId: string;
  readonly cwd: string;
  readonly durationFallbackSeconds?: number;
  readonly signal: AbortSignal;
}

export interface MediaStreamTiming {
  readonly audioDuration?: number;
  readonly videoDuration?: number;
}

export interface MediaProbeInspection {
  readonly probe: NormalizedProbe;
  readonly timing: MediaStreamTiming;
}

export class FfmpegProbeAdapter {
  readonly #runner: MediaProcessRunner;

  constructor(runner: MediaProcessRunner) {
    this.#runner = runner;
  }

  async probe(path: string, context: ProbeContext): Promise<NormalizedProbe> {
    return (await this.inspect(path, context)).probe;
  }

  async inspect(
    path: string,
    context: ProbeContext,
  ): Promise<MediaProbeInspection> {
    const candidate =
      context.candidatePath === undefined ||
      context.candidateRoot === undefined
        ? {}
        : {
            candidatePaths: [context.candidatePath],
            candidateRoot: context.candidateRoot,
          };
    const result = await this.#runner.run({
      argv: [
        "-v",
        "error",
        "-show_entries",
        "format=duration,format_name:stream=index,codec_type,codec_name,width,height,pix_fmt,r_frame_rate,sample_rate,channels,duration",
        "-of",
        "json",
        context.binaryInput === undefined ? path : "pipe:0",
      ],
      ...(context.binaryInput === undefined
        ? {}
        : { binaryInput: context.binaryInput }),
      ...candidate,
      correlationId: context.correlationId,
      cwd: context.cwd,
      executable: "ffprobe",
      logBudgetBytes: probeLogBytes,
      signal: context.signal,
      timeoutMs: probeTimeoutMs,
    });
    if (!result.ok) {
      if (
        result.diagnostic.code === "MEDIA_PROCESS_FAILED" &&
        result.diagnostic.detail === "Media process failed"
      ) {
        throw new MediaExecutionError(
          mediaDiagnostic(
            context.correlationId,
            "MEDIA_INPUT_INVALID",
            "Media input probe is invalid",
          ),
        );
      }
      throw new MediaExecutionError(result.diagnostic);
    }
    try {
      const { normalizeProbe } = await import("../planning/probe.js");
      const raw = JSON.parse(result.stdout) as unknown;
      const normalizedInput = withDurationFallback(
        raw,
        context.durationFallbackSeconds,
      );
      return Object.freeze({
        probe: normalizeProbe(normalizedInput),
        timing: streamTiming(raw),
      });
    } catch {
      throw new MediaExecutionError(
        mediaDiagnostic(
          context.correlationId,
          "MEDIA_INPUT_INVALID",
          "Media input probe is invalid",
        ),
      );
    }
  }
}

function withDurationFallback(
  raw: unknown,
  durationFallbackSeconds: number | undefined,
): unknown {
  if (durationFallbackSeconds === undefined) return raw;
  if (
    !Number.isFinite(durationFallbackSeconds) ||
    durationFallbackSeconds <= 0 ||
    raw === null ||
    typeof raw !== "object" ||
    Array.isArray(raw)
  ) {
    throw new TypeError("FFprobe duration fallback is invalid");
  }
  const format = (raw as { readonly format?: unknown }).format;
  if (format === null || typeof format !== "object" || Array.isArray(format)) {
    throw new TypeError("FFprobe duration fallback is invalid");
  }
  if ((format as { readonly duration?: unknown }).duration !== undefined) {
    return raw;
  }
  return {
    ...raw,
    format: { ...format, duration: durationFallbackSeconds },
  };
}

function streamTiming(raw: unknown): MediaStreamTiming {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return Object.freeze({});
  }
  const streams = (raw as { readonly streams?: unknown }).streams;
  if (!Array.isArray(streams)) {
    return Object.freeze({});
  }
  let audioDuration: number | undefined;
  let videoDuration: number | undefined;
  for (const stream of streams) {
    if (stream === null || typeof stream !== "object" || Array.isArray(stream)) {
      continue;
    }
    const evidence = stream as {
      readonly codec_type?: unknown;
      readonly duration?: unknown;
    };
    const duration = finiteDuration(evidence.duration);
    if (duration === undefined) {
      continue;
    }
    if (evidence.codec_type === "audio" && audioDuration === undefined) {
      audioDuration = duration;
    }
    if (evidence.codec_type === "video" && videoDuration === undefined) {
      videoDuration = duration;
    }
  }
  return Object.freeze({
    ...(audioDuration === undefined ? {} : { audioDuration }),
    ...(videoDuration === undefined ? {} : { videoDuration }),
  });
}

function finiteDuration(value: unknown): number | undefined {
  const duration =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : Number.NaN;
  return Number.isFinite(duration) && duration >= 0 ? duration : undefined;
}
