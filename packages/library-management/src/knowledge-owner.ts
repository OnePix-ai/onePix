import { knowledgeOriginSchema, knowledgeUsageSchema, knowledgeEvidenceSchema, knowledgeInterpretationSchema, knowledgeConclusionSchema, type KnowledgeEvidenceSource, type KnowledgeHumanReviewRef } from "@onepix/domain";
export { knowledgeEvidenceSchema, type KnowledgeEvidenceSource, type KnowledgeHumanReviewRef } from "@onepix/domain";
import { z } from "zod";
import { isoDateTimeSchema, resourceAttachmentRefSchema, resourceIdSchema, resourceRevisionRefSchema, sameResourceIdentity, sameResourceRevision, sameResourceScope, sha256Schema, type ResourceScope, type ResourceAttachmentRef, type ResourceRevisionRef } from "@onepix/domain";
import { ResourceOwnerError, TypedResourceOwner, requireOwnerScope, resourceOwnerResult, snapshotResourceOwnerInput, snapshotResourceAccessContext, unwrapResource, type ResourceAccessContext, type ResourceAttachmentStore, type ResourceMutationContext, type ResourceOwnedRevision, type ResourceProjectionOutcome, type ResourceResult, type TypedResourceOwnerDependencies } from "@onepix/application";
const text = (limit: number, min = 0) => z.string().min(min).max(limit).refine(value => new TextEncoder().encode(value).byteLength <= limit);
const sectionSchema = z.object({
  id: resourceIdSchema,
  title: text(160, 1),
  format: z.enum(["text", "markdown", "srt", "vtt"]),
  content: resourceAttachmentRefSchema
}).strict().refine(value => value.content.byte_length > 0 && value.content.byte_length <= 262_144 && value.content.media_type.startsWith("text/"), "Knowledge text sections require bounded nonempty text files");
export interface KnowledgeHumanReviewPort {
  /** Resolve the original user event and its explicit review of the exact subject, never a model assertion. */
  resolve(context: ResourceAccessContext, ref: KnowledgeHumanReviewRef): Promise<{
    readonly speaker: "user" | "assistant";
    readonly task_id: string;
    readonly event_id: string;
    readonly digest: string;
    readonly scope: ResourceScope;
    readonly subject_digest: string;
    readonly conclusion: z.infer<typeof knowledgeConclusionSchema>;
  } | undefined>;
}
export const knowledgeDocumentBodySchema = z.object({
  schema_version: z.literal(1),
  subtype: z.literal("document"),
  collection: resourceRevisionRefSchema.refine(ref => ref.kind === "knowledge"),
  source: z.object({
    origin: knowledgeOriginSchema,
    snapshot: resourceAttachmentRefSchema,
    captured_at: isoDateTimeSchema,
    attribution: text(2_048),
    usage: knowledgeUsageSchema
  }).strict(),
  interpretation: knowledgeInterpretationSchema,
  evidence: knowledgeEvidenceSchema,
  sections: z.array(sectionSchema).min(1).max(128)
}).strict().superRefine((value, ctx) => {
  if (value.interpretation === "inference" !== (value.evidence.inference !== null)) ctx.addIssue({
    code: "custom",
    path: ["evidence", "inference"],
    message: "Inference requires explicit rationale and cited basis; source material must not conceal inferred authorship"
  });
  if (new Set(value.sections.map(section => section.id)).size !== value.sections.length) ctx.addIssue({
    code: "custom",
    path: ["sections"],
    message: "Section identities must be unique"
  });
  if (value.sections.reduce((total, section) => total + section.content.byte_length, 0) > 16 * 1024 * 1024) ctx.addIssue({
    code: "custom",
    path: ["sections"],
    message: "Text sections exceed the 16 MiB document boundary"
  });
});
export const knowledgeResourceBodySchema = z.discriminatedUnion("subtype", [z.object({
  schema_version: z.literal(1),
  subtype: z.literal("collection"),
  description: text(4_096)
}).strict(), knowledgeDocumentBodySchema]);
export type KnowledgeResourceBody = z.infer<typeof knowledgeResourceBodySchema>;
export type KnowledgeDocumentBody = z.infer<typeof knowledgeDocumentBodySchema>;
export type KnowledgeDocumentRevision = ResourceOwnedRevision<KnowledgeDocumentBody>;
/** A clone preserves reviewed material; changing source bytes, interpretation or the assessment invalidates its review. */
export function knowledgeReviewSubject(body: KnowledgeDocumentBody, assessmentId: string) {
  const assessment = body.evidence.assessments.find(entry => entry.id === assessmentId);
  if (!assessment) throw new ResourceOwnerError("validation_failed", "Review assessment was not found");
  return {
    schema_version: 1,
    source: {
      origin: body.source.origin,
      digest: body.source.snapshot.digest,
      captured_at: body.source.captured_at,
      attribution: body.source.attribution,
      usage: body.source.usage
    },
    sections: body.sections.map(section => ({
      id: section.id,
      title: section.title,
      format: section.format,
      digest: section.content.digest
    })),
    interpretation: body.interpretation,
    authority: body.evidence.authority,
    inference: body.evidence.inference,
    assessment
  };
}
function evidenceSources(body: KnowledgeDocumentBody): KnowledgeEvidenceSource[] {
  return [...(body.evidence.inference?.sources ?? []), ...body.evidence.assessments.flatMap(entry => entry.sources)];
}
function evidenceScope(context: ResourceAccessContext, target: ResourceScope, source: ResourceScope) {
  requireOwnerScope(context, source);
  if (source.kind !== "global" && !sameResourceScope(source, target)) throw new ResourceOwnerError("scope_denied", "Knowledge evidence belongs to another private project scope");
}
async function checkKnowledgeEvidence(deps: KnowledgeResourceOwnerDependencies, context: ResourceAccessContext, content: KnowledgeDocumentRevision) {
  const body = content.body;
  for (const source of evidenceSources(body)) {
    let attachment = body.source.snapshot;
    if (source.kind === "knowledge_section") {
      evidenceScope(context, content.metadata.ref.scope, source.ref.scope);
      const cited = unwrapResource(await deps.repository.readRevision(context, source.ref));
      const section = cited?.body.subtype === "document" ? cited.body.sections.find(entry => entry.id === source.section_id) : undefined;
      if (!section) return {
        state: "failed" as const,
        issues: ["Cited knowledge section does not exist at its exact revision"]
      };
      attachment = section.content;
    }
    if (attachment.digest !== source.content_digest || source.offset + source.byte_length > attachment.byte_length) return {
      state: "failed" as const,
      issues: ["Cited evidence digest or byte range does not match source material"]
    };
    const page = unwrapResource(await deps.files.readRange(context, attachment, {
      offset: source.offset,
      limit: source.byte_length
    }));
    let quote: string | undefined;
    try {
      quote = page && new TextDecoder("utf-8", {
        fatal: true
      }).decode(page.bytes);
    } catch {/* Invalid UTF-8 is not a supported quote. */}
    if (!page || page.offset !== source.offset || page.bytes.length !== source.byte_length || quote !== source.quote) return {
      state: "failed" as const,
      issues: ["Cited evidence quote does not match the archived source bytes"]
    };
  }
  for (const review of body.evidence.human_reviews) {
    evidenceScope(context, content.metadata.ref.scope, review.scope);
    const original = await deps.humanReviews?.resolve(context, review);
    if (!original) return {
      state: "pending" as const,
      issues: ["The claimed human review is saved but its original user event is not available"]
    };
    evidenceScope(context, content.metadata.ref.scope, original.scope);
    const subjectDigest = await deps.digests.digest(knowledgeReviewSubject(body, review.assessment_id));
    if (original.speaker !== "user" || original.task_id !== review.task_id || original.event_id !== review.event_id || original.digest !== review.digest || !sameResourceScope(original.scope, review.scope) || original.subject_digest !== review.subject_digest || subjectDigest !== review.subject_digest || original.conclusion !== review.conclusion) return {
      state: "failed" as const,
      issues: ["Human review does not match its original user event and exact assessed material"]
    };
  }
  return {
    state: "passed" as const,
    issues: []
  };
}
export const knowledgeSearchCursorSchema = z.object({
  schema_version: z.literal(1),
  ref: resourceRevisionRefSchema,
  query_digest: sha256Schema,
  offset: z.number().int().safe().nonnegative()
}).strict();
export const knowledgeSearchInputSchema = z.object({
  query: text(2_048, 1),
  limit: z.number().int().min(1).max(64),
  cursor: knowledgeSearchCursorSchema.optional()
}).strict();
export type KnowledgeSearchInput = z.infer<typeof knowledgeSearchInputSchema>;
export interface KnowledgeSearchHit {
  readonly text: string;
  readonly score: number;
  readonly citation: {
    readonly resource_ref: ResourceRevisionRef;
    readonly section_id: string;
    readonly chunk_id: string;
    readonly chunk_digest: string;
    readonly source_digest: string;
    readonly interpretation: KnowledgeDocumentBody["interpretation"];
    readonly evidence: KnowledgeDocumentBody["evidence"];
    readonly origin: KnowledgeDocumentBody["source"]["origin"];
    readonly usage: KnowledgeDocumentBody["source"]["usage"];
  };
}
export interface KnowledgeSearchPage {
  readonly indexed: boolean;
  readonly ref: ResourceRevisionRef;
  readonly offset: number;
  readonly total_count: number;
  readonly items: readonly KnowledgeSearchHit[];
  readonly next_cursor?: z.infer<typeof knowledgeSearchCursorSchema>;
  readonly issues: readonly string[];
}
export interface KnowledgeProjectionPort {
  rebuild(context: ResourceMutationContext, content: KnowledgeDocumentRevision,guard?:import("@onepix/application").ResourceVersionEffectGuard): Promise<ResourceResult<ResourceProjectionOutcome>>;
  search(context: ResourceAccessContext, content: KnowledgeDocumentRevision, query: KnowledgeSearchInput): Promise<ResourceResult<KnowledgeSearchPage>>;
}
export interface KnowledgeResourceOwnerDependencies extends TypedResourceOwnerDependencies<KnowledgeResourceBody> {
  readonly files: ResourceAttachmentStore;
  readonly projections: KnowledgeProjectionPort;
  readonly humanReviews?: KnowledgeHumanReviewPort;
}
export async function readOwnedResourceBytes(files: ResourceAttachmentStore, context: ResourceAccessContext, ref: ResourceAttachmentRef): Promise<Uint8Array> {
  const bytes = new Uint8Array(ref.byte_length);
  let offset = 0;
  do {
    const range = unwrapResource(await files.readRange(context, ref, {
      offset,
      limit: 65_536
    }));
    if (!range) throw new ResourceOwnerError("not_found", "Resource reference file was not found");
    if (range.offset !== offset || range.total_bytes !== bytes.length || range.bytes.length > Math.min(65_536, bytes.length - offset) || range.bytes.length === 0 && offset < bytes.length) throw new ResourceOwnerError("recovery_required", "Resource file read made no valid progress");
    bytes.set(range.bytes, offset);
    offset += range.bytes.length;
    if (range.next_offset !== (offset < bytes.length ? offset : undefined)) throw new ResourceOwnerError("recovery_required", "Resource file continuation does not match its immutable bytes");
  } while (offset < bytes.length);
  return bytes;
}
export class KnowledgeResourceOwner extends TypedResourceOwner<KnowledgeResourceBody> {
  readonly #dependencies: KnowledgeResourceOwnerDependencies;
  constructor(dependencies: KnowledgeResourceOwnerDependencies) {
    super(dependencies, {
      kind: "knowledge",
      body: knowledgeResourceBodySchema,
      projectionRequired: body => body.subtype === "document",
      prepare: async (context, identity, body, source) => {
        if (body.subtype === "collection") return {
          body,
          dependencies: []
        };
        const collection = unwrapResource(await dependencies.repository.readRevision(context, body.collection));
        if (!collection || collection.body.subtype !== "collection") throw new ResourceOwnerError("validation_failed", "Knowledge document must reference an exact knowledge collection");
        const currentCollection = unwrapResource(await dependencies.repository.get(context, {
          id: body.collection.id,
          kind: "knowledge",
          scope: body.collection.scope
        }));
        if (currentCollection?.state.status.lifecycle === "trashed") throw new ResourceOwnerError("dependency_conflict", "Restore the collection before adding a document");
        if ("scope" in body.source.origin) {
          requireOwnerScope(context, body.source.origin.scope);
          if (body.source.origin.scope.kind !== "global" && !sameResourceScope(body.source.origin.scope, identity.scope)) throw new ResourceOwnerError("scope_denied", "Knowledge source provenance belongs to another private project scope");
        }
        const references = [body.collection];
        for (const entry of evidenceSources(body)) {
          if (entry.kind !== "knowledge_section") continue;
          evidenceScope(context, identity.scope, entry.ref.scope);
          if (!references.some(ref => sameResourceRevision(ref, entry.ref))) references.push(entry.ref);
        }
        for (const review of body.evidence.human_reviews) {
          evidenceScope(context, identity.scope, review.scope);
          const original = await dependencies.humanReviews?.resolve(context, review);
          if (original) evidenceScope(context, identity.scope, original.scope);
        }
        const copied = new Map<string, ResourceAttachmentRef>();
        const own = async (ref: ResourceAttachmentRef) => {
          if (sameResourceIdentity(ref.owner, identity)) return ref;
          if (!source || !sameResourceIdentity(ref.owner, source.metadata.ref)) throw new ResourceOwnerError("scope_denied", "Knowledge reference files must belong to this document");
          let copy = copied.get(ref.id);
          if (!copy) {
            copy = unwrapResource(await dependencies.files.put(context, identity, {
              media_type: ref.media_type,
              bytes: await readOwnedResourceBytes(dependencies.files, context, ref)
            }));
            copied.set(ref.id, copy);
          }
          return copy;
        };
        const snapshot = await own(body.source.snapshot);
        const sections = [];
        for (const section of body.sections) sections.push({
          ...section,
          content: await own(section.content)
        });
        return {
          body: {
            ...body,
            source: {
              ...body.source,
              snapshot
            },
            sections
          },
          dependencies: references
        };
      },
      validate: async (context, content,guard) => {
        await guard?.check();
        if (content.body.subtype === "collection") return {
          state: "passed",
          issues: []
        };
        const collection = unwrapResource(await dependencies.repository.readRevision(context, content.body.collection));
        if (!collection || collection.body.subtype !== "collection") return {
          state: "failed",
          issues: ["The referenced knowledge collection could not be verified"]
        };
        const files = new Map([content.body.source.snapshot, ...content.body.sections.map(section => section.content)].map(ref => [ref.id, ref]));
        for (const ref of files.values()) {
          await guard?.check();
          const bytes = await readOwnedResourceBytes(dependencies.files, context, ref);
          if (content.body.sections.some(section => section.content.id === ref.id)) {
            try {
              new TextDecoder("utf-8", {
                fatal: true
              }).decode(bytes);
            } catch {
              return {
                state: "failed",
                issues: ["A knowledge text section is not valid UTF-8"]
              };
            }
          }
        }
        return checkKnowledgeEvidence(dependencies, context, {
          ...content,
          body: content.body
        });
      },
      project: async (context, content,guard) => {
        await guard?.check();
        if (content.body.subtype !== "document") throw new ResourceOwnerError("unsupported_capability", "Knowledge collections do not have a text index");
        const projected = await dependencies.projections.rebuild(context, {
          ...content,
          body: content.body
        },guard);
        await guard?.check();
        return projected.status === "ok" ? projected.value : {
          ref: content.metadata.ref,
          state: "failed",
          issues: [`Source is saved, but its index failed: ${projected.error.code}. ${projected.error.message}`]
        };
      }
    });
    this.#dependencies = {
      ...dependencies
    };
  }
  readSection(rawContext: ResourceAccessContext, rawRef: ResourceRevisionRef, sectionId: string, rawRange: {
    readonly offset: number;
    readonly limit: number;
  }) {
    return resourceOwnerResult(async () => {
      const context = snapshotResourceAccessContext(rawContext);
      const ref = snapshotResourceOwnerInput(rawRef, resourceRevisionRefSchema);
      const range = snapshotResourceOwnerInput(rawRange, z.object({
        offset: z.number().int().safe().nonnegative(),
        limit: z.number().int().min(4).max(65_536)
      }).strict());
      const content = unwrapResource(await this.readRevision(context, ref));
      if (!content || content.body.subtype !== "document") throw new ResourceOwnerError("not_found", "Knowledge document was not found");
      const section = content.body.sections.find(item => item.id === sectionId);
      if (!section) throw new ResourceOwnerError("not_found", "Knowledge section was not found");
      const page = unwrapResource(await this.#dependencies.files.readRange(context, section.content, range));
      if (!page) throw new ResourceOwnerError("not_found", "Knowledge section source is missing");
      let length = page.bytes.length;
      let text: string | undefined;
      for (let trim = 0; trim <= 3 && length >= 0; trim++, length--) {
        try {
          text = new TextDecoder("utf-8", {
            fatal: true,
            ignoreBOM: true
          }).decode(page.bytes.subarray(0, length));
          break;
        } catch {/* Only a split trailing code point may be deferred. */}
      }
      if (text === undefined || length === 0 && page.offset < page.total_bytes) throw new ResourceOwnerError("validation_failed", "Section offset is not a UTF-8 boundary or the source is invalid");
      const end = page.offset + length;
      return {
        text,
        offset: page.offset,
        total_bytes: page.total_bytes,
        ...(end < page.total_bytes ? {
          next_offset: end
        } : {})
      };
    });
  }
  search(rawContext: ResourceAccessContext, rawRef: ResourceRevisionRef, rawQuery: KnowledgeSearchInput) {
    return resourceOwnerResult(async () => {
      const context = snapshotResourceAccessContext(rawContext);
      const ref = snapshotResourceOwnerInput(rawRef, resourceRevisionRefSchema);
      const query = snapshotResourceOwnerInput(rawQuery, knowledgeSearchInputSchema);
      const content = unwrapResource(await this.readRevision(context, ref));
      if (!content || content.body.subtype !== "document") throw new ResourceOwnerError("not_found", "Knowledge document was not found");
      const current = unwrapResource(await this.get(context, {
        id: ref.id,
        kind: ref.kind,
        scope: ref.scope
      }));
      const status = current?.state.status;
      const eligible = status?.lifecycle === "live" && (status.validation.state === "passed" && sameResourceRevision(status.validation.ref, ref) && status.projection.state === "ready" && sameResourceRevision(status.projection.ref, ref) || status.effective_ref && sameResourceRevision(status.effective_ref, ref));
      if (!eligible) return {
        indexed: false,
        ref,
        offset: 0,
        total_count: 0,
        items: [],
        issues: ["The requested saved revision does not have a ready active index"]
      } satisfies KnowledgeSearchPage;
      return unwrapResource(await this.#dependencies.projections.search(context, {
        ...content,
        body: content.body
      }, query));
    });
  }
}
