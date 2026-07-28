import { ProviderEndpointPolicy } from "@onepix/provider-adapters/node";

import { createTestOnlyProviderHttpGrant } from "../../../provider-adapters/src/internal/test-only-provider-http-grant.js";

export function createFixtureEndpointPolicy(origin: string): ProviderEndpointPolicy {
  return new ProviderEndpointPolicy({
    lookup: async () => [{ address: "127.0.0.1", family: 4 }],
    testOnlyHttpGrant: createTestOnlyProviderHttpGrant(origin),
  });
}
