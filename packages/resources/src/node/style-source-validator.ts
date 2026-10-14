import { createHash } from "node:crypto";
import { z } from "zod";
import { resourceRevisionMetadataSchema, sameResourceIdentity, styleProfileBodySchema, type StyleProfileBody } from "@onepix/domain";
import {
  requireOwnerScope, ResourceOwnerError, snapshotResourceAccessContext, snapshotResourceOwnerInput,
  type ResourceAccessContext, type ResourceAttachmentStore, type ResourceOwnedRevision, type ResourceValidationOutcome,
} from "@onepix/application";
import { canonicalJson } from "../template-bundle/digest.js";
import { validateStyleSourceBinary } from "./bundle-loader.js";
import { readStyleAttachment, type StyleFontLoader } from "./style-font-loader.js";

/** Read-only exact source validation, distinct from actual scene rendering. */
export class StyleSourceValidator {
  readonly #files: ResourceAttachmentStore;
  readonly #fonts: StyleFontLoader;
  constructor(options: { readonly files: ResourceAttachmentStore; readonly fonts: StyleFontLoader }) {
    this.#files = options.files;
    this.#fonts = options.fonts;
  }
  async validate(rawContext: ResourceAccessContext, rawSource: ResourceOwnedRevision<StyleProfileBody>): Promise<ResourceValidationOutcome> {
    try {
      const context = snapshotResourceAccessContext(rawContext);
      const source = snapshotResourceOwnerInput(rawSource, z.object({ metadata: resourceRevisionMetadataSchema, body: styleProfileBodySchema }).strict());
      const { digest, ...ownerRef } = source.metadata.ref;
      if (ownerRef.kind !== "style") throw new TypeError("Source is not a style revision");
      requireOwnerScope(context, ownerRef.scope);
      if (createHash("sha256").update(canonicalJson({ metadata: { ...source.metadata, ref: ownerRef }, body: source.body })).digest("hex") !== digest) {
        throw new TypeError("Style source content differs from its exact digest");
      }
      const owner = { id: ownerRef.id, kind: ownerRef.kind, scope: ownerRef.scope };
      for (const reference of source.body.rules.fonts) {
        const font = await this.#fonts.load(context, owner, reference);
        validateStyleSourceBinary(font.media_type, font.bytes);
      }
      for (const reference of source.body.guidance.reference_images) {
        if (!sameResourceIdentity(reference.file.owner, owner)) throw new TypeError("Reference image belongs to another style");
        const bytes = await readStyleAttachment(this.#files, context, reference.file);
        if (createHash("sha256").update(bytes).digest("hex") !== reference.file.digest) throw new TypeError("Style reference image bytes differ from their exact digest");
        validateStyleSourceBinary(reference.file.media_type, bytes);
      }
      return { state: "passed", issues: [] };
    } catch (error) {
      return { state: "failed", issues: [error instanceof ResourceOwnerError || error instanceof TypeError ? error.message : "Style source validation could not read or verify the original files"] };
    }
  }
}
