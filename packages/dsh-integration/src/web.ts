import { Context } from "@deepseek-ai/cordis";
import WebRuntime from "@deepseek-ai/dsh-web";

interface Evidence {
  readonly provider_id: string;
  readonly query: string;
  readonly results: readonly {
    readonly canonical_url: string;
    readonly title: string;
    readonly snippet: string;
  }[];
}
interface Query {
  readonly query: string;
  readonly maxResults: number;
}
interface Source<T extends Evidence> {
  readonly id: string;
  search(request: Query, signal: AbortSignal): Promise<T>;
}

/** Per-attempt registry: no ambient credentials, provider overrides or cross-task state.
 * Preserve the original evidence only when the public web result is exactly that page. */
export async function searchWeb<T extends Evidence>(
  sources: readonly Source<T>[], selected: string, request: Query, signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  if (!selected || !sources.some(source => source.id === selected)) throw Error("web_provider_unavailable");
  const context = new Context();
  try {
    await context.plugin(WebRuntime, { searchProvider: selected });
    let evidence: T | undefined;
    for (const source of sources) {
      context.web.registerSearchProvider({
        id: source.id,
        available: () => source.id === selected,
        async search(input, cancellation) {
          signal.throwIfAborted();
          if (source.id !== selected || input.query !== request.query || input.maxResults !== request.maxResults) {
            throw Error("web_provider_mismatch");
          }
          evidence = await source.search(request, cancellation ?? signal);
          return {
            sources: evidence.results.map(({canonical_url: url, title, snippet}) => ({url, title, snippet})),
            truncated: false,
          };
        },
      });
    }
    const page = await context.web.search(request, signal);
    signal.throwIfAborted();
    const original = evidence;
    if (!original || original.provider_id !== selected || original.query !== request.query ||
        page.truncated || page.sources.length !== original.results.length ||
        page.sources.some((source, i) => source.url !== original.results[i]?.canonical_url)) {
      throw Error("web_evidence_mismatch");
    }
    return original;
  } finally { await context.fiber.dispose(); }
}

// The stock DSH HTTP provider allows local addresses and owns DNS resolution.
// Pin the onePix provider to the admitted URL, public IP and transfer ledger.
export async function fetchWeb(
  url: string,
  send: (signal: AbortSignal) => Promise<import("@deepseek-ai/dsh-web").WebFetchResult>,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const context = new Context();
  const id = "onepix-public";
  try {
    await context.plugin(WebRuntime, { fetchProvider: id });
    context.web.registerFetchProvider({
      id, available: () => !signal.aborted,
      async fetch(request, cancellation) {
        signal.throwIfAborted();
        if (request.url !== url) throw Error("web_provider_mismatch");
        return send(cancellation ?? signal);
      },
    });
    const result = await context.web.fetch({ url }, signal);
    signal.throwIfAborted();
    if (result.url !== url) throw Error("web_evidence_mismatch");
    return result;
  } finally { await context.fiber.dispose(); }
}
