/** Test-only waits for original producer promises. Callers must first stop external ingress. */
export class CleanupProducerTracker {
  readonly #pending = new Set<Promise<void>>();

  get pendingCount(): number {
    return this.#pending.size;
  }

  track<T>(original: Promise<T>): Promise<T> {
    let observed!: Promise<void>;
    observed = original.then(
      () => { this.#pending.delete(observed); },
      () => { this.#pending.delete(observed); },
    );
    this.#pending.add(observed);
    return original;
  }

  async waitForQuiescence(): Promise<void> {
    while (this.#pending.size > 0) {
      await Promise.all([...this.#pending]);
    }
  }
}

/** Both fixture hooks retain the same original stop, including a held or rejected stop. */
export function retainCleanupOriginalShutdown(original: () => Promise<void>): () => Promise<void> {
  let pending: Promise<void> | undefined;
  return () => pending ??= original();
}
