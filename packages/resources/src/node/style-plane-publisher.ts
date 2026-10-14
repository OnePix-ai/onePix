import { createHash } from "node:crypto";
import { templateBundleRefSchema, type TemplateBundleRef } from "@onepix/domain";
import { canonicalJson, computeTemplateBundleDigest } from "../template-bundle/digest.js";
import { parseTemplateManifest } from "../template-bundle/schema.js";
import { ImmutableTemplateBundleLoader } from "./bundle-loader.js";
import { MAX_TEMPLATE_BLOB_BYTES, MAX_TEMPLATE_MANIFEST_BYTES, pinResourcesRoot, publishPinnedFile } from "./blob-store.js";
import type { PreparedStyleTextPlane } from "./style-profile-compiler.js";

export class StylePlanePublisher {
  readonly #root: string;
  constructor(root: string) { this.#root = pinResourcesRoot(root); }

  async publish(plane: PreparedStyleTextPlane, signal?: AbortSignal): Promise<TemplateBundleRef> {
    signal?.throwIfAborted();
    const manifest = parseTemplateManifest(plane.manifest);
    if (!/^onepix\.[1-9][0-9]*x[1-9][0-9]*\.style-[a-f0-9]{64}$/u.test(manifest.id) ||
        manifest.files.length !== plane.files.length || manifest.files.length > 16) {
      throw new TypeError("Invalid controlled style plane inventory");
    }
    const files: Array<{ sha256: string; bytes: Uint8Array }> = [];
    let total = 0;
    for (const record of manifest.files) {
      const candidates = plane.files.filter(file => file.record.path === record.path);
      if (candidates.length !== 1 || canonicalJson(candidates[0]!.record) !== canonicalJson(record)) {
        throw new TypeError("Style plane file inventory differs from its manifest");
      }
      const source = candidates[0]!.bytes;
      if (!(source instanceof Uint8Array) || source.byteLength !== record.size || source.byteLength > MAX_TEMPLATE_BLOB_BYTES) {
        throw new TypeError("Style plane file exceeds its declared byte boundary");
      }
      total += source.byteLength;
      if (total > 96 * 1024 * 1024) throw new TypeError("Style plane exceeds the bundle byte boundary");
      const bytes = new Uint8Array(source);
      if (createHash("sha256").update(bytes).digest("hex") !== record.sha256) throw new TypeError("Style plane bytes do not match their digest");
      files.push({ sha256: record.sha256, bytes });
    }
    const manifestBytes = new TextEncoder().encode(`${canonicalJson(manifest)}\n`);
    if (manifestBytes.length > MAX_TEMPLATE_MANIFEST_BYTES || await computeTemplateBundleDigest(manifest) !== manifest.digest) {
      throw new TypeError("Style plane manifest digest or size is invalid");
    }
    // The already validated inventory is bounded to 16 immutable blobs. Drain every
    // original publication before refusing or exposing its dependent manifest.
    const publications = await Promise.allSettled(files.map(file =>
      publishPinnedFile(this.#root, ["templates", "blobs", "sha256", file.sha256.slice(0, 2), file.sha256], file.bytes, MAX_TEMPLATE_BLOB_BYTES, signal)
    ));
    signal?.throwIfAborted();
    for (const publication of publications) if (publication.status === "rejected") throw publication.reason;
    await publishPinnedFile(this.#root, ["templates", "builtin", manifest.id, manifest.version, manifest.digest, "manifest.json"], manifestBytes, MAX_TEMPLATE_MANIFEST_BYTES, signal);
    // Real HTML/CSS dependencies and full WOFF/WOFF2 structure are checked here.
    await new ImmutableTemplateBundleLoader(this.#root).load(manifest.id, manifest.version, manifest.digest, signal);
    signal?.throwIfAborted();
    return templateBundleRefSchema.parse({ id: manifest.id, version: manifest.version, digest: manifest.digest });
  }
}
