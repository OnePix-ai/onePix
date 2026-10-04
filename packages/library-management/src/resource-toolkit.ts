import { z } from "zod";
import { ResourceOwnerError, resourceCatalogQuerySchema, resourceHistoryPageSchema, resourceOwnerResult, snapshotResourceAccessContext, snapshotResourceOwnerInput, unwrapResource, type ResourceAccessContext, type ResourceAttachmentStore, type ResourceCatalogPort, type ResourceMutationContext, type ResourceOwnedCurrent, type ResourceOwnedVersion } from "@onepix/application";
import { resourceCatalogPageSchema, resourceChangesCursorSchema, resourceChangesPageSchema, resourceDefaultBindingSchema, resourceDefaultSlotSchema, resourceIdSchema, resourceIdentitySchema, resourceRevisionRefSchema, resourceScopeSchema, sha256Schema, styleProfileBodySchema } from "@onepix/domain";
import { skillBundlePathV2Schema } from "@onepix/skills";
import { KnowledgeResourceOwner, knowledgeDocumentBodySchema, knowledgeEvidenceSchema, knowledgeResourceBodySchema, knowledgeSearchCursorSchema, knowledgeSearchInputSchema } from "./knowledge-owner.js";
import { MemoryResourceOwner, memoryResourceBodySchema } from "./memory-owner.js";
import { SkillResourceOwner, skillResourceBodySchema } from "./skill-owner.js";
import { StyleResourceOwner } from "./style-owner.js";
import { ResourceSelectionResolver, resourceSelectionRequestSchema, resolvedResourceSelectionSchema } from "./resource-selection.js";
import { resourceCurrentSummarySchema, resourceHistoryInputSchema, resourceMutationInputSchema, resourceMutationOutcomeSchema, resourceReadInputSchema, resourceReadPageSchema, resourceTextRangeSchema, resourceTextSourcePageSchema, resourceToolResultSchema } from "./resource-toolkit-contracts.js";

export interface ResourceToolkitContext { readonly access: ResourceAccessContext; readonly mutation?: ResourceMutationContext; }
export interface ResourceToolkitOperation<I = unknown, O = unknown> {
  readonly id: string;
  readonly description: string;
  readonly effect: "read" | "mutation";
  readonly inputSchema: z.ZodType<I>;
  readonly outputSchema: z.ZodType<O>;
  execute(input: I, context: ResourceToolkitContext): Promise<O>;
  lookup?(input: I, context: ResourceToolkitContext): Promise<O | undefined>;
}
export interface ResourceToolkit { readonly operations: readonly ResourceToolkitOperation[]; }
type ResourceReadMethods = "get" | "readRevision" | "readVersion" | "history";
export interface ResourceReadToolkitDependencies {
  readonly mode: "read";
  readonly owners: {
    readonly knowledge: Pick<KnowledgeResourceOwner, ResourceReadMethods | "readSection" | "search">;
    readonly memory: Pick<MemoryResourceOwner, ResourceReadMethods>;
    readonly skill: Pick<SkillResourceOwner, ResourceReadMethods>;
    readonly style: Pick<StyleResourceOwner, ResourceReadMethods>;
  };
  readonly catalog: ResourceCatalogPort;
  readonly files: ResourceAttachmentStore;
}
export interface ResourceToolkitDependencies {
  readonly mode?: "full";
  readonly owners: { readonly knowledge: KnowledgeResourceOwner; readonly memory: MemoryResourceOwner; readonly skill: SkillResourceOwner; readonly style: StyleResourceOwner };
  readonly catalog: ResourceCatalogPort;
  readonly files: ResourceAttachmentStore;
}
const index = z.number().int().safe().nonnegative();
const knowledgeRef = resourceRevisionRefSchema.extend({ kind: z.literal("knowledge") });
const skillRef = resourceRevisionRefSchema.extend({ kind: z.literal("skill") });
const searchPage = z.object({ indexed: z.boolean(), ref: knowledgeRef, offset: index, total_count: index, items: z.array(z.object({
  text: z.string().max(16_384), score: z.number().finite(), citation: z.object({ resource_ref: knowledgeRef, section_id: resourceIdSchema, chunk_id: z.string().min(1).max(256), chunk_digest: sha256Schema, source_digest: sha256Schema, interpretation: knowledgeDocumentBodySchema.shape.interpretation, evidence: knowledgeEvidenceSchema, origin: knowledgeDocumentBodySchema.shape.source.shape.origin, usage: knowledgeDocumentBodySchema.shape.source.shape.usage }).strict(),
}).strict()).max(64), next_cursor: knowledgeSearchCursorSchema.optional(), issues: z.array(z.string().max(2_048)).max(32) }).strict();

export function createResourceToolkit(deps: ResourceToolkitDependencies | ResourceReadToolkitDependencies): ResourceToolkit {
  const owners = { ...deps.owners }, catalog = deps.catalog, files = deps.files;
  const mutations = deps.mode === "read" ? undefined : { ...deps.owners };
  const operations: ResourceToolkitOperation[] = [];
  const add = <I, O>(id: string, description: string, inputSchema: z.ZodType<I>, valueSchema: z.ZodType<O>, run: (input: I, context: ResourceToolkitContext) => Promise<O>, effect: "read" | "mutation" = "read", lookup?: (input: I, context: ResourceToolkitContext) => Promise<O | undefined>) => {
    const outputSchema = resourceToolResultSchema(valueSchema);
    const invoke = async (rawInput: unknown, rawContext: ResourceToolkitContext, callback: (input: I, context: ResourceToolkitContext) => Promise<O | undefined>, allowMissing: boolean) => {
        const outcome = await resourceOwnerResult(async () => {
          const input = snapshotResourceOwnerInput(rawInput, inputSchema), access = snapshotResourceAccessContext(rawContext.access);
          const result = await callback(input, { access, ...(rawContext.mutation ? { mutation: { ...snapshotResourceAccessContext(rawContext.mutation), operation_id: rawContext.mutation.operation_id, timestamp: rawContext.mutation.timestamp } } : {}) });
          if (allowMissing && result === undefined) return undefined;
          const parsed = outputSchema.parse({ status: "ok", value: result });
          if (parsed.status !== "ok") throw new ResourceOwnerError("recovery_required", "Invalid resource result");
          return parsed.value;
        });
        if (allowMissing && outcome.status === "ok" && outcome.value === undefined) return undefined;
        // A repository may supply exact refs structurally compatible with ResourceIdentity.
        // The public failure contract carries only the actionable scoped identity.
        return outputSchema.parse(outcome.status === "ok" ? outcome : {
          ...outcome, error: { ...outcome.error, conflicts: outcome.error.conflicts.map(({ id, kind, scope }) => ({ id, kind, scope })) },
        });
      };
    operations.push({ id, description, effect, inputSchema, outputSchema,
      execute: (input, context) => invoke(input, context, run, false),
      ...(lookup ? { lookup: (input: unknown, context: ResourceToolkitContext) => invoke(input, context, lookup, true) } : {}),
    });
  };
  add("resources.list", "Discover styles, knowledge, memory and skills in the permitted scope. Query filters metadata; summaries are not full reads. Follow next_cursor to finish the snapshot.", resourceCatalogQuerySchema, resourceCatalogPageSchema, async (input, ctx) => unwrapResource(await catalog.list(ctx.access, input)));
  add("resources.get", "Read the current metadata and lifecycle/validation/preview status without loading the full body. Use its exact ref with resources.read.", z.object({ identity: resourceIdentitySchema }).strict(), resourceCurrentSummarySchema.nullable(), async (input, ctx) => {
    const current = unwrapResource<ResourceOwnedCurrent<unknown> | undefined>(await owners[input.identity.kind].get(ctx.access, input.identity));
    return current ? { metadata: current.content.metadata, state: current.state } : null;
  });
  add("resources.read", "Read exact-version body JSON in UTF-8 byte pages. Join text pages before JSON parsing. Recorded state describes this version; current_state describes the current head and does not replace the requested version. Follow next_offset for all content.", resourceReadInputSchema, resourceReadPageSchema, async (input, ctx) => {
    const owner = owners[input.ref.kind], version = unwrapResource<ResourceOwnedVersion<unknown> | undefined>(await owner.readVersion(ctx.access, input.ref));
    if (!version) throw new ResourceOwnerError("not_found", "Exact resource version was not found");
    const current = unwrapResource<ResourceOwnedCurrent<unknown> | undefined>(await owner.get(ctx.access, { kind: input.ref.kind, id: input.ref.id, scope: input.ref.scope }));
    const bytes = new TextEncoder().encode(JSON.stringify(version.content.body));
    if (input.offset > bytes.length) throw new ResourceOwnerError("validation_failed", "Offset is beyond this exact resource body");
    const page = utf8Page(bytes.subarray(input.offset, Math.min(input.offset + input.limit, bytes.length)), input.offset, bytes.length);
    return { ...page, format: "json" as const, ref: version.content.metadata.ref, metadata: version.content.metadata, recorded_state: version.recorded_state, current_state: current?.state ?? null };
  });
  add("resources.history", "List the exact saved content versions of one resource, with explicit continuation. Reading history does not activate an old version.", resourceHistoryInputSchema, resourceHistoryPageSchema, async (input, ctx) => unwrapResource(await owners[input.identity.kind].history(ctx.access, input.identity, { limit: input.limit, ...(input.cursor ? { cursor: input.cursor } : {}) })));
  add("resources.changes", "Read committed catalog changes after the acknowledged revision. Follow next_cursor until this snapshot is complete.", z.object({ scope: resourceScopeSchema, after_revision: index, limit: z.number().int().min(1).max(64), cursor: resourceChangesCursorSchema.optional() }).strict(), resourceChangesPageSchema, async (input, ctx) => unwrapResource(await catalog.changes(ctx.access, input)));
  const selections = new ResourceSelectionResolver({ owners, catalog });
  add("resources.resolve", "Resolve an exact effective resource or the current task scope’s default, with permitted global fallback. Purpose creation is the automatic creator-context default for each kind; a null project slot suppresses it. Returns the exact ref and selection source, or null for no choice. This returns no body, grants no Skill permissions and does not mark the resource adopted; use resources.read to inspect its content.", resourceSelectionRequestSchema, resolvedResourceSelectionSchema.nullable(), async (input, ctx) => unwrapResource(await selections.resolve(ctx.access, input)) ?? null);
  add("resources.get-default", "Read an exact default binding for a scope, resource kind and purpose. Purpose creation selects automatic creator context for each kind. A default does not bypass current eligibility checks.", resourceDefaultSlotSchema, resourceDefaultBindingSchema.nullable(), async (input, ctx) => unwrapResource(await catalog.getDefault(ctx.access, input)) ?? null);
  add("resources.knowledge.read-section", "Read the actual exact-version knowledge section, including content beyond the first page. Offsets are UTF-8 bytes. Follow next_offset; reading does not claim adoption.", resourceTextRangeSchema.extend({ ref: knowledgeRef, section_id: resourceIdSchema }).strict(), resourceTextSourcePageSchema, async (input, ctx) => ({ ...unwrapResource(await owners.knowledge.readSection(ctx.access, input.ref, input.section_id, { offset: input.offset, limit: input.limit })), ref: input.ref }));
  add("resources.knowledge.search", "Search an exact knowledge document's derived index and receive source citations. Search hits are excerpts; use read_section for the full original material.", z.object({ ref: knowledgeRef, query: knowledgeSearchInputSchema }).strict(), searchPage, async (input, ctx) => {
    const page = unwrapResource(await owners.knowledge.search(ctx.access, input.ref, input.query));
    return searchPage.parse(page);
  });
  add("resources.skill.read-file", "Read SKILL.md or a named UTF-8 file from the exact skill version. Binary assets are not text. Follow next_offset for the complete file.", resourceTextRangeSchema.extend({ ref: skillRef, path: skillBundlePathV2Schema }).strict(), resourceTextSourcePageSchema, async (input, ctx) => {
    const content = unwrapResource(await owners.skill.readRevision(ctx.access, input.ref));
    if (!content) throw new ResourceOwnerError("not_found", "Exact skill version was not found");
    if (input.path === "SKILL.md") {
      const bytes = new TextEncoder().encode(content.body.markdown);
      if (input.offset > bytes.length) throw new ResourceOwnerError("validation_failed", "Offset is beyond this skill file");
      return { ...utf8Page(bytes.subarray(input.offset, input.offset + input.limit), input.offset, bytes.length), ref: input.ref };
    }
    const file = content.body.files.find(file => file.path === input.path);
    if (!file) throw new ResourceOwnerError("not_found", "File does not belong to this exact skill version");
    if (file.encoding !== "utf8") throw new ResourceOwnerError("unsupported_capability", "Binary skill assets cannot be read as text");
    const page = unwrapResource(await files.readRange(ctx.access, file.ref, { offset: input.offset, limit: input.limit }));
    if (!page) throw new ResourceOwnerError("not_found", "Owned skill file bytes are missing");
    return { ...utf8Page(page.bytes, page.offset, page.total_bytes), ref: input.ref, source: file.ref };
  });
  if (mutations) for (const kind of ["knowledge", "memory", "skill", "style"] as const) {
    const body = { knowledge: knowledgeResourceBodySchema, memory: memoryResourceBodySchema, skill: skillResourceBodySchema, style: styleProfileBodySchema }[kind];
    add(`resources.${kind}.mutate`, `Create, update, clone, trash, restore, validate, enable or set a default ${kind}. System sources are read-only; clone them to a new custom ID. Use purpose creation when setting the automatic creator-context default for this kind; a null slot suppresses automatic selection. Read current revisions before edits. Saved content is separate from validation/preview readiness; pending is not usable.`, resourceMutationInputSchema(kind, body as z.ZodType), resourceMutationOutcomeSchema, async (input, ctx) => {
      if (!ctx.mutation) throw new ResourceOwnerError("scope_denied", "Resource mutation requires original host operation authority");
      return unwrapResource(await mutations[kind].mutate(ctx.mutation, input));
    }, "mutation", async (input, ctx) => {
      if (!ctx.mutation) throw new ResourceOwnerError("scope_denied", "Resource lookup requires original host operation authority");
      return unwrapResource(await mutations[kind].lookupMutation(ctx.mutation, input));
    });
  }
  return Object.freeze({ operations: Object.freeze(operations.map(operation => Object.freeze(operation))) });
}

function utf8Page(bytes: Uint8Array, offset: number, total: number) {
  let length = bytes.length;
  for (let trim = 0; trim <= 3 && length >= 0; trim++, length--) {
    try {
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, length)), end = offset + length;
      if (!length && offset < total) break;
      return { text, offset, total_bytes: total, ...(end < total ? { next_offset: end } : {}) };
    } catch { /* Only a trailing partial code point may be continued on the next page. */ }
  }
  throw new ResourceOwnerError("validation_failed", "Offset is not a UTF-8 boundary or source text is invalid");
}
