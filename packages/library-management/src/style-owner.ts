import { z } from "zod";
import { sameResourceIdentity, styleSourceBodySchema, styleAssetDependencies, type ResourceAttachmentRef, type StyleSourceBody } from "@onepix/domain";
import {
  ResourceOwnerError, TypedResourceOwner, unwrapResource, readStyleDependencies,
  type ResourceAttachmentStore, type ResourceMutationContext,
  type ResourceOwnedRevision, type ResourceProjectionOutcome, type ResourceResult,
  type ResourceValidationOutcome, type TypedResourceOwnerDependencies,
} from "@onepix/application";
import { readOwnedResourceBytes } from "./knowledge-owner.js";

export interface StyleSourceValidationPort {
  /** Read-only source/font validation; successful source checks are not a preview receipt. */
  validate(context: ResourceMutationContext, source: ResourceOwnedRevision<StyleSourceBody>): Promise<ResourceValidationOutcome>;
}
export interface StyleRepresentativeProjectionPort {
  /** Admit/reconcile the original bounded host operation before rendering and publish its exact derived manifest. */
  reconcile(context: ResourceMutationContext, source: ResourceOwnedRevision<StyleSourceBody>): Promise<ResourceResult<ResourceProjectionOutcome>>;
}
export interface StyleResourceOwnerDependencies<T extends StyleSourceBody = StyleSourceBody> extends TypedResourceOwnerDependencies<T> {
  readonly files: ResourceAttachmentStore;
  readonly bytesDigest: { digest(bytes: Uint8Array): Promise<string> };
  readonly validation: StyleSourceValidationPort;
  readonly projections?: StyleRepresentativeProjectionPort;
}

export class StyleResourceOwner<T extends StyleSourceBody = StyleSourceBody> extends TypedResourceOwner<T> {
  constructor(dependencies: StyleResourceOwnerDependencies<T>) {
    super(dependencies, {
      kind: "style", body: styleSourceBodySchema as unknown as z.ZodType<T>, projectionRequired: body => body.schema_version === 1 || body.style_type === "layout" || body.style_type === "brand" || body.style_type === "preset",
      prepare: async (context, identity, body, source) => {
        const copied = new Map<string, ResourceAttachmentRef>();
        const own = async (ref: ResourceAttachmentRef): Promise<ResourceAttachmentRef> => {
          if (sameResourceIdentity(ref.owner, identity)) return ref;
          if (!source || !sameResourceIdentity(ref.owner, source.metadata.ref)) {
            throw new ResourceOwnerError("scope_denied", "Style files must belong to this owner or its exact clone source");
          }
          const key = JSON.stringify(ref);
          const prior = copied.get(key);
          if (prior) return prior;
          const bytes = await readOwnedResourceBytes(dependencies.files, context, ref);
          if (await dependencies.bytesDigest.digest(bytes) !== ref.digest) {
            throw new ResourceOwnerError("recovery_required", "Original style source bytes do not match their exact reference");
          }
          const next = unwrapResource(await dependencies.files.put(context, identity, { media_type: ref.media_type, bytes }));
          copied.set(key, next);
          return next;
        };
        const next = structuredClone(body);
        if (next.schema_version === 1) {
          for (const font of next.rules.fonts) if (font.kind === "attachment") font.file = await own(font.file);
          for (const image of next.guidance.reference_images) image.file = await own(image.file);
        } else if (next.style_type === "brand") {
          for (const font of next.spec.fonts) if (font.kind === "attachment") font.file = await own(font.file);
          if (next.spec.logo) next.spec.logo = await own(next.spec.logo);
        } else if (next.style_type === "art") {
          for (const image of next.spec.reference_images) image.file = await own(image.file);
        } else if (next.style_type === "preset") {
          const ref = { ...identity, revision: 0, digest: "0".repeat(64) };
          await readStyleDependencies(context, { metadata: { schema_version: 1, ref, name: identity.id, summary: "", origin: "user", dependencies: [], applicability: { stages: [], tags: [], languages: [], condition: "" }, created_at: "2026-10-16T00:00:00Z", updated_at: "2026-10-16T00:00:00Z" }, body: next }, dependencies.repository);
        }
        return { body: next, dependencies: styleAssetDependencies(next), ...(next.schema_version === 2 ? { classification: { style_type: next.style_type } } : {}) };
      },
      validate: (context, content) => dependencies.validation.validate(context, content),
      project: async (context, content) => dependencies.projections
        ? unwrapResource(await dependencies.projections.reconcile(context, content))
        : { ref: content.metadata.ref, state: "pending", issues: ["The source is saved, but this host has no durable style preview service"] },
    });
  }
}
