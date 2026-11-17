import { assetPublicationIntentSchema, canonicalCreationValue, type AssetPublicationIntentV1 } from "@onepix/application";
import {
  MANAGED_ASSET_ROOT_ID,
  NativeRootAcquisitionUnavailable,
  type AssetPublicationV1,
  type ResourceScope,
} from "@onepix/domain";
import { FileAssetPublicationStore, type FsArtifactStore } from "@onepix/persistence";
import type { NativeSourceClient, NativeSourceReader } from "../native-fs-guard/source-client.js";
import { assetPackageManifestPath, NativeAssetPackageReader, type NativeAssetPackageRoot } from "../utility/assets/package-reader.js";
import { assertManagedPayloadPaths, nativeAssetPayloadSpecifications } from "../utility/assets/publication-owner.js";

type RootBinding = AssetPublicationV1["root_binding"];
type BoundRoot = NativeAssetPackageRoot & { readonly binding: RootBinding; readonly relativePrefix: string };

const same = (left: unknown, right: unknown) => canonicalCreationValue(left) === canonicalCreationValue(right);

interface Options {
  readonly root: string;
  readonly tasksRoot: string;
  readonly source: Pick<NativeSourceClient, "root" | "withFile">;
  readonly artifacts: Pick<FsArtifactStore, "restoreMissingStream">;
  locateLegacy?(publication: AssetPublicationV1, signal: AbortSignal, binding: RootBinding): Promise<NativeAssetPackageRoot>;
}

/** The retained publication is immutable. Only its physical location changes on migration. */
export class ManagedAssetStorage {
  readonly packages: NativeAssetPackageReader;
  private readonly publications: FileAssetPublicationStore;

  constructor(private readonly options: Options) {
    this.publications = new FileAssetPublicationStore(options.root);
    this.packages = new NativeAssetPackageReader({
      source: options.source,
      locate: (publication, signal, candidate) => this.locate(publication, signal, candidate),
    });
  }

  async binding(scope: ResourceScope, signal = new AbortController().signal): Promise<RootBinding> {
    const identity = await this.rootIdentity(signal);
    return { scope, root_id: MANAGED_ASSET_ROOT_ID, identity, revision: 0 };
  }

  private async managedRoot(taskId: string, binding: RootBinding, signal: AbortSignal): Promise<BoundRoot> {
    if (binding.root_id !== MANAGED_ASSET_ROOT_ID || binding.revision !== 0) throw Error("asset_root_unbound");
    const identity = await this.rootIdentity(signal, binding.identity);
    return { path: this.options.tasksRoot, identity, revision: 0, binding, relativePrefix: taskId };
  }

  private async rootIdentity(signal: AbortSignal, expected?: RootBinding["identity"]) {
    signal.throwIfAborted();
    try {
      const identity = await this.options.source.root(this.options.tasksRoot, expected);
      if (expected !== undefined && identity !== expected) throw Error("asset_root_unbound");
      signal.throwIfAborted();
      return identity;
    } catch (error) {
      signal.throwIfAborted();
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (error instanceof NativeRootAcquisitionUnavailable || code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") {
        throw Error("asset_root_unbound", { cause: error });
      }
      throw error;
    }
  }

  async verifyStaged(raw: AssetPublicationIntentV1, signal: AbortSignal): Promise<void> {
    const intent = assetPublicationIntentSchema.parse(raw);
    const root = await this.managedRoot(intent.publication_task_id, intent.root_binding, signal);
    await new NativeAssetPackageReader<AssetPublicationIntentV1>({ source: this.options.source, locate: async () => root })
      .verifyPublication(intent, signal);
  }

  async migrateRetained(signal: AbortSignal): Promise<number> {
    signal.throwIfAborted();
    let unavailable = 0;
    for (const publication of await this.publications.listLegacyPublications()) {
      try {
        await this.locate(publication, signal);
      } catch (error) {
        // Keep any unavailable closure at its original location for later verification.
        signal.throwIfAborted();
        if (!(error instanceof Error) || error.message !== "asset_deleted") unavailable += 1;
      }
    }
    signal.throwIfAborted();
    return unavailable;
  }

  async locate(publication: AssetPublicationV1, signal = new AbortController().signal, candidate?: RootBinding): Promise<BoundRoot> {
    signal.throwIfAborted();
    const state = await this.publications.load(publication.operation_id);
    if (!state?.receipt || !same(state.receipt, publication)) throw Error("asset_publication_identity_conflict");
    const location = await this.publications.loadLocation(publication.version);
    if (publication.root_binding.root_id === MANAGED_ASSET_ROOT_ID && !same(location.binding, publication.root_binding)) {
      throw Error("asset_root_unbound");
    }
    if (location.binding.root_id === MANAGED_ASSET_ROOT_ID) {
      if (candidate && !same(candidate, location.binding)) throw Error("asset_root_unbound");
      return this.managedRoot(publication.publication_task_id, location.binding, signal);
    }

    return this.publications.withLocationMigration(publication.version, async () => {
      signal.throwIfAborted();
      const current = await this.publications.loadLocation(publication.version);
      if (current.binding.root_id === MANAGED_ASSET_ROOT_ID) {
        if (candidate && !same(candidate, current.binding)) throw Error("asset_root_unbound");
        return this.managedRoot(publication.publication_task_id, current.binding, signal);
      }

      assertManagedPayloadPaths(state.intent.manifest);
      const binding = await this.binding(publication.version.scope, signal);
      if (candidate && !same(candidate, binding)) throw Error("asset_root_unbound");
      const root: BoundRoot = { path: this.options.tasksRoot, identity: binding.identity, revision: 0, binding, relativePrefix: publication.publication_task_id };
      const staged = new NativeAssetPackageReader({ source: this.options.source, locate: async () => root });
      const missing = await staged.missingStagedFiles(publication, state.intent.manifest, signal);
      if (missing.length) await this.restore(publication, state.intent.manifest, current.binding, missing, signal);

      await this.publications.commitLocation(publication.version, current.revision, binding, async () => {
        await staged.verifyPublication(publication, signal);
        signal.throwIfAborted();
      });
      return root;
    });
  }

  private async restore(publication: AssetPublicationV1, manifest: AssetPublicationIntentV1["manifest"], binding: RootBinding, missing: readonly string[], signal: AbortSignal): Promise<void> {
    if (!this.options.locateLegacy) throw Error("asset_root_unbound");
    const root = await this.options.locateLegacy(publication, signal, binding);
    const observedBinding = { ...binding, revision: root.revision };
    if (root.identity !== binding.identity || root.binding && !same(root.binding, observedBinding)) throw Error("asset_root_unbound");
    const legacy = new NativeAssetPackageReader({ source: this.options.source, locate: async () => ({ ...root, binding: observedBinding }) });
    await legacy.verifyPublication(publication, signal);

    const specs = nativeAssetPayloadSpecifications(manifest);
    const admit = async () => signal.throwIfAborted();
    for (const path of missing) {
      const spec = specs.find(item => item.relative_path === path)!;
      const entry = manifest.entries.find(item => item.path === path);
      const store = (chunks: AsyncIterable<Uint8Array>) => this.options.artifacts.restoreMissingStream({
        task_id: publication.publication_task_id,
        path,
        kind: entry?.metadata.kind ?? "manifest",
        size: spec.byte_count,
        sha256: spec.sha256,
        chunks,
        admit,
      });
      if (path === assetPackageManifestPath) {
        const bytes = Buffer.from(`${canonicalCreationValue(manifest)}\n`);
        await store((async function* () {
          for (let offset = 0; offset < bytes.length; offset += 262144) yield bytes.subarray(offset, offset + 262144);
        })());
      } else {
        await legacy.withEntry(publication, entry!, reader => store(assetChunks(reader, signal)), signal);
      }
    }
  }
}

async function* assetChunks(reader: NativeSourceReader, signal: AbortSignal) {
  for (let position = 0; position < reader.size;) {
    signal.throwIfAborted();
    const buffer = new Uint8Array(Math.min(262144, reader.size - position));
    const { bytesRead } = await reader.read(buffer, 0, buffer.length, position);
    if (!bytesRead) throw Error("asset_source_truncated");
    position += bytesRead;
    yield buffer.subarray(0, bytesRead);
  }
  await reader.verify();
}
