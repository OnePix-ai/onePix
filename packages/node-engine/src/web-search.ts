import { SearchDispatcher, type SearchDispatcherConnector } from "@onepix/provider-adapters";
import { webSearchRequestSchema, type WebSearchRequestV1 } from "@onepix/research";

/** onePix owns admission, billing and retry policy. Each attempt is pinned to
 * one registered provider, including during resumption of an existing task. */
export async function dispatchWebSearch(
  admitted: readonly SearchDispatcherConnector[], input: WebSearchRequestV1, signal: AbortSignal,
) {
  signal.throwIfAborted();
  const request = webSearchRequestSchema.parse(input);
  const { searchWeb } = await import("@onepix/dsh-integration");
  const providers = admitted.map(connector => ({
    id: connector.id,
    search: ({query, maxResults}: {query:string; maxResults:number}, cancellation: AbortSignal) =>
      connector.search({...request, query, max_results: maxResults}, cancellation),
  }));
  const dispatcher = new SearchDispatcher(providers.map(({id}) => ({
    id,
    search: (attempt, cancellation) => searchWeb(providers, id, {
      query: attempt.query, maxResults: attempt.max_results,
    }, cancellation),
  })));
  return dispatcher.search(request, signal);
}

export async function dispatchWebFetch(...args: Parameters<typeof import("@onepix/dsh-integration").fetchWeb>) {
  const { fetchWeb } = await import("@onepix/dsh-integration");
  return fetchWeb(...args);
}
