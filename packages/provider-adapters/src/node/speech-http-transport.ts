import type { DirectTtsHttpTransport } from "../tts/http.js";
import type { ProviderHttpRequestInput } from "../http/contracts.js";
import {
  ProviderHttpTransportRuntime,
  snapshotProviderHttpRequest,
  type ProviderHttpTransportOptions,
} from "./http-transport.js";

export const MAX_PROVIDER_SPEECH_RESPONSE_BODY_BYTES = 64 * 1024 * 1024;

export interface ProviderSpeechHttpBoundary {
  createTransport(options: ProviderHttpTransportOptions): DirectTtsHttpTransport;
}

export function createProviderSpeechHttpBoundary(): ProviderSpeechHttpBoundary {
  return Object.freeze({
    createTransport(options: ProviderHttpTransportOptions): DirectTtsHttpTransport {
      const runtime = new ProviderHttpTransportRuntime(
        options,
        MAX_PROVIDER_SPEECH_RESPONSE_BODY_BYTES,
      );
      return Object.freeze({
        async request(input: ProviderHttpRequestInput, signal: AbortSignal) {
          const snapshot = snapshotProviderHttpRequest(input);
          const body = snapshot.body?.slice();
          const pinned = body === undefined
            ? snapshot
            : Object.freeze({ ...snapshot, body });
          return await runtime.request(
            pinned,
            signal,
            () => body === undefined ? {} : { body },
          );
        },
      });
    },
  });
}
