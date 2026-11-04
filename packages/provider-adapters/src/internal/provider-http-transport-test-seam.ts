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

export interface ProviderHttpTransportRequestObservation {
  readonly idempotent: boolean;
  readonly method: "DELETE" | "GET" | "POST" | "PUT";
}

export type ProviderHttpTransportRequestObserver = (
  request: ProviderHttpTransportRequestObservation,
) => void;

export type ProviderHttpTransportRequestExecutor =
  typeof import("undici").request;

const observerKey = Symbol("providerHttpTransportTestObserver");
const requestObserverKey = Symbol("providerHttpTransportRequestObserver");
const requestExecutorKey = Symbol("providerHttpTransportRequestExecutor");

type OptionsWithObserver = {
  readonly [observerKey]?: ProviderHttpTransportTestObserver;
  readonly [requestExecutorKey]?: ProviderHttpTransportRequestExecutor;
  readonly [requestObserverKey]?: ProviderHttpTransportRequestObserver;
};

export function withProviderHttpTransportTestObserver<T extends object>(
  options: T,
  observer: ProviderHttpTransportTestObserver,
): T {
  return Object.defineProperty(cloneOptions(options), observerKey, {
    enumerable: false,
    value: observer,
  }) as T;
}

export function readProviderHttpTransportTestObserver(
  options: object,
): ProviderHttpTransportTestObserver | undefined {
  return (options as OptionsWithObserver)[observerKey];
}

export function withProviderHttpTransportRequestObserver<T extends object>(
  options: T,
  observer: ProviderHttpTransportRequestObserver,
): T {
  return Object.defineProperty(cloneOptions(options), requestObserverKey, {
    enumerable: false,
    value: observer,
  }) as T;
}

export function readProviderHttpTransportRequestObserver(
  options: object,
): ProviderHttpTransportRequestObserver | undefined {
  return (options as OptionsWithObserver)[requestObserverKey];
}

export function withProviderHttpTransportRequestExecutor<T extends object>(
  options: T,
  executor: ProviderHttpTransportRequestExecutor,
): T {
  return Object.defineProperty(cloneOptions(options), requestExecutorKey, {
    enumerable: false,
    value: executor,
  }) as T;
}

export function readProviderHttpTransportRequestExecutor(
  options: object,
): ProviderHttpTransportRequestExecutor | undefined {
  return (options as OptionsWithObserver)[requestExecutorKey];
}

export function observeProviderHttpTransportRequest(
  observer: ProviderHttpTransportRequestObserver | undefined,
  request: ProviderHttpTransportRequestObservation,
): void {
  if (observer === undefined) return;
  try {
    observer(Object.freeze({ ...request }));
  } catch {
    // The non-public observer is diagnostic only and cannot alter transport behavior.
  }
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

function cloneOptions<T extends object>(options: T): T {
  return Object.defineProperties(
    {},
    Object.getOwnPropertyDescriptors(options),
  ) as T;
}
