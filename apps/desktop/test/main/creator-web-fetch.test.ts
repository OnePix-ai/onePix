import https from "node:https";
import {fakePage,fakeAddresses} from "./creator-web-fetch-fixture.js";
import { afterEach, expect, it, vi } from "vitest";
import { fetchCreatorPage } from "../../src/main/creator-web-fetch.js";

afterEach(() => {vi.restoreAllMocks();});
const input = {schema_version:1, url:"https://example.org/report"};
const signal = new AbortController().signal;

it("rejects credentials, private addresses, DNS mixtures and non-HTTPS before dispatch", async () => {
  const resolve = fakeAddresses([{address:"8.8.8.8",family:4},{address:"10.0.0.1",family:4}]);
  const send = vi.spyOn(https,"get").mockImplementation(() => { throw Error("unexpected network"); });
  const consume = vi.fn(async () => {});
  for (const url of [
    input.url, "http://example.org/", "https://localhost/", "https://127.0.0.1/", "https://[::1]/",
    "https://u:p@example.org/", "https://8.8.8.8/?api_key=private", "https://8.8.8.8/?%74oken=private",
    "https://8.8.8.8:8443/", "https://169.254.169.254/", "https://metadata.google.internal./",
  ]) await expect(fetchCreatorPage({...input,url},signal,consume)).rejects.toThrow();
  await expect(fetchCreatorPage({...input,headers:{Authorization:"secret"}},signal,consume)).rejects.toThrow();
  await expect(fetchCreatorPage(input,AbortSignal.abort(),consume)).rejects.toThrow();
  expect(resolve).toHaveBeenCalledOnce();
  expect(consume).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it.each([
  [302, {"content-type":"text/plain", location:"https://example.org/other"}, "redirect"],
  [200, {"content-type":"application/octet-stream"}, "binary"],
  [200, {"content-type":"text/html", "content-encoding":"gzip"}, "compressed"],
  [200, {"content-type":"text/plain"}, Buffer.from([0xff])],
  [200, {"content-type":"text/plain", "content-length":"262145"}, "too large"],
  [200, {"content-type":"text/plain"}, Buffer.alloc(262145, 65)],
] as const)("rejects an unsupported response without retrying or following redirects", async (status, headers, bytes) => {
  const {reply,send} = fakePage(status,headers,bytes);
  await expect(fetchCreatorPage(input,signal,async()=>{})).rejects.toThrow();
  expect(send).toHaveBeenCalledOnce();
  expect(reply.destroyed).toBe(true);
});

it("keeps a valid UTF-8 prefix and charges the entire response body against the original budget", async () => {
  const text = "素".repeat(10_000);
  fakePage(200,{"content-type":"text/plain; charset=utf-8"},text);
  const consume = vi.fn(async () => {});
  expect(await fetchCreatorPage(input,signal,consume)).toMatchObject({
    body:{kind:"text",content:"素".repeat(5461)},truncated:true,
  });
  expect(consume.mock.calls).toEqual([[{network_requests:1,bytes:0}],[{network_requests:0,bytes:30_000}]]);
});

it("stops before dispatch if the original request budget is exhausted", async () => {
  const {send} = fakePage(200,{"content-type":"text/plain"},"stale");
  await expect(fetchCreatorPage(input,signal,async()=>{throw Error("exhausted");})).rejects.toThrow("exhausted");
  expect(send).not.toHaveBeenCalled();
});
