import { describe, expect, it, vi } from "vitest";
import { createProviderMediaHttpBoundary } from "../src/node/utility-media-http-boundary.js";
import { uploadHappyWanResource } from "../src/dashscope/happywan-upload.js";
import type { ProviderMediaHttpRequest } from "../src/node/media-http-transport.js";

const origin = "https://ws-demo.cn-beijing.maas.aliyuncs.com";
const directory = "dashscope-instant/123/2026-12-09/uuid";
const host = "https://dashscope-file-test.oss-cn-beijing.aliyuncs.com";
const request: ProviderMediaHttpRequest = {
  origin, method: "GET", path: "/api/v1/uploads", operation: "read", proxy: null, deadline_at_ms: 9999,
  limits: { connect_timeout_ms: 100, first_byte_timeout_ms: 100, idle_timeout_ms: 100, total_timeout_ms: 1000 },
  headers: { accept: "application/json" },
  credential: { credential_ref: "credential_01jv0000000000000000000000", placements: [{kind:"bearer"}],
    purpose: {authorization:"bearer",kind:"provider-http",profile_id:"provider_profile_01jv0000000000000000000000",provider_id:"dashscope"} },
};
const bytes = Uint8Array.of(1);
const grant = createProviderMediaHttpBoundary().grantIssuer.issue({filename:"clip.mp4",content_type:"video/mp4",kind:"video",byte_length:1,async *open(){yield bytes;}});
const input = {grant, size:1, content_type:"video/mp4", filename:"clip.mp4"};
function service(uploadHost: string) {
  return vi.fn(async (value: ProviderMediaHttpRequest) => ({status:200,headers:{},body:new TextEncoder().encode(JSON.stringify(
    value.method === "GET" ? {data:{upload_dir:directory,upload_host:uploadHost,policy:"policy",signature:"signature",oss_access_key_id:"access",
      max_file_size_mb:5,x_oss_object_acl:"private",x_oss_forbid_overwrite:"true"}} : {}
  ))}));
}
describe("HappyWan local reference video upload", () => {
  it("gets same-workspace upload policy and posts the file to regional OSS without the model bearer", async () => {
    const send = service(host);
    const url = await uploadHappyWanResource({request,model:"happywan",resource:input,send,signal:new AbortController().signal});
    expect(send.mock.calls[0]?.[0]).toMatchObject({origin,query:{model:"happywan",action:"getPolicy"},credential:request.credential});
    const upload = send.mock.calls[1]![0];
    expect(upload).toMatchObject({origin:host,path:"/",redirectPolicy:"reject",method:"POST",multipart:{files:[{field:"file",grant}]}});
    expect(upload.credential).toBeUndefined();
    expect(url).toBe("oss://" + upload.multipart!.fields.key);
    expect(url.startsWith("oss://" + directory + "/")).toBe(true);
  });
  it.each(["https://unexpected.example", "https://user-bucket.oss-cn-beijing.aliyuncs.com"])("rejects a policy naming %s before sharing the grant", async (foreignHost) => {
    const send = service(foreignHost);
    await expect(uploadHappyWanResource({request,model:"happywan",resource:input,send,signal:new AbortController().signal})).rejects.toThrow();
    expect(send).toHaveBeenCalledOnce();
  });
});
