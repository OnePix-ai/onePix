import { sameResourceIdentity, styleProfileBodySchema, type ResourceAttachmentRef, type StyleProfileBody } from "@onepix/domain";
import {
  ResourceOwnerError, TypedResourceOwner, unwrapResource,
  type ResourceAttachmentStore, type ResourceMutationContext,
  type ResourceOwnedRevision, type ResourceProjectionOutcome, type ResourceResult,
  type ResourceValidationOutcome, type TypedResourceOwnerDependencies,
} from "@onepix/application";
import { readOwnedResourceBytes } from "./knowledge-owner.js";

export interface StyleSourceValidationPort {
  /** Read-only source/font validation; successful source checks are not a preview receipt. */
  validate(context: ResourceMutationContext, source: ResourceOwnedRevision<StyleProfileBody>): Promise<ResourceValidationOutcome>;
}
export interface StyleRepresentativeProjectionPort {
  /** Admit/reconcile the original bounded host operation before rendering and publish its exact derived manifest. */
  reconcile(context: ResourceMutationContext, source: ResourceOwnedRevision<StyleProfileBody>): Promise<ResourceResult<ResourceProjectionOutcome>>;
}
export interface StyleResourceOwnerDependencies extends TypedResourceOwnerDependencies<StyleProfileBody> {
  readonly files: ResourceAttachmentStore;
  readonly bytesDigest: { digest(bytes: Uint8Array): Promise<string> };
  readonly validation: StyleSourceValidationPort;
  readonly projections?: StyleRepresentativeProjectionPort;
}

export class StyleResourceOwner extends TypedResourceOwner<StyleProfileBody> {
  constructor(dependencies: StyleResourceOwnerDependencies) {
    super(dependencies, {
      kind: "style", body: styleProfileBodySchema, projectionRequired: () => true,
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
        const fonts: StyleProfileBody["rules"]["fonts"] = [];
        for (const font of body.rules.fonts) fonts.push(font.kind === "packaged" ? font : { ...font, file: await own(font.file) });
        const references: StyleProfileBody["guidance"]["reference_images"] = [];
        for (const image of body.guidance.reference_images) references.push({ ...image, file: await own(image.file) });
        return { body: { ...body, rules: { ...body.rules, fonts }, guidance: { ...body.guidance, reference_images: references } }, dependencies: [] };
      },
      validate: (context, content) => dependencies.validation.validate(context, content),
      project: async (context, content) => dependencies.projections
        ? unwrapResource(await dependencies.projections.reconcile(context, content))
        : { ref: content.metadata.ref, state: "pending", issues: ["The source is saved, but this host has no durable style preview service"] },
    });
  }
}
