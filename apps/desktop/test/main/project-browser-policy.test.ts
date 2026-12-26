import { describe, expect, it } from "vitest";
import { browserPolicy, pageAddress, browserResponse } from "../../src/main/project-browser-policy.js";

const host = "a".repeat(32);
const local = "onepix-page://" + host;
describe("project browser isolation", () => {
  it("preserves Chinese paths, punctuation and relative links within a unique document origin", () => {
    const url = pageAddress(host, "第一部/数字资产/资产库 #1%?.html");
    expect(decodeURIComponent(new URL(url).pathname)).toBe("/第一部/数字资产/资产库 #1%?.html");
    const next = new URL("../分镜/审阅.html?tab=1#hero", url).href;
    expect(browserPolicy(host, false).allows(next, "mainFrame")).toBe(true);
    expect(browserPolicy(host, false).allows(url, "xhr")).toBe(true);
  });

  it("blocks foreign previews, shell, app protocols and file URLs even after opting into the network", () => {
    for (const online of [false,true]) {
      const policy = browserPolicy(host, online);
      for(const url of ["file:///tmp/secret","onepix://app/index.html","onepix-project://unauthorized/private",
        "onepix-page://toolbar/","onepix-page://other/file","javascript:alert(1)",local+":1234/x",local+"@evil/a","invalid"]) {
        expect(policy.allows(url,"mainFrame")).toBe(false);
        expect(policy.allows(url,"image")).toBe(false);
      }
      expect(policy.allows("data:text/html,bad","mainFrame")).toBe(false);
      expect(policy.allows("data:image/png;base64,iVBOR","image")).toBe(true);
      expect(policy.allows("https://cdn.example/site.js","script")).toBe(online);
      expect(policy.allows("https://example.org/page","mainFrame")).toBe(online);
      expect(policy.allows("https://user:pass@external.invalid/","mainFrame")).toBe(false);
    }
  });

  it("preserves streaming range responses, keeps local content private and denies external reads by default", async () => {
    const result = browserResponse(new Response("abc",{status:206,headers:{"Content-Range":"bytes 0-2/7","Content-Type":"audio/wav"}}),false);
    expect(result.status).toBe(206);
    expect(result.headers.get("content-range")).toBe("bytes 0-2/7");
    expect(result.headers.get("content-type")).toBe("audio/wav");
    expect(result.headers.get("referrer-policy")).toBe("no-referrer");
    expect(result.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(result.headers.get("content-security-policy")).toContain("script-src 'self' 'unsafe-inline'");
    expect(result.headers.get("content-security-policy")).not.toContain("https:");
    expect(browserResponse(new Response(),true).headers.get("content-security-policy")).toContain("https:");
    expect(await result.text()).toBe("abc");
  });
});
