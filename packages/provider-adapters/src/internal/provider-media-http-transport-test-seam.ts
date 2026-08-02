export interface ProviderMediaHttpTestLimits {
  readonly max_data_url_decoded_bytes: number;
  readonly max_json_body_bytes: number;
}

export type ProviderMediaHttpTransportBodyObserver = (body: Uint8Array) => void;

const mediaLimitsKey = Symbol("providerMediaHttpTransportTestLimits");
const mediaBodyObserverKey = Symbol("providerMediaHttpTransportBodyObserver");

type OptionsWithMediaLimits = {
  readonly [mediaBodyObserverKey]?: ProviderMediaHttpTransportBodyObserver;
  readonly [mediaLimitsKey]?: ProviderMediaHttpTestLimits;
};

export function withProviderMediaHttpTransportBodyObserver<T extends object>(
  options: T,
  observer: ProviderMediaHttpTransportBodyObserver,
): T {
  return Object.defineProperty(cloneOptions(options), mediaBodyObserverKey, {
    enumerable: false,
    value: observer,
  }) as T;
}

export function readProviderMediaHttpTransportBodyObserver(
  options: object,
): ProviderMediaHttpTransportBodyObserver | undefined {
  return (options as OptionsWithMediaLimits)[mediaBodyObserverKey];
}

export function observeProviderMediaHttpTransportBody(
  observer: ProviderMediaHttpTransportBodyObserver | undefined,
  body: Uint8Array,
): void {
  if (observer === undefined) return;
  try {
    observer(body);
  } catch {
    // The non-public observer is diagnostic only and cannot alter transport behavior.
  }
}

export function withProviderMediaHttpTransportTestLimits<T extends object>(
  options: T,
  limits: ProviderMediaHttpTestLimits,
): T {
  return Object.defineProperty(cloneOptions(options), mediaLimitsKey, {
    enumerable: false,
    value: Object.freeze({ ...limits }),
  }) as T;
}

export function readProviderMediaHttpTransportTestLimits(
  options: object,
): ProviderMediaHttpTestLimits | undefined {
  return (options as OptionsWithMediaLimits)[mediaLimitsKey];
}

function cloneOptions<T extends object>(options: T): T {
  return Object.defineProperties(
    {},
    Object.getOwnPropertyDescriptors(options),
  ) as T;
}
