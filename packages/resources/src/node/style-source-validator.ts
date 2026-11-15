import { createHash } from "node:crypto";
import { sameResourceIdentity, styleSourceRevisionSchema, type StyleSourceBody } from "@onepix/domain";
import {
  requireOwnerScope, snapshotResourceAccessContext, snapshotResourceOwnerInput, readStyleDependencies,
  type ResourceAccessContext, type ResourceAttachmentStore, type ResourceOwnedRevision, type ResourceValidationOutcome, type ResourceOwnerRepository,
} from "@onepix/application";
import { canonicalJson } from "../template-bundle/digest.js";
import { validateStyleSourceBinary } from "./bundle-loader.js";
import { getPackagedStyleFont, readStyleAttachment, type StyleFontLoader } from "./style-font-loader.js";

/** Read-only exact source validation, distinct from actual scene rendering. */
export class StyleSourceValidator {
  readonly #files: ResourceAttachmentStore;
  readonly #fonts: Pick<StyleFontLoader, "load">;
  readonly #styles: Pick<ResourceOwnerRepository<StyleSourceBody>, "readRevision"> | undefined;
  constructor(options: { readonly files: ResourceAttachmentStore; readonly fonts: Pick<StyleFontLoader, "load">; readonly styles?: Pick<ResourceOwnerRepository<StyleSourceBody>, "readRevision"> }) {
    this.#files = options.files;
    this.#fonts = options.fonts;
    this.#styles = options.styles;
  }
  async validate(rawContext: ResourceAccessContext, rawSource: ResourceOwnedRevision<StyleSourceBody>): Promise<ResourceValidationOutcome> {
    try {
      const context = snapshotResourceAccessContext(rawContext);
      const source = snapshotResourceOwnerInput(rawSource, styleSourceRevisionSchema);
      const leaves = source.body.schema_version === 2 && source.body.style_type === "preset"
        ? await readStyleDependencies(context, source, this.#styles ?? { readRevision: async () => { throw new TypeError("Preset validation requires its exact component owner"); } }) : [];
      for (const current of [source, ...leaves]) {
      const source = current;
      const { digest, ...ownerRef } = source.metadata.ref;
      if (ownerRef.kind !== "style") throw new TypeError("Source is not a style revision");
      requireOwnerScope(context, ownerRef.scope);
      if (createHash("sha256").update(canonicalJson({ metadata: { ...source.metadata, ref: ownerRef }, body: source.body })).digest("hex") !== digest) {
        throw new TypeError("Style source content differs from its exact digest");
      }
      const owner = { id: ownerRef.id, kind: ownerRef.kind, scope: ownerRef.scope };
      const body = source.body;
      const fonts = body.schema_version === 1 ? body.rules.fonts
        : body.style_type === "brand" ? body.spec.fonts
        : (body.style_type === "layout" || body.style_type === "preset") && body.spec.title_font
          ? [getPackagedStyleFont(body.spec.title_font)] : [];
      const images = body.schema_version === 1 ? body.guidance.reference_images.map(value => value.file) : body.style_type === "art" ? body.spec.reference_images.map(value => value.file) : body.style_type === "brand" && body.spec.logo ? [body.spec.logo] : [];
      for (const reference of fonts) {
        const font = await this.#fonts.load(context, owner, reference);
        validateStyleSourceBinary(font.media_type, font.bytes);
      }
      for (const reference of images) {
        if (!sameResourceIdentity(reference.owner, owner)) throw new TypeError("Reference image belongs to another style");
        const bytes = await readStyleAttachment(this.#files, context, reference);
        if (createHash("sha256").update(bytes).digest("hex") !== reference.digest) throw new TypeError("Style reference image bytes differ from their exact digest");
        validateStyleSourceBinary(reference.media_type, bytes);
      }
      }
      return { state: "passed", issues: [] };
    } catch (error) {
      return { state: "failed", issues: [error instanceof Error ? error.message.slice(0, 512) : "Style source validation could not read or verify the original files"] };
    }
  }
}
