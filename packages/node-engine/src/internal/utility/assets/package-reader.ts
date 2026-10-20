import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { assetEntrySchema, assetVersionManifestSchema, type AssetPublicationV1, type AssetVersionEntryV1, type NativeFileIdentity } from "@onepix/domain";
import { canonicalCreationValue } from "@onepix/application";
import type { NativeSourceClient, NativeSourceReader } from "../../native-fs-guard/source-client.js";
import { nativeAssetPayloadDigest } from "./publication-owner.js";
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
/** Only an immutable publication and host-owned root locator determine the physical path. */
export class NativeAssetPackageReader {
 constructor(private readonly options: { source: Pick<NativeSourceClient, "withFile">; locate(publication: AssetPublicationV1): Promise<{ path: string; identity: NativeFileIdentity; revision: number; binding?: AssetPublicationV1["root_binding"] }> }) {}
 private async file<T>(publication: AssetPublicationV1, path: string, maximum: number, signal: AbortSignal, operation: (reader: NativeSourceReader) => Promise<T>, binding?: AssetPublicationV1["root_binding"]): Promise<T> {
  signal.throwIfAborted(); const root = await this.options.locate(publication);
  const expected = binding ?? root.binding ?? publication.root_binding;
  if (root.identity !== expected.identity || root.revision !== expected.revision) throw Error("asset_root_unbound");
  const relativePath = `onepix-output/${publication.publication_task_id}/media/${publication.publication_task_id}/${path}`;
  const handle = await open(join(root.path, relativePath), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try { return await this.options.source.withFile({ root: root.path, rootIdentity: root.identity, relativePath, original: handle, maxBytes: maximum, signal }, operation); }
  finally { await handle.close(); }
 }
 private async bytes(reader: NativeSourceReader, maximum: number): Promise<Uint8Array> {
  if (reader.size > maximum) throw Error("asset_stream_required");
  const bytes = new Uint8Array(reader.size); let position = 0;
  while (position < bytes.byteLength) { const { bytesRead } = await reader.read(bytes, position, Math.min(262144, bytes.byteLength - position), position); if (!bytesRead) throw Error("asset_source_truncated"); position += bytesRead; }
  return bytes;
 }
 async open(publication: AssetPublicationV1, signal: AbortSignal, binding?: AssetPublicationV1["root_binding"]) {
  const bytes = await this.file(publication, "asset-manifest.v1.json", 1_000_000, signal, reader => this.bytes(reader, 1_000_000), binding);
  const manifest = assetVersionManifestSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  const canonical = new TextEncoder().encode(canonicalCreationValue(manifest));
  if (hash(canonical) !== publication.version.digest || hash(bytes) !== hash(new TextEncoder().encode(`${canonicalCreationValue(manifest)}\n`)) || canonicalCreationValue(manifest.asset) !== canonicalCreationValue({ scope: publication.version.scope, asset_id: publication.version.asset_id, revision: publication.version.revision }) || nativeAssetPayloadDigest(manifest) !== publication.payload_digest) throw Error("asset_package_changed");
  return manifest;
 }
 private async declared<T>(publication: AssetPublicationV1, raw: AssetVersionEntryV1, signal: AbortSignal, operation: (reader: NativeSourceReader) => Promise<T>, binding?: AssetPublicationV1["root_binding"]): Promise<T> {
  const entry = assetEntrySchema.parse(raw);
  return this.file(publication, entry.path, entry.byte_count, signal, async reader => {
   if (reader.size !== entry.byte_count || reader.sha256 !== entry.digest) throw Error("asset_package_changed");
   return operation(reader);
  }, binding);
 }
 async withEntry<T>(publication:AssetPublicationV1,entry:AssetVersionEntryV1,operation:(reader:NativeSourceReader)=>Promise<T>,signal:AbortSignal){
  const manifest=await this.open(publication,signal),selected=manifest.entries.find(row=>row.id===entry.id);
  if(canonicalCreationValue(selected)!==canonicalCreationValue(entry))throw Error("asset_entry_not_declared");
  return this.declared(publication,entry,signal,operation);
 }
 async readEntry(publication: AssetPublicationV1, entry: AssetVersionEntryV1, signal: AbortSignal) {
  const manifest = await this.open(publication, signal), selected = manifest.entries.find(row => row.id === entry.id);
  if (canonicalCreationValue(selected) !== canonicalCreationValue(entry)) throw Error("asset_entry_not_declared");
  return this.declared(publication, entry, signal, reader => this.bytes(reader, 16 * 1024 * 1024));
 }
 async verifyPublication(publication: AssetPublicationV1, signal: AbortSignal, binding?: AssetPublicationV1["root_binding"]): Promise<void> {
  const manifest = await this.open(publication, signal, binding);
  for (const entry of manifest.entries) await this.declared(publication, entry, signal, async () => undefined, binding);
 }
}
