import { createHash } from "node:crypto";
import {
  MAX_RESOURCE_ATTACHMENT_BYTES,
  resourceIdentitySchema,
  sameResourceIdentity,
  styleFontReferenceSchema,
  type PackagedStyleFontId,
  type ResourceAttachmentRef,
  type ResourceIdentity,
  type StyleFontReference,
} from "@onepix/domain";
import {
  ResourceOwnerError,
  requireOwnerScope,
  snapshotResourceAccessContext,
  snapshotResourceOwnerInput,
  unwrapResource,
  type ResourceAccessContext,
  type ResourceAttachmentStore,
} from "@onepix/application";
import { openPinnedFile, pinResourcesRoot } from "./blob-store.js";

// These exact shipped bytes are recorded in resources/fonts/LICENSE.json.
const packagedFonts = {
  "noto-sans": {
    file: "noto-sans-variable.woff2", family: "onePix Sans",
    digest: "086bfcad0e112af1c9ac0cdea1744dfb11dfdda61906ceee1b32439437096add",
  },
  "noto-sans-sc": {
    file: "noto-sans-sc-variable.woff2", family: "onePix Sans SC",
    digest: "a5822f9d6ef83d113dd94741221c16ba7a321f63033a02bd164968188995d547",
  },
  "smiley-sans": {
    file: "smiley-sans.woff2", family: "Smiley Sans",
    digest: "731f22973349404b15a88a99ef3b5dd4104c0965c23b7e485c1f11e84fea99e2",
  },
  "zcool-kuaile": {
    file: "zcool-kuaile.woff2", family: "ZCOOL KuaiLe",
    digest: "6ab9163b6c004a636f56502a4916e5eab8941a6bb2e0036f03a34ff3c01383ae",
  },
  "lxgw-marker-gothic": {
    file: "lxgw-marker-gothic.woff2", family: "LXGW Marker Gothic",
    digest: "47869970f544116d958e5676b3c57eddbff1b00e96c08094485865006c5bbc54",
  },
  "zhuque-fangsong": {
    file: "zhuque-fangsong.woff2", family: "Zhuque Fangsong",
    digest: "523214d6c0617313d100b47548c471674dd4ebd42a5e5ca47f7442bcd146f101",
  },
  "ma-shan-zheng": {
    file: "ma-shan-zheng.woff2", family: "Ma Shan Zheng",
    digest: "98567ac9b8e28dd941e6fdd3a3115888fa7b6e4c718b3fb4e485d54a472e84cf",
  },
} as const satisfies Record<PackagedStyleFontId, { file: string; family: string; digest: string }>;

export function getPackagedStyleFont(id: PackagedStyleFontId): Extract<StyleFontReference, { kind: "packaged" }> {
  return { kind: "packaged", id, digest: packagedFonts[id].digest };
}

export interface LoadedStyleFont {
  readonly family: string;
  readonly bytes: Uint8Array;
  readonly digest: string;
  readonly media_type: "font/woff" | "font/woff2";
  readonly license: "OFL-1.1" | "unspecified";
}

interface PackagedFontSnapshot {
  active: boolean;
  readonly fonts: Map<string, LoadedStyleFont>;
}

/** Loads exact source bytes. Bundle/font parsing and real glyph/layout rendering still follow. */
export class StyleFontLoader {
  readonly #root: string;
  readonly #files: ResourceAttachmentStore;
  constructor(options: { readonly packagedRoot: string; readonly files: ResourceAttachmentStore }) {
    this.#root = pinResourcesRoot(options.packagedRoot);
    this.#files = options.files;
  }

  /** One initialization may share verified package bytes; later tasks still read live sources. */
  async withPackagedSnapshot<T>(use: (fonts: Pick<StyleFontLoader, "load">) => Promise<T>): Promise<T> {
    const snapshot: PackagedFontSnapshot = { active: true, fonts: new Map() };
    try {
      return await use({ load: (context, owner, font, signal) => this.#load(context, owner, font, signal, snapshot) });
    } finally {
      snapshot.active = false;
      snapshot.fonts.clear();
    }
  }

  async load(rawContext: ResourceAccessContext, rawOwner: ResourceIdentity, rawFont: StyleFontReference, signal?: AbortSignal): Promise<LoadedStyleFont> {
    return this.#load(rawContext, rawOwner, rawFont, signal);
  }

  async #load(rawContext: ResourceAccessContext, rawOwner: ResourceIdentity, rawFont: StyleFontReference, signal?: AbortSignal, snapshot?: PackagedFontSnapshot): Promise<LoadedStyleFont> {
    if (snapshot && !snapshot.active) throw new Error("Packaged font snapshot is closed");
    const context = snapshotResourceAccessContext(rawContext);
    const owner = snapshotResourceOwnerInput(rawOwner, resourceIdentitySchema);
    const font = snapshotResourceOwnerInput(rawFont, styleFontReferenceSchema);
    signal?.throwIfAborted();
    if (owner.kind !== "style") throw new ResourceOwnerError("validation_failed", "Font resolution requires a style identity");
    requireOwnerScope(context, owner.scope);
    if (font.kind === "packaged") {
      const source = packagedFonts[font.id];
      if (font.digest !== source.digest) throw new ResourceOwnerError("validation_failed", "Packaged font digest does not match the protected source");
      const key = JSON.stringify(font);
      const verified = snapshot?.fonts.get(key);
      if (verified) return { ...verified, bytes: new Uint8Array(verified.bytes) };
      const opened = await openPinnedFile(this.#root, ["fonts", source.file], MAX_RESOURCE_ATTACHMENT_BYTES, undefined, signal);
      let loaded: LoadedStyleFont;
      try {
        if (opened.sha256 !== source.digest) throw new ResourceOwnerError("recovery_required", "Packaged font bytes differ from their pinned source");
        signal?.throwIfAborted();
        loaded = { family: source.family, bytes: opened.bytes, digest: opened.sha256, media_type: "font/woff2", license: "OFL-1.1" };
      } finally { await opened.close(); }
      signal?.throwIfAborted();
      if (snapshot) {
        if (!snapshot.active) throw new Error("Packaged font snapshot is closed");
        snapshot.fonts.set(key, { ...loaded, bytes: new Uint8Array(loaded.bytes) });
      }
      return loaded;
    }
    if (!sameResourceIdentity(owner, font.file.owner)) throw new ResourceOwnerError("scope_denied", "Custom font bytes must belong to this style");
    const bytes = await readStyleAttachment(this.#files, context, font.file, signal);
    if (snapshot && !snapshot.active) throw new Error("Packaged font snapshot is closed");
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== font.file.digest) throw new ResourceOwnerError("recovery_required", "Custom font bytes do not match the pinned attachment");
    return { family: font.family, bytes, digest, media_type: font.file.media_type as "font/woff" | "font/woff2", license: "unspecified" };
  }

}

export async function readStyleAttachment(files: ResourceAttachmentStore, context: ResourceAccessContext, ref: ResourceAttachmentRef, signal?: AbortSignal): Promise<Uint8Array> {
    const bytes = new Uint8Array(ref.byte_length);
    let offset = 0;
    while (offset < bytes.length) {
      signal?.throwIfAborted();
      const range = unwrapResource(await files.readRange(context, ref, { offset, limit: 65_536 }));
      if (!range) throw new ResourceOwnerError("not_found", "Custom style font is missing");
      if (range.offset !== offset || range.total_bytes !== bytes.length || range.bytes.length === 0 || range.bytes.length > Math.min(65_536, bytes.length - offset)) throw new ResourceOwnerError("recovery_required", "Custom font byte range is inconsistent");
      bytes.set(range.bytes, offset);
      offset += range.bytes.length;
      if (range.next_offset !== (offset < bytes.length ? offset : undefined)) throw new ResourceOwnerError("recovery_required", "Custom font continuation does not match its source");
    }
    signal?.throwIfAborted();
    return bytes;
}
