import { createHash } from "node:crypto";
import { extname } from "node:path";

import type { ArtifactStore } from "@onepix/application";
import {
  artifactRecordSchema,
  artifactRefSchema,
  resourceRefSchema,
  type ArtifactRecord,
  type ArtifactRef,
  type ResourceRef,
} from "@onepix/domain";
import {
  generationResourceRefSchema,
  type GenerationResourceRef,
} from "@onepix/model-ports";

import type { StandardArtifactManifestRegistry } from "../standard/media-service.js";

export interface UtilityGenerationMediaResolution {
  readonly bytes: Uint8Array;
  readonly displayName: string;
  readonly mediaType: string;
  readonly reference: GenerationResourceRef;
  readonly size: number;
}

export interface UtilityGenerationMediaStoreDependencies {
  readonly artifactManifest: Pick<StandardArtifactManifestRegistry, "resolve">;
  readonly artifactStore: Pick<ArtifactStore, "get" | "list">;
  readonly resourceStore: {
    resolve(
      reference: ResourceRef,
      signal: AbortSignal,
    ): Promise<UtilityGenerationMediaResolution>;
  };
}

export class UtilityGenerationMediaStore {
  readonly #dependencies: UtilityGenerationMediaStoreDependencies;

  constructor(dependencies: UtilityGenerationMediaStoreDependencies) {
    this.#dependencies = dependencies;
  }

  async resolve(
    referenceValue: GenerationResourceRef,
    signal: AbortSignal,
  ): Promise<UtilityGenerationMediaResolution> {
    throwIfAborted(signal);
    const reference = generationResourceRefSchema.parse(referenceValue);
    if (!("kind" in reference)) {
      const resource = resourceRefSchema.parse(reference);
      const resolution = await awaitAbortable(
        this.#dependencies.resourceStore.resolve(resource, signal),
        signal,
      );
      if (
        !sameReference(resolution.reference, resource) ||
        resolution.size !== resolution.bytes.byteLength ||
        digest(resolution.bytes) !== resource.digest
      ) {
        throw unavailable();
      }
      return Object.freeze({
        ...resolution,
        bytes: new Uint8Array(resolution.bytes),
        reference: resource,
      });
    }

    const artifact = artifactRefSchema.parse(reference);
    const bound = this.#dependencies.artifactManifest.resolve(artifact);
    if (bound === undefined) throw unavailable();
    const records = (await awaitAbortable(
      this.#dependencies.artifactStore.list(artifact.task_id),
      signal,
    )).map((record) => artifactRecordSchema.parse(record));
    const matches = records.filter((record) =>
      record.task_id === artifact.task_id &&
      record.kind === artifact.kind &&
      record.sha256 === artifact.digest &&
      sameRecord(record, bound)
    );
    if (matches.length !== 1) throw unavailable();
    const record = matches[0]!;
    const bytes = await awaitAbortable(
      this.#dependencies.artifactStore.get(record.task_id, record.path),
      signal,
    );
    if (
      bytes === undefined ||
      bytes.byteLength !== record.size ||
      digest(bytes) !== artifact.digest
    ) {
      throw unavailable();
    }
    const extension = extname(record.path).toLowerCase();
    return Object.freeze({
      bytes: new Uint8Array(bytes),
      displayName: `${artifact.id}${extension}`,
      mediaType: generationArtifactMediaType(extension, artifact.kind),
      reference: artifact,
      size: bytes.byteLength,
    });
  }
}

export function generationArtifactMediaType(extension: string, kind: ArtifactRef["kind"]): string {
  const resolved = new Map<string, readonly [ArtifactRef["kind"], string]>([
    [".jpeg", ["image", "image/jpeg"]],
    [".jpg", ["image", "image/jpeg"]],
    [".gif", ["image", "image/gif"]],
    [".mp3", ["audio", "audio/mpeg"]],
    [".mp4", ["video", "video/mp4"]],
    [".mov", ["video", "video/quicktime"]],
    [".avi", ["video", "video/x-msvideo"]],
    [".mkv", ["video", "video/x-matroska"]],
    [".ogg", ["audio", "audio/ogg"]],
    [".png", ["image", "image/png"]],
    [".wav", ["audio", "audio/wav"]],
    [".webm", ["video", "video/webm"]],
    [".webp", ["image", "image/webp"]],
  ]).get(extension);
  if (resolved === undefined || resolved[0] !== kind) throw unavailable();
  return resolved[1];
}

function sameReference(left: GenerationResourceRef, right: ResourceRef): boolean {
  return !("kind" in left) &&
    left.schema_version === right.schema_version &&
    left.task_id === right.task_id &&
    left.id === right.id &&
    left.digest === right.digest;
}

function sameRecord(left: ArtifactRecord, right: ArtifactRecord): boolean {
  return left.created_at === right.created_at &&
    left.kind === right.kind &&
    left.path === right.path &&
    left.schema_version === right.schema_version &&
    left.sha256 === right.sha256 &&
    left.size === right.size &&
    left.task_id === right.task_id;
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function unavailable(): TypeError {
  return new TypeError("Generation media is unavailable");
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new DOMException("Operation cancelled", "AbortError");
  }
}

function awaitAbortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  throwIfAborted(signal);
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(
      signal.reason instanceof Error
        ? signal.reason
        : new DOMException("Operation cancelled", "AbortError"),
    );
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}
