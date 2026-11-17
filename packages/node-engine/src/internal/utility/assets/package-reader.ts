import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  assetEntrySchema,
  assetVersionManifestSchema,
  type AssetPublicationV1,
  type AssetVersionEntryV1,
  type AssetVersionManifestV1,
  type NativeFileIdentity,
} from "@onepix/domain";
import { canonicalCreationValue } from "@onepix/application";
import type { NativeSourceClient, NativeSourceReader } from "../../native-fs-guard/source-client.js";
import { nativeAssetPayloadDigest } from "./publication-owner.js";

export const assetPackageManifestPath = "asset-manifest.v1.json";
type PackageSubject = Pick<AssetPublicationV1, "publication_task_id" | "root_binding" | "version" | "payload_digest">;
type RootBinding = AssetPublicationV1["root_binding"];
type Location = "current" | "candidate";
export interface NativeAssetPackageRoot {
  readonly path: string;
  readonly identity: NativeFileIdentity;
  readonly revision: number;
  readonly binding?: RootBinding;
  readonly relativePrefix?: string;
}

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Only an immutable publication and host-owned root locator determine the physical path. */
export class NativeAssetPackageReader<Publication extends PackageSubject = AssetPublicationV1> {
  constructor(private readonly options: {
    source: Pick<NativeSourceClient, "withFile">;
    locate(publication: Publication, signal: AbortSignal, candidate?: RootBinding): Promise<NativeAssetPackageRoot>;
  }) {}

  private async root(publication: Publication, signal: AbortSignal, binding?: RootBinding, location?: Location) {
    signal.throwIfAborted();
    const root = await this.options.locate(publication, signal, location === "candidate" ? binding : undefined);
    const expected = (location === "current" ? root.binding ?? binding : binding ?? root.binding) ?? publication.root_binding;
    if (root.identity !== expected.identity || root.revision !== expected.revision ||
        root.binding && canonicalCreationValue(root.binding) !== canonicalCreationValue(expected)) {
      throw Error("asset_root_unbound");
    }
    return root;
  }

  private async file<T>(publication: Publication, root: NativeAssetPackageRoot, path: string, maximum: number, signal: AbortSignal, operation: (reader: NativeSourceReader) => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    const task = publication.publication_task_id;
    const relativePath = `${root.relativePrefix ?? `onepix-output/${task}/media/${task}`}/${path}`;
    const handle = await open(join(root.path, relativePath), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      return await this.options.source.withFile({ root: root.path, rootIdentity: root.identity, relativePath, original: handle, maxBytes: maximum, signal }, operation);
    } finally {
      await handle.close();
    }
  }

  private async bytes(reader: NativeSourceReader, maximum: number): Promise<Uint8Array> {
    if (reader.size > maximum) throw Error("asset_stream_required");
    const bytes = new Uint8Array(reader.size);
    let position = 0;
    while (position < bytes.byteLength) {
      const { bytesRead } = await reader.read(bytes, position, Math.min(262144, bytes.byteLength - position), position);
      if (!bytesRead) throw Error("asset_source_truncated");
      position += bytesRead;
    }
    return bytes;
  }

  private async manifest(publication: Publication, root: NativeAssetPackageRoot, signal: AbortSignal) {
    const bytes = await this.file(publication, root, assetPackageManifestPath, 1_000_000, signal, reader => this.bytes(reader, 1_000_000));
    const manifest = assetVersionManifestSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    const canonical = canonicalCreationValue(manifest);
    const { digest, ...identity } = publication.version;
    if (hash(Buffer.from(canonical)) !== digest || !Buffer.from(bytes).equals(Buffer.from(`${canonical}\n`)) ||
        canonicalCreationValue(manifest.asset) !== canonicalCreationValue(identity) || nativeAssetPayloadDigest(manifest) !== publication.payload_digest) {
      throw Error("asset_package_changed");
    }
    return manifest;
  }

  async open(publication: Publication, signal: AbortSignal, binding?: RootBinding) {
    return this.manifest(publication, await this.root(publication, signal, binding), signal);
  }

  private async declared<T>(publication: Publication, root: NativeAssetPackageRoot, raw: AssetVersionEntryV1, signal: AbortSignal, operation: (reader: NativeSourceReader) => Promise<T>): Promise<T> {
    const entry = assetEntrySchema.parse(raw);
    return this.file(publication, root, entry.path, entry.byte_count, signal, reader => {
      if (reader.size !== entry.byte_count || reader.sha256 !== entry.digest) throw Error("asset_package_changed");
      return operation(reader);
    });
  }

  async withEntry<T>(publication: Publication, entry: AssetVersionEntryV1, operation: (reader: NativeSourceReader) => Promise<T>, signal: AbortSignal) {
    const root = await this.root(publication, signal);
    const manifest = await this.manifest(publication, root, signal);
    const selected = manifest.entries.find(row => row.id === entry.id);
    if (canonicalCreationValue(selected) !== canonicalCreationValue(entry)) throw Error("asset_entry_not_declared");
    return this.declared(publication, root, entry, signal, operation);
  }

  readEntry(publication: Publication, entry: AssetVersionEntryV1, signal: AbortSignal) {
    return this.withEntry(publication, entry, reader => this.bytes(reader, 16 * 1024 * 1024), signal);
  }

  async verifyPublication(publication: Publication, signal: AbortSignal, binding?: RootBinding, location?: Location): Promise<void> {
    const root = await this.root(publication, signal, binding, location);
    const manifest = await this.manifest(publication, root, signal);
    for (const entry of manifest.entries) {
      await this.declared(publication, root, entry, signal, async () => undefined);
    }
  }

  /** A retained manifest lets migration verify surviving bytes before any write. */
  async missingStagedFiles(publication: Publication, manifest: AssetVersionManifestV1, signal: AbortSignal): Promise<string[]> {
    const root = await this.root(publication, signal);
    const missing: string[] = [];
    const check = async (path: string, verify: () => Promise<unknown>) => {
      try {
        await verify();
      } catch (error) {
        if ((error as NodeJS.ErrnoException | null)?.code !== "ENOENT") throw error;
        missing.push(path);
      }
    };
    await check(assetPackageManifestPath, () => this.manifest(publication, root, signal));
    for (const entry of manifest.entries) {
      await check(entry.path, () => this.declared(publication, root, entry, signal, async () => undefined));
    }
    return missing;
  }
}
