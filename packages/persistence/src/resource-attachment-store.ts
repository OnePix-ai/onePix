import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { z } from "zod";
import { MAX_RESOURCE_ATTACHMENT_BYTES, RESOURCE_ATTACHMENT_PAGE_BYTES, resourceAttachmentRefSchema, resourceIdentitySchema, sha256Schema, type ResourceAttachmentRef, type ResourceIdentity } from "@onepix/domain";
import type { ResourceAccessContext, ResourceAttachmentSource, ResourceAttachmentStore } from "@onepix/application";
import { ensureTaskDirectory, ensureTasksRoot, getExistingTaskDirectory, getExistingTasksRoot, readCreateOnlyAtomicJson, writeAtomicCanonicalJsonIfAbsent, type TaskDirectoryReference } from "./atomic-json.js";
import { canonicalAgentJson, recordFileName } from "./agent-record-file.js";
import { ResourceStoreFailure, requireResourceScope, requireResourceWriteScope, resourceAccess, resourceHash, resourceResult, resourceSnapshotInput } from "./resource-commit-store.js";
const size = RESOURCE_ATTACHMENT_PAGE_BYTES;
const chunkInfo = z.object({
  index: z.number().int().min(0).max(255),
  digest: sha256Schema,
  byte_length: z.number().int().min(1).max(size)
}).strict();
const manifestSchema = z.object({
  schema_version: z.literal(1),
  owner: resourceIdentitySchema,
  digest: sha256Schema,
  media_type: resourceAttachmentRefSchema.shape.media_type,
  byte_length: resourceAttachmentRefSchema.shape.byte_length,
  chunks: z.array(chunkInfo).max(MAX_RESOURCE_ATTACHMENT_BYTES / size)
}).strict().superRefine((value, ctx) => {
  if (value.chunks.length !== Math.ceil(value.byte_length / size) || value.chunks.some((chunk, index) => chunk.index !== index || chunk.byte_length !== Math.min(size, value.byte_length - index * size))) ctx.addIssue({
    code: "custom",
    message: "Attachment chunk inventory is inconsistent"
  });
});
const chunkSchema = chunkInfo.extend({
  schema_version: z.literal(1),
  manifest_digest: sha256Schema,
  data: z.string().max(Math.ceil(size / 3) * 4).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u)
}).strict();
const rangeSchema = z.object({
  offset: z.number().int().safe().min(0),
  limit: z.number().int().min(1).max(size)
}).strict();
const digestBytes = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export interface FileResourceAttachmentStoreOptions {
  readonly root: string;
  readonly isSystemId: (kind: ResourceIdentity["kind"], id: string) => boolean;
  readonly hooks?: {
    readonly beforeManifest?: (ref: ResourceAttachmentRef) => Promise<void>;
    /** Trusted Node-only diagnostics, before conversion to a public resource result. */
    readonly onStorageFailure?: (error: unknown) => void | Promise<void>;
  };
}
export class FileResourceAttachmentStore implements ResourceAttachmentStore {
  readonly #options: FileResourceAttachmentStoreOptions;
  constructor(options: FileResourceAttachmentStoreOptions) {
    this.#options = {
      ...options,
      ...(options.hooks ? {
        hooks: {
          ...options.hooks
        }
      } : {})
    };
  }
  put(rawContext: ResourceAccessContext, rawOwner: ResourceIdentity, rawSource: ResourceAttachmentSource) {
    return this.#result(async () => {
      const context = resourceAccess(rawContext);
      const owner = resourceSnapshotInput(rawOwner, resourceIdentitySchema);
      requireResourceWriteScope(context, owner.scope);
      if (this.#options.isSystemId(owner.kind, owner.id)) throw new ResourceStoreFailure("protected_resource", "System resource attachments are read-only");
      const media_type = resourceSnapshotInput(rawSource.media_type, resourceAttachmentRefSchema.shape.media_type);
      if (!(rawSource.bytes instanceof Uint8Array) || rawSource.bytes.byteLength > MAX_RESOURCE_ATTACHMENT_BYTES) throw new ResourceStoreFailure("validation_failed", "Attachment exceeds the supported byte boundary");
      const bytes = new Uint8Array(rawSource.bytes);
      const chunks = [];
      for (let offset = 0; offset < bytes.length; offset += size) {
        const data = bytes.subarray(offset, offset + size);
        chunks.push({
          index: chunks.length,
          digest: digestBytes(data),
          byte_length: data.length
        });
      }
      const manifest = manifestSchema.parse({
        schema_version: 1,
        owner,
        digest: digestBytes(bytes),
        media_type,
        byte_length: bytes.length,
        chunks
      });
      const manifest_digest = resourceHash(manifest);
      const ref = resourceAttachmentRefSchema.parse({
        schema_version: 1,
        id: `resource_file_${manifest_digest}`,
        owner,
        digest: manifest.digest,
        manifest_digest,
        media_type,
        byte_length: bytes.length
      });
      const directory = await this.#directory(owner);
      for (const chunk of chunks) {
        const data = Buffer.from(bytes.subarray(chunk.index * size, chunk.index * size + chunk.byte_length)).toString("base64");
        const record = {
          schema_version: 1 as const,
          manifest_digest,
          ...chunk,
          data
        };
        await this.#save(directory, this.#chunkKey(ref, chunk.index), record, chunkSchema);
      }
      await this.#options.hooks?.beforeManifest?.(structuredClone(ref));
      await this.#save(directory, ref.id, manifest, manifestSchema);
      return ref;
    });
  }
  #result<T>(operation: () => Promise<T>) {
    return resourceResult(async () => {
      try {
        return await operation();
      } catch (error) {
        if (!(error instanceof ResourceStoreFailure)) {
          try { await this.#options.hooks?.onStorageFailure?.(error); }
          catch { /* Diagnostics must not change the original failure or recovery behavior. */ }
        }
        throw error;
      }
    });
  }
  readRange(rawContext: ResourceAccessContext, rawRef: ResourceAttachmentRef, rawRange: {
    readonly offset: number;
    readonly limit: number;
  }) {
    return resourceResult(async () => {
      const context = resourceAccess(rawContext);
      const ref = resourceSnapshotInput(rawRef, resourceAttachmentRefSchema);
      const range = resourceSnapshotInput(rawRange, rangeSchema);
      requireResourceScope(context, ref.owner.scope);
      if (range.offset > ref.byte_length) throw new ResourceStoreFailure("validation_failed", "Attachment offset is outside its immutable bytes");
      const root = await getExistingTasksRoot(this.#options.root);
      if (!root) return undefined;
      const directory = await getExistingTaskDirectory(root.path, `resource-${ref.owner.kind}-files-v1`, root);
      if (!directory) return undefined;
      const manifest = await this.#read(directory, ref.id, manifestSchema);
      if (!manifest) return undefined;
      if (resourceHash(manifest) !== ref.manifest_digest || manifest.digest !== ref.digest || manifest.byte_length !== ref.byte_length || manifest.media_type !== ref.media_type || canonicalAgentJson(manifest.owner) !== canonicalAgentJson(ref.owner)) throw new ResourceStoreFailure("recovery_required", "Attachment manifest does not match its immutable reference");
      const end = Math.min(ref.byte_length, range.offset + range.limit);
      const bytes = new Uint8Array(end - range.offset);
      for (let index = Math.floor(range.offset / size); index < Math.ceil(end / size); index++) {
        const expected = manifest.chunks[index]!;
        const record = await this.#read(directory, this.#chunkKey(ref, index), chunkSchema);
        if (!record || record.index !== index || record.manifest_digest !== ref.manifest_digest || record.digest !== expected.digest || record.byte_length !== expected.byte_length) throw new ResourceStoreFailure("recovery_required", "Attachment chunk is missing or inconsistent");
        const data = Buffer.from(record.data, "base64");
        if (data.length !== expected.byte_length || data.toString("base64") !== record.data || digestBytes(data) !== expected.digest) throw new ResourceStoreFailure("recovery_required", "Attachment bytes could not be verified");
        const from = Math.max(range.offset, index * size);
        const to = Math.min(end, index * size + data.length);
        bytes.set(data.subarray(from - index * size, to - index * size), from - range.offset);
      }
      return {
        bytes,
        offset: range.offset,
        total_bytes: ref.byte_length,
        ...(end < ref.byte_length ? {
          next_offset: end
        } : {})
      };
    });
  }
  async #directory(owner: ResourceIdentity) {
    const root = await ensureTasksRoot(this.#options.root);
    return ensureTaskDirectory(root.path, `resource-${owner.kind}-files-v1`, root);
  }
  #chunkKey(ref: ResourceAttachmentRef, index: number) {
    return `${ref.id}:chunk:${index}`;
  }
  async #read<T>(directory: TaskDirectoryReference, key: string, schema: z.ZodType<T>): Promise<T | undefined> {
    const name = recordFileName(key);
    if ((await readdir(directory.path)).some(entry => entry.startsWith(`${name}.`) && entry.endsWith(".bad"))) throw new ResourceStoreFailure("recovery_required", "Attachment has quarantined evidence");
    return readCreateOnlyAtomicJson(directory.path, name, value => schema.parse(value), directory.identity);
  }
  async #save<T>(directory: TaskDirectoryReference, key: string, record: T, schema: z.ZodType<T>): Promise<void> {
    const prior = await this.#read(directory, key, schema);
    if (prior) {
      if (canonicalAgentJson(prior) !== canonicalAgentJson(record)) throw new ResourceStoreFailure("recovery_required", "Immutable attachment bytes conflict");
      return;
    }
    const outcome = await writeAtomicCanonicalJsonIfAbsent(directory.path, recordFileName(key), record, directory.identity);
    if (outcome.status === "exists") {
      const existing = await this.#read(directory, key, schema);
      if (!existing || canonicalAgentJson(existing) !== canonicalAgentJson(record)) throw new ResourceStoreFailure("recovery_required", "Immutable attachment bytes conflict");
    }
  }
}
