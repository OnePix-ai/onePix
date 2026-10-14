import {appendFile} from "node:fs/promises";
import {request} from "undici";
import {withProviderHttpTransportRequestExecutor} from "../../../../../provider-adapters/src/internal/provider-http-transport-test-seam.js";
import type {UtilityExecutionMode} from "../../utility-execution-mode.js";

/** Explicit unpackaged evidence boundary. It never falls back to a public network. */
export function createProductEntryTransportFixture(input: {
  executionMode: UtilityExecutionMode;
  e2eTest: string | undefined;
  externalCapabilities: boolean;
  origin: string | undefined;
  log: string;
}) {
  if (input.origin === undefined) return undefined;
  if (input.executionMode !== "development" || input.e2eTest !== "1" || !input.externalCapabilities) throw Error("fixture_transport_forbidden");
  let origin: URL;
  try { origin = new URL(input.origin); } catch { throw Error("fixture_loopback_origin_required"); }
  if (origin.protocol !== "http:" || origin.hostname !== "127.0.0.1" || !origin.port || origin.pathname !== "/" || origin.search || origin.hash || origin.username || origin.password) throw Error("fixture_loopback_origin_required");
  const execute: typeof request = async (target, options) => {
    if (!(typeof target === "string" || target instanceof URL)) throw Error("fixture_provider_request_denied");
    const url = new URL(target);
    if (url.protocol !== "https:" || url.hostname !== "api.openai.com" || url.port || url.pathname !== "/v1/images/generations" || url.search || url.hash || url.username || url.password || options?.method !== "POST") throw Error("fixture_provider_request_denied");
    await appendFile(input.log, JSON.stringify({event:"controlled-image-transport", at:new Date().toISOString(), target:url.href, owned_origin:origin.origin, public_network_or_tls_proven:false}) + "\n");
    // The production dispatcher pins the real public origin. This explicit test
    // executor instead uses the owned loopback transport, retaining body/signal.
    const {dispatcher: _dispatcher, ...localOptions} = options;
    return request(new URL(url.pathname, origin), localOptions);
  };
  return {
    async lookup(hostname: string): Promise<{address:string;family:4}[]> {
      if (hostname !== "api.openai.com") throw Error("fixture_provider_host_denied");
      return [{address:"93.184.216.34",family:4}];
    },
    transportOptions<T extends object>(options:T):T { return withProviderHttpTransportRequestExecutor(options, execute); },
  };
}
