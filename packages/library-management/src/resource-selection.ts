import { z } from "zod";
import { canonicalCreationValue, ResourceOwnerError, requireOwnerScope, resourceOwnerResult, snapshotResourceAccessContext, snapshotResourceOwnerInput, unwrapResource, type ResourceAccessContext, type ResourceCatalogPort, type ResourceOwnerRepository } from "@onepix/application";
import { resourceDefaultBindingSchema, resourceDefaultSlotSchema, resourceIdSchema, resourceKindSchema, resourceRevisionRefSchema, resourceStateSchema, sameResourceIdentity, sameResourceRevision, type ResourceDefaultSlot, type ResourceIdentity, type ResourceRevisionRef } from "@onepix/domain";

/** Product policy: each kind’s creation-purpose default supplies automatic creator context. */
export const CREATION_RESOURCE_DEFAULT_PURPOSE = "creation";

export const resourceSelectionRequestSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("exact"), ref: resourceRevisionRefSchema }).strict(),
  z.object({ kind: z.literal("default"), resource_kind: resourceKindSchema, purpose: resourceIdSchema }).strict(),
]);
export const resolvedResourceSelectionSchema = z.object({
  ref: resourceRevisionRefSchema,
  from: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("exact") }).strict(),
    z.object({ kind: z.literal("default"), binding: resourceDefaultBindingSchema }).strict(),
  ]),
}).strict().refine(value => value.from.kind === "exact" || value.from.binding.target !== null && sameResourceRevision(value.ref, value.from.binding.target), "Selection differs from its original default binding");
export type ResourceSelectionRequest = z.infer<typeof resourceSelectionRequestSchema>;
export type ResolvedResourceSelection = z.infer<typeof resolvedResourceSelectionSchema>;
export const resourceSelectionObservationSchema = z.object({
  selection: resolvedResourceSelectionSchema.optional(),
  observations: z.array(z.object({slot:resourceDefaultSlotSchema,binding:resourceDefaultBindingSchema.optional()}).strict()).max(2),
  automatic_context_suppressed: z.boolean(),
}).strict();
export type ResourceSelectionObservation = z.infer<typeof resourceSelectionObservationSchema>;
export interface ResourceSelectionResolverOptions {
  readonly catalog: Pick<ResourceCatalogPort, "getDefault">;
  readonly owners: Partial<Record<ResourceIdentity["kind"], Pick<ResourceOwnerRepository<unknown>, "get">>>;
}
const same = (left: unknown, right: unknown) => canonicalCreationValue(left) === canonicalCreationValue(right);

/** Resolve a choice at a safe boundary; content adoption and Skill invocation grants remain separate. */
export class ResourceSelectionResolver {
  readonly #catalog: ResourceSelectionResolverOptions["catalog"];
  readonly #owners: ResourceSelectionResolverOptions["owners"];
  constructor(options: ResourceSelectionResolverOptions) {
    this.#catalog = options.catalog;
    this.#owners = { ...options.owners };
  }
  /** Pure selection observation; readiness effects belong to an authenticated host admission. */
  observe(rawContext: ResourceAccessContext, rawRequest: unknown) {
    return resourceOwnerResult(async () => {
      const context = snapshotResourceAccessContext(rawContext);
      const request = snapshotResourceOwnerInput(rawRequest, resourceSelectionRequestSchema);
      const observations: ResourceSelectionObservation["observations"] = [];
      let selection: ResolvedResourceSelection | undefined;
      let automatic_context_suppressed = false;
      if (request.kind === "exact") {
        requireOwnerScope(context, request.ref.scope);
        selection = { ref: request.ref, from: { kind: "exact" } };
      } else {
        const slot = resourceDefaultSlotSchema.parse({ scope: context.task_scope, kind: request.resource_kind, purpose: request.purpose });
        let binding = await this.#default(context, slot);
        observations.push({ slot, ...(binding ? {binding} : {}) });
        if (!binding && slot.scope.kind === "project" && context.allow_global) {
          const globalSlot = { ...slot, scope: { kind: "global" as const } };
          binding = await this.#default(context, globalSlot);
          observations.push({ slot: globalSlot, ...(binding ? {binding} : {}) });
        }
        automatic_context_suppressed = binding?.target === null;
        if (binding?.target) selection = { ref: binding.target, from: { kind: "default", binding } };
      }
      return snapshotResourceOwnerInput({ ...(selection ? {selection} : {}), observations, automatic_context_suppressed }, resourceSelectionObservationSchema);
    });
  }
  recheck(rawContext: ResourceAccessContext, rawObservation: ResourceSelectionObservation) {
    return resourceOwnerResult(async () => {
      const context = snapshotResourceAccessContext(rawContext);
      const observed = snapshotResourceOwnerInput(rawObservation, resourceSelectionObservationSchema);
      for (const entry of observed.observations) {
        if (!same(await this.#default(context, entry.slot), entry.binding)) throw new ResourceOwnerError("revision_conflict", "Resource default changed during selection; read it again");
      }
    });
  }
  resolve(rawContext: ResourceAccessContext, rawRequest: unknown) {
    return resourceOwnerResult(async () => {
      const context = snapshotResourceAccessContext(rawContext);
      const observed = unwrapResource(await this.observe(context, rawRequest));
      if (observed.selection) await this.#effective(context, observed.selection.ref);
      unwrapResource(await this.recheck(context, observed));
      if (!observed.selection) return undefined;
      await this.#effective(context, observed.selection.ref);
      return snapshotResourceOwnerInput(observed.selection, resolvedResourceSelectionSchema);
    });
  }
  async #default(context: ResourceAccessContext, slot: ResourceDefaultSlot) {
    requireOwnerScope(context, slot.scope);
    const raw = unwrapResource(await this.#catalog.getDefault(context, slot));
    if (raw === undefined) return undefined;
    const binding = snapshotResourceOwnerInput(raw, resourceDefaultBindingSchema);
    if (!same(resourceDefaultSlotSchema.parse({ kind: binding.kind, scope: binding.scope, purpose: binding.purpose }), slot)) throw new ResourceOwnerError("validation_failed", "Default owner returned another slot");
    return binding;
  }
  async #effective(context: ResourceAccessContext, ref: ResourceRevisionRef) {
    requireOwnerScope(context, ref.scope);
    const owner = this.#owners[ref.kind];
    if (!owner) throw new ResourceOwnerError("unsupported_capability", "This resource owner is unavailable");
    const current = unwrapResource(await owner.get(context, { id: ref.id, kind: ref.kind, scope: ref.scope }));
    if (!current) throw new ResourceOwnerError("not_found", "Selected resource is unavailable");
    const state = snapshotResourceOwnerInput(current.state, resourceStateSchema);
    if (!sameResourceIdentity(state.ref, ref) || state.status.lifecycle !== "live" || !state.status.requested_enabled || !state.status.effective_ref || !sameResourceRevision(state.status.effective_ref, ref)) throw new ResourceOwnerError("revision_conflict", "Selected exact resource is no longer live and effective");
  }
}
