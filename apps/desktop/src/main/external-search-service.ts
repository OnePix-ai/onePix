import { dispatchWebSearch } from "@onepix/node-engine/host";
import { researchSearchConnectorPinSchema, type ResearchSearchConnectorPin } from "@onepix/research";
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
  pinConnector?(id: SearchConnectorId): Promise<ResearchSearchConnectorPin>;
  resolvePinnedCredential?(pin: ResearchSearchConnectorPin): Promise<string>;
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
    return dispatchWebSearch(connectors, request, signal);
  }

  async pinConnectors(ids: readonly SearchConnectorId[]): Promise<readonly ResearchSearchConnectorPin[]> {
    const parsed = searchConnectorIdSchema.array().max(2).parse(ids);
    if (new Set(parsed).size !== parsed.length) throw Error("Duplicate research connector");
    if (parsed.length && !this.dependencies.settings.pinConnector) throw Error("Original search connector is unavailable");
    const pins: ResearchSearchConnectorPin[] = [];
    for (const id of parsed) {
      const pin = researchSearchConnectorPinSchema.parse(await this.dependencies.settings.pinConnector!(id));
      if (pin.connector_id !== id) throw Error("Original search connector is unavailable");
      pins.push(Object.freeze(pin));
    }
    return Object.freeze(pins);
  }

  async searchPinned(rawPins: readonly ResearchSearchConnectorPin[], request: WebSearchRequestV1, signal: AbortSignal, consume?: (usage: {network_requests:number;bytes:number}) => Promise<void>): Promise<WebSearchResultPageV1> {
    signal.throwIfAborted();
    const pins = researchSearchConnectorPinSchema.array().min(1).max(2).parse(rawPins);
    if (new Set(pins.map(pin => pin.connector_id)).size !== pins.length || !this.dependencies.settings.resolvePinnedCredential) throw Error("Original search connector is unavailable");
    // Pins preserve selection and order. Availability/defaults cannot substitute another account.
    return dispatchWebSearch(pins.map(pin => this.#connector(pin.connector_id, pin, consume)), request, signal);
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

  #connector(id: SearchConnectorId, pin?: ResearchSearchConnectorPin, consume?: (usage:{network_requests:number;bytes:number})=>Promise<void>): SearchDispatcherConnector {
    const dependencies = {
      clock: this.dependencies.clock,
      credential: () => pin ? this.dependencies.settings.resolvePinnedCredential!(pin) : this.dependencies.settings.resolveCredential(id),
      transport: consume ? {request: async (request, signal) => {
        await consume({network_requests:1,bytes:new TextEncoder().encode(JSON.stringify(request.body)).byteLength});
        signal.throwIfAborted();
        return this.dependencies.transport.request(request,signal,bytes=>consume({network_requests:0,bytes}));
      }} satisfies ExternalSearchTransport : this.dependencies.transport,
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
