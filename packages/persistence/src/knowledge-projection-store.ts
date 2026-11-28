import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { acquireFixedRecordLease } from "./agent-record-lease.js";
import { z } from "zod";
import { createResourceOwnerSchemas, type ResourceAccessContext, type ResourceAttachmentStore, type ResourceMutationContext, type ResourceResult, type ResourceVersionEffectGuard } from "@onepix/application";
import { resourceIdSchema, resourceRevisionRefSchema, sameResourceRevision, sha256Schema, type ResourceAttachmentRef } from "@onepix/domain";
import { knowledgeDocumentBodySchema, knowledgeSearchInputSchema, readOwnedResourceBytes, type KnowledgeDocumentRevision, type KnowledgeProjectionPort, type KnowledgeSearchHit, type KnowledgeSearchInput, type KnowledgeSearchPage } from "@onepix/library-management";
import { ingestAgentDocument, tokenizeRetrievalText } from "@onepix/retrieval";
import { withDirectoryGuard, ensureTaskDirectory, ensureTasksRoot, readCreateOnlyAtomicJson, writeAtomicCanonicalJsonIfAbsent, type TaskDirectoryReference } from "./atomic-json.js";
import { canonicalAgentJson, recordFileName } from "./agent-record-file.js";
import { ResourceStoreFailure, requireResourceScope, resourceAccess, resourceHash, resourceResult, resourceSnapshotInput } from "./resource-commit-store.js";
import { resourceContentDigest } from "./resource-owner-store.js";
const revisionSchema = createResourceOwnerSchemas(knowledgeDocumentBodySchema).revision;
const rowSchema = z.object({
  ordinal: z.number().int().min(0).max(4_095),
  section_id: resourceIdSchema,
  digest: sha256Schema
}).strict();
const chunkSchema = rowSchema.extend({
  schema_version: z.literal(1),
  ref: resourceRevisionRefSchema,
  text: z.string().min(1).max(16_384).refine(value => new TextEncoder().encode(value).byteLength <= 16_384)
}).strict();
const manifestSchema = z.object({
  schema_version: z.literal(1),
  ref: resourceRevisionRefSchema,
  source_digest: sha256Schema,
  chunks: z.array(rowSchema).min(1).max(4_096)
}).strict().refine(value => value.chunks.every((row, index) => row.ordinal === index), "Projection chunks must have contiguous identities");
type Chunk = z.infer<typeof chunkSchema>;
interface ProjectionRecord {
  readonly id: string;
  readonly value: unknown;
  readonly schema: z.ZodType;
  readonly manifest?: true;
}
interface PreparedProjection {
  readonly ref: KnowledgeDocumentRevision["metadata"]["ref"];
  readonly records: readonly ProjectionRecord[];
}
const readyProjection = (ref: PreparedProjection["ref"]) => ({ref, state: "ready" as const, issues: []});
const manifestRecordSchema = z.object({ manifest: manifestSchema, digest: sha256Schema }).strict();
// Do not monopolize the shared index namespace for a large imported document.
const MAX_RECORDS_PER_LEASE = 32;
const PACKAGED_READ_BATCH_SIZE = 4;
const byteDigest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const key = (content: KnowledgeDocumentRevision) => `knowledge:${canonicalAgentJson(content.metadata.ref)}`;
export interface FileKnowledgeProjectionStoreOptions {
  readonly root: string;
  readonly files: ResourceAttachmentStore;
  readonly hooks?: {
    readonly beforeManifest?: () => Promise<void>;
  };
}
/** Derived, exact-revision index. Only the owning resource's ready state makes it selectable. */
export class FileKnowledgeProjectionStore implements KnowledgeProjectionPort {
  readonly #options: FileKnowledgeProjectionStoreOptions;
  constructor(options: FileKnowledgeProjectionStoreOptions) {
    this.#options = {
      ...options,
      ...(options.hooks ? {
        hooks: {
          ...options.hooks
        }
      } : {})
    };
  }
  ensure(context:ResourceMutationContext,content:KnowledgeDocumentRevision,guard?:ResourceVersionEffectGuard) {
    return this.#build(context,content,guard,true);
  }
  rebuild(context:ResourceMutationContext,content:KnowledgeDocumentRevision,guard?:ResourceVersionEffectGuard) {
    return this.#build(context,content,guard,false);
  }

  /** Package startup can share bounded native leases after verifying each source independently. */
  async ensurePackaged(context: ResourceMutationContext, contents: readonly KnowledgeDocumentRevision[], guard: ResourceVersionEffectGuard) {
    const prepared: ResourceResult<PreparedProjection>[] = [];
    for (let offset = 0; offset < contents.length; offset += PACKAGED_READ_BATCH_SIZE) {
      await guard.check();
      // These are reads of distinct exact package attachments. Join every started
      // read before opening a write lease or honoring a cancellation.
      const batch = contents.slice(offset, offset + PACKAGED_READ_BATCH_SIZE);
      prepared.push(...await Promise.all(batch.map(content => resourceResult(() => this.#prepare(context, content, guard)))));
    }
    const records = prepared.flatMap(result => result.status === "ok" ? result.value.records : []);
    const directory = records.length ? await resourceResult(() => this.#directory()) : undefined;
    await guard.check();
    if (directory?.status === "error") return prepared.map(result => result.status === "error" ? result : directory);
    if (directory) {
      try {
        await this.#ensureRecords(directory.value, records, guard);
        await guard.check();
      } catch {
        // A damaged record can terminate its lease. Recheck each document under its
        // own lease so one unsafe entry cannot disable the rest of the package.
        const recovered: ResourceResult<ReturnType<typeof readyProjection>>[] = [];
        for (const result of prepared) {
          await guard.check();
          recovered.push(result.status === "error" ? result : await resourceResult(async () => {
            await this.#ensureRecords(directory.value, result.value.records, guard);
            await guard.check();
            return readyProjection(result.value.ref);
          }));
        }
        return recovered;
      }
    }
    await guard.check();
    return prepared.map((result): ResourceResult<ReturnType<typeof readyProjection>> => result.status === "error" ? result : {status: "ok", value: readyProjection(result.value.ref)});
  }

  #build(context: ResourceMutationContext, content: KnowledgeDocumentRevision, guard: ResourceVersionEffectGuard | undefined, repair: boolean) {
    return resourceResult(async () => {
      const {ref, records} = await this.#prepare(context, content, guard);
      const directory = await this.#directory();
      if (repair) {
        await this.#ensureRecords(directory, records, guard);
      } else {
        for (const record of records) {
          if (record.manifest) await this.#options.hooks?.beforeManifest?.();
          await this.#save(directory, record.id, record.value, record.schema, guard);
        }
      }
      await guard?.check();
      return readyProjection(ref);
    });
  }

  async #prepare(rawContext: ResourceMutationContext, rawContent: KnowledgeDocumentRevision, guard?: ResourceVersionEffectGuard): Promise<PreparedProjection> {
    await guard?.check();
    const context = resourceAccess(rawContext);
    const content = this.#content(context, rawContent);
    const files = new Map<string, Uint8Array>();
    const read = async (ref: ResourceAttachmentRef) => {
      await guard?.check();
      let bytes = files.get(ref.id);
      if (!bytes) {
        bytes = await readOwnedResourceBytes(this.#options.files, context, ref);
        if (byteDigest(bytes) !== ref.digest) throw new ResourceStoreFailure("recovery_required", "Knowledge reference bytes do not match their complete source digest");
        files.set(ref.id, bytes);
      }
      return bytes;
    };
    await read(content.body.source.snapshot);
    const chunks: Chunk[] = [];
    for (const section of content.body.sections) {
      const bytes = await read(section.content);
      const extension = { text: "txt", markdown: "md", srt: "srt", vtt: "vtt" }[section.format];
      const ingested = ingestAgentDocument({
        bytes,
        display_name: `section.${extension}`,
        document_id: `knowledge_${content.metadata.ref.digest}`,
        scope: content.metadata.ref.scope.kind === "global" ? "user:global" : `project:${content.metadata.ref.scope.project_id}`
      });
      for (const chunk of ingested.chunks) {
        if (chunks.length >= 4_096) throw new ResourceStoreFailure("unsupported_capability", "Knowledge index exceeds 4096 chunks; split this source into documents");
        chunks.push(chunkSchema.parse({
          schema_version: 1,
          ref: content.metadata.ref,
          ordinal: chunks.length,
          section_id: section.id,
          digest: chunk.content_sha256,
          text: chunk.content
        }));
      }
    }
    const manifest = manifestSchema.parse({
      schema_version: 1,
      ref: content.metadata.ref,
      source_digest: content.body.source.snapshot.digest,
      chunks: chunks.map(({ordinal, section_id, digest}) => ({ordinal, section_id, digest}))
    });
    if (Buffer.byteLength(JSON.stringify(manifest), "utf8") > 1_000_000) throw new ResourceStoreFailure("unsupported_capability", "Knowledge index inventory exceeds its JSON boundary; split this document");
    const documentKey = key(content);
    const records: ProjectionRecord[] = chunks.map(chunk => ({ id: `${documentKey}:chunk:${chunk.ordinal}`, value: chunk, schema: chunkSchema }));
    records.push({ id: documentKey, value: { manifest, digest: resourceHash(manifest) }, schema: manifestRecordSchema, manifest: true });
    return {ref: content.metadata.ref, records};
  }
  search(rawContext: ResourceAccessContext, rawContent: KnowledgeDocumentRevision, rawQuery: KnowledgeSearchInput) {
    return resourceResult(async () => {
      const context = resourceAccess(rawContext);
      const content = this.#content(context, rawContent);
      const query = resourceSnapshotInput(rawQuery, knowledgeSearchInputSchema);
      const queryDigest = resourceHash({
        query: query.query
      });
      const offset = query.cursor?.offset ?? 0;
      if (query.cursor && (!sameResourceRevision(query.cursor.ref, content.metadata.ref) || query.cursor.query_digest !== queryDigest)) throw new ResourceStoreFailure("cursor_invalid", "Knowledge search cursor belongs to another query or exact document revision");
      const directory = await this.#directory();
      const record = await this.#read(directory, key(content), manifestRecordSchema);
      if (!record || resourceHash(record.manifest) !== record.digest || !sameResourceRevision(record.manifest.ref, content.metadata.ref) || record.manifest.source_digest !== content.body.source.snapshot.digest) throw new ResourceStoreFailure("recovery_required", "Knowledge projection manifest is missing or inconsistent");
      const searchText = query.query.normalize("NFKC").toLocaleLowerCase("und");
      const terms = [...new Set(tokenizeRetrievalText(searchText))];
      const matches: {
        readonly ordinal: number;
        readonly hit: KnowledgeSearchHit;
      }[] = [];
      for (const row of record.manifest.chunks) {
        const chunk = await this.#read(directory, `${key(content)}:chunk:${row.ordinal}`, chunkSchema);
        if (!chunk || !sameResourceRevision(chunk.ref, content.metadata.ref) || chunk.ordinal !== row.ordinal || chunk.section_id !== row.section_id || chunk.digest !== row.digest || byteDigest(new TextEncoder().encode(chunk.text)) !== chunk.digest || !content.body.sections.some(section => section.id === row.section_id)) throw new ResourceStoreFailure("recovery_required", "Knowledge index chunk could not be verified");
        const normalized = chunk.text.normalize("NFKC").toLocaleLowerCase("und");
        const tokens = new Set(tokenizeRetrievalText(normalized));
        const score = (normalized.includes(searchText) ? 1 : 0) + terms.filter(term => tokens.has(term)).length;
        if (score === 0) continue;
        matches.push({
          ordinal: chunk.ordinal,
          hit: {
            text: chunk.text,
            score,
            citation: {
              resource_ref: content.metadata.ref,
              section_id: chunk.section_id,
              chunk_id: `knowledge_${content.metadata.ref.digest}.chunk-${String(chunk.ordinal).padStart(4, "0")}`,
              chunk_digest: chunk.digest,
              source_digest: content.body.source.snapshot.digest,
              interpretation: content.body.interpretation,
              evidence: content.body.evidence,
              origin: content.body.source.origin,
              usage: content.body.source.usage
            }
          }
        });
      }
      matches.sort((a, b) => b.hit.score - a.hit.score || a.ordinal - b.ordinal);
      if (query.cursor && offset >= matches.length) throw new ResourceStoreFailure("cursor_invalid", "Knowledge search cursor is outside its result snapshot");
      const items: KnowledgeSearchHit[] = [];
      const page = (): KnowledgeSearchPage => ({
        indexed: true,
        ref: content.metadata.ref,
        offset,
        total_count: matches.length,
        items,
        issues: [],
        ...(offset + items.length < matches.length ? {
          next_cursor: {
            schema_version: 1,
            ref: content.metadata.ref,
            query_digest: queryDigest,
            offset: offset + items.length
          }
        } : {})
      });
      for (const {
        hit
      } of matches.slice(offset, offset + query.limit)) {
        items.push(hit);
        if (Buffer.byteLength(JSON.stringify(page()), "utf8") > 262_144) {
          items.pop();
          break;
        }
      }
      if (!items.length && offset < matches.length) throw new ResourceStoreFailure("unsupported_capability", "A knowledge search hit exceeds the response byte boundary");
      return page();
    });
  }
  #content(context: ResourceAccessContext, raw: KnowledgeDocumentRevision) {
    const content = resourceSnapshotInput(raw, revisionSchema);
    requireResourceScope(context, content.metadata.ref.scope);
    if (content.metadata.ref.kind !== "knowledge" || resourceContentDigest(content) !== content.metadata.ref.digest) throw new ResourceStoreFailure("validation_failed", "Knowledge index requires exact typed source revision bytes");
    return content;
  }
  async #directory() {
    const root = await ensureTasksRoot(this.#options.root);
    return ensureTaskDirectory(root.path, "resource-knowledge-index-v1", root);
  }
  async #read<T>(directory: TaskDirectoryReference, id: string, schema: z.ZodType<T>): Promise<T | undefined> {
    const name = recordFileName(id);
    return readCreateOnlyAtomicJson(directory.path,name,raw=>{
      const envelope=z.object({schema_version:z.literal(1),digest:sha256Schema,record:z.unknown()}).strict().parse(raw);
      if(resourceHash(envelope.record)!==envelope.digest)throw new ResourceStoreFailure("recovery_required","Knowledge cache digest differs from its stored record");
      return schema.parse(envelope.record);
    },directory.identity);
  }
  async #ensureRecords(directory: TaskDirectoryReference, records: readonly ProjectionRecord[], guard?: ResourceVersionEffectGuard) {
    for (let offset = 0; offset < records.length; offset += MAX_RECORDS_PER_LEASE) {
      await guard?.check();
      await withDirectoryGuard(directory.path, async original => {
        await guard?.check();
        guard?.assertActive();
        const native = await acquireFixedRecordLease({ root: this.#options.root, namespace: "resource-knowledge-index-v1", directory: original.identityToken(), originalHandle: original.nativeOriginalHandle() });
        try {
          await original.assertStable(true);
          const names = new Set(await readdir(directory.path));
          for (const record of records.slice(offset, offset + MAX_RECORDS_PER_LEASE)) {
            if (record.manifest) await this.#options.hooks?.beforeManifest?.();
            await original.assertStable(true);
            await guard?.check();
            const name = recordFileName(record.id);
            const expected = Buffer.from(canonicalAgentJson({ schema_version: 1, digest: resourceHash(record.value), record: record.value }) + "\n");
            if (names.has(name)) {
              if (!native.read) throw Error("record_read_unavailable");
              if (Buffer.from((await native.read(name)).bytes).equals(expected)) continue;
              // Preserve corrupt derived evidence under the same original-directory lease.
              await guard?.check();
              await native.quarantine(name);
            }
            await guard?.check();
            guard?.assertActive();
            await native.write({ name, bytes: expected, createOnly: true });
            names.add(name);
            await original.assertStable(true);
            await guard?.check();
          }
        } finally { await native.close(); }
      }, directory.identity);
    }
  }
  async #save<T>(directory: TaskDirectoryReference, id: string, value: T, schema: z.ZodType<T>, guard?: ResourceVersionEffectGuard) {
    await guard?.check();
    const encoded = { schema_version: 1, digest: resourceHash(value), record: value };
    let existing: T | undefined = await this.#read(directory, id, schema);
    if (!existing) {
      const outcome = await writeAtomicCanonicalJsonIfAbsent(directory.path, recordFileName(id), encoded, directory.identity,guard?{beforeLink:()=>guard.check(),assertBeforeLink:()=>guard.assertActive()}:{});
      existing = outcome.status === "created" ? value : await this.#read(directory, id, schema);
    }
    if (!existing || canonicalAgentJson(existing) !== canonicalAgentJson(value)) throw new ResourceStoreFailure("recovery_required", "Immutable knowledge projection conflicts with saved evidence");
  }
}
