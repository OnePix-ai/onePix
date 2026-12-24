/** Independent prerequisites. No owner may use a partially verified host. */
export async function initializeHostInputs<Resources, Media, Template>(input: {
  signal: AbortSignal;
  resources(signal: AbortSignal): Promise<Resources>;
  media(): Promise<Media>;
  templates(signal: AbortSignal): Promise<Template>;
}) {
  input.signal.throwIfAborted();
  const stop = new AbortController();
  const signal = AbortSignal.any([input.signal, stop.signal]);
  const tasks = [
    Promise.resolve().then(() => input.resources(signal)),
    Promise.resolve().then(() => input.media()),
    Promise.resolve().then(() => input.templates(signal)),
  ] as const;
  try {
    const verified = await Promise.all(tasks);
    signal.throwIfAborted();
    return verified;
  } catch (error) {
    const reason = signal.aborted ? signal.reason : error;
    stop.abort(reason);
    // File reads and publication batches can still own handles. FFmpeg probes
    // have their own finite deadlines. Join all three before disposing owners.
    await Promise.allSettled(tasks);
    throw reason;
  }
}
