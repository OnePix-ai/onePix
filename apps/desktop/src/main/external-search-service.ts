import {
  searchConnectorIdSchema,
  searchConnectorTestResultSchema,
  type SearchConnectorFailureCode,
  type SearchConnectorId,
  type SearchConnectorSettingsViewV1,
  type SearchConnectorTestResultV1,
} from "@onepix/contracts";
import {
  ExaSearchAdapter,
  ExternalSearchError,
  SearchDispatcher,
  TavilySearchAdapter,
  type ExternalSearchClock,
  type ExternalSearchTransport,
  type SearchDispatcherConnector,
} from "@onepix/provider-adapters";
import type {
  WebSearchPort,
  WebSearchRequestV1,
  WebSearchResultPageV1,
} from "@onepix/research";

interface ExternalSearchSettingsPort {
  get(): Promise<SearchConnectorSettingsViewV1>;
  resolveCredential(id: SearchConnectorId): Promise<string>;
}

export interface ExternalSearchServiceDependencies {
  readonly clock: ExternalSearchClock;
  readonly settings: ExternalSearchSettingsPort;
  readonly transport: ExternalSearchTransport;
}

export class ExternalSearchService implements WebSearchPort {
  constructor(private readonly dependencies: ExternalSearchServiceDependencies) {}

  async availableConnectors(): Promise<readonly SearchConnectorId[]> {
    const view = await this.dependencies.settings.get();
    return view.connectors
      .filter(({ configured, enabled }) => configured && enabled)
      .sort((left, right) =>
        Number(right.primary) - Number(left.primary) || left.id.localeCompare(right.id)
      )
      .map(({ id }) => id);
  }

  async search(
    request: WebSearchRequestV1,
    signal: AbortSignal,
  ): Promise<WebSearchResultPageV1> {
    const available = await this.availableConnectors();
    return this.searchAdmitted(available, request, signal);
  }

  async searchAdmitted(
    admitted: readonly SearchConnectorId[],
    request: WebSearchRequestV1,
    signal: AbortSignal,
  ): Promise<WebSearchResultPageV1> {
    const available = new Set(await this.availableConnectors());
    const connectors = admitted
      .map((id) => searchConnectorIdSchema.parse(id))
      .filter((id, index, values) => available.has(id) && values.indexOf(id) === index)
      .map((id) => this.#connector(id));
    if (connectors.length === 0) throw new Error("External search is unavailable");
    return new SearchDispatcher(connectors).search(request, signal);
  }

  async test(rawId: SearchConnectorId): Promise<SearchConnectorTestResultV1> {
    const id = searchConnectorIdSchema.parse(rawId);
    try {
      await this.#connector(id).search({
        max_results: 1,
        query: "onePix",
        safe_search: "strict",
        schema_version: 1,
      }, AbortSignal.timeout(15_000));
      return searchConnectorTestResultSchema.parse({
        connector_id: id,
        schema_version: 1,
        status: "connected",
      });
    } catch (error) {
      return searchConnectorTestResultSchema.parse({
        connector_id: id,
        error_code: publicFailureCode(error),
        schema_version: 1,
        status: "failed",
      });
    }
  }

  #connector(id: SearchConnectorId): SearchDispatcherConnector {
    const dependencies = {
      clock: this.dependencies.clock,
      credential: () => this.dependencies.settings.resolveCredential(id),
      transport: this.dependencies.transport,
    };
    const search = id === "exa"
      ? new ExaSearchAdapter(dependencies)
      : new TavilySearchAdapter(dependencies);
    return Object.freeze({
      id,
      search: (request: WebSearchRequestV1, signal: AbortSignal) =>
        search.search(request, signal),
    });
  }
}

function publicFailureCode(error: unknown): SearchConnectorFailureCode {
  if (!(error instanceof ExternalSearchError) || error.code === "cancelled") return "unavailable";
  return error.code;
}
