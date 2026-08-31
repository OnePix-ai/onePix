import type {
  WebSearchPort,
  WebSearchRequestV1,
  WebSearchResultPageV1,
} from "@onepix/research";

import { ExternalSearchError } from "./external-search-common.js";

export interface SearchDispatcherConnector extends WebSearchPort {
  readonly id: string;
}

const retryable = new Set(["network", "rate_limited", "timeout", "upstream"]);

export class SearchDispatcher implements WebSearchPort {
  readonly #connectors: readonly SearchDispatcherConnector[];

  constructor(connectors: readonly SearchDispatcherConnector[]) {
    if (connectors.length === 0) throw new Error("Search dispatcher requires a connector");
    this.#connectors = Object.freeze([...connectors]);
  }

  async search(
    request: WebSearchRequestV1,
    signal: AbortSignal,
  ): Promise<WebSearchResultPageV1> {
    for (const [index, connector] of this.#connectors.entries()) {
      try {
        return await connector.search(request, signal);
      } catch (error) {
        if (
          !(error instanceof ExternalSearchError) ||
          !retryable.has(error.code) ||
          index === this.#connectors.length - 1
        ) throw error;
      }
    }
    throw new ExternalSearchError("upstream");
  }
}
