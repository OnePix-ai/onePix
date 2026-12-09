import { authorizeHappyWanPolicyUpload } from "../internal/happywan-upload-authority.js";
import { randomUUID } from "node:crypto";
import { bailianWorkspaceRegion } from "@onepix/model-ports";
import { z } from "zod";
import type { DirectMediaResolvedResource } from "../direct-media/materialization.js";
import type { ProviderMediaHttpRequest, ProviderMediaHttpTransport } from "../node/media-http-transport.js";
import { parseDashScopeProviderJson } from "./schemas.js";

const token = z.string().min(1).max(4096).regex(/^[^\u0000-\u001f\u007f]+$/u);
const policySchema = z.object({
  data: z.object({
    upload_host: z.string().url(),
    upload_dir: z.string().max(512).regex(/^dashscope-instant(?:\/[a-zA-Z0-9_-]+)+$/u),
    policy: token, signature: token, oss_access_key_id: token,
    x_oss_object_acl: z.literal("private"),
    x_oss_forbid_overwrite: z.literal("true"),
    max_file_size_mb: z.coerce.number().positive().finite(),
  }),
});

export function supportsHappyWanLocalUpload(origin: string): boolean {
  const region = bailianWorkspaceRegion(origin);
  return region === "cn-beijing" || region === "ap-southeast-1";
}

export async function uploadHappyWanResource(input: {
  request: ProviderMediaHttpRequest;
  resource: DirectMediaResolvedResource;
  model: string;
  signal: AbortSignal;
  send: ProviderMediaHttpTransport["request"];
}): Promise<string> {
  const { request, resource, signal, send, model } = input;
  if (!supportsHappyWanLocalUpload(request.origin) ||
      request.credential?.purpose.provider_id !== "dashscope") throw new TypeError("Regional upload is unavailable");
  const response = await send({ ...request, method: "GET", path: "/api/v1/uploads",
    operation: "read", redirectPolicy: "reject", query: { action: "getPolicy", model } }, signal);
  if (response.status !== 200) throw new TypeError("Upload policy unavailable");
  const policy = policySchema.parse(parseDashScopeProviderJson(response.body)).data;
  const region = bailianWorkspaceRegion(request.origin)!;
  const host = new URL(policy.upload_host);
  const ossSuffix = `.oss-${region}.aliyuncs.com`;
  if (host.origin !== policy.upload_host.replace(/\/$/u, "") || host.protocol !== "https:" ||
      host.port || !host.hostname.endsWith(ossSuffix) ||
      !/^dashscope-file-[a-z0-9][a-z0-9-]{0,46}$/u.test(host.hostname.slice(0, -ossSuffix.length)) ||
      resource.size > policy.max_file_size_mb * 1024 * 1024) throw new TypeError("Invalid regional upload grant");
  signal.throwIfAborted();
  const key = `${policy.upload_dir}/${randomUUID()}-${resource.filename}`;
  const upload: ProviderMediaHttpRequest = {
    origin: host.origin, path: "/", method: "POST", operation: "non-idempotent-submit", redirectPolicy: "reject",
    deadline_at_ms: request.deadline_at_ms, limits: request.limits, proxy: request.proxy, headers: {},
    multipart: { fields: { OSSAccessKeyId: policy.oss_access_key_id, Signature: policy.signature,
      policy: policy.policy, key, "x-oss-object-acl": policy.x_oss_object_acl,
      "x-oss-forbid-overwrite": policy.x_oss_forbid_overwrite, success_action_status: "200" },
      files: [{ field: "file", grant: resource.grant }] },
  };
  authorizeHappyWanPolicyUpload(upload);
  const uploaded = await send(upload, signal);
  if (uploaded.status !== 200 && uploaded.status !== 204) throw new TypeError("Video input upload failed");
  return `oss://${key}`;
}
