import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";

import { afterEach, describe, expect, it } from "vitest";

import * as publicProviderAdapters from "@onepix/provider-adapters";
import * as publicNodeProviderAdapters from "@onepix/provider-adapters/node";
import {
  MAX_PROVIDER_RESPONSE_BODY_BYTES,
  ProviderEndpointPolicy,
} from "@onepix/provider-adapters/node";
import {
  createProviderSpeechHttpBoundary,
  MAX_PROVIDER_SPEECH_RESPONSE_BODY_BYTES,
} from "@onepix/provider-adapters/node/utility-speech-http-boundary";

import { composeProviderRequestTarget } from "../src/http/request-target.js";
import { createTestOnlyProviderHttpGrant } from "../src/internal/test-only-provider-http-grant.js";

const openServers: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(openServers.splice(0).map((server) => server.close()));
});

describe("Utility-only Speech HTTP boundary", () => {
  it("keeps the fixed-capability factory outside general public exports", () => {
    expect(publicProviderAdapters).not.toHaveProperty("createProviderSpeechHttpBoundary");
    expect(publicNodeProviderAdapters).not.toHaveProperty("createProviderSpeechHttpBoundary");
    expect(MAX_PROVIDER_SPEECH_RESPONSE_BODY_BYTES).toBe(64 * 1024 * 1024);
    expect(MAX_PROVIDER_SPEECH_RESPONSE_BODY_BYTES)
      .toBeGreaterThan(MAX_PROVIDER_RESPONSE_BODY_BYTES);
  });

  it("returns only a fixed request capability and accepts a response above the generic ceiling", async () => {
    const body = new Uint8Array(MAX_PROVIDER_RESPONSE_BODY_BYTES + 1).fill(7);
    const server = await startHttpServer((_request, response) => {
      response.writeHead(200, { "content-type": "audio/mpeg" });
      response.end(body);
    });
    const boundary = createProviderSpeechHttpBoundary();
    const transport = boundary.createTransport({
      credentialResolver: {
        async resolve() {
          throw new TypeError("Credential resolution was not expected");
        },
      },
      endpointPolicy: new ProviderEndpointPolicy({
        lookup: async () => [{ address: "127.0.0.1", family: 4 }],
        testOnlyHttpGrant: createTestOnlyProviderHttpGrant(server.origin),
      }),
    });

    expect(Object.keys(transport)).toEqual(["request"]);
    expect(Object.isFrozen(transport)).toBe(true);
    const result = await transport.request({
      headers: { accept: "audio/mpeg" },
      limits: {
        connect_timeout_ms: 1_000,
        first_byte_timeout_ms: 1_000,
        idle_timeout_ms: 1_000,
        total_timeout_ms: 5_000,
      },
      method: "POST",
      operation: "non-idempotent-submit",
      proxy: null,
      redirectPolicy: "reject",
      target: composeProviderRequestTarget(server.origin, "", "/speech"),
    }, new AbortController().signal);
    expect(result.body.byteLength).toBe(body.byteLength);
    expect(result.body[0]).toBe(7);
  });
});

async function startHttpServer(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<{ close(): Promise<void>; origin: string }> {
  const server = createHttpServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new TypeError("Speech fixture server did not expose an address");
  }
  const fixture = {
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error === undefined ? resolve() : reject(error));
      });
    },
    origin: `http://127.0.0.1:${String(address.port)}`,
  };
  openServers.push(fixture);
  return fixture;
}
