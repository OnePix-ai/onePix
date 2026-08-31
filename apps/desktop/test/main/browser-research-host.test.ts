import { describe, expect, it, vi } from "vitest";

import {
  BrowserResearchHost,
  RESEARCH_EXTRACTION_SCRIPT,
  type ResearchBrowserPage,
  type ResearchBrowserPageFactory,
  type ResearchBrowserPageOptions,
} from "../../src/main/browser-research-host.js";

class FakePage implements ResearchBrowserPage {
  url = "https://example.com/article";
  closed = false;
  readonly load = vi.fn(async (url: string) => { this.url = url; });
  readonly extract = vi.fn(async () => ({
    canonical_url: this.url,
    links: [{ href: "https://example.com/source", text: "Source" }],
    text: "Visible evidence.",
    title: "Example",
  }));
  close(): void { this.closed = true; }
}

class FakeFactory implements ResearchBrowserPageFactory {
  readonly page = new FakePage();
  options: ResearchBrowserPageOptions | undefined;
  async create(options: ResearchBrowserPageOptions): Promise<ResearchBrowserPage> {
    this.options = options;
    return this.page;
  }
}

function host(factory = new FakeFactory()) {
  return {
    factory,
    host: new BrowserResearchHost({
      clock: { now: () => new Date("2026-08-30T00:00:00.000Z") },
      ids: {
        nextPageId: () => `page_${"a".repeat(32)}`,
        nextPartitionId: () => "onepix-research-fixture",
      },
      pages: factory,
      resolver: { resolve: async () => [{ address: "93.184.216.34", family: 4 }] },
    }),
  };
}

describe("BrowserResearchHost", () => {
  it("creates an ephemeral sandboxed page and returns a sanitized snapshot", async () => {
    const fixture = host();
    const snapshot = await fixture.host.open(
      { schema_version: 1, url: "https://example.com/article" },
      new AbortController().signal,
    );

    expect(fixture.factory.options?.partition).toBe("onepix-research-fixture");
    expect(fixture.factory.options?.webPreferences).toEqual({
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    });
    expect(fixture.factory.options).toMatchObject({
      denyDownloads: true,
      denyPermissions: true,
      denyPopups: true,
    });
    expect(fixture.factory.page.extract).toHaveBeenCalledWith(RESEARCH_EXTRACTION_SCRIPT);
    expect(snapshot).toMatchObject({
      canonical_url: "https://example.com/article",
      content_digest: expect.stringMatching(/^[a-f0-9]{64}$/u),
      links: [{ link_id: "link_1" }],
      page_id: `page_${"a".repeat(32)}`,
    });
  });

  it("blocks private-address subresources", async () => {
    const fixture = host();
    await fixture.host.open(
      { schema_version: 1, url: "https://example.com/article" },
      new AbortController().signal,
    );

    await expect(fixture.factory.options?.authorizeUrl("https://127.0.0.1/asset.png"))
      .resolves.toBe(false);
  });

  it("follows only an admitted link capability", async () => {
    const fixture = host();
    const opened = await fixture.host.open(
      { schema_version: 1, url: "https://example.com/article" },
      new AbortController().signal,
    );
    await expect(fixture.host.follow({
      link_id: "link_1",
      page_id: opened.page_id,
      schema_version: 1,
    }, new AbortController().signal)).resolves.toMatchObject({
      canonical_url: "https://example.com/source",
    });
    await expect(fixture.host.follow({
      link_id: "link_2",
      page_id: opened.page_id,
      schema_version: 1,
    }, new AbortController().signal)).rejects.toThrow("not found");
  });
});
