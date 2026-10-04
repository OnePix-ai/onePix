import { createHash } from "node:crypto";
import { extname } from "node:path";

import type { ArtifactStore } from "@onepix/application";
import {
  artifactRecordSchema,
  resourceRefSchema,
  type ArtifactRecord,
  type ResourceRef,
} from "@onepix/domain";

import type {
  ExpectedVerifiedContent,
  VerifiedContent,
  VerifiedContentPort,
} from "./protocols/index.js";

interface TaskResourceResolution {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  readonly reference: ResourceRef;
  readonly size: number;
}

export interface RenderContentReaderDependencies {
  readonly artifacts: Pick<ArtifactStore, "get" | "list">;
  readonly resources: {
    resolve(reference: ResourceRef): Promise<TaskResourceResolution>;
  };
}

export function createRenderContentReader(
  dependencies: RenderContentReaderDependencies,
): VerifiedContentPort {
  return Object.freeze({
    async read(
      target: string,
      expected: Readonly<ExpectedVerifiedContent>,
      ownerTaskId: string,
    ) {
      if (/^art_[a-z0-9]{26}$/u.test(target)) {
        return readArtifact(
          dependencies.artifacts,
          target,
          expected,
          ownerTaskId,
        );
      }
      const reference = resourceRefSchema.parse({
        digest: expected.sha256,
        id: target,
        schema_version: 1,
        task_id: ownerTaskId,
      });
      const resolution = await dependencies.resources.resolve(reference);
      if (
        resolution.reference.id !== reference.id ||
        resolution.reference.digest !== reference.digest ||
        resolution.reference.task_id !== reference.task_id ||
        resolution.size !== expected.size ||
        resolution.size > expected.maxBytes
      ) {
        throw new TypeError("Task resource is unavailable");
      }
      return verifiedContent(
        resolution.bytes,
        resolution.mediaType,
        expected,
      );
    },
  });
}

async function readArtifact(
  artifacts: Pick<ArtifactStore, "get" | "list">,
  _target: string,
  expected: Readonly<ExpectedVerifiedContent>,
  ownerTaskId: string,
): Promise<VerifiedContent> {
  const records = (await artifacts.list(ownerTaskId)).map((record) =>
    artifactRecordSchema.parse(record)
  );
  const matches = records.filter((record) =>
    record.task_id === ownerTaskId &&
    record.sha256 === expected.sha256 &&
    record.size === expected.size &&
    record.size <= expected.maxBytes &&
    artifactMediaType(record) !== undefined
  );
  if (matches.length !== 1) {
    throw new TypeError("Task artifact is unavailable");
  }
  const record = matches[0]!;
  const mediaType = artifactMediaType(record);
  if (mediaType === undefined) {
    throw new TypeError("Task artifact is unavailable");
  }
  const bytes = await artifacts.get(record.task_id, record.path);
  if (bytes === undefined) {
    throw new TypeError("Task artifact is unavailable");
  }
  return verifiedContent(bytes, mediaType, expected);
}

function verifiedContent(
  bytesValue: Uint8Array,
  mediaType: string,
  expected: Readonly<ExpectedVerifiedContent>,
): VerifiedContent {
  const bytes = new Uint8Array(bytesValue);
  if (
    bytes.byteLength !== expected.size ||
    bytes.byteLength > expected.maxBytes ||
    createHash("sha256").update(bytes).digest("hex") !== expected.sha256
  ) {
    throw new TypeError("Task render content is unavailable");
  }
  return {
    bytes,
    async close() {},
    mediaType,
    sha256: expected.sha256,
  };
}

function artifactMediaType(record: ArtifactRecord): string | undefined {
  const extension = extname(record.path).toLowerCase();
  const media = new Map<string, readonly [string, string]>([
    [".avi", ["video", "video/x-msvideo"]],
    [".gif", ["image", "image/gif"]],
    [".jpeg", ["image", "image/jpeg"]],
    [".jpg", ["image", "image/jpeg"]],
    [".mkv", ["video", "video/x-matroska"]],
    [".mov", ["video", "video/quicktime"]],
    [".mp3", ["audio", "audio/mpeg"]],
    [".mp4", ["video", "video/mp4"]],
    [".ogg", ["audio", "audio/ogg"]],
    [".png", ["image", "image/png"]],
    [".wav", ["audio", "audio/wav"]],
    [".webm", ["video", "video/webm"]],
    [".webp", ["image", "image/webp"]],
  ]).get(extension);
  return media?.[0] === record.kind ? media[1] : undefined;
}
