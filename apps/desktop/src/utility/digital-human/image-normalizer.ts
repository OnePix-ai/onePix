import { readFile } from "node:fs/promises";

import type { TaskId } from "@onepix/domain";
import {
  MAX_DIRECT_MEDIA_IMAGE_BYTES,
  MediaProcessSupervisor,
  TaskMediaWorkspace,
  type VerifiedFfmpegRuntime,
} from "@onepix/media/node";
import { PNG } from "pngjs";

export interface DigitalHumanImageNormalizationRequest {
  readonly bytes: Uint8Array;
  readonly correlation_id: string;
  readonly media_type: string;
  readonly task_id: TaskId;
}

export interface DigitalHumanImageNormalizer {
  normalize(
    request: DigitalHumanImageNormalizationRequest,
    signal: AbortSignal,
  ): Promise<Uint8Array>;
}

export interface UtilityDigitalHumanImageNormalizerOptions {
  readonly resolveRuntime: () => Promise<VerifiedFfmpegRuntime>;
  readonly utilityRoot: string;
}

const supportedInputTypes = new Set(["image/jpeg", "image/webp"]);

export class UtilityDigitalHumanImageNormalizer
  implements DigitalHumanImageNormalizer {
  readonly #options: UtilityDigitalHumanImageNormalizerOptions;

  constructor(options: UtilityDigitalHumanImageNormalizerOptions) {
    this.#options = options;
  }

  async normalize(
    request: DigitalHumanImageNormalizationRequest,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    if (
      !supportedInputTypes.has(request.media_type) ||
      request.bytes.byteLength < 1 ||
      request.bytes.byteLength > MAX_DIRECT_MEDIA_IMAGE_BYTES
    ) {
      throw new TypeError("Digital Human character image is invalid");
    }
    throwIfAborted(signal);
    const workspace = await TaskMediaWorkspace.create(
      this.#options.utilityRoot,
      request.task_id,
    );
    try {
      const runtime = await this.#options.resolveRuntime();
      throwIfAborted(signal);
      const candidate = await workspace.createCandidate("png");
      const result = await new MediaProcessSupervisor({
        runtime,
        workspaceRoot: workspace.root,
      }).run({
        argv: [
          "-hide_banner",
          "-loglevel",
          "error",
          "-y",
          "-i",
          "pipe:0",
          "-map",
          "0:v:0",
          "-frames:v",
          "1",
          "-vf",
          "scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,format=rgba",
          "-c:v",
          "png",
          candidate.path,
        ],
        binaryInput: {
          bytes: new Uint8Array(request.bytes),
          maxBytes: MAX_DIRECT_MEDIA_IMAGE_BYTES,
        },
        candidatePaths: [candidate.path],
        candidateRoot: candidate.root,
        correlationId: request.correlation_id,
        cwd: workspace.work,
        executable: "ffmpeg",
        logBudgetBytes: 256 * 1_024,
        signal,
        timeoutMs: 30_000,
      });
      if (!result.ok) {
        throw new Error("Digital Human character image normalization failed");
      }
      throwIfAborted(signal);
      const bytes = new Uint8Array(await readFile(candidate.path));
      if (bytes.byteLength < 1 || bytes.byteLength > MAX_DIRECT_MEDIA_IMAGE_BYTES) {
        throw new TypeError("Digital Human normalized image is invalid");
      }
      const image = PNG.sync.read(Buffer.from(bytes));
      if (image.width !== 1_080 || image.height !== 1_920) {
        throw new TypeError("Digital Human normalized image dimensions are invalid");
      }
      return bytes;
    } finally {
      await workspace.cleanup();
    }
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  throw signal.reason instanceof Error
    ? signal.reason
    : new DOMException("Operation cancelled", "AbortError");
}
