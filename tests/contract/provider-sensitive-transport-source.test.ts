import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

// @ts-expect-error The package verifier's source policy is a JavaScript module.
import { assertNoSensitiveProviderSource, PROVIDER_CORE_PROVIDER_SOURCE_ALLOWLIST } from "../../scripts/quality/provider-core/sensitive-source-policy.mjs";

const transportPath = "packages/provider-adapters/src/node/http-transport.ts";

it("accepts the governed HTTP transport with its text submission header check", async () => {
  expect(PROVIDER_CORE_PROVIDER_SOURCE_ALLOWLIST).toContain(transportPath);
  const source = await readFile(new URL(`../../${transportPath}`, import.meta.url), "utf8");

  expect(() => assertNoSensitiveProviderSource(transportPath, source)).not.toThrow();
  expect(() => assertNoSensitiveProviderSource(transportPath, `${source}\nheaders["Author" + "ization"] = credential;`))
    .toThrow(/sensitive provider property is forbidden/iu);
});
