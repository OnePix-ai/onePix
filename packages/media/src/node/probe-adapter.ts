import type { NormalizedProbe } from "../contracts/probe.js";
import { exactMediaTimingSchema, type ExactMediaTiming } from "../contracts/exact-timing.js";
import type {
  MediaProcessBinaryInput,
  MediaProcessResult,
  MediaProcessRunRequest,
} from "./process-supervisor.js";
import { MediaExecutionError, mediaDiagnostic } from "./media-executor.js";

const probeTimeoutMs = 15_000;
// Counting scans the decoded stream, unlike an ordinary container/header probe.
const decodedProbeTimeoutMs = 120_000;
const probeLogBytes = 1024 * 1024 / 4;

export interface MediaProcessRunner {
  run(request: MediaProcessRunRequest): Promise<MediaProcessResult>;
}

export interface ProbeContext {
  readonly providerOutput?: boolean;
  readonly binaryInput?: MediaProcessBinaryInput;
  readonly candidatePath?: string;
  readonly candidateRoot?: string;
  readonly correlationId: string;
  /** Decode/count frames explicitly; ordinary metadata probes do not scan all frames. */
  readonly countFrames?: boolean;
  /** Composition uses timed visuals and ignores embedded album art. */
  readonly excludeAttachedPictures?: boolean;
  readonly cwd: string;
  readonly durationFallbackSeconds?: number;
  readonly signal: AbortSignal;
}

export interface MediaStreamTiming {
  readonly audioDuration?: number;
  readonly videoDuration?: number;
  readonly audioExact?: ExactMediaTiming;
  readonly videoExact?: ExactMediaTiming;
}

export interface MediaProbeInspection {
  readonly probe: NormalizedProbe;
  readonly timing: MediaStreamTiming;
}

export type MediaProbeFailureKind = "output" | "process";

export type MediaProbeExecutionError = MediaExecutionError & {
  readonly probeFailureKind: MediaProbeFailureKind;
};

export function isMediaProbeExecutionError(
  value: unknown,
): value is MediaProbeExecutionError {
  return value instanceof MediaExecutionError &&
    (value as Partial<MediaProbeExecutionError>).probeFailureKind !== undefined;
}

function probeExecutionError(
  diagnostic: ConstructorParameters<typeof MediaExecutionError>[0],
  kind: MediaProbeFailureKind,
): MediaProbeExecutionError {
  const error = new MediaExecutionError(diagnostic);
  Object.defineProperty(error, "probeFailureKind", {
    configurable: false,
    enumerable: false,
    value: kind,
    writable: false,
  });
  return error as MediaProbeExecutionError;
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
    const countFrames = context.countFrames === true;
    const excludeAttachedPictures = context.excludeAttachedPictures === true;
    const entries = "format=duration,format_name:stream=index,codec_type,codec_name,width,height,pix_fmt,r_frame_rate,sample_rate,channels,duration,time_base,start_pts,duration_ts,nb_read_frames";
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
        ...(countFrames ? ["-count_frames"] : []),
        // Metadata alone can close stdin early for faststart MP4. Drain the
        // verified input without decoding every frame or weakening write checks.
        ...(!countFrames && context.binaryInput !== undefined ? ["-count_packets"] : []),
        "-show_entries",
        excludeAttachedPictures ? `${entries}:stream_disposition=attached_pic` : entries,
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
      timeoutMs: countFrames ? decodedProbeTimeoutMs : probeTimeoutMs,
    });
    if (!result.ok) {
      if (
        result.diagnostic.code === "MEDIA_PROCESS_FAILED" &&
        result.diagnostic.detail === "Media process failed"
      ) {
        throw probeExecutionError(
          mediaDiagnostic(
            context.correlationId,
            "MEDIA_INPUT_INVALID",
            "Media input probe is invalid",
          ),
          "process",
        );
      }
      throw probeExecutionError(result.diagnostic, "process");
    }
    try {
      const { normalizeProbe, normalizeProviderOutputProbe } = await import("../planning/probe.js");
      const parsed = JSON.parse(result.stdout) as unknown;
      const raw = excludeAttachedPictures ? withoutAttachedPictures(parsed) : parsed;
      const normalizedInput = withDurationFallback(
        raw,
        context.durationFallbackSeconds,
      );
      return Object.freeze({
        probe: context.providerOutput ? normalizeProviderOutputProbe(normalizedInput) : normalizeProbe(normalizedInput),
        timing: streamTiming(raw, countFrames),
      });
    } catch {
      throw probeExecutionError(
        mediaDiagnostic(
          context.correlationId,
          "MEDIA_INPUT_INVALID",
          "Media input probe is invalid",
        ),
        "output",
      );
    }
  }
}

function withoutAttachedPictures(raw: unknown): unknown {
  if (raw === null || typeof raw !== "object" || !("streams" in raw) || !Array.isArray(raw.streams)) return raw;
  const streams = raw.streams.filter((item: unknown) => {
    const stream = item as { codec_type?: unknown; disposition?: { attached_pic?: unknown } } | null;
    return stream?.codec_type !== "video" || stream.disposition?.attached_pic !== 1;
  });
  return { ...raw, streams };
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

function streamTiming(raw: unknown, countFrames: boolean): MediaStreamTiming {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return Object.freeze({});
  }
  const streams = (raw as { readonly streams?: unknown }).streams;
  if (!Array.isArray(streams)) {
    return Object.freeze({});
  }
  let audio: Record<string, unknown> | undefined;
  let video: Record<string, unknown> | undefined;
  for (const stream of streams) {
    if (stream === null || typeof stream !== "object" || Array.isArray(stream)) {
      continue;
    }
    const rawStream = stream as Record<string, unknown>;
    // normalizeProbe already validates numeric text; retain the same stream identity.
    const index = typeof rawStream.index === "string" ? Number(rawStream.index) : rawStream.index;
    if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) continue;
    const evidence: Record<string, unknown> = { ...rawStream, index };
    if (evidence.codec_type === "audio" && (audio === undefined || index < (audio.index as number))) audio = evidence;
    if (evidence.codec_type === "video" && (video === undefined || index < (video.index as number))) video = evidence;
  }
  const audioDuration = finiteDuration(audio?.duration);
  const videoDuration = finiteDuration(video?.duration);
  const audioExact = exactTiming(audio, countFrames);
  const videoExact = exactTiming(video, countFrames);
  return Object.freeze({
    ...(audioDuration === undefined ? {} : { audioDuration }),
    ...(videoDuration === undefined ? {} : { videoDuration }),
    ...(audioExact === undefined ? {} : { audioExact }),
    ...(videoExact === undefined ? {} : { videoExact }),
  });
}

function integerText(value: unknown): unknown {
  // JSON numeric values beyond this range have already lost precision.
  return typeof value === "number" ? (Number.isSafeInteger(value) ? String(value) : undefined) : value;
}

function exactTiming(stream: Record<string, unknown> | undefined, countFrames: boolean): ExactMediaTiming | undefined {
  if (stream === undefined) return undefined;
  const parts = typeof stream.time_base === "string" && /^[1-9][0-9]{0,15}\/[1-9][0-9]{0,15}$/u.test(stream.time_base)
    ? stream.time_base.split("/") : undefined;
  const fields = exactMediaTimingSchema.unwrap().shape;
  const base = fields.time_base.unwrap().safeParse(parts === undefined ? undefined : {
    numerator: Number(parts[0]), denominator: Number(parts[1]),
  });
  const start = fields.start_ticks.unwrap().safeParse(integerText(stream.start_pts));
  const duration = fields.duration_ticks.unwrap().safeParse(integerText(stream.duration_ts));
  const frames = fields.decoded_frames.unwrap().safeParse(countFrames ? integerText(stream.nb_read_frames) : undefined);
  const parsed = exactMediaTimingSchema.safeParse({
    schema_version: 1,
    stream_index: stream.index,
    ...(base.success ? { time_base: base.data } : {}),
    ...(base.success && start.success ? { start_ticks: start.data } : {}),
    ...(base.success && duration.success ? { duration_ticks: duration.data } : {}),
    ...(frames.success ? { decoded_frames: frames.data } : {}),
  });
  if (!parsed.success) return undefined;
  if (parsed.data.time_base) Object.freeze(parsed.data.time_base);
  return Object.freeze(parsed.data);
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
