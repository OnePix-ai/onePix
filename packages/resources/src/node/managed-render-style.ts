import { ImmutableTemplateBundleLoader, type LoadedTemplateBundle } from "./bundle-loader.js";

const managedBundleIdPattern = /^onepix\.[1-9][0-9]*x[1-9][0-9]*\.user-[a-z0-9]{26}$/u;
const stylePlaneBundleIdPattern = /^onepix\.[1-9][0-9]*x[1-9][0-9]*\.style-[a-f0-9]{64}$/u;

/** Exact immutable historical and current plane reads; never an active discovery catalog. */
export class CompositeTemplateBundleLoader {
  readonly #managed: ImmutableTemplateBundleLoader;
  readonly #packaged: ImmutableTemplateBundleLoader;

  constructor(packagedResourcesRoot: string, managedResourcesRoot: string) {
    this.#packaged = new ImmutableTemplateBundleLoader(packagedResourcesRoot);
    this.#managed = new ImmutableTemplateBundleLoader(managedResourcesRoot);
  }

  load(
    bundleId: string,
    version: string,
    digest: string,
    signal?: AbortSignal,
  ): Promise<LoadedTemplateBundle> {
    return (managedBundleIdPattern.test(bundleId) || stylePlaneBundleIdPattern.test(bundleId) ? this.#managed : this.#packaged)
      .load(bundleId, version, digest, signal);
  }
}

