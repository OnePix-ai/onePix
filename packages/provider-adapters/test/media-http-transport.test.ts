import { uploadHappyWanResource } from "../src/dashscope/happywan-upload.js";
import { createHmac } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import type {
  CredentialLease,
  CredentialRef,
  CredentialResolverPort,
} from "@onepix/model-ports";
import * as publicProviderAdapters from "@onepix/provider-adapters";
import * as publicNodeProviderAdapters from "@onepix/provider-adapters/node";
import {
  MAX_PROVIDER_MEDIA_JSON_BODY_BYTES,
  MAX_PROVIDER_RESPONSE_BODY_BYTES,
  ProviderEndpointPolicy,
  ProviderHttpTransport,
  type DirectMediaUploadGrant,
  type ProviderHttpRequest,
  type ProviderMediaHttpRequest,
  type ProviderMediaHttpTransport,
} from "@onepix/provider-adapters/node";
import {
  createProviderMediaHttpBoundary,
  type DirectMediaUploadGrantIssuer,
  type ProviderMediaHttpBoundary,
} from "@onepix/provider-adapters/node/utility-media-http-boundary";

import {
  withProviderHttpTransportRequestExecutor,
  withProviderHttpTransportRequestObserver,
} from "../src/internal/provider-http-transport-test-seam.js";
import {
  withProviderMediaHttpTransportBodyObserver,
  withProviderMediaHttpTransportTestLimits,
} from "../src/internal/provider-media-http-transport-test-seam.js";

const MIB = 1024 * 1024;
const NOW_MS = 1_700_000_000_000;
const credentialRef = "credential_01j00000000000000000000000" as CredentialRef;
const mediaBoundary = createProviderMediaHttpBoundary();

describe("provider media HTTP transport", () => {
  const versionId = "01a256c0-f1fb-7ecb-b8e0-0ab1e7997390";
  const claim = "ctk_" + "a".repeat(40);
  const storage = "https://e3f3fc8acaca2926a1d9bc0e5c2c73d9.r2.cloudflarestorage.com";
  const digest = "039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81";
  const signedUpload = storage + `/beacon/staging/${versionId}/${digest}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=key%2F20261209%2Fauto%2Fs3%2Faws4_request&X-Amz-Date=20261209T080000Z&X-Amz-Expires=3600&X-Amz-SignedHeaders=content-type%3Bhost&X-Amz-Signature=${"a".repeat(64)}`;
  function beaconFixture(options: {
    uploadUrl?: string; uploadMethod?: string; finalizeUrl?: string; probe?: number; dedup?: boolean; create?: number;
    type?: string; count?: number; wrongOwner?: boolean; onFinalize?: () => void; signal?: AbortSignal;
  } = {}) {
    const steps: string[] = [];
    let slug = "";
    const site = () => `https://${slug}.beacon.host`;
    const finalize = () => `/v1/sites/${slug}/versions/${versionId}/finalize`;

    const files = Array.from({length:options.count ?? 2}, () =>
      grantFor({ bytes: [Uint8Array.of(1,2,3)], kind: "video", contentType: "video/mp4", filename: "private-client.mp4" }));
    const transport = runtimeOptionsFor(async (target, opts) => {
      const url = new URL(String(target));
      const hdr = opts?.headers as Record<string,string>;
      expect(hdr).not.toHaveProperty("cookie");
      expect(hdr).not.toHaveProperty("authorization");
      if (url.origin === "https://beacon.host" && url.pathname === "/v1/sites") {
        steps.push("create");
        expect(opts?.method).toBe("POST");
        expect(hdr).not.toHaveProperty("x-claim-token");
        const manifest = JSON.parse(Buffer.from(opts!.body as Uint8Array).toString());
        expect(manifest.slug).toMatch(/^onepix-[a-f0-9]{32}$/u);
        slug = manifest.slug;
        expect(manifest.files).toEqual(files.map((_, index) => ({
          path: `video-${index+1}.mp4`, size:3, contentType:"video/mp4",hash:"sha256:" + digest,
        })));
        return { statusCode: options.create ?? 200, headers:{}, body: (async function* () {
          yield Buffer.from(JSON.stringify({ site:{slug:options.wrongOwner ? "some-other-site" : slug,url:site()},claimToken:claim,
            version:{id:versionId,finalizeUrl:options.finalizeUrl ?? finalize()},
            uploads:{pending: options.dedup ? [] : [{path:"video-1.mp4",uploadMethod:options.uploadMethod ?? "put",uploadUrl:options.uploadUrl ?? signedUpload}]} }));
        })() } as never;
      }
      if (url.origin === storage) {
        steps.push("put");
        expect(url.href).toBe(signedUpload);
        expect(opts?.method).toBe("PUT");
        expect(hdr).not.toHaveProperty("x-claim-token");
        expect(hdr).toMatchObject({"content-type":"video/mp4","content-length":"3"});
        expect(await consumeBody(opts!.body as AsyncIterable<Uint8Array>)).toEqual(Uint8Array.of(1,2,3));
        return emptyResponse(200);
      }
      if (url.origin === "https://beacon.host") {
        expect(hdr["x-claim-token"]).toBe(claim);
        if (opts?.method === "DELETE" && url.pathname === `/v1/sites/${slug}`) {
          steps.push("delete");
          expect(opts.signal).toMatchObject({ aborted: false });
          return emptyResponse(200);
        }
        expect(url.pathname).toBe(finalize());
        expect(opts?.method).toBe("POST");
        steps.push("finalize");
        options.onFinalize?.();
        return emptyResponse(200);
      }
      expect(url.origin).toBe(site());
      expect(hdr).not.toHaveProperty("x-claim-token");
      expect(hdr.range).toBe("bytes=0-0");
      expect(opts?.method).toBe("GET");
      steps.push("read " + url.pathname);
      return {statusCode:options.probe ?? 206,headers:{"content-type":options.type ?? "video/mp4",
        "content-range":"bytes 0-0/3","content-length":options.probe === 200 ? "3":"1"},body:(async function*(){yield Uint8Array.of(1);})()} as never;
    });
    const run = (enabled = true) => mediaBoundary.createBeaconVideoUpload(transport,async () => enabled)(
      files.map(file => file.grant), requestFor().limits, null, options.signal ?? new AbortController().signal);
    return {run, steps, files, site};
  }

  it.each([false,true])("publishes an authorized batch once, using Beacon deduplication=%s", async dedup => {
    const {run,steps,files,site} = beaconFixture({dedup});
    await expect(run(false)).rejects.toMatchObject({reason:"disabled"});
    expect(steps).toEqual([]);
    expect(files.every(file => file.state().opens === 0)).toBe(true);
    const urls = await run();
    expect(urls).toEqual([site() + "/video-1.mp4", site() + "/video-2.mp4"]);
    expect(steps).toEqual(["create",...(dedup ? [] : ["put"]),"finalize","read /video-1.mp4","read /video-2.mp4"]);
    expect(files.map(file=>file.state().opens)).toEqual([dedup ? 1 : 2,1]);
  });
  it.each([
    {uploadMethod:"multipart"},
    {uploadUrl:signedUpload.replace(storage,"https://other.r2.cloudflarestorage.com")},
    {uploadUrl:signedUpload.replace(versionId,"01a256c0-ffff-7ecb-b8e0-0ab1e7997390")},
    {uploadUrl:signedUpload.replace(digest,"f".repeat(64))},
    {uploadUrl:signedUpload.replace("X-Amz-Signature","unknown")},
    {finalizeUrl:"https://example.org/v1/sites/someone"},
  ])("rejects invalid delegated destinations and deletes only the newly allocated site", async options=>{
    const {run,steps}=beaconFixture(options);
    await expect(run()).rejects.toMatchObject({reason:"unavailable"});
    expect(steps).toEqual(["create","delete"]);
  });
  it.each([{probe:302},{probe:200,type:"text/html"}])("cleans up after an unreadable anonymous video",async options=>{
    const {run,steps}=beaconFixture(options);
    await expect(run()).rejects.toMatchObject({reason:"unavailable"});
    expect(steps.at(-1)).toBe("delete");
  });
  it("accepts an anonymous 200 media response", async()=>{
    await expect(beaconFixture({probe:200}).run()).resolves.toHaveLength(2);
  });
  it("publishes up to sixteen vision inputs in one site and refuses a seventeenth before allocation", async () => {
    const sixteen = beaconFixture({ count: 16, dedup: true });
    await expect(sixteen.run()).resolves.toHaveLength(16);
    expect(sixteen.steps.filter(step => step === "create")).toHaveLength(1);
    const overflow = beaconFixture({ count: 17 });
    await expect(overflow.run()).rejects.toThrow();
    expect(overflow.steps).toEqual([]);
  });
  it("never deletes a site whose receipt names another owner", async () => {
    const {run,steps} = beaconFixture({ wrongOwner: true });
    await expect(run()).rejects.toMatchObject({reason:"unavailable"});
    expect(steps).toEqual(["create"]);
  });
  it("cleans up a provisioned site after cancellation using an independent deadline",async()=>{
    const abort = new AbortController();
    const {run,steps}=beaconFixture({signal:abort.signal,onFinalize:()=>abort.abort()});
    await expect(run()).rejects.toThrow();
    expect(steps.at(-1)).toBe("delete");
  });
  it.each([[429,"rate-limited"],[507,"capacity"],[500,"unavailable"]] as const)("reports Beacon HTTP %s before a model submit",async(create,reason)=>{
    const {run,steps}=beaconFixture({create});
    await expect(run()).rejects.toMatchObject({reason});
    expect(steps).toEqual(["create"]);
  });

  it("rejects unverified, foreign or non-video grants before starting any public upload", async () => {
    const execute = vi.fn(async () => emptyResponse());
    let enabled = true;
    const upload = mediaBoundary.createBeaconVideoUpload(runtimeOptionsFor(execute), async () => enabled);
    const run = (grant: DirectMediaUploadGrant) => upload([grant], requestFor().limits, null, new AbortController().signal);
    const file = grantFor({bytes:[Uint8Array.of(1)]});
    await expect(run({...file.grant})).rejects.toThrow();
    await expect(run(file.grant)).rejects.toThrow();
    for (const stop of ["error","disable"] as const) {
      const grant = mediaBoundary.grantIssuer.issue({kind:"video",filename:"a.mp4",content_type:"video/mp4",byte_length:1,
        async *open() { yield Uint8Array.of(1); if(stop === "error") throw Error("Invalid digest"); enabled = false; }});
      await expect(run(grant)).rejects.toThrow();
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it("sends signed and temporary HappyWan media URLs only on the authenticated synthesis route", async () => {
    const media = [
      {type:"reference_image",url:"https://cdn.example/photo.jpg?signature=temporary"},
      {type:"reference_video",url:"oss://dashscope-instant/session/clip.mov"},
    ];
    let body: unknown;
    const transport = transportFor(async (_url, options) => {
      body = JSON.parse(new TextDecoder().decode(options!.body as Uint8Array));
      return emptyResponse();
    }, {credentialResolver:resolverWithRelease("dummy", () => {})});
    const request = { ...requestFor(), credential:{...bearerCredential(),purpose:{...bearerCredential().purpose,provider_id:"dashscope"}},
      origin:"https://ws-demo.cn-beijing.maas.aliyuncs.com",path:"/api/v1/services/aigc/video-generation/video-synthesis",
      json:{model:"happywan",input:{media},parameters:{reference_task_type:"reference"}} };
    await expect(transport.request(request, new AbortController().signal)).resolves.toMatchObject({status:200});
    expect(body).toEqual(request.json);
    await expect(transport.request({...request,path:"/other"},new AbortController().signal)).rejects.toMatchObject({failure:{code:"CONFIG_INVALID"}});
  });

  it.each([
    ["kling/kling-v4-omni-reference-video-generation", "feature"], ["MiniMax/MiniMax-H3", "driving_audio"],
    ["pixverse/pixverse-v7-r2v", "video_url"], ["vidu/viduq4-preview_img2video", "image"],
  ])("keeps partner URLs in the designated %s slots and Beijing route", async (model,type) => {
    const bodies: unknown[] = [];
    const transport = transportFor(async (_url, options) => {
      bodies.push(JSON.parse(new TextDecoder().decode(options!.body as Uint8Array)));
      return emptyResponse();
    }, {credentialResolver:resolverWithRelease("dummy", () => {})});
    const media = [{type,url:"https://example.test/file?signature=temporary"}];
    const request = { ...requestFor(), credential:{...bearerCredential(),purpose:{...bearerCredential().purpose,provider_id:"dashscope"}},
      origin:"https://ws-demo.cn-beijing.maas.aliyuncs.com",path:"/api/v1/services/aigc/video-generation/video-synthesis",
      json:{model,input:{media}} };
    const signal = new AbortController().signal;
    await expect(transport.request(request,signal)).resolves.toMatchObject({status:200});
    for (const bad of [
      {...request, origin:"https://ws-demo.ap-southeast-1.maas.aliyuncs.com"}, {...request,path:"/other"},
      {...request, json:{model,input:{media:[{type:"reference_video",url:media[0]!.url}]}}},
      {...request, json:{model,input:{media:[{type,url:"data:image/png;base64,AQ=="}]}}},
    ]) await expect(transport.request(bad,signal)).rejects.toMatchObject({failure:{code:"CONFIG_INVALID"}});
    expect(bodies).toEqual([request.json]);
  });

  it.each(["wan3.0-video", "wan3.0-video-prime"])("sends signed Wan3 sources only to the %s workspace synthesis route", async model => {
    const media = [
      { type: "reference_image", url: "data:image/png;base64,AQ==" },
      { type: "reference_audio", url: "oss://dashscope-instant/session/track.wav" },
      { type: "file", url: "https://example.test/source.pdf?signature=temporary" },
    ];
    const bodies: unknown[] = [];
    const transport = transportFor(async (_url, options) => {
      bodies.push(JSON.parse(new TextDecoder().decode(options!.body as Uint8Array)));
      return emptyResponse();
    }, { credentialResolver: resolverWithRelease("dummy", () => {}) });
    const request = { ...requestFor(), credential: { ...bearerCredential(), purpose: { ...bearerCredential().purpose, provider_id: "dashscope" } },
      origin: "https://ws-demo.ap-southeast-1.maas.aliyuncs.com", path: "/api/v1/services/aigc/video-generation/video-synthesis",
      json: { model, input: { media }, parameters: { prompt_extend: true } } };
    const signal = new AbortController().signal;
    await expect(transport.request(request, signal)).resolves.toMatchObject({ status: 200 });
    await expect(transport.request({ ...request, origin: "https://dashscope.aliyuncs.com" }, signal))
      .rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    await expect(transport.request({ ...request, path: "/other" }, signal))
      .rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    expect(bodies).toEqual([request.json]);
  });

  it.each([
    ["reference_audio", "data:audio/wav;base64,AQ=="], ["reference_image", "data:image/gif;base64,AQ=="],
    ["reference_video", "data:video/mp4;base64,AQ=="], ["file", "data:image/png;base64,AQ=="],
    ["link", "oss://dashscope-instant/session/article"], ["link", "data:image/png;base64,AQ=="],
  ])("rejects an unsupported Wan3 %s encoding before transport", async (type, url) => {
    const execute = vi.fn(async () => emptyResponse());
    const transport = transportFor(execute, { credentialResolver: resolverWithRelease("dummy", () => {}) });
    const request = { ...requestFor(), credential: { ...bearerCredential(), purpose: { ...bearerCredential().purpose, provider_id: "dashscope" } },
      origin: "https://ws-demo.cn-beijing.maas.aliyuncs.com", path: "/api/v1/services/aigc/video-generation/video-synthesis",
      json: { model: "wan3.0-video", input: { media: [{ type, url }] } } };
    await expect(transport.request(request, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    ["dashscope", "wan2.7-videoedit", "https://dashscope.aliyuncs.com", "/api/v1/services/aigc/video-generation/video-synthesis", "video"],
    ["aliyun-token-plan", "wan3.0-video", "https://token-plan.cn-beijing.maas.aliyuncs.com", "/api/v1/services/aigc/video-generation/video-synthesis", "reference_video"],
    ["volcengine-ark", "doubao-seedance-2-0-260128", "https://ark.cn-beijing.volces.com", "/api/v3/contents/generations/tasks", "reference_video"],
    ["volcengine-agent-plan", "doubao-seedance-2.5", "https://ark.cn-beijing.volces.com", "/api/plan/v3/contents/generations/tasks", "reference_video"],
  ])("keeps the signed source URL in the %s wire body and restricts its route", async (provider, model, origin, path, role) => {
    const url = "https://files.example/source.mp4?token=temporary";
    const json = provider.startsWith("volcengine")
      ? { model, content: [{ type: "video_url", role, video_url: { url } }] }
      : { model, input: { media: [{ type: role, url }] } };
    let wire: unknown;
    const transport = transportFor(async (_url, options) => {
      wire = JSON.parse(new TextDecoder().decode(options!.body as Uint8Array));
      return emptyResponse();
    }, { credentialResolver: resolverWithRelease("dummy", () => {}) });
    const request = { ...requestFor(), origin, path, json,
      credential: {...bearerCredential(),purpose:{...bearerCredential().purpose,provider_id:provider}} };
    await expect(transport.request(request,new AbortController().signal)).resolves.toMatchObject({status:200});
    expect(wire).toEqual(json);
    await expect(transport.request({...request,path:"/different"},new AbortController().signal)).rejects.toMatchObject({failure:{code:"CONFIG_INVALID"}});
  });
  it.each([["wan2.7-videoedit","first_clip"],["wan2.7-r2v","reference_audio"]])("rejects a signed locator outside the official %s wire role", async (model, type) => {
    const transport = transportFor(async () => { throw new Error("Invalid source reached the network"); },
      {credentialResolver:resolverWithRelease("dummy", () => {})});
    const request = { ...requestFor(), origin:"https://dashscope.aliyuncs.com", path:"/api/v1/services/aigc/video-generation/video-synthesis",
      credential:{...bearerCredential(),purpose:{...bearerCredential().purpose,provider_id:"dashscope"}},
      json:{model,input:{media:[{type,url:"https://files.example/media?token=temporary"}]}} };
    await expect(transport.request(request,new AbortController().signal)).rejects.toMatchObject({failure:{code:"CONFIG_INVALID"}});
  });
  it("dispatches a 200 MiB video only with a verified HappyWan OSS upload policy", async () => {
    const file = grantFor({bytes:Array<Uint8Array>(200).fill(new Uint8Array(MIB)),kind:"video",contentType:"video/quicktime",filename:"clip.mov"}).grant;
    const transport = transportFor(async (_url, options) => {
      const declared = Number((options!.headers as Record<string,string>)["content-length"]);
      let actual = 0;
      for await (const chunk of (options as { body: AsyncIterable<Uint8Array> }).body) actual += chunk.byteLength;
      expect(actual).toBe(declared);
      expect(actual).toBeGreaterThan(200*MIB);
      return emptyResponse();
    });
    const request = { ...requestFor(), origin:"https://ws-demo.cn-beijing.maas.aliyuncs.com",
      credential:{...bearerCredential(),purpose:{...bearerCredential().purpose,provider_id:"dashscope"}} };
    const host = "https://dashscope-file-demo.oss-cn-beijing.aliyuncs.com";
    const send:ProviderMediaHttpTransport["request"] = (value,signal) => value.method === "GET" ? Promise.resolve({
      status:200,headers:{},body:new TextEncoder().encode(JSON.stringify({data:{upload_dir:"dashscope-instant/test",upload_host:host,
        policy:"policy",signature:"signature",oss_access_key_id:"access",max_file_size_mb:200,x_oss_object_acl:"private",x_oss_forbid_overwrite:"true"}}))
    }) : transport.request(value,signal);
    await expect(uploadHappyWanResource({request,resource:{grant:file,size:file.byte_length,filename:file.filename,content_type:file.content_type},
      model:"happywan",send,signal:new AbortController().signal})).resolves.toMatch(/^oss:/);
    await expect(transport.request({...requestFor(),origin:host,path:"/",multipart:{files:[{field:"file",grant:file}],fields:{}}},
      new AbortController().signal)).rejects.toMatchObject({failure:{code:"CONFIG_INVALID"}});
  });

  it("does not relax generic StrictJson for the Kling image route", async () => {
    let executorCalls = 0;
    const transport = new ProviderHttpTransport(runtimeOptionsFor(async () => {
      executorCalls += 1;
      return emptyResponse();
    }));
    const ordinary = requestFor();

    await expect(transport.request({
      headers: ordinary.headers,
      json: { image: "/9j/2Q==" },
      limits: ordinary.limits,
      method: "POST",
      operation: ordinary.operation,
      origin: "https://api-beijing.klingai.com",
      path: "/v1/videos/image2video",
      proxy: ordinary.proxy,
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(executorCalls).toBe(0);
  });

  it("keeps grant authority outside public adapter APIs and binds grants to one boundary", async () => {
    expect(publicProviderAdapters).not.toHaveProperty("createDirectMediaUploadGrantIssuer");
    expect(publicNodeProviderAdapters).not.toHaveProperty("createDirectMediaUploadGrantIssuer");
    expect(publicNodeProviderAdapters).not.toHaveProperty("createProviderMediaHttpBoundary");
    expect(publicNodeProviderAdapters).not.toHaveProperty("ProviderMediaHttpTransport");

    let executorCalls = 0;
    const transport = transportFor(async () => {
      executorCalls += 1;
      return emptyResponse();
    });
    const forged = {
      byte_length: 1,
      content_type: "image/png",
      filename: "forged.png",
      async *open() {
        yield Uint8Array.of(1);
      },
    } as unknown as DirectMediaUploadGrant;
    const authentic = grantFor({ bytes: [Uint8Array.of(1)] }).grant;
    const copied = { ...authentic } as DirectMediaUploadGrant;
    const descriptorCopy = Object.defineProperties(
      {},
      Object.getOwnPropertyDescriptors(authentic),
    ) as DirectMediaUploadGrant;
    const proxied = new Proxy(authentic, {});
    const otherBoundary = createProviderMediaHttpBoundary();
    const crossBoundary = grantFor({
      bytes: [Uint8Array.of(1)],
      issuer: otherBoundary.grantIssuer,
    }).grant;

    for (const grant of [forged, copied, descriptorCopy, proxied, crossBoundary]) {
      await expect(transport.request({
        ...requestFor(),
        multipart: {
          fields: {},
          files: [{ field: "image", grant }],
        },
      }, new AbortController().signal)).rejects.toMatchObject({
        failure: { code: "CONFIG_INVALID" },
      });
    }
    expect(executorCalls).toBe(0);
  });

  it("does not trust a post-load WeakMap prototype monkeypatch", async () => {
    let executorCalls = 0;
    const transport = transportFor(async () => {
      executorCalls += 1;
      return emptyResponse();
    });
    const forged = {
      byte_length: 1,
      content_type: "image/png",
      filename: "forged.png",
      async *open() { yield Uint8Array.of(1); },
    } as unknown as DirectMediaUploadGrant;
    const originalGet = WeakMap.prototype.get;
    WeakMap.prototype.get = function () {
      return {
        byteLength: 1,
        contentType: "image/png",
        filename: "forged.png",
        kind: "image",
        nonce: new Uint8Array(16),
        open: forged.open,
      };
    };
    let failure: unknown;
    try {
      failure = await transport.request({
        ...requestFor(),
        multipart: { fields: {}, files: [{ field: "image", grant: forged }] },
      }, new AbortController().signal).catch((error: unknown) => error);
    } finally {
      WeakMap.prototype.get = originalGet;
    }
    expect(failure).toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    expect(executorCalls).toBe(0);
  });

  it("uses the captured WeakMap constructor for every later boundary", async () => {
    const NativeWeakMap = globalThis.WeakMap;
    const shared = new NativeWeakMap<object, unknown>();
    const sharedConstructor = function SharedWeakMap() {
      return shared;
    } as unknown as typeof WeakMap;
    let firstBoundary: ProviderMediaHttpBoundary;
    let secondBoundary: ProviderMediaHttpBoundary;
    try {
      globalThis.WeakMap = sharedConstructor;
      firstBoundary = createProviderMediaHttpBoundary();
      secondBoundary = createProviderMediaHttpBoundary();
    } finally {
      globalThis.WeakMap = NativeWeakMap;
    }

    let executorCalls = 0;
    const transport = transportFor(async () => {
      executorCalls += 1;
      return emptyResponse();
    }, { boundary: secondBoundary });
    const grant = grantFor({
      bytes: [Uint8Array.of(1)],
      issuer: firstBoundary.grantIssuer,
    }).grant;

    await expect(transport.request({
      ...requestFor(),
      multipart: { fields: {}, files: [{ field: "image", grant }] },
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(executorCalls).toBe(0);
  });

  it("rejects hostile request, multipart, file, array, and proxy shapes before dispatch", async () => {
    let executorCalls = 0;
    let methodGetterCalls = 0;
    let filesGetterCalls = 0;
    const transport = transportFor(async () => {
      executorCalls += 1;
      return emptyResponse();
    });
    const grant = grantFor({ bytes: [Uint8Array.of(1)] }).grant;
    const file = { field: "image", grant };

    const methodGetter = { ...requestFor() } as Record<string, unknown>;
    Object.defineProperty(methodGetter, "method", {
      enumerable: true,
      get() {
        methodGetterCalls += 1;
        return methodGetterCalls === 1 ? "POST" : "DELETE";
      },
    });

    const filesGetter = { fields: {} } as Record<string, unknown>;
    Object.defineProperty(filesGetter, "files", {
      enumerable: true,
      get() {
        filesGetterCalls += 1;
        return [file];
      },
    });

    const filesWithOwnMap = [file];
    Object.defineProperty(filesWithOwnMap, "map", {
      enumerable: false,
      value: () => [],
    });
    const sparseFiles = new Array(2);
    sparseFiles[0] = file;
    const accessorFiles = [file];
    Object.defineProperty(accessorFiles, "0", {
      enumerable: true,
      get: () => file,
    });
    const customPrototypeFile = Object.assign(Object.create({ inherited: true }), file);
    const proxyRequest = new Proxy(requestFor(), {});
    const proxyConfig = { ...requestFor(), proxy: new Proxy({ origin: "https://proxy.example" }, {}) };
    const unexpected = { ...requestFor(), surprise: true };
    Object.defineProperty(unexpected, Symbol("surprise"), { value: true });

    const hostileRequests = [
      methodGetter,
      { ...requestFor(), multipart: filesGetter },
      { ...requestFor(), multipart: { fields: {}, files: filesWithOwnMap } },
      { ...requestFor(), multipart: { fields: {}, files: sparseFiles } },
      { ...requestFor(), multipart: { fields: {}, files: accessorFiles } },
      { ...requestFor(), multipart: { fields: {}, files: [customPrototypeFile] } },
      proxyRequest,
      proxyConfig,
      unexpected,
    ];

    for (const request of hostileRequests) {
      await expect(transport.request(
        request as unknown as ProviderMediaHttpRequest,
        new AbortController().signal,
      )).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    }
    expect(methodGetterCalls).toBe(0);
    expect(filesGetterCalls).toBe(0);
    expect(executorCalls).toBe(0);
  });

  it("streams deterministic multipart once with an exact content length", async () => {
    let observedBody: Uint8Array | undefined;
    let observedHeaders: Readonly<Record<string, string>> | undefined;
    const upload = grantFor({
      bytes: [new TextEncoder().encode("ab"), new TextEncoder().encode("cd")],
      contentType: "image/png",
      filename: "input.png",
      kind: "image",
    });
    const transport = transportFor(async (_url, options) => {
      const candidate = options as {
        readonly body?: AsyncIterable<Uint8Array>;
        readonly headers?: Readonly<Record<string, string>>;
      };
      observedHeaders = candidate.headers;
      observedBody = await consumeBody(candidate.body);
      return emptyResponse(201);
    });

    const response = await transport.request({
      ...requestFor(),
      multipart: {
        fields: { model: "image-1", prompt: "safe" },
        files: [{ field: "image", grant: upload.grant }],
      },
    }, new AbortController().signal);

    const contentType = observedHeaders?.["content-type"];
    const boundary = contentType?.match(/^multipart\/form-data; boundary=([A-Za-z0-9-]+)$/u)?.[1];
    expect(boundary).toBeDefined();
    expect(observedHeaders?.["content-length"]).toBe(String(observedBody?.byteLength));
    expect(new TextDecoder().decode(observedBody)).toBe(
      `--${boundary}\r\n` +
      "Content-Disposition: form-data; name=\"model\"\r\n\r\n" +
      "image-1\r\n" +
      `--${boundary}\r\n` +
      "Content-Disposition: form-data; name=\"prompt\"\r\n\r\n" +
      "safe\r\n" +
      `--${boundary}\r\n` +
      "Content-Disposition: form-data; name=\"image\"; filename=\"input.png\"\r\n" +
      "Content-Type: image/png\r\n\r\n" +
      "abcd\r\n" +
      `--${boundary}--\r\n`,
    );
    expect(upload.state()).toEqual({ opens: 1, returns: 0 });
    expect(response.status).toBe(201);
  });

  it("preserves a multiline OpenAI Image edit prompt and streams repeated image[] files in order", async () => {
    let executorCalls = 0;
    let observedBody: Uint8Array | undefined;
    let observedHeaders: Readonly<Record<string, string>> | undefined;
    const first = grantFor({
      bytes: [new TextEncoder().encode("first-image")],
      contentType: "image/png",
      filename: "first.png",
    });
    const second = grantFor({
      bytes: [new TextEncoder().encode("second-image")],
      contentType: "image/jpeg",
      filename: "second.jpg",
    });
    const transport = transportFor(async (_url, options) => {
      executorCalls += 1;
      const candidate = options as {
        readonly body?: AsyncIterable<Uint8Array>;
        readonly headers?: Readonly<Record<string, string>>;
      };
      observedHeaders = candidate.headers;
      observedBody = await consumeBody(candidate.body);
      return emptyResponse(200);
    }, { credentialResolver: resolverForEnvelope("fixture-credential") });
    const credential = bearerCredential();

    await expect(transport.request({
      ...requestFor(),
      path: "/v1/images/edits",
      credential: { ...credential, purpose: { ...credential.purpose, provider_id: "openai-image" } },
      multipart: {
        fields: { model: "gpt-image-2", prompt: "保留角色外观\nUse the reference image." },
        files: [
          { field: "image[]", grant: first.grant },
          { field: "image[]", grant: second.grant },
        ],
      },
    }, new AbortController().signal)).resolves.toMatchObject({ status: 200 });

    const contentType = observedHeaders?.["content-type"];
    const boundary = contentType?.match(/^multipart\/form-data; boundary=([A-Za-z0-9-]+)$/u)?.[1];
    expect(boundary).toBeDefined();
    expect(executorCalls).toBe(1);
    expect(observedHeaders?.["content-length"]).toBe(String(observedBody?.byteLength));
    expect(new TextDecoder().decode(observedBody)).toBe(
      `--${boundary}\r\n` +
      "Content-Disposition: form-data; name=\"model\"\r\n\r\n" +
      "gpt-image-2\r\n" +
      `--${boundary}\r\n` +
      "Content-Disposition: form-data; name=\"prompt\"\r\n\r\n" +
      "保留角色外观\nUse the reference image.\r\n" +
      `--${boundary}\r\n` +
      "Content-Disposition: form-data; name=\"image[]\"; filename=\"first.png\"\r\n" +
      "Content-Type: image/png\r\n\r\n" +
      "first-image\r\n" +
      `--${boundary}\r\n` +
      "Content-Disposition: form-data; name=\"image[]\"; filename=\"second.jpg\"\r\n" +
      "Content-Type: image/jpeg\r\n\r\n" +
      "second-image\r\n" +
      `--${boundary}--\r\n`,
    );
    expect(first.state()).toEqual({ opens: 1, returns: 0 });
    expect(second.state()).toEqual({ opens: 1, returns: 0 });
  });

  it("rejects other multipart control characters and keeps multiline fields scoped to the OpenAI Image edit prompt", async () => {
    const executor = vi.fn(async () => emptyResponse());
    const transport = transportFor(executor);
    const credential = bearerCredential();
    const upload = grantFor({ bytes: [Uint8Array.of(1)] });
    for (const [path, provider_id, field, value] of [
      ["/submit", "openai-image", "prompt", "one\ntwo"],
      ["/v1/images/edits", "test-provider", "prompt", "one\ntwo"],
      ["/v1/images/edits", "openai-image", "model", "one\ntwo"],
      ["/v1/images/edits", "openai-image", "prompt", "one\r\ntwo"],
    ] as const) {
      await expect(transport.request({
        ...requestFor(),
        path,
        credential: { ...credential, purpose: { ...credential.purpose, provider_id } },
        multipart: { fields: { [field]: value }, files: [{ field: "image[]", grant: upload.grant }] },
      }, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    }
    expect(upload.state().opens).toBe(0);
    expect(executor).not.toHaveBeenCalled();
  });

  it.each([4_310, 20_000])("streams an unchanged OpenAI Image edit prompt of %i characters with four references", async (length) => {
    const prompt = "海".repeat(1_140) + "\n" + "a".repeat(length - 1_141);
    const uploads = Array.from({ length: 4 }, () => grantFor({ bytes: [Uint8Array.of(1)] }));
    let observedBody: Uint8Array | undefined;
    let observedHeaders: Readonly<Record<string, string>> | undefined;
    const transport = transportFor(async (_url, options) => {
      const candidate = options as {
        readonly body?: AsyncIterable<Uint8Array>;
        readonly headers?: Readonly<Record<string, string>>;
      };
      observedHeaders = candidate.headers;
      observedBody = await consumeBody(candidate.body);
      return emptyResponse();
    }, { credentialResolver: resolverForEnvelope("fixture-credential") });
    const credential = bearerCredential();

    await expect(transport.request({
      ...requestFor(),
      path: "/v1/images/edits",
      credential: { ...credential, purpose: { ...credential.purpose, provider_id: "openai-image" } },
      multipart: { fields: { prompt }, files: uploads.map(({ grant }) => ({ field: "image[]", grant })) },
    }, new AbortController().signal)).resolves.toMatchObject({ status: 200 });

    expect(observedHeaders?.["content-length"]).toBe(String(observedBody?.byteLength));
    expect(new TextDecoder().decode(observedBody)).toContain(
      `Content-Disposition: form-data; name="prompt"\r\n\r\n${prompt}\r\n`,
    );
    expect(uploads.map((upload) => upload.state().opens)).toEqual([1, 1, 1, 1]);
  });

  it("keeps the generic multipart limit and bounds the OpenAI Image edit prompt", async () => {
    const executor = vi.fn(async () => emptyResponse());
    const transport = transportFor(executor);
    const credential = bearerCredential();
    const upload = grantFor({ bytes: [Uint8Array.of(1)] });
    for (const [path, provider_id, field, length] of [
      ["/submit", "openai-image", "prompt", 4_097],
      ["/v1/images/edits", "test-provider", "prompt", 4_097],
      ["/v1/images/edits", "openai-image", "model", 4_097],
      ["/v1/images/edits", "openai-image", "prompt", 20_001],
    ] as const) {
      await expect(transport.request({
        ...requestFor(),
        path,
        credential: { ...credential, purpose: { ...credential.purpose, provider_id } },
        multipart: { fields: { [field]: "a".repeat(length) }, files: [{ field: "image[]", grant: upload.grant }] },
      }, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    }
    expect(upload.state().opens).toBe(0);
    expect(executor).not.toHaveBeenCalled();
  });

  it("allows image[] only for authentic image grants and rejects other array spellings", async () => {
    let executorCalls = 0;
    const transport = transportFor(async () => {
      executorCalls += 1;
      return emptyResponse();
    });
    const invalid = ["other[]", "image[0]", "image[][]", "image\r\n[]"];
    for (const field of invalid) {
      const upload = grantFor({ bytes: [Uint8Array.of(1)] });
      await expect(transport.request({
        ...requestFor(),
        multipart: { fields: {}, files: [{ field, grant: upload.grant }] },
      }, new AbortController().signal)).rejects.toMatchObject({
        failure: { code: "CONFIG_INVALID" },
      });
      expect(upload.state().opens).toBe(0);
    }
    const video = grantFor({
      bytes: [Uint8Array.of(1)],
      contentType: "video/mp4",
      filename: "clip.mp4",
      kind: "video",
    });
    await expect(transport.request({
      ...requestFor(),
      multipart: { fields: {}, files: [{ field: "image[]", grant: video.grant }] },
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(video.state().opens).toBe(0);
    expect(executorCalls).toBe(0);
  });

  it("expands only media response bodies beyond the ordinary eight MiB cap", async () => {
    const ordinaryBytes = MAX_PROVIDER_RESPONSE_BODY_BYTES + 1;
    const plainRequest = requestFor();
    const controlRequest: ProviderHttpRequest = {
      headers: plainRequest.headers,
      limits: plainRequest.limits,
      method: plainRequest.method,
      operation: plainRequest.operation,
      origin: plainRequest.origin,
      path: plainRequest.path,
      proxy: plainRequest.proxy,
    };
    const control = new ProviderHttpTransport(runtimeOptionsFor(async () =>
      responseWithBytes(ordinaryBytes, "control-body-must-not-leak")
    ));
    const controlError = await control.request(
      controlRequest,
      new AbortController().signal,
    ).catch((error: unknown) => error);
    expect(controlError).toMatchObject({ failure: { code: "UPSTREAM_REJECTED" } });
    expect(JSON.stringify(controlError)).not.toContain("control-body-must-not-leak");

    const media = mediaBoundary.createTransport(runtimeOptionsFor(async () =>
      responseWithBytes(ordinaryBytes, "media-body")
    ));
    await expect(media.request(requestFor(), new AbortController().signal)).resolves.toMatchObject({
      body: expect.objectContaining({ byteLength: ordinaryBytes }),
      status: 200,
    });

    const oversizedMedia = mediaBoundary.createTransport(runtimeOptionsFor(async () =>
      responseWithBytes(MAX_PROVIDER_MEDIA_JSON_BODY_BYTES + 1, "media-body-must-not-leak")
    ));
    const mediaError = await oversizedMedia.request(
      requestFor(),
      new AbortController().signal,
    ).catch((error: unknown) => error);
    expect(mediaError).toMatchObject({ failure: { code: "UPSTREAM_REJECTED" } });
    expect(JSON.stringify(mediaError)).not.toContain("media-body-must-not-leak");
  });

  it.each([
    { declared: 4, label: "underflow", payload: "abc" },
    { declared: 2, label: "overflow", payload: "abc" },
  ])("rejects actual multipart $label against the declared grant length", async ({ declared, payload }) => {
    const upload = grantFor({
      bytes: [new TextEncoder().encode(payload)],
      byteLength: declared,
    });
    const transport = transportFor(async (_url, options) => {
      await consumeBody((options as { readonly body?: AsyncIterable<Uint8Array> }).body);
      return emptyResponse();
    });

    await expect(transport.request({
      ...requestFor(),
      multipart: { fields: {}, files: [{ field: "image", grant: upload.grant }] },
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    if (payload.length > declared) expect(upload.state().returns).toBe(1);
  });

  it("rejects extra multipart structure, unsafe names, and more than sixteen files before opening a stream", async () => {
    let executorCalls = 0;
    const transport = transportFor(async () => {
      executorCalls += 1;
      return emptyResponse();
    });
    const uploads = Array.from({ length: 17 }, (_value, index) => grantFor({
      bytes: [Uint8Array.of(index)],
      filename: `image-${index}.png`,
    }));

    await expect(transport.request({
      ...requestFor(),
      multipart: {
        fields: {},
        files: uploads.map(({ grant }, index) => ({ field: `image_${index}`, grant })),
      },
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    await expect(transport.request({
      ...requestFor(),
      multipart: {
        extra: "part",
        fields: {},
        files: [{ field: "image", grant: uploads[0]!.grant }],
      } as never,
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    await expect(transport.request({
      ...requestFor(),
      multipart: {
        fields: { "unsafe\r\nname": "value" },
        files: [{ field: "image", grant: uploads[0]!.grant }],
      },
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(executorCalls).toBe(0);
    expect(uploads.every((upload) => upload.state().opens === 0)).toBe(true);
  });

  it("rejects unsafe grant filenames and unsupported MIME-kind combinations at issuance", () => {
    const issuer = mediaBoundary.grantIssuer;
    const open = async function* () { yield Uint8Array.of(1); };

    expect(() => issuer.issue({
      byte_length: 1,
      content_type: "image/png",
      filename: "unsafe\r\nname.png",
      kind: "image",
      open,
    })).toThrow();
    expect(() => issuer.issue({
      byte_length: 1,
      content_type: "video/mp4",
      filename: "mismatch.mp4",
      kind: "image",
      open,
    })).toThrow();
    expect(() => issuer.issue({
      byte_length: 1,
      content_type: "application/octet-stream",
      filename: "unknown.bin",
      kind: "video",
      open,
    })).toThrow();
  });

  it.each([
    {
      grants: [{ byteLength: (20 * MIB) + 1, kind: "image" as const }],
      label: "20 MiB per image",
    },
    {
      grants: Array.from({ length: 4 }, () => ({ byteLength: (16 * MIB) + 1, kind: "image" as const })),
      label: "64 MiB aggregate images",
    },
    {
      grants: [{ byteLength: (20 * MIB) + 1, kind: "audio" as const }],
      label: "20 MiB per audio",
    },
    {
      grants: [{ byteLength: (128 * MIB) + 1, kind: "video" as const }],
      label: "128 MiB per video",
    },
    {
      grants: [
        { byteLength: 120 * MIB, kind: "video" as const },
        { byteLength: 20 * MIB, kind: "image" as const },
        { byteLength: 20 * MIB, kind: "audio" as const },
        { byteLength: 1, kind: "image" as const },
      ],
      label: "160 MiB aggregate media",
    },
  ])("enforces the $label limit from declared lengths without allocating it", async ({ grants, label: _label }) => {
    let executorCalls = 0;
    const uploads = grants.map(({ byteLength, kind }, index) => grantFor({
      byteLength,
      bytes: [Uint8Array.of(index)],
      contentType: contentTypeFor(kind),
      filename: `part-${index}${extensionFor(kind)}`,
      kind,
    }));
    const transport = transportFor(async () => {
      executorCalls += 1;
      return emptyResponse();
    });

    await expect(transport.request({
      ...requestFor(),
      multipart: {
        fields: {},
        files: uploads.map(({ grant }, index) => ({ field: `part_${index}`, grant })),
      },
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(executorCalls).toBe(0);
    expect(uploads.every((upload) => upload.state().opens === 0)).toBe(true);
  });

  it("sends bounded canonical JSON media with a known content length", async () => {
    let observedBody: Uint8Array | undefined;
    let sentBody: Uint8Array | undefined;
    let observedHeaders: Readonly<Record<string, string>> | undefined;
    const transport = transportFor(async (_url, options) => {
      const candidate = options as {
        readonly body?: Uint8Array;
        readonly headers?: Readonly<Record<string, string>>;
      };
      sentBody = candidate.body;
      observedBody = candidate.body?.slice();
      observedHeaders = candidate.headers;
      return emptyResponse();
    });

    await transport.request({
      ...requestFor(),
      json: { z: 1, image: "data:image/png;base64,AQ==" },
    }, new AbortController().signal);

    expect(new TextDecoder().decode(observedBody)).toBe(
      "{\"image\":\"data:image/png;base64,AQ==\",\"z\":1}",
    );
    expect(observedHeaders).toMatchObject({
      "content-length": String(observedBody?.byteLength),
      "content-type": "application/json; charset=utf-8",
    });
    expect(sentBody).toBeDefined();
    expect([...sentBody!]).toEqual(Array(sentBody!.byteLength).fill(0));
  });

  it("accepts bounded BMP inputs at grant issuance and JSON transport", async () => {
    let executorCalls = 0;
    const transport = transportFor(async () => {
      executorCalls += 1;
      return emptyResponse();
    });
    const upload = grantFor({
      bytes: [Uint8Array.of(1)],
      contentType: "image/bmp",
      filename: "input.bmp",
      kind: "image",
    });

    await transport.request({
      ...requestFor(),
      json: { image: "data:image/bmp;base64,AQ==" },
    }, new AbortController().signal);

    expect(upload.grant.content_type).toBe("image/bmp");
    expect(executorCalls).toBe(1);
  });

  it("enforces decoded data URL and encoded JSON media bounds before send with small test limits", async () => {
    let executorCalls = 0;
    const transport = transportFor(async () => {
      executorCalls += 1;
      return emptyResponse();
    }, {
      mediaLimits: {
        max_data_url_decoded_bytes: 2,
        max_json_body_bytes: 64,
      },
    });

    await expect(transport.request({
      ...requestFor(),
      json: { image: "data:image/png;base64,AQID" },
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    await expect(transport.request({
      ...requestFor(),
      json: {
        first: "data:image/png;base64,AQ==",
        second: "data:image/png;base64,Ag==",
      },
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    await expect(transport.request({
      ...requestFor(),
      json: { image: "data:image/png;base64,Af==" },
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(executorCalls).toBe(0);
  });

  it("supports bodyless DELETE while rejecting any DELETE body before send", async () => {
    const observations: unknown[] = [];
    let executorCalls = 0;
    const transport = transportFor(async () => {
      executorCalls += 1;
      return emptyResponse(204);
    }, { observations });

    const response = await transport.request({
      ...requestFor(),
      method: "DELETE",
      operation: "read",
    }, new AbortController().signal);
    await expect(transport.request({
      ...requestFor(),
      json: { task: "remote" },
      method: "DELETE",
      operation: "read",
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });

    expect(response.status).toBe(204);
    expect(executorCalls).toBe(1);
    expect(observations).toEqual([{ idempotent: true, method: "DELETE" }]);
  });

  it("rejects every submit redirect without replaying a media request", async () => {
    let executorCalls = 0;
    const upload = grantFor({ bytes: [Uint8Array.of(1)] });
    const transport = transportFor(async () => {
      executorCalls += 1;
      return {
        body: (async function* () {})(),
        headers: { location: "/submit" },
        statusCode: 307,
      } as never;
    });

    await expect(transport.request({
      ...requestFor(),
      multipart: { fields: {}, files: [{ field: "image", grant: upload.grant }] },
      operation: "idempotent-submit",
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "UPSTREAM_REJECTED" },
    });
    expect(executorCalls).toBe(1);
    expect(upload.state().opens).toBeLessThanOrEqual(1);
  });

  it.each([307, 308])("rejects a %s redirect for a read-labeled body without replay", async (statusCode) => {
    let executorCalls = 0;
    const observations: unknown[] = [];
    const upload = grantFor({ bytes: [Uint8Array.of(1)] });
    const transport = transportFor(async (_url, options) => {
      executorCalls += 1;
      await consumeBody((options as { readonly body?: AsyncIterable<Uint8Array> }).body);
      return {
        body: (async function* () {})(),
        headers: { location: "/submit" },
        statusCode,
      } as never;
    }, { observations });

    await expect(transport.request({
      ...requestFor(),
      multipart: { fields: {}, files: [{ field: "image", grant: upload.grant }] },
      operation: "read",
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "UPSTREAM_REJECTED" },
    });
    expect(executorCalls).toBe(1);
    expect(upload.state().opens).toBe(1);
    expect(observations).toEqual([{ idempotent: false, method: "POST" }]);
  });

  it("rejects an expired absolute deadline before route authorization or stream use", async () => {
    const lookup = vi.fn(async () => [{ address: "93.184.216.34", family: 4 as const }]);
    const upload = grantFor({ bytes: [Uint8Array.of(1)] });
    let executorCalls = 0;
    const transport = transportFor(async () => {
      executorCalls += 1;
      return emptyResponse();
    }, { lookup });

    await expect(transport.request({
      ...requestFor(),
      deadline_at_ms: NOW_MS,
      multipart: { fields: {}, files: [{ field: "image", grant: upload.grant }] },
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "TIMEOUT" },
    });
    expect(lookup).not.toHaveBeenCalled();
    expect(executorCalls).toBe(0);
    expect(upload.state().opens).toBe(0);
  });

  it("returns the active source iterator on abort and never calls it again", async () => {
    const controller = new AbortController();
    let nextCalls = 0;
    let returnCalls = 0;
    const issuer = mediaBoundary.grantIssuer;
    const grant = issuer.issue({
      byte_length: 2,
      content_type: "image/png",
      filename: "abort.png",
      kind: "image",
      open() {
        const iterator: AsyncIterableIterator<Uint8Array> = {
          [Symbol.asyncIterator]() { return iterator; },
          async next() {
            nextCalls += 1;
            return { done: false as const, value: Uint8Array.of(nextCalls) };
          },
          async return() {
            returnCalls += 1;
            return { done: true as const, value: undefined };
          },
        };
        return iterator;
      },
    });
    const transport = transportFor(async (_url, options) => {
      for await (const chunk of (options as { body: AsyncIterable<Uint8Array> }).body) {
        if (chunk.byteLength === 1) controller.abort();
      }
      return emptyResponse();
    });

    await expect(transport.request({
      ...requestFor(),
      multipart: { fields: {}, files: [{ field: "image", grant }] },
    }, controller.signal)).rejects.toMatchObject({
      failure: { code: "CANCELLED" },
    });
    expect(nextCalls).toBe(1);
    expect(returnCalls).toBe(1);
  });

  it("returns the active source iterator when request execution fails", async () => {
    const upload = grantFor({ bytes: [Uint8Array.of(1), Uint8Array.of(2)] });
    const transport = transportFor(async (_url, options) => {
      for await (const chunk of (options as { body: AsyncIterable<Uint8Array> }).body) {
        if (chunk.byteLength === 1) throw new Error("simulated send failure");
      }
      return emptyResponse();
    });

    await expect(transport.request({
      ...requestFor(),
      multipart: { fields: {}, files: [{ field: "image", grant: upload.grant }] },
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "NETWORK_UNAVAILABLE" },
    });
    expect(upload.state()).toEqual({ opens: 1, returns: 1 });
  });

  it("interrupts a pending source next on caller abort and releases the credential lease", async () => {
    const controller = new AbortController();
    let nextCalls = 0;
    let returnCalls = 0;
    let leaseReleased = false;
    let rejectLateNext: ((reason?: unknown) => void) | undefined;
    const lateNext = new Promise<IteratorResult<Uint8Array>>((_resolve, reject) => {
      rejectLateNext = reject;
    });
    const grant = mediaBoundary.grantIssuer.issue({
      byte_length: 1,
      content_type: "image/png",
      filename: "pending.png",
      kind: "image",
      open() {
        const iterator: AsyncIterableIterator<Uint8Array> = {
          [Symbol.asyncIterator]() { return iterator; },
          next() {
            nextCalls += 1;
            return lateNext;
          },
          return() {
            returnCalls += 1;
            return new Promise(() => {});
          },
        };
        return iterator;
      },
    });
    const transport = transportFor(async (_url, options) => {
      await consumeBody((options as { readonly body?: AsyncIterable<Uint8Array> }).body);
      return emptyResponse();
    }, {
      credentialResolver: resolverWithRelease("lease-secret", () => { leaseReleased = true; }),
    });
    const request = transport.request({
      ...requestFor(),
      credential: bearerCredential(),
      multipart: { fields: {}, files: [{ field: "image", grant }] },
    }, controller.signal);

    await waitUntil(() => nextCalls === 1);
    controller.abort();
    const settled = await Promise.race([
      request.catch((error: unknown) => error),
      delayFor(150).then(() => "still-pending" as const),
    ]);
    expect(settled).not.toBe("still-pending");
    expect(settled).toMatchObject({ failure: { code: "CANCELLED" } });
    expect(returnCalls).toBe(1);
    expect(leaseReleased).toBe(true);

    rejectLateNext?.(new Error("late secret source failure"));
    await delayFor(0);
    expect(nextCalls).toBe(1);
  });

  it("interrupts a pending source next at the absolute total deadline", async () => {
    let nextCalls = 0;
    let returnCalls = 0;
    const grant = mediaBoundary.grantIssuer.issue({
      byte_length: 1,
      content_type: "image/png",
      filename: "deadline.png",
      kind: "image",
      open() {
        const iterator: AsyncIterableIterator<Uint8Array> = {
          [Symbol.asyncIterator]() { return iterator; },
          next() {
            nextCalls += 1;
            return new Promise(() => {});
          },
          return() {
            returnCalls += 1;
            return new Promise(() => {});
          },
        };
        return iterator;
      },
    });
    const transport = transportFor(async (_url, options) => {
      await consumeBody((options as { readonly body?: AsyncIterable<Uint8Array> }).body);
      return emptyResponse();
    });
    const request = transport.request({
      ...requestFor(),
      deadline_at_ms: NOW_MS + 30,
      limits: { ...requestFor().limits, total_timeout_ms: 30 },
      multipart: { fields: {}, files: [{ field: "image", grant }] },
    }, new AbortController().signal);

    const settled = await Promise.race([
      request.catch((error: unknown) => error),
      delayFor(180).then(() => "still-pending" as const),
    ]);
    expect(settled).not.toBe("still-pending");
    expect(settled).toMatchObject({ failure: { code: "TIMEOUT" } });
    expect(nextCalls).toBe(1);
    expect(returnCalls).toBe(1);
  });

  it.each(["endpoint", "proxy", "cancel", "credential", "executor"] as const)(
    "zeroes owned JSON media bytes after a pre-dispatch %s failure",
    async (failureAt) => {
      let observedBody: Uint8Array | undefined;
      let lookupCalls = 0;
      const transport = transportFor(async () => {
        if (failureAt === "executor") throw new Error("executor failed");
        return emptyResponse();
      }, {
        bodyObserver: (body) => { observedBody = body; },
        ...(failureAt === "credential"
          ? { credentialResolver: { async resolve() { throw new Error("credential failed"); } } }
          : {}),
        ...(failureAt === "endpoint" || failureAt === "proxy"
          ? { lookup: async () => {
              lookupCalls += 1;
              if (failureAt === "endpoint" || lookupCalls === 2) {
                throw new Error(`${failureAt} failed`);
              }
              return [{ address: "93.184.216.34", family: 4 as const }];
            } }
          : {}),
      });
      const credential = failureAt === "credential" ? bearerCredential() : undefined;
      const controller = new AbortController();
      if (failureAt === "cancel") controller.abort();

      await expect(transport.request({
        ...requestFor(),
        ...(credential === undefined ? {} : { credential }),
        json: { image: "data:image/png;base64,AQ==" },
        ...(failureAt === "proxy" ? { proxy: { origin: "https://proxy.example" } } : {}),
      }, controller.signal)).rejects.toBeDefined();

      expect(observedBody).toBeDefined();
      expect([...observedBody!]).toEqual(Array(observedBody!.byteLength).fill(0));
    },
  );

  it("zeroes JSON bytes with captured fill intrinsics after post-load prototype patches", async () => {
    const observedBodies: Uint8Array[] = [];
    const typedArrayFillDescriptor = Object.getOwnPropertyDescriptor(
      Uint8Array.prototype,
      "fill",
    );
    const bufferFillDescriptor = Object.getOwnPropertyDescriptor(Buffer.prototype, "fill");
    const noOpFill = function <T extends Uint8Array>(this: T): T {
      return this;
    };
    const outcomes: unknown[] = [];
    try {
      Object.defineProperty(Uint8Array.prototype, "fill", {
        configurable: true,
        value: noOpFill,
        writable: true,
      });
      Object.defineProperty(Buffer.prototype, "fill", {
        configurable: true,
        enumerable: bufferFillDescriptor?.enumerable ?? true,
        value: noOpFill,
        writable: true,
      });

      for (const exit of ["endpoint", "cancel", "success"] as const) {
        const transport = transportFor(async () => emptyResponse(), {
          bodyObserver: (body) => { observedBodies.push(body); },
          ...(exit === "endpoint"
            ? { lookup: async () => { throw new Error("endpoint failed"); } }
            : {}),
        });
        const controller = new AbortController();
        if (exit === "cancel") controller.abort();
        outcomes.push(await transport.request({
          ...requestFor(),
          json: { image: "data:image/png;base64,AQ==" },
        }, controller.signal).catch((error: unknown) => error));
      }
    } finally {
      if (typedArrayFillDescriptor === undefined) {
        delete (Uint8Array.prototype as { fill?: unknown }).fill;
      } else {
        Object.defineProperty(Uint8Array.prototype, "fill", typedArrayFillDescriptor);
      }
      if (bufferFillDescriptor !== undefined) {
        Object.defineProperty(Buffer.prototype, "fill", bufferFillDescriptor);
      }
    }

    expect(outcomes[0]).toBeDefined();
    expect(outcomes[1]).toBeDefined();
    expect(outcomes[2]).toMatchObject({ status: 200 });
    expect(observedBodies).toHaveLength(3);
    for (const body of observedBodies) {
      expect([...body]).toEqual(Array(body.byteLength).fill(0));
    }
  });

  it("creates the exact request-scoped Kling HS256 JWT without exposing it to diagnostics", async () => {
    const diagnostics: unknown[] = [];
    let authorization: string | undefined;
    const transport = transportFor(async (_url, options) => {
      authorization = (options as { readonly headers?: Readonly<Record<string, string>> })
        .headers?.authorization;
      return emptyResponse();
    }, {
      credentialResolver: resolverForEnvelope(JSON.stringify({
        access_key: "access-key",
        kind: "kling-access-secret",
        schema_version: 1,
        secret_key: "secret-key",
      })),
      observations: diagnostics,
    });

    await transport.request({
      ...requestFor(),
      credential: klingCredential(),
      method: "GET",
      operation: "read",
    }, new AbortController().signal);

    expect(authorization).toMatch(/^Bearer [^.]+\.[^.]+\.[^.]+$/u);
    const token = authorization!.slice("Bearer ".length);
    const [encodedHeader, encodedPayload, signature] = token.split(".");
    expect(decodeJwtPart(encodedHeader!)).toEqual({ alg: "HS256", typ: "JWT" });
    expect(decodeJwtPart(encodedPayload!)).toEqual({
      iss: "access-key",
      iat: 1_700_000_000,
      nbf: 1_699_999_995,
      exp: 1_700_001_800,
    });
    expect(signature).toBe(createHmac("sha256", "secret-key")
      .update(`${encodedHeader}.${encodedPayload}`)
      .digest("base64url"));
    const serializedDiagnostics = JSON.stringify(diagnostics);
    expect(serializedDiagnostics).not.toContain("access-key");
    expect(serializedDiagnostics).not.toContain("secret-key");
    expect(serializedDiagnostics).not.toContain(token);
  });

  it.each([
    {
      envelope: "{\"access_key\":\"access-key\",\"access_key\":\"other\",\"kind\":\"kling-access-secret\",\"schema_version\":1,\"secret_key\":\"secret-key\"}",
      label: "duplicate JSON keys",
    },
    {
      envelope: JSON.stringify({ access_key: "access-key", kind: "bearer", schema_version: 1, secret_key: "secret-key" }),
      label: "credential kind mismatch",
    },
    {
      envelope: JSON.stringify({ access_key: "access key", kind: "kling-access-secret", schema_version: 1, secret_key: "secret-key" }),
      label: "invalid access-key characters",
    },
    {
      envelope: JSON.stringify({ access_key: "access-key", kind: "kling-access-secret", schema_version: 1, secret_key: "x".repeat(513) }),
      label: "invalid secret-key bounds",
    },
    {
      envelope: "{\"__proto__\":{\"access_key\":\"access-key\",\"kind\":\"kling-access-secret\",\"schema_version\":1,\"secret_key\":\"secret-key\"}}",
      label: "prototype-only required fields",
    },
    {
      envelope: JSON.stringify({ access_key: "access-key", extra: true, kind: "kling-access-secret", schema_version: 1, secret_key: "secret-key" }),
      label: "extra envelope fields",
    },
    {
      envelope: "{\"access_key\":\"access-key\",\"constructor\":{},\"kind\":\"kling-access-secret\",\"schema_version\":1,\"secret_key\":\"secret-key\"}",
      label: "constructor pollution",
    },
  ])("rejects Kling $label before sending", async ({ envelope }) => {
    let executorCalls = 0;
    const transport = transportFor(async () => {
      executorCalls += 1;
      return emptyResponse();
    }, { credentialResolver: resolverForEnvelope(envelope) });

    await expect(transport.request({
      ...requestFor(),
      credential: klingCredential(),
      method: "GET",
      operation: "read",
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(executorCalls).toBe(0);
  });

  it("rejects inherited accessor-only Kling fields without invoking them", async () => {
    let getterCalls = 0;
    const inherited = {
      configurable: true,
      get() {
        getterCalls += 1;
        return "access-key";
      },
    };
    Object.defineProperties(Object.prototype, {
      access_key: inherited,
      schema_version: { ...inherited, get: () => { getterCalls += 1; return 1; } },
      secret_key: { ...inherited, get: () => { getterCalls += 1; return "secret-key"; } },
    });
    try {
      let executorCalls = 0;
      const transport = transportFor(async () => {
        executorCalls += 1;
        return emptyResponse();
      }, {
        credentialResolver: resolverForEnvelope('{"kind":"kling-access-secret"}'),
      });

      await expect(transport.request({
        ...requestFor(),
        credential: klingCredential(),
        method: "GET",
        operation: "read",
      }, new AbortController().signal)).rejects.toMatchObject({
        failure: { code: "CONFIG_INVALID" },
      });
      expect(getterCalls).toBe(0);
      expect(executorCalls).toBe(0);
    } finally {
      delete (Object.prototype as Record<string, unknown>).access_key;
      delete (Object.prototype as Record<string, unknown>).schema_version;
      delete (Object.prototype as Record<string, unknown>).secret_key;
    }
  });

  it("preserves network failure normalization after request-scoped Kling signing", async () => {
    let envelopeAfterConsumer: Uint8Array | undefined;
    const transport = transportFor(async () => {
      throw new Error("simulated upstream failure");
    }, {
      credentialResolver: resolverForEnvelopeWithObservation(
        JSON.stringify({
          access_key: "access-key",
          kind: "kling-access-secret",
          schema_version: 1,
          secret_key: "secret-key",
        }),
        (bytes) => { envelopeAfterConsumer = bytes.slice(); },
      ),
    });

    const failure = await transport.request({
      ...requestFor(),
      credential: klingCredential(),
      method: "GET",
      operation: "read",
    }, new AbortController().signal).catch((error: unknown) => error);

    expect(failure).toMatchObject({ failure: { code: "NETWORK_UNAVAILABLE" } });
    expect(JSON.stringify(failure)).not.toMatch(/access-key|secret-key|eyJ/u);
    expect(envelopeAfterConsumer).toBeDefined();
    expect([...envelopeAfterConsumer!]).toEqual(
      Array(envelopeAfterConsumer!.byteLength).fill(0),
    );
  });

  it("rejects an unsafe JWT clock before resolving a credential", async () => {
    const resolve = vi.fn(async () => observingLease("unused"));
    const transport = transportFor(async () => emptyResponse(), {
      clock: { now: () => Number.NaN },
      credentialResolver: { resolve },
    });

    await expect(transport.request({
      ...requestFor(),
      credential: klingCredential(),
      deadline_at_ms: NOW_MS + 1_000,
      method: "GET",
      operation: "read",
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(resolve).not.toHaveBeenCalled();
  });
});

function requestFor(): ProviderMediaHttpRequest {
  return {
    deadline_at_ms: NOW_MS + 1_000,
    headers: {},
    limits: {
      connect_timeout_ms: 200,
      first_byte_timeout_ms: 200,
      idle_timeout_ms: 200,
      total_timeout_ms: 500,
    },
    method: "POST",
    operation: "non-idempotent-submit",
    origin: "https://provider.example",
    path: "/submit",
    proxy: null,
  };
}

function transportFor(
  executor: Parameters<typeof withProviderHttpTransportRequestExecutor>[1],
  options: {
    readonly boundary?: ProviderMediaHttpBoundary;
    readonly clock?: { now(): number };
    readonly credentialResolver?: CredentialResolverPort;
    readonly lookup?: ConstructorParameters<typeof ProviderEndpointPolicy>[0]["lookup"];
    readonly mediaLimits?: {
      readonly max_data_url_decoded_bytes: number;
      readonly max_json_body_bytes: number;
    };
    readonly observations?: unknown[];
    readonly bodyObserver?: (body: Uint8Array) => void;
  } = {},
): ProviderMediaHttpTransport {
  let transportOptions = withProviderHttpTransportRequestExecutor({
    clock: options.clock ?? { now: () => NOW_MS },
    credentialResolver: options.credentialResolver ?? {
      async resolve() {
        throw new Error("Credential resolution was not expected");
      },
    },
    endpointPolicy: new ProviderEndpointPolicy({
      lookup: options.lookup ?? (async () => [{ address: "93.184.216.34", family: 4 as const }]),
    }),
  }, executor);
  if (options.observations !== undefined) {
    transportOptions = withProviderHttpTransportRequestObserver(
      transportOptions,
      (observation) => options.observations!.push(observation),
    );
  }
  if (options.mediaLimits !== undefined) {
    transportOptions = withProviderMediaHttpTransportTestLimits(
      transportOptions,
      options.mediaLimits,
    );
  }
  if (options.bodyObserver !== undefined) {
    transportOptions = withProviderMediaHttpTransportBodyObserver(
      transportOptions,
      options.bodyObserver,
    );
  }
  return (options.boundary ?? mediaBoundary).createTransport(transportOptions);
}

function runtimeOptionsFor(
  executor: Parameters<typeof withProviderHttpTransportRequestExecutor>[1],
) {
  return withProviderHttpTransportRequestExecutor({
    clock: { now: () => NOW_MS },
    credentialResolver: {
      async resolve() {
        throw new Error("Credential resolution was not expected");
      },
    },
    endpointPolicy: new ProviderEndpointPolicy({
      lookup: async () => [{ address: "93.184.216.34", family: 4 as const }],
    }),
  }, executor);
}

function responseWithBytes(byteLength: number, prefix: string) {
  return {
    body: (async function* () {
      const first = new TextEncoder().encode(prefix);
      yield first;
      let remaining = byteLength - first.byteLength;
      while (remaining > 0) {
        const size = Math.min(MIB, remaining);
        yield new Uint8Array(size);
        remaining -= size;
      }
    })(),
    headers: {},
    statusCode: 200,
  } as never;
}

function grantFor(options: {
  readonly byteLength?: number;
  readonly bytes: readonly Uint8Array[];
  readonly contentType?: string;
  readonly filename?: string;
  readonly kind?: "audio" | "image" | "video";
  readonly issuer?: DirectMediaUploadGrantIssuer;
}): {
  readonly grant: DirectMediaUploadGrant;
  state(): { readonly opens: number; readonly returns: number };
} {
  let opens = 0;
  let returns = 0;
  const issuer = options.issuer ?? mediaBoundary.grantIssuer;
  const grant = issuer.issue({
    byte_length: options.byteLength ?? options.bytes.reduce((total, chunk) => total + chunk.byteLength, 0),
    content_type: options.contentType ?? "image/png",
    filename: options.filename ?? "input.png",
    kind: options.kind ?? "image",
    open() {
      opens += 1;
      let index = 0;
      let done = false;
      const iterator: AsyncIterableIterator<Uint8Array> = {
        [Symbol.asyncIterator]() { return iterator; },
        async next() {
          if (done || index >= options.bytes.length) {
            done = true;
            return { done: true as const, value: undefined };
          }
          const value = options.bytes[index++]!;
          return { done: false as const, value };
        },
        async return() {
          if (!done) returns += 1;
          done = true;
          return { done: true as const, value: undefined };
        },
      };
      return iterator;
    },
  });
  return { grant, state: () => ({ opens, returns }) };
}

function contentTypeFor(kind: "audio" | "image" | "video"): string {
  if (kind === "audio") return "audio/mpeg";
  if (kind === "video") return "video/mp4";
  return "image/png";
}

function extensionFor(kind: "audio" | "image" | "video"): string {
  if (kind === "audio") return ".mp3";
  if (kind === "video") return ".mp4";
  return ".png";
}

async function consumeBody(body: AsyncIterable<Uint8Array> | undefined): Promise<Uint8Array> {
  if (body === undefined) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of body) {
    chunks.push(chunk);
    bytes += chunk.byteLength;
  }
  return new Uint8Array(Buffer.concat(chunks, bytes));
}

function emptyResponse(statusCode = 200) {
  return {
    body: (async function* () {})(),
    headers: {},
    statusCode,
  } as never;
}

function klingCredential() {
  return {
    credential_ref: credentialRef,
    placements: [{ kind: "kling-jwt-hs256" }] as const,
    purpose: {
      authorization: "bearer" as const,
      kind: "provider-http" as const,
      profile_id: "provider_profile_01j00000000000000000000000" as const,
      provider_id: "kling",
    },
  };
}

function bearerCredential() {
  return {
    credential_ref: credentialRef,
    placements: [{ kind: "bearer" }] as const,
    purpose: {
      authorization: "bearer" as const,
      kind: "provider-http" as const,
      profile_id: "provider_profile_01j00000000000000000000000" as const,
      provider_id: "test-provider",
    },
  };
}

function resolverForEnvelope(envelope: string): CredentialResolverPort {
  return {
    async resolve() {
      return observingLease(envelope);
    },
  };
}

function resolverForEnvelopeWithObservation(
  envelope: string,
  observe: (bytes: Uint8Array) => void,
): CredentialResolverPort {
  return {
    async resolve() {
      return {
        async use<T>(consumer: (secret: Uint8Array) => Promise<T>): Promise<T> {
          const bytes = new TextEncoder().encode(envelope);
          try {
            return await consumer(bytes);
          } finally {
            observe(bytes);
            bytes.fill(0);
          }
        },
      };
    },
  };
}

function observingLease(value: string): CredentialLease {
  return {
    async use<T>(consumer: (secret: Uint8Array) => Promise<T>): Promise<T> {
      const bytes = new TextEncoder().encode(value);
      try {
        return await consumer(bytes);
      } finally {
        bytes.fill(0);
      }
    },
  };
}

function resolverWithRelease(value: string, released: () => void): CredentialResolverPort {
  return {
    async resolve() {
      return {
        async use<T>(consumer: (secret: Uint8Array) => Promise<T>): Promise<T> {
          const bytes = new TextEncoder().encode(value);
          try {
            return await consumer(bytes);
          } finally {
            bytes.fill(0);
            released();
          }
        },
      };
    },
  };
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return;
    await delayFor(1);
  }
  throw new Error("Timed out waiting for media stream state");
}

function delayFor(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function decodeJwtPart(value: string): unknown {
  return JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
}
