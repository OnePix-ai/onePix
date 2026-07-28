interface ObservedOrigin {
  readonly addresses: readonly string[];
  readonly origin: string;
}

export interface ProviderHttpTransportSelection {
  readonly kind: "direct" | "proxy";
  readonly proxy?: ObservedOrigin;
  readonly target: ObservedOrigin;
}

export type ProviderHttpTransportTestObserver = (
  selection: ProviderHttpTransportSelection,
) => void;

const observerKey = Symbol("providerHttpTransportTestObserver");

type OptionsWithObserver = {
  readonly [observerKey]?: ProviderHttpTransportTestObserver;
};

export function withProviderHttpTransportTestObserver<T extends object>(
  options: T,
  observer: ProviderHttpTransportTestObserver,
): T {
  return Object.defineProperty({ ...options }, observerKey, {
    enumerable: false,
    value: observer,
  }) as T;
}

export function readProviderHttpTransportTestObserver(
  options: object,
): ProviderHttpTransportTestObserver | undefined {
  return (options as OptionsWithObserver)[observerKey];
}

export function observeProviderHttpTransportSelection(
  observer: ProviderHttpTransportTestObserver | undefined,
  selection: ProviderHttpTransportSelection,
): void {
  if (observer === undefined) return;
  try {
    observer(Object.freeze({
      ...selection,
      ...(selection.proxy === undefined
        ? {}
        : { proxy: freezeOrigin(selection.proxy) }),
      target: freezeOrigin(selection.target),
    }));
  } catch {
    // The non-public observer is diagnostic only and cannot alter transport behavior.
  }
}

function freezeOrigin(origin: ObservedOrigin): ObservedOrigin {
  return Object.freeze({
    addresses: Object.freeze([...origin.addresses]),
    origin: origin.origin,
  });
}
