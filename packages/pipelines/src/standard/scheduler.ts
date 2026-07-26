const maximumConcurrency = 8;

export interface OrderedMapOptions {
  readonly onComplete: (
    completed: number,
    total: number,
  ) => Promise<void> | void;
  readonly signal: AbortSignal;
}

function assertLimit(limit: number): void {
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > maximumConcurrency
  ) {
    throw new TypeError("Invalid concurrency limit");
  }
}

export async function orderedMapBounded<Input, Output>(
  inputs: readonly Input[],
  limit: number,
  worker: (
    input: Input,
    index: number,
    signal: AbortSignal,
  ) => Promise<Output>,
  options: OrderedMapOptions,
): Promise<readonly Output[]> {
  assertLimit(limit);
  const child = new AbortController();
  const signal = AbortSignal.any([options.signal, child.signal]);
  const results = new Array<Output>(inputs.length);
  let cursor = 0;
  let completed = 0;
  let failed = false;
  let firstFailure: unknown;

  const take = (): number | undefined =>
    signal.aborted || failed || cursor >= inputs.length
      ? undefined
      : cursor++;

  const runner = async (): Promise<void> => {
    for (let index = take(); index !== undefined; index = take()) {
      try {
        results[index] = await worker(inputs[index]!, index, signal);
        completed += 1;
        await options.onComplete(completed, inputs.length);
      } catch (error) {
        if (!failed) {
          failed = true;
          firstFailure = error;
          child.abort(error);
        }
      }
    }
  };

  await Promise.all(
    Array.from(
      { length: Math.min(limit, inputs.length) },
      () => runner(),
    ),
  );
  if (failed) throw firstFailure;
  options.signal.throwIfAborted();
  return Object.freeze(results);
}
