import { assetPublicationIntentSchema, canonicalCreationValue, type AssetPublicationIntentV1 } from "@onepix/application";
import {
  MANAGED_ASSET_ROOT_ID,
  NativeRootAcquisitionUnavailable,
  type AssetPublicationV1,
  type ResourceScope,
} from "@onepix/domain";
import { FileAssetPublicationStore } from "@onepix/persistence";
import type { NativeSourceClient } from "../native-fs-guard/source-client.js";
import { NativeAssetPackageReader, type NativeAssetPackageRoot } from "../utility/assets/package-reader.js";

type RootBinding = AssetPublicationV1["root_binding"];
type BoundRoot = NativeAssetPackageRoot & { readonly binding: RootBinding; readonly relativePrefix: string };

const same = (left: unknown, right: unknown) => canonicalCreationValue(left) === canonicalCreationValue(right);

interface Options {
  readonly root: string;
  readonly tasksRoot: string;
  readonly source: Pick<NativeSourceClient, "root" | "withFile">;
}

/** Opens central packages using their committed managed binding or a retained migration binding. */
export class ManagedAssetStorage {
  readonly packages: NativeAssetPackageReader;
  private readonly publications: FileAssetPublicationStore;

  constructor(private readonly options: Options) {
    this.publications = new FileAssetPublicationStore(options.root);
    this.packages = new NativeAssetPackageReader({
      source: options.source,
      locate: (publication, signal) => this.locate(publication, signal),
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

  async locate(publication: AssetPublicationV1, signal = new AbortController().signal): Promise<BoundRoot> {
    signal.throwIfAborted();
    const state = await this.publications.load(publication.operation_id);
    if (!state?.receipt || !same(state.receipt, publication)) throw Error("asset_publication_identity_conflict");
    const location = await this.publications.loadLocation(publication.version);
    if (publication.root_binding.root_id === MANAGED_ASSET_ROOT_ID && !same(location.binding, publication.root_binding)) {
      throw Error("asset_root_unbound");
    }
    return this.managedRoot(publication.publication_task_id, location.binding, signal);
  }
}
