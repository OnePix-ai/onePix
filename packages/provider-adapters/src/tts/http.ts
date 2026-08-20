import type {
  ProviderHttpRequestInput,
  ProviderHttpResponse,
} from "../http/contracts.js";

export interface DirectTtsHttpTransport {
  request(
    input: ProviderHttpRequestInput,
    signal: AbortSignal,
  ): Promise<ProviderHttpResponse>;
}
