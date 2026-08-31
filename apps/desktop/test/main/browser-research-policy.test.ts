import { describe, expect, it } from "vitest";

import {
  isPublicResearchAddress,
  validatePublicResearchUrl,
  type PublicAddressResolver,
} from "../../src/main/browser-research-policy.js";

function resolver(address = "93.184.216.34"): PublicAddressResolver {
  return { resolve: async () => [{ address, family: address.includes(":") ? 6 : 4 }] };
}

describe("browser research network policy", () => {
  it.each([
    "http://example.com/",
    "https://127.0.0.1/admin",
    "https://169.254.169.254/latest/meta-data",
    "https://user:pass@example.com/",
    "https://example.com:8443/",
    "https://metadata.google.internal/",
  ])("rejects unsafe navigation %s", async (url) => {
    await expect(validatePublicResearchUrl(url, resolver())).rejects.toThrow("unsafe");
  });

  it("accepts one public canonical HTTPS URL", async () => {
    await expect(validatePublicResearchUrl("https://example.com/article", resolver()))
      .resolves.toMatchObject({ hostname: "example.com", protocol: "https:" });
  });

  it.each([
    "0.0.0.0",
    "10.0.0.1",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.1.1",
    "172.16.0.1",
    "192.168.0.1",
    "224.0.0.1",
    "::",
    "::1",
    "fc00::1",
    "fe80::1",
    "ff02::1",
  ])("classifies %s as non-public", (address) => {
    expect(isPublicResearchAddress(address)).toBe(false);
  });
});
