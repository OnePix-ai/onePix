import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { TemporaryVideoUploadError } from "../direct-media/temporary-video-upload-error.js";
import { ProviderHttpTransportRuntime, snapshotProviderHttpRequest, type ProviderHttpTransportOptions } from "./http-transport.js";
import type { DirectMediaUploadGrant, ProviderMediaHttpBoundary } from "./media-http-transport.js";

const api = "https://beacon.host";
// The API delegates private PUTs to Beacon's own Cloudflare R2 account.
const storageOrigin = "https://e3f3fc8acaca2926a1d9bc0e5c2c73d9.r2.cloudflarestorage.com";
const maxBatchFiles = 16;
const ownershipSchema = z.object({
  site: z.object({ slug: z.string(), url: z.string() }),
  claimToken: z.string().max(512).regex(/^ctk_[A-Za-z0-9_-]+$/u),
});
const deploymentSchema = z.object({
  version: z.object({ id: z.uuid(), finalizeUrl: z.string() }),
  uploads: z.object({ pending: z.array(z.object({ path: z.string(), uploadMethod: z.literal("put"), uploadUrl: z.string().max(8192) })).max(maxBatchFiles) }),
});
type Source = Pick<DirectMediaUploadGrant, "content_type" | "byte_length" | "open">;
type File = { path: string; source: Source; digest: string; firstByte: number };

function assertResponse(status: number): void {
  if (status === 429) throw new TemporaryVideoUploadError("rate-limited");
  if (status === 413 || status === 507) throw new TemporaryVideoUploadError("capacity");
  if (status < 200 || status >= 300) throw new TemporaryVideoUploadError("unavailable");
}

function signedUpload(urlValue: string, version: string, digest: string): URL {
  const url = new URL(urlValue);
  const values = url.searchParams;
  const credential = values.get("X-Amz-Credential") ?? "";
  const date = values.get("X-Amz-Date") ?? "";
  const expiry = values.get("X-Amz-Expires") ?? "";
  if (url.origin !== storageOrigin || url.username || url.password || url.hash ||
      url.pathname !== `/beacon/staging/${version}/${digest}` || values.size !== 6 ||
      values.get("X-Amz-Algorithm") !== "AWS4-HMAC-SHA256" ||
      !/^[A-Za-z0-9]+\/\d{8}\/auto\/s3\/aws4_request$/u.test(credential) ||
      !/^\d{8}T\d{6}Z$/u.test(date) || credential.split("/")[1] !== date.slice(0,8) ||
      !/^[1-9]\d{0,5}$/u.test(expiry) || Number(expiry) > 604800 ||
      values.get("X-Amz-SignedHeaders") !== "content-type;host" ||
      !/^[a-f0-9]{64}$/u.test(values.get("X-Amz-Signature") ?? "")) {
    throw new TemporaryVideoUploadError("unavailable");
  }
  return url;
}

export function createBeaconUploader(
  options: ProviderHttpTransportOptions,
  enabled: () => Promise<boolean>,
  resolve: (grant: DirectMediaUploadGrant) => Source,
): ReturnType<ProviderMediaHttpBoundary["createBeaconVideoUpload"]> {
  const runtime = new ProviderHttpTransportRuntime(options, 256 * 1024);
  return async (grants, limits, proxy, signal) => {
    if (!Array.isArray(grants) || grants.length === 0 || grants.length > maxBatchFiles) throw new TypeError("Invalid video batch");
    const sources = Array.from(grants, resolve);
    const requireEnabled = async () => {
      signal.throwIfAborted();
      if (!(await enabled())) throw new TemporaryVideoUploadError("disabled");
    };
    await requireEnabled();
    const files: File[] = [];
    for (const [i, source] of sources.entries()) {
      const hash = createHash("sha256");
      let firstByte: number | undefined;
      for await (const chunk of source.open(signal)) {
        firstByte ??= chunk[0];
        hash.update(chunk);
      }
      if (firstByte === undefined) throw new TemporaryVideoUploadError("unavailable");
      const extension = source.content_type === "video/mp4" ? "mp4" : source.content_type === "video/quicktime" ? "mov" : "webm";
      files.push({ path: `video-${i+1}.${extension}`, source, digest: hash.digest("hex"), firstByte });
    }
    await requireEnabled();
    const slug = `onepix-${randomUUID().replaceAll("-", "")}`;
    const site = `https://${slug}.beacon.host`;
    const sitePath = `/v1/sites/${slug}`;
    const common = { limits, proxy, redirectPolicy: "reject" as const };
    let claim: string | undefined;
    const control = (path: string, method: "POST" | "DELETE", active: AbortSignal, body?: Uint8Array) => {
      const headers: Record<string,string> = { accept: "application/json" };
      if (body) headers["content-type"] = "application/json";
      if (claim) headers["x-claim-token"] = claim;
      const request = snapshotProviderHttpRequest({
        ...common, origin: api, path, method, operation: "non-idempotent-submit", headers,
      });
      return runtime.request(request, active, () => body ? { body } : {});
    };
    try {
      const body = Buffer.from(JSON.stringify({ slug, files: files.map(({ path, source, digest }) =>
        ({ path, size: source.byte_length, contentType: source.content_type, hash: "sha256:" + digest })) }));
      const response = await control("/v1/sites", "POST", signal, body);
      assertResponse(response.status);
      const receipt: unknown = JSON.parse(new TextDecoder().decode(response.body));
      const owner = ownershipSchema.parse(receipt);
      if (owner.site.slug !== slug || owner.site.url !== site) throw new TemporaryVideoUploadError("unavailable");
      claim = owner.claimToken;
      const { version, uploads } = deploymentSchema.parse(receipt);
      const finalize = `${sitePath}/versions/${version.id}/finalize`;
      if (version.finalizeUrl !== finalize) throw new TemporaryVideoUploadError("unavailable");
      const pending = new Map<string, { file: File; url: URL }>();
      for (const entry of uploads.pending) {
        const file = files.find(candidate => candidate.path === entry.path);
        if (!file) throw new TemporaryVideoUploadError("unavailable");
        const url = signedUpload(entry.uploadUrl, version.id, file.digest);
        pending.set(file.digest, { file, url });
      }

      // A digest already present in Beacon's storage has no pending upload.
      for (const { file, url } of pending.values()) {
        await requireEnabled();
        // Snapshot ordinary transport settings before applying the validated, single-object R2 PUT.
        const base = snapshotProviderHttpRequest({
          ...common, origin: storageOrigin, path: "/", method: "GET", operation: "read", headers: {},
        });
        const upload = await runtime.request({ ...base, method: "PUT", operation: "idempotent-submit", path: url.pathname + url.search }, signal, (_secret, active) => ({
          headers: { "content-type": file.source.content_type, "content-length": String(file.source.byte_length) },
          body: file.source.open(active),
        }));
        assertResponse(upload.status);
      }
      await requireEnabled();
      assertResponse((await control(finalize, "POST", signal)).status);
      const urls: string[] = [];
      for (const { path, firstByte, source } of files) {
        const probe = snapshotProviderHttpRequest({
          ...common, origin: site, path: "/" + path, method: "GET", operation: "read",
          headers: { range: "bytes=0-0", accept: source.content_type },
        });
        const readable = await runtime.consumeStream(probe, signal, () => ({}), async res => {
          assertResponse(res.status);
          if (res.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== source.content_type) return false;
          if (res.status === 206) {
            if (res.headers["content-range"] !== `bytes 0-0/${source.byte_length}`) return false;
          } else if (res.status !== 200 || res.headers["content-length"] !== undefined &&
                     res.headers["content-length"] !== String(source.byte_length)) return false;
          for await (const chunk of res.body) if (chunk.length) return chunk[0] === firstByte;
          return false;
        });
        if (!readable) throw new TemporaryVideoUploadError("unavailable");
        urls.push(site + "/" + path);
      }
      return Object.freeze(urls);
    } catch (error) {
      if (claim) {
        const cleanup = AbortSignal.timeout(Math.min(limits.total_timeout_ms, 8000));
        try { await control(sitePath, "DELETE", cleanup); } catch { /* Anonymous sites also expire after 24 hours. */ }
      }
      signal.throwIfAborted();
      if (error instanceof TemporaryVideoUploadError) throw error;
      throw new TemporaryVideoUploadError("unavailable");
    }
  };
}
