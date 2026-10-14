import {
  ExternalSearchError,
  type ExternalSearchTransport,
  type ExternalSearchTransportRequest,
  type ExternalSearchTransportResponse,
} from "@onepix/provider-adapters";

const maximumResponseBytes = 2 * 1_024 * 1_024;

export class ExternalSearchFetchTransport implements ExternalSearchTransport {
  constructor(private readonly fetchResponse:typeof fetch=fetch) {}
  async request(
    request: ExternalSearchTransportRequest,
    signal: AbortSignal,
    acceptResponseBytes?: (bytes: number) => Promise<void>,
  ): Promise<ExternalSearchTransportResponse> {
    let response: Response;
    try {
      response = await this.fetchResponse(request.url, {
        body: JSON.stringify(request.body),
        headers: request.headers,
        method: request.method,
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      });
    } catch (error) {
      if (signal.aborted) throw new ExternalSearchError("cancelled");
      if (error instanceof DOMException && error.name === "TimeoutError") {
        throw new ExternalSearchError("timeout");
      }
      throw new ExternalSearchError("network");
    }
    const declaredLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > maximumResponseBytes) {
      throw new ExternalSearchError("invalid_response");
    }
    const bytes = await readBoundedResponse(response,acceptResponseBytes);
    let body: unknown;
    try {
      body = bytes.byteLength === 0
        ? undefined
        : JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      throw new ExternalSearchError("invalid_response");
    }
    return { body, status: response.status };
  }
}

async function readBoundedResponse(response: Response, acceptResponseBytes?: (bytes:number)=>Promise<void>): Promise<Uint8Array> {
  if (response.body === null) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if(acceptResponseBytes)await acceptResponseBytes(value.byteLength);
      total += value.byteLength;
      if (total > maximumResponseBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ExternalSearchError("invalid_response");
      }
      chunks.push(value);
    }
  } catch(error) {
    await reader.cancel().catch(()=>undefined);throw error;
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
