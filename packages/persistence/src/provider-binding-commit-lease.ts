/** Trusted Node assembly supplies the original owner and a short native document lease. */
export interface ProviderBindingCommitGuard {
  readonly signal: AbortSignal;
  verify(): Promise<void>;
  assertActive(): void;
}
export type ProviderBindingDocument = "direct-media-task-bindings" | "workflow-task-bindings";
export interface ProviderBindingCommitLeasePort {
  /** Capture before the persistence operation's first await. */
  capture(): ProviderBindingCommitGuard;
  withLease<T>(
    tasksRoot: string,
    document: ProviderBindingDocument,
    original: ProviderBindingCommitGuard,
    operation: (guard: ProviderBindingCommitGuard) => Promise<T>,
  ): Promise<T>;
}
