import type { ProviderBindingCommitGuard, ProviderBindingCommitLeasePort } from "@onepix/persistence";
/** Pure storage-contract fixture; actual cross-process native ownership is tested in node-engine. */
export function storageContractCommitPort(options: { verify?: () => Promise<void>; assertActive?: () => void } = {}): ProviderBindingCommitLeasePort {
  const guard: ProviderBindingCommitGuard = {
    signal: new AbortController().signal,
    verify: options.verify ?? (async () => {}),
    assertActive: options.assertActive ?? (() => {}),
  };
  return { capture: () => guard, withLease: async (_root, _document, original, operation) => operation(original) };
}
