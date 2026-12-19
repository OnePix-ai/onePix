import {
  normalizedProbeSchema,
  providerOutputProbeSchema,
  roundProbeDuration,
  type NormalizedProbe,
} from "../contracts/probe.js";

const numericText = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/u;

interface RawStream {
  readonly channels?: unknown;
  readonly codec_name?: unknown;
  readonly codec_type?: unknown;
  readonly height?: unknown;
  readonly index?: unknown;
  readonly pix_fmt?: unknown;
  readonly r_frame_rate?: unknown;
  readonly sample_rate?: unknown;
  readonly width?: unknown;
}

interface RawProbe {
  readonly format?: { readonly duration?: unknown; readonly format_name?: unknown };
  readonly streams?: readonly RawStream[];
}

function numeric(value: unknown, label: string): number {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && numericText.test(value)
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(parsed)) {
    throw new TypeError(`${label} must be a finite number`);
  }
  return parsed;
}

function positiveInteger(value: unknown, label: string): number {
  const parsed = numeric(value, label);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new TypeError(`${label} must be a positive integer`);
  }
  return parsed;
}

function nonnegativeInteger(value: unknown, label: string): number {
  const parsed = numeric(value, label);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new TypeError(`${label} must be a nonnegative integer`);
  }
  return parsed;
}

function requiredText(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) {
      deepFreeze(nested);
    }
    Object.freeze(value);
  }
  return value;
}

export function normalizeProbe(raw: unknown): NormalizedProbe {
  return normalizeWithSchema(raw, normalizedProbeSchema);
}

export function normalizeProviderOutputProbe(raw: unknown): NormalizedProbe {
  return normalizeWithSchema(raw, providerOutputProbeSchema);
}

function normalizeWithSchema(raw: unknown, schema: typeof normalizedProbeSchema): NormalizedProbe {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new TypeError("Probe evidence must be an object");
  }
  const probe = raw as RawProbe;
  if (probe.format === undefined || probe.streams === undefined || !Array.isArray(probe.streams)) {
    throw new TypeError("Probe evidence requires format and streams");
  }

  const duration = numeric(probe.format.duration, "format duration");
  if (duration < 0) {
    throw new RangeError("format duration must not be negative");
  }
  const format_name = requiredText(probe.format.format_name, "format name");
  const seenIndexes = new Set<number>();
  const ordered = probe.streams.map((stream) => {
    const index = nonnegativeInteger(stream.index, "stream index");
    if (seenIndexes.has(index)) {
      throw new TypeError("Probe evidence has duplicate primary stream indexes");
    }
    seenIndexes.add(index);
    const codec_name = requiredText(stream.codec_name, "stream codec");
    if (stream.codec_type === "audio") {
      return {
        index,
        stream: {
          channels: positiveInteger(stream.channels, "audio channels"),
          codec_name,
          codec_type: "audio" as const,
          sample_rate: positiveInteger(stream.sample_rate, "audio sample rate"),
        },
      };
    }
    if (stream.codec_type === "video") {
      const width = positiveInteger(stream.width, "video width");
      const height = positiveInteger(stream.height, "video height");
      const r_frame_rate = stream.r_frame_rate === undefined ? undefined : requiredText(stream.r_frame_rate, "video frame rate");
      const pixel_format = stream.pix_fmt === undefined ? undefined : requiredText(stream.pix_fmt, "video pixel format");
      return {
        index,
        stream: {
          codec_name,
          codec_type: "video" as const,
          height,
          ...(pixel_format === undefined ? {} : { pixel_format }),
          ...(r_frame_rate === undefined ? {} : { r_frame_rate }),
          width,
        },
      };
    }
    throw new TypeError("Only audio and video streams are supported");
  });

  ordered.sort((left, right) => {
    if (left.stream.codec_type !== right.stream.codec_type) {
      return left.stream.codec_type === "audio" ? -1 : 1;
    }
    return left.index - right.index;
  });
  return deepFreeze(
    schema.parse({
      format: { duration: roundProbeDuration(duration), format_name },
      streams: ordered.map(({ stream }) => stream),
    }),
  );
}
