import { z } from "zod";
import { ResourceOwnerError, requireOwnerScope, resourceCatalogQuerySchema, resourceOwnerResult, snapshotResourceAccessContext, snapshotResourceOwnerInput, unwrapResource, type ResourceAccessContext } from "@onepix/application";
import { creationResourceReadRequestSchema, creationResourceSourcePageSchema, resourceCatalogPageSchema, resourceIdSchema, resourceRevisionRefSchema, sameResourceRevision } from "@onepix/domain";
import { skillBundlePathV2Schema } from "@onepix/skills";
import { resourceReadInputSchema, resourceReadPageSchema, resourceTextRangeSchema, resourceTextSourcePageSchema, resourceToolResultSchema } from "./resource-toolkit-contracts.js";
import { resourceSelectionRequestSchema, resolvedResourceSelectionSchema } from "./resource-selection.js";
import type { ResourceToolkit, ResourceToolkitOperation } from "./resource-toolkit.js";

export interface CreationResourceSourceReaderOptions {
  readonly toolkit: ResourceToolkit;
  /** Trusted host implementation: SHA256 of the supplied exact bytes, not canonical JSON. */
  readonly bytesDigest: { digest(bytes: Uint8Array): Promise<string> };
}
const required = ["resources.list", "resources.resolve", "resources.read", "resources.knowledge.read-section", "resources.skill.read-file"] as const;
type OperationId = typeof required[number];
const knowledgeInput = resourceTextRangeSchema.extend({ ref: resourceRevisionRefSchema.extend({ kind: z.literal("knowledge") }), section_id: resourceIdSchema }).strict();
const skillInput = resourceTextRangeSchema.extend({ ref: resourceRevisionRefSchema.extend({ kind: z.literal("skill") }), path: skillBundlePathV2Schema }).strict();

/** Reads the existing owners through their toolkit. Historical reads do not reselect current heads. */
export class CreationResourceSourceReader {
  readonly #operations: ReadonlyMap<OperationId, ResourceToolkitOperation["execute"]>;
  readonly #digest: CreationResourceSourceReaderOptions["bytesDigest"]["digest"];
  constructor(options: CreationResourceSourceReaderOptions) {
    const operations = new Map<OperationId, ResourceToolkitOperation["execute"]>();
    for (const id of required) {
      const matches = options.toolkit.operations.filter(operation => operation.id === id);
      if (matches.length !== 1 || matches[0]!.effect !== "read") throw new ResourceOwnerError("validation_failed", `Resource source requires exactly one read operation: ${id}`);
      operations.set(id, matches[0]!.execute.bind(matches[0]!));
    }
    this.#operations = operations;
    this.#digest = options.bytesDigest.digest.bind(options.bytesDigest);
  }
  discover(rawContext: ResourceAccessContext, rawRequest: unknown) {
    return resourceOwnerResult(async () => {
      const context = snapshotResourceAccessContext(rawContext), request = snapshotResourceOwnerInput(rawRequest, resourceCatalogQuerySchema);
      const page = await this.#call("resources.list", context, request, resourceCatalogQuerySchema, resourceCatalogPageSchema);
      if (page.items.length > request.limit) throw new ResourceOwnerError("validation_failed", "Discovery exceeded the requested page size");
      return page;
    });
  }
  select(rawContext: ResourceAccessContext, rawRequest: unknown) {
    return resourceOwnerResult(async () => {
      const context = snapshotResourceAccessContext(rawContext), request = snapshotResourceOwnerInput(rawRequest, resourceSelectionRequestSchema);
      const selected = await this.#call("resources.resolve", context, request, resourceSelectionRequestSchema, resolvedResourceSelectionSchema.nullable());
      if (selected) {
        requireOwnerScope(context, selected.ref.scope);
        if (selected.from.kind !== request.kind || request.kind === "exact" && !sameResourceRevision(selected.ref, request.ref) || request.kind === "default" && (selected.ref.kind !== request.resource_kind || selected.from.kind !== "default" || selected.from.binding.purpose !== request.purpose)) throw new ResourceOwnerError("validation_failed", "Selection differs from the requested choice");
      } else if (request.kind === "exact") throw new ResourceOwnerError("validation_failed", "An exact selection cannot return no choice");
      return selected;
    });
  }
  read(rawContext: ResourceAccessContext, rawRequest: unknown) {
    return resourceOwnerResult(async () => {
      const context = snapshotResourceAccessContext(rawContext), request = snapshotResourceOwnerInput(rawRequest, creationResourceReadRequestSchema);
      requireOwnerScope(context, request.ref.scope);
      const range = { ref: request.ref, offset: request.offset, limit: request.limit };
      const page = request.source.kind === "body"
        ? await this.#call("resources.read", context, range, resourceReadInputSchema, resourceReadPageSchema)
        : request.source.kind === "knowledge_section"
          ? await this.#call("resources.knowledge.read-section", context, { ...range, section_id: request.source.section_id }, knowledgeInput, resourceTextSourcePageSchema)
          : await this.#call("resources.skill.read-file", context, { ...range, path: request.source.path }, skillInput, resourceTextSourcePageSchema);
      const bytes = new TextEncoder().encode(page.text);
      if (!sameResourceRevision(page.ref, request.ref) || page.offset !== request.offset || bytes.byteLength > request.limit) throw new ResourceOwnerError("validation_failed", "Resource source page differs from the requested ref or byte range");
      if ("metadata" in page && (!sameResourceRevision(page.metadata.ref, request.ref) || !sameResourceRevision(page.recorded_state.ref, request.ref))) throw new ResourceOwnerError("validation_failed", "Body metadata differs from the exact resource version");
      return snapshotResourceOwnerInput({
        schema_version: 1, ref: request.ref, source: request.source, text: page.text,
        offset: page.offset, total_bytes: page.total_bytes, ...(page.next_offset === undefined ? {} : { next_offset: page.next_offset }),
        format: request.source.kind === "body" ? "json" : "text", ...("source" in page && page.source ? { attachment_ref: page.source } : {}),
        page_digest: await this.#digest(bytes), completeness: page.offset === 0 && bytes.byteLength === page.total_bytes ? "whole" : "partial",
      }, creationResourceSourcePageSchema);
    });
  }
  async #call<I, O>(id: OperationId, context: ResourceAccessContext, request: unknown, input: z.ZodType<I>, output: z.ZodType<O>): Promise<O> {
    const result = await this.#operations.get(id)!(snapshotResourceOwnerInput(request, input), { access: snapshotResourceAccessContext(context) });
    return unwrapResource(snapshotResourceOwnerInput(result, resourceToolResultSchema(output)));
  }
}
