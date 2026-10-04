import { z } from "zod";
import { resourceIdSchema, resourceRevisionRefSchema, sha256Schema, taskSessionIdSchema, taskSessionEventIdSchema, sameResourceScope, sameResourceRevision, type ResourceScope, type ResourceRevisionRef } from "@onepix/domain";
import { ResourceOwnerError, TypedResourceOwner, canonicalCreationValue, resourceRevisionPublicationSchema, requireOwnerScope, unwrapResource, type ResourceAccessContext, type ResourceRevisionPublicationPort, type TypedResourceOwnerDependencies } from "@onepix/application";
const text = (limit: number) => z.string().trim().min(1).max(limit).refine(value => new TextEncoder().encode(value).byteLength <= limit);
export const memoryMessageEvidenceSchema = z.object({
  kind: z.literal("user_message"),
  task_session_id: taskSessionIdSchema,
  event_id: taskSessionEventIdSchema,
  digest: sha256Schema,
  excerpt: text(4_096)
}).strict();
const evidenceSchema = z.discriminatedUnion("kind", [memoryMessageEvidenceSchema, z.object({
  kind: z.literal("user_edit"),
  source_ref: resourceRevisionRefSchema.refine(ref => ref.kind === "memory", "User edits require an exact memory revision").optional()
}).strict(), z.object({
  kind: z.literal("inference"),
  rationale: text(2_048)
}).strict()]);
export const memoryResourceBodySchema = z.object({
  schema_version: z.literal(1),
  preference_key: resourceIdSchema,
  content: text(8_192),
  basis: z.enum(["explicit", "inferred"]),
  evidence: z.array(evidenceSchema).min(1).max(32),
  merged_sources: z.array(resourceRevisionRefSchema).max(16)
}).strict().superRefine((value, ctx) => {
  if (value.merged_sources.some(ref => ref.kind !== "memory")) ctx.addIssue({
    code: "custom",
    path: ["merged_sources"],
    message: "Memory can merge only exact memory revisions"
  });
  if (new Set(value.merged_sources.map(ref => JSON.stringify(ref))).size !== value.merged_sources.length) ctx.addIssue({
    code: "custom",
    path: ["merged_sources"],
    message: "Duplicate merge source"
  });
});
export type MemoryResourceBody = z.infer<typeof memoryResourceBodySchema>;
export type MemoryMessageEvidence = z.infer<typeof memoryMessageEvidenceSchema>;
export interface MemoryEvidencePort {
  /** The host resolves the original user event and its supported stable preference. */
  resolve(context: ResourceAccessContext, source: MemoryMessageEvidence): Promise<{
    readonly speaker: "user" | "assistant";
    readonly text: string;
    readonly task_session_id: string;
    readonly event_id: string;
    readonly digest: string;
    readonly scope: ResourceScope;
    readonly preference?: {
      /** Literal original preferences need no host-invented semantic key. */
      readonly key?: string;
      readonly content: string;
    };
  } | undefined>;
}
export interface MemoryResourceOwnerDependencies extends TypedResourceOwnerDependencies<MemoryResourceBody> {
  readonly evidence: MemoryEvidencePort;
  /** Original committed writers; unavailable hosts cannot confirm direct user edits. */
  readonly publications?: ResourceRevisionPublicationPort;
}
export class MemoryResourceOwner extends TypedResourceOwner<MemoryResourceBody> {
  constructor(dependencies: MemoryResourceOwnerDependencies) {
    super(dependencies, {
      kind: "memory",
      body: memoryResourceBodySchema,
      projectionRequired: () => false,
      prepare: async (context, identity, body, original) => {
        const pin = (entry: MemoryResourceBody["evidence"][number], ref: ResourceRevisionRef) => entry.kind === "user_edit" && !entry.source_ref ? { ...entry, source_ref: ref } : entry;
        // Includes same-identity historical restoration. Ordinary updates have no source,
        // so they cannot silently inherit a user's confirmation from metadata.origin.
        const evidence = original ? body.evidence.map(entry => pin(entry, original.metadata.ref)) : [...body.evidence];
        for (const source of body.merged_sources) {
          requireOwnerScope(context, source.scope);
          if (source.scope.kind !== "global" && !sameResourceScope(source.scope, identity.scope)) throw new ResourceOwnerError("scope_denied", "Memory cannot retain another project's private evidence");
          const content = unwrapResource(await dependencies.repository.readRevision(context, source));
          if (!content) throw new ResourceOwnerError("not_found", "Exact merge source was not found");
          evidence.push(...content.body.evidence.map(entry => pin(entry, source)));
        }
        const unique = [...new Map(evidence.map(entry => [JSON.stringify(entry), entry])).values()];
        const parsed = memoryResourceBodySchema.safeParse({
          ...body,
          evidence: unique
        });
        if (!parsed.success) throw new ResourceOwnerError("validation_failed", "Merged memory exceeds the supported evidence boundary; split the preference");
        for (const entry of parsed.data.evidence) {
          if (entry.kind === "user_edit" && entry.source_ref) {
            requireOwnerScope(context, entry.source_ref.scope);
            if (entry.source_ref.scope.kind !== "global" && !sameResourceScope(entry.source_ref.scope, identity.scope)) throw new ResourceOwnerError("scope_denied", "Memory cannot retain another project's private user edit");
          }
          if (entry.kind !== "user_message") continue;
          const message = await dependencies.evidence.resolve(context, entry);
          if (!message) continue;
          requireOwnerScope(context, message.scope);
          if (message.scope.kind !== "global" && !sameResourceScope(message.scope, identity.scope)) throw new ResourceOwnerError("scope_denied", "Memory evidence belongs to another private project scope");
        }
        return {
          body: parsed.data,
          dependencies: [...new Map([...body.merged_sources, ...parsed.data.evidence.flatMap(entry => entry.kind === "user_edit" && entry.source_ref ? [entry.source_ref] : [])].map(ref => [canonicalCreationValue(ref), ref])).values()]
        };
      },
      validate: async (context, content) => {
        const body = content.body;
        if (body.basis === "inferred") return {
          state: "pending",
          issues: ["Inferred memory is saved as a candidate until stable supporting evidence is available"]
        };
        const messages = body.evidence.filter(entry => entry.kind === "user_message");
        const edits = body.evidence.filter(entry => entry.kind === "user_edit");
        if (!messages.length && !edits.length) return {
          state: "pending",
          issues: ["No original user preference evidence is available"]
        };
        let supported = false;
        for (const evidence of messages) {
          const source = await dependencies.evidence.resolve(context, evidence);
          if (!source || source.speaker !== "user" || source.task_session_id !== evidence.task_session_id || source.event_id !== evidence.event_id || source.digest !== evidence.digest || !source.text.includes(evidence.excerpt)) return {
            state: "failed",
            issues: ["The cited original user message could not be verified"]
          };
          requireOwnerScope(context, source.scope);
          if (source.scope.kind !== "global" && !sameResourceScope(source.scope, content.metadata.ref.scope)) return {
            state: "failed",
            issues: ["A project-private preference cannot be published into another scope"]
          };
          supported ||= source.preference !== undefined && (source.preference.key === undefined || source.preference.key === body.preference_key) && source.preference.content === body.content;
        }
        let publicationUnavailable = false;
        for (const evidence of edits) {
          const ref = evidence.source_ref ?? content.metadata.ref;
          try {
            requireOwnerScope(context, ref.scope);
            if (ref.scope.kind !== "global" && !sameResourceScope(ref.scope, content.metadata.ref.scope)) return { state: "failed", issues: ["A project-private user edit cannot be published into another scope"] };
            const source = evidence.source_ref ? unwrapResource(await dependencies.repository.readRevision(context, ref)) : content;
            if (!source || !sameResourceRevision(source.metadata.ref, ref) || source.body.basis !== "explicit" || source.body.preference_key !== body.preference_key || source.body.content !== body.content || !source.body.evidence.some(entry => entry.kind === "user_edit" && !entry.source_ref)) return { state: "failed", issues: ["The original direct user edit does not confirm this exact preference key and content"] };
            if (!dependencies.publications) { publicationUnavailable = true; continue; }
            const publication = resourceRevisionPublicationSchema.safeParse(unwrapResource(await dependencies.publications.readPublication(context, ref)));
            if (!publication.success || publication.data.actor !== "user" || !sameResourceRevision(publication.data.ref, ref)) return { state: "failed", issues: ["The exact memory revision was not originally published by the user"] };
            supported = true;
          } catch {
            return { state: "failed", issues: ["The original direct user edit or its publication could not be verified"] };
          }
        }
        if (publicationUnavailable) return { state: "pending", issues: ["Original user-edit publication verification is unavailable on this host"] };
        return supported ? {
          state: "passed",
          issues: []
        } : {
          state: "pending",
          issues: ["The source message is present, but this stable preference has not been established"]
        };
      }
    });
  }
}
