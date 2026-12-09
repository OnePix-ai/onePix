import * as browserResources from "@onepix/resources";
import { describe, expect, expectTypeOf, it } from "vitest";

import {
  DirectMediaOutputDownloadPolicy,
  GenericDownloadPolicy,
  classifyDownloadTarget,
  computeDirectMediaOutputPolicyDigest,
  directMediaOutputPolicyRuleManifest,
  type LocalServiceCapability,
} from "@onepix/resources";
import {
  createLocalServiceCapability,
  isLocalServiceCapability,
} from "@onepix/resources/node";

function runningHubOutputPolicy(): {
  canonicalize(source: string): ReturnType<GenericDownloadPolicy["canonicalize"]>;
  canonicalizeRedirect(
    initial: ReturnType<GenericDownloadPolicy["review"]>,
    current: ReturnType<GenericDownloadPolicy["review"]>,
    location: string,
  ): ReturnType<GenericDownloadPolicy["canonicalize"]>;
  review(
    source: string,
    addresses: readonly string[],
  ): ReturnType<GenericDownloadPolicy["review"]>;
} {
  expect(browserResources).toHaveProperty("RunningHubOutputDownloadPolicy");
  const Policy = (browserResources as {
    readonly RunningHubOutputDownloadPolicy?: new () => ReturnType<typeof runningHubOutputPolicy>;
  }).RunningHubOutputDownloadPolicy;
  if (Policy === undefined) throw new Error("RunningHub output policy is missing");
  return new Policy();
}

describe("generic download target classification", () => {
  it.each([
    ["ftp://media.example.test/file.mp4", ["93.184.216.34"], "protocol"],
    ["https://user:secret@media.example.test/file.mp4", ["93.184.216.34"], "credentials"],
    ["https://user:@media.example.test/file.mp4", ["93.184.216.34"], "credentials"],
    ["https://%75ser:%70ass@media.example.test/file.mp4", ["93.184.216.34"], "credentials"],
    ["https://media.example.test./file.mp4", ["93.184.216.34"], "url"],
    ["http://localhost/file.mp4", ["127.0.0.1"], "address"],
    ["http://127.1/file.mp4", ["127.0.0.1"], "address"],
    ["http://2130706433/file.mp4", ["127.0.0.1"], "address"],
    ["http://0177.0.0.1/file.mp4", ["127.0.0.1"], "address"],
    ["http://0x7f000001/file.mp4", ["127.0.0.1"], "address"],
    ["http://10.0.0.1/file.mp4", ["10.0.0.1"], "address"],
    ["http://172.16.0.1/file.mp4", ["172.16.0.1"], "address"],
    ["http://192.168.0.1/file.mp4", ["192.168.0.1"], "address"],
    ["http://169.254.1.1/file.mp4", ["169.254.1.1"], "address"],
    ["http://224.0.0.1/file.mp4", ["224.0.0.1"], "address"],
    ["http://[::1]/file.mp4", ["::1"], "address"],
    ["http://[fc00::1]/file.mp4", ["fc00::1"], "address"],
    ["http://[fe80::1]/file.mp4", ["fe80::1"], "address"],
    ["http://[ff02::1]/file.mp4", ["ff02::1"], "address"],
    ["http://[2001::1]/file.mp4", ["2001::1"], "address"],
    ["http://[2001:1::4]/file.mp4", ["2001:1::4"], "address"],
    ["http://[2001:5::1]/file.mp4", ["2001:5::1"], "address"],
    ["http://[3fff::1]/file.mp4", ["3fff::1"], "address"],
    ["http://[::ffff:127.0.0.1]/file.mp4", ["::ffff:127.0.0.1"], "address"],
    ["http://[::ffff:127.0.0.1]/file.mp4", ["::ffff:7f00:1"], "address"],
    ["http://[0:0:0:0:0:ffff:7f00:1]/file.mp4", ["0:0:0:0:0:ffff:7f00:1"], "address"],
    ["http:\\\\127.0.0.1/a", ["127.0.0.1"], "address"],
    ["http://127%2e0%2e0%2e1/", ["127.0.0.1"], "address"],
    ["https://example.test:0/file.mp4", ["93.184.216.34"], "url"],
    ["https://media.example.test/file.mp4", [], "address"],
    ["https://media.example.test/file.mp4", ["malformed"], "address"],
    ["https://media.example.test/file.mp4", [42 as never], "address"],
    ["https://media.example.test/file.mp4", ["fe80::1%en0"], "address"],
    ["https://media.example.test/file.mp4", ["2001:4860:8.8.8.8::"], "address"],
    ["https://media.example.test/file.mp4", ["93.184.216.34", "10.0.0.1"], "address"],
  ])("denies %s", (source, addresses, reason) => {
    expect(classifyDownloadTarget(source, addresses)).toEqual({
      allowed: false,
      reason,
    });
  });

  it("normalizes a public HTTP target and its complete pinned answer set", () => {
    expect(
      classifyDownloadTarget(
        "HTTPS://MEDIA.Example.Test:443/a/../video.mp4?token=trusted",
        ["2606:2800:220:1:248:1893:25c8:1946", "93.184.216.34", "93.184.216.34"],
      ),
    ).toEqual({
      allowed: true,
      target: {
        addresses: ["2606:2800:220:1:248:1893:25c8:1946", "93.184.216.34"],
        hostHeader: "media.example.test",
        hostname: "media.example.test",
        normalizedUrl: "https://media.example.test/video.mp4?token=trusted",
        origin: "https://media.example.test",
        port: 443,
        protocol: "https:",
        requestTarget: "/video.mp4?token=trusted",
        serverName: "media.example.test",
      },
    });
  });

  it.each([
    "2001:1::1",
    "2001:1::2",
    "2001:1::3",
    "2001:3::1",
    "2001:4:112::1",
    "2001:20::1",
    "2001:30::1",
  ])("keeps the explicit globally reachable 2001::/23 exception %s", (address) => {
    expect(classifyDownloadTarget(`https://[${address}]/file`, [address])).toMatchObject({
      allowed: true,
    });
  });

  it("accepts IDNA-equivalent origins and reordered exact redirect sets", () => {
    const policy = new GenericDownloadPolicy();
    const initial = policy.review(
      "https://BÜCHER.example/start#discarded",
      [publicAddressV6, "93.184.216.34"],
    );
    const redirected = policy.reviewRedirect(
      initial,
      "https://xn--bcher-kva.example/final",
      ["93.184.216.34", publicAddressV6],
    );

    expect(initial.normalizedUrl).toBe("https://xn--bcher-kva.example/start");
    expect(redirected.origin).toBe(initial.origin);
    expect(policy.acceptsConnectedAddress(initial, "93.184.216.34")).toBe(true);
    expect(policy.acceptsConnectedAddress(initial, "93.184.216.35")).toBe(false);
  });

  it("rejects forged canonical and reviewed transport identities", () => {
    const policy = new GenericDownloadPolicy();
    const canonical = policy.canonicalize("https://media.example.test/input");
    const reviewed = policy.reviewCanonical(canonical, ["93.184.216.34"]);

    expect(() =>
      policy.reviewCanonical(
        {
          ...canonical,
          hostHeader: "127.0.0.1",
          requestTarget: "https://attacker.example/forged",
        },
        ["93.184.216.34"],
      ),
    ).toThrow("Download target denied");
    expect(() =>
      policy.canonicalizeRedirect(
        { ...reviewed },
        reviewed,
        "/redirected",
      ),
    ).toThrow("Download target denied");
    expect(
      policy.acceptsConnectedAddress({ ...reviewed }, "93.184.216.34"),
    ).toBe(false);
  });

  it("rejects rebinding and any redirect origin change", () => {
    const policy = new GenericDownloadPolicy();
    const initial = policy.review(
      "https://media.example.test/start",
      ["93.184.216.34"],
    );

    expect(() =>
      policy.reviewRedirect(
        initial,
        "https://media.example.test/final",
        ["93.184.216.35"],
      ),
    ).toThrow("Download target denied");
    expect(() =>
      policy.reviewRedirect(
        initial,
        "https://cdn.example.test/final",
        ["93.184.216.34"],
      ),
    ).toThrow("Download target denied");
    expect(() =>
      policy.reviewRedirect(
        initial,
        "http://media.example.test/final",
        ["93.184.216.34"],
      ),
    ).toThrow("Download target denied");
  });

  it("keeps redirect APIs same-origin even when callers pass runtime extras", () => {
    const policy = new GenericDownloadPolicy();
    const initial = policy.review(
      "https://media.example.test/start",
      ["93.184.216.34"],
    );
    const canonicalizeRedirect = policy.canonicalizeRedirect as (...args: unknown[]) => unknown;
    const reviewRedirect = policy.reviewRedirect as (...args: unknown[]) => unknown;

    expect(() => canonicalizeRedirect.call(policy,
      initial,
      initial,
      "https://cdn.example.test/final",
      () => true,
    )).toThrow("Download target denied");
    expect(() => reviewRedirect.call(policy,
      initial,
      "https://cdn.example.test/final",
      ["93.184.216.34"],
      () => true,
    )).toThrow("Download target denied");
    expectTypeOf<Parameters<GenericDownloadPolicy["canonicalizeRedirect"]>>().toEqualTypeOf<[
      initial: ReturnType<GenericDownloadPolicy["review"]>,
      current: ReturnType<GenericDownloadPolicy["review"]>,
      location: string,
    ]>();
    expectTypeOf<Parameters<GenericDownloadPolicy["reviewRedirect"]>>().toEqualTypeOf<[
      initial: ReturnType<GenericDownloadPolicy["review"]>,
      source: string,
      addresses: readonly string[],
    ]>();
  });
});

describe("RunningHub reviewed output origin policy", () => {
  it("accepts only the normalized reviewed HTTPS result origin", () => {
    const policy = runningHubOutputPolicy();
    const target = policy.review(
      "HTTPS://RH-IMAGES.XIAOYAOYOU.COM:443/outputs/../outputs/result.png?signature=opaque",
      ["93.184.216.34"],
    );

    expect(target).toMatchObject({
      normalizedUrl: "https://rh-images.xiaoyaoyou.com/outputs/result.png?signature=opaque",
      origin: "https://rh-images.xiaoyaoyou.com",
      protocol: "https:",
    });
  });

  it.each([
    "http://rh-images.xiaoyaoyou.com/outputs/result.png",
    "https://unreviewed.example/outputs/result.png",
    "https://cdn.rh-images.xiaoyaoyou.com/outputs/result.png",
    "https://rh-images.xiaoyaoyou.com.evil.example/outputs/result.png",
    "https://rh-images.xiaoyaoyou.com:8443/outputs/result.png",
    "https://user:secret@rh-images.xiaoyaoyou.com/outputs/result.png",
  ])("rejects %s before transport review", (source) => {
    expect(() => runningHubOutputPolicy().canonicalize(source))
      .toThrow("Download target denied");
  });

  it("rejects a cross-origin redirect before it can be followed", () => {
    const policy = runningHubOutputPolicy();
    const initial = policy.review(
      "https://rh-images.xiaoyaoyou.com/outputs/start.png",
      ["93.184.216.34"],
    );

    expect(() => policy.canonicalizeRedirect(
      initial,
      initial,
      "https://unreviewed.example/outputs/result.png?signature=secret",
    )).toThrow("Download target denied");
  });
});

describe("local service capability", () => {
  it("authorizes one normalized ComfyUI origin without becoming generic authority", () => {
    const capability = createLocalServiceCapability({
      host: "127.0.0.1",
      port: 8188,
      protocol: "http:",
    });

    expect(capability.allows("http://127.0.0.1:8188/api/view")).toBe(true);
    expect(capability.allows("http://127.0.0.1:8189/api/view")).toBe(false);
    expect(capability.allows("http://localhost:8188/api/view")).toBe(false);
    expect(capability.allows("https://127.0.0.1:8188/api/view")).toBe(false);
    expect(capability.allows("blob:http://127.0.0.1:8188/opaque")).toBe(false);
    expect(isLocalServiceCapability(capability)).toBe(true);
    expect(isLocalServiceCapability({ ...capability })).toBe(false);
    expect(isLocalServiceCapability(JSON.parse(JSON.stringify(capability)))).toBe(false);
    expect(isLocalServiceCapability(Object.create(Object.getPrototypeOf(capability)))).toBe(false);
    expect(browserResources).not.toHaveProperty("createLocalServiceCapability");
    expect(browserResources).not.toHaveProperty("isLocalServiceCapability");
    expect(new GenericDownloadPolicy().review).toHaveLength(2);
    expectTypeOf(capability).toMatchTypeOf<LocalServiceCapability>();
    expectTypeOf<Parameters<GenericDownloadPolicy["review"]>>().toEqualTypeOf<
      [source: string, addresses: readonly string[]]
    >();
  });

  it.each([
    { host: "127.0.0.1", port: 0, protocol: "http:" },
    { host: "127.0.0.1", port: 8188, protocol: "ftp:" },
    { host: "user@127.0.0.1", port: 8188, protocol: "http:" },
  ])("rejects invalid local-service settings", (settings) => {
    expect(() =>
      createLocalServiceCapability(
        settings as Parameters<typeof createLocalServiceCapability>[0],
      ),
    ).toThrow("Local service settings are invalid");
  });

  it("snapshots capability settings exactly once before validation", () => {
    const reads = { host: 0, port: 0, protocol: 0 };
    const capability = createLocalServiceCapability({
      get host() {
        reads.host += 1;
        return "127.0.0.1";
      },
      get port() {
        reads.port += 1;
        return 8188;
      },
      get protocol() {
        reads.protocol += 1;
        return "http:" as const;
      },
    });

    expect(reads).toEqual({ host: 1, port: 1, protocol: 1 });
    expect(capability.allows("http://127.0.0.1:8188/api/view")).toBe(true);
  });
});

const publicAddressV6 = "2606:2800:220:1:248:1893:25c8:1946";

function directMediaPolicy(
  policy_id: "none" | "base64-only" | "same-origin" | "dashscope-managed" | "ark-managed" | "kling-managed" | "wavespeed-managed",
  result_origins: readonly string[] = [],
): DirectMediaOutputDownloadPolicy {
  return new DirectMediaOutputDownloadPolicy({
    endpoint_origin: "https://api.example.test",
    policy_id,
    result_origins,
  });
}

describe("direct media output origin policies", () => {
  it("admits only reviewed or explicitly configured WaveSpeed result origins", () => {
    const policy = directMediaPolicy("wavespeed-managed");
    const source = "https://static.wavespeed.ai/outputs/avatar.mp4?signature=retained";
    expect(policy.review(source, ["8.8.8.8"]).normalizedUrl).toBe(source);
    for (const rejected of [
      "https://api.example.test/avatar.mp4",
      "https://api.wavespeed.ai/avatar.mp4",
      "https://static.wavespeed.ai.evil.test/avatar.mp4",
      "https://cdn.static.wavespeed.ai/avatar.mp4",
      "https://unknown.cloudfront.net/avatar.mp4",
      "https://bucket.s3.amazonaws.com/avatar.mp4",
      "https://static.wavespeed.ai:8443/avatar.mp4",
      "http://static.wavespeed.ai/avatar.mp4",
    ]) expect(() => policy.canonicalize(rejected)).toThrow();
    expect(() => policy.review(source, ["10.0.0.1"])).toThrow();

    const initial = policy.review(source, ["8.8.8.8"]);
    expect(() => policy.canonicalizeRedirect(initial, initial, "https://unknown.cloudfront.net/avatar.mp4")).toThrow();
    expect(() => policy.reviewRedirect(initial, source, ["127.0.0.1"])).toThrow();

    const configured = directMediaPolicy("wavespeed-managed", ["https://reviewed-results.example.test"]);
    expect(configured.canonicalize("https://reviewed-results.example.test/avatar.mp4").origin)
      .toBe("https://reviewed-results.example.test");
    expect(() => configured.review("https://reviewed-results.example.test/avatar.mp4", ["192.168.1.1"]))
      .toThrow();
  });
  it.each([
    ["none", "https://api.example.test/result.png", false],
    ["base64-only", "https://api.example.test/result.png", false],
    ["same-origin", "https://api.example.test/result.png", true],
    ["dashscope-managed", "https://result-01.oss-cn-beijing.aliyuncs.com/result.png", true],
    ["dashscope-managed", "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/result.wav", true],
    ["dashscope-managed", "https://dashscope-result-sz.oss-cn-shenzhen.aliyuncs.com/result.png", true],
    ["dashscope-managed", "https://dashscope-result-sg.oss-ap-southeast-1.aliyuncs.com/result.mp4", true],
    ["dashscope-managed", "https://dashscope-result-sh.oss-cn-shanghai.aliyuncs.com/result.mp4", true],
    ["dashscope-managed", "https://dashscope-result-sh.oss-accelerate.aliyuncs.com/result.mp4", true],
    ["dashscope-managed", "https://dashscope-result-bj.oss-accelerate.aliyuncs.com/result.mp4", true],
    ["dashscope-managed", "https://dashscope-result-wlcb.oss-cn-wulanchabu.aliyuncs.com/result.mp4", true],
    ["dashscope-managed", "https://dashscope-a717.oss-accelerate.aliyuncs.com/result.png", true],
    ["ark-managed", "https://result-01.tos-cn-beijing.volces.com/result.png", true],
    ["ark-managed", "https://ark-acg-cn-beijing.tos-cn-beijing.volces.com/result.mp4", true],
    ["ark-managed", "https://ark-content-generation-cn-beijing.tos-cn-beijing.volces.com/result.mp4", true],
    ["kling-managed", "https://cdn-01.klingai.com/result.png", true],
  ] as const)("applies the immutable %s host rule", (policy_id, source, accepted) => {
    const policy = directMediaPolicy(policy_id);
    if (accepted) {
      expect(policy.canonicalize(source)).toMatchObject({ protocol: "https:" });
    } else {
      expect(() => policy.canonicalize(source)).toThrow("Download target denied");
    }
  });

  it.each([
    ["dashscope-managed", "https://result-01.oss-cn-beijing.aliyuncs.com.evil.test/result.png"],
    ["dashscope-managed", "https://result-01.oss-cn-chengdu.aliyuncs.com/result.png"],
    ["dashscope-managed", "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com.evil.test/result.wav"],
    ["dashscope-managed", "https://dashscope-result-sz.oss-cn-shenzhen.aliyuncs.com.evil.test/result.png"],
    ["dashscope-managed", "https://unrelated-bucket.oss-ap-southeast-1.aliyuncs.com/result.mp4"],
    ["dashscope-managed", "https://dashscope-result-sg.oss-us-east-1.aliyuncs.com/result.mp4"],
    ["dashscope-managed", "https://dashscope-result-sg.oss-ap-southeast-1.aliyuncs.com.example.org/result.mp4"],
    ["dashscope-managed", "https://dashscope-a717.oss-accelerate.aliyuncs.com.evil.test/result.png"],
    ["dashscope-managed", "https://dashscope-a717-extra.oss-accelerate.aliyuncs.com/result.png"],
    ["dashscope-managed", "https://attacker-a717.oss-accelerate.aliyuncs.com/result.png"],
    ["ark-managed", "https://result-01.tos-cn-beijing.volces.com.evil.test/result.png"],
    ["ark-managed", "https://result-01.tos-cn-beijing.object.example.test/result.png"],
    ["ark-managed", "https://ark-acg-cn-beijing.tos-cn-beijing.volces.com.evil.test/result.mp4"],
    ["ark-managed", "https://ark-content-generation-cn-beijing.tos-cn-beijing.volces.com:8443/result.mp4"],
    ["ark-managed", "https://unreviewed-bucket.tos-cn-beijing.volces.com/result.mp4"],
    ["kling-managed", "https://cdn-01.klingai.com.evil.test/result.png"],
    ["kling-managed", "https://cdn.klingai.com/result.png"],
  ] as const)("rejects a host outside the %s code-owned grammar", (policy_id, source) => {
    expect(() => directMediaPolicy(policy_id).canonicalize(source))
      .toThrow("Download target denied");
  });

  it("admits only canonical exact HTTPS settings origins", () => {
    const policy = directMediaPolicy("same-origin", ["https://outputs.example.test"]);
    expect(policy.canonicalize("https://outputs.example.test/final.png").origin)
      .toBe("https://outputs.example.test");

    for (const origin of [
      "https://outputs.example.test/",
      "HTTPS://outputs.example.test",
      "https://user:secret@outputs.example.test",
      "https://outputs.example.test?signature=opaque",
      "https://*.example.test",
      "https://127.0.0.1",
    ]) {
      expect(() => directMediaPolicy("same-origin", [origin]))
        .toThrow("Direct media output policy is invalid");
    }
  });

  it("reviews every redirect with fresh DNS and its connected address", () => {
    const policy = directMediaPolicy("dashscope-managed");
    const initial = policy.review(
      "https://result-01.oss-cn-beijing.aliyuncs.com/start.png",
      ["93.184.216.34"],
    );
    const redirect = policy.canonicalizeRedirect(
      initial,
      initial,
      "https://result-02.oss-cn-beijing.aliyuncs.com/final.png",
    );
    const reviewed = policy.reviewRedirect(
      initial,
      redirect.normalizedUrl,
      ["93.184.216.35"],
    );

    expect(reviewed.hostname).toBe("result-02.oss-cn-beijing.aliyuncs.com");
    expect(policy.acceptsConnectedAddress(reviewed, "93.184.216.35")).toBe(true);
    expect(policy.acceptsConnectedAddress(reviewed, "93.184.216.34")).toBe(false);
    expect(() => policy.reviewRedirect(initial, redirect.normalizedUrl, ["10.0.0.1"]))
      .toThrow("Download target denied");
  });

  it("revalidates the current reviewed target on every managed redirect hop", () => {
    const policy = directMediaPolicy("dashscope-managed");
    const initial = policy.review(
      "https://api.example.test/start.png",
      ["93.184.216.34"],
    );
    const unrelatedPolicy = new GenericDownloadPolicy();
    const unauthorizedCurrent = unrelatedPolicy.review(
      "https://unreviewed.example/current.png",
      ["93.184.216.35"],
    );

    expect(() => policy.canonicalizeRedirect(
      initial,
      unauthorizedCurrent,
      "https://result-02.oss-cn-beijing.aliyuncs.com/final.png",
    )).toThrow("Download target denied");
  });

  it("accepts migrated v3 endpoint-origin overlap and deduplicates authorization", async () => {
    const endpointOrigin = "https://api.example.test";
    const policy = new DirectMediaOutputDownloadPolicy({
      endpoint_origin: endpointOrigin,
      policy_id: "same-origin",
      result_origins: [endpointOrigin],
    });

    expect(policy.canonicalize("https://api.example.test/result.png").origin)
      .toBe(endpointOrigin);
    expect(policy.result_origins).toEqual([endpointOrigin]);
    expect(await computeDirectMediaOutputPolicyDigest({
      endpoint_origin: endpointOrigin,
      policy_id: "same-origin",
      result_origins: [],
    })).not.toBe(await computeDirectMediaOutputPolicyDigest({
      endpoint_origin: endpointOrigin,
      policy_id: "same-origin",
      result_origins: [endpointOrigin],
    }));
  });

  it("allows exact configured HTTPS ports but keeps managed host rules on 443", () => {
    const policy = new DirectMediaOutputDownloadPolicy({
      endpoint_origin: "https://api.example.test:8443",
      policy_id: "same-origin",
      result_origins: ["https://outputs.example.test:9443"],
    });

    expect(policy.canonicalize("https://api.example.test:8443/result.png").port).toBe(8443);
    expect(policy.canonicalize("https://outputs.example.test:9443/result.png").port).toBe(9443);
    expect(() => directMediaPolicy("dashscope-managed").canonicalize(
      "https://result-01.oss-cn-beijing.aliyuncs.com:8443/result.png",
    )).toThrow("Download target denied");
  });

  it("freezes code-owned rules and derives a deterministic policy digest", async () => {
    expect(Object.isFrozen(directMediaOutputPolicyRuleManifest)).toBe(true);
    expect(Object.isFrozen(directMediaOutputPolicyRuleManifest["dashscope-managed"])).toBe(true);
    expect(Object.isFrozen(directMediaOutputPolicyRuleManifest["dashscope-managed"].host_rules)).toBe(true);

    const first = await computeDirectMediaOutputPolicyDigest({
      endpoint_origin: "https://api.example.test",
      policy_id: "same-origin",
      result_origins: ["https://outputs.example.test"],
    });
    const second = await computeDirectMediaOutputPolicyDigest({
      endpoint_origin: "https://api.example.test",
      policy_id: "same-origin",
      result_origins: ["https://outputs.example.test"],
    });
    const changed = await computeDirectMediaOutputPolicyDigest({
      endpoint_origin: "https://api.example.test",
      policy_id: "dashscope-managed",
      result_origins: ["https://outputs.example.test"],
    });

    expect(first).toMatch(/^[a-f0-9]{64}$/u);
    expect(first).toBe(second);
    expect(first).not.toBe(changed);
  });

  it("rejects prototype, accessor, duplicate, and unsorted policy inputs", () => {
    const accessor = Object.defineProperty({}, "endpoint_origin", {
      enumerable: true,
      get: () => "https://api.example.test",
    });
    Object.defineProperties(accessor, {
      policy_id: { enumerable: true, value: "same-origin" },
      result_origins: { enumerable: true, value: [] },
    });

    for (const input of [
      Object.assign(Object.create({}), {
        endpoint_origin: "https://api.example.test",
        policy_id: "same-origin",
        result_origins: [],
      }),
      accessor,
      {
        endpoint_origin: "https://api.example.test",
        policy_id: "same-origin",
        result_origins: ["https://z.example.test", "https://a.example.test"],
      },
      {
        endpoint_origin: "https://api.example.test",
        policy_id: "same-origin",
        result_origins: ["https://a.example.test", "https://a.example.test"],
      },
    ]) {
      expect(() => new DirectMediaOutputDownloadPolicy(input as never))
        .toThrow("Direct media output policy is invalid");
    }
  });
});
