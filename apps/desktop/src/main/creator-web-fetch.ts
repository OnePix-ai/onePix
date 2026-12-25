import dns from "node:dns/promises";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { isSecretBearingKey, isSecretBearingString } from "@onepix/agent-contracts";
import { dispatchWebFetch } from "@onepix/node-engine/host";
import { webFetchRequestSchema } from "@onepix/research";
import { validatePublicResearchUrl } from "./browser-research-policy.js";

type Consume = (usage: {network_requests:number; bytes:number}) => Promise<void>;
const transferLimit = 256 * 1024;
const textLimit = 16 * 1024;

async function publicTarget(value: string) {
  const candidate = new URL(value);
  if (candidate.hostname.endsWith(".") || isSecretBearingString(decodeURIComponent(value)) ||
      Array.from(candidate.searchParams.keys()).some(key => isSecretBearingKey(key) || /^(key|sig|signature)$/iu.test(key))) {
    throw Error("research_fetch_unsafe");
  }
  // Resolve once. Address policy checks every answer. The TLS connection uses
  // that exact numeric target while retaining the original certificate name.
  let address: string | undefined;
  const url = await validatePublicResearchUrl(value, {
    async resolve(hostname) {
      const records = await dns.lookup(hostname, { all: true });
      address = records[0]?.address;
      return records;
    },
  });
  const hostname = url.hostname.replace(/^\[|\]$/gu, "");
  const target = address ?? hostname;
  if (!isIP(target)) throw Error("research_fetch_unsafe");
  return { url, hostname, target };
}

function getPage({url, hostname, target}: Awaited<ReturnType<typeof publicTarget>>, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<IncomingMessage>((resolve, reject) => {
    https.get({
      agent: false, hostname: target, port: 443, path: url.pathname + url.search,
      rejectUnauthorized: true, ...(isIP(hostname) ? {} : {servername:hostname}),
      headers: {host:url.host, "accept-encoding":"identity", accept:"text/*, application/json, application/xml"},
      maxHeaderSize: 16 * 1024, signal,
    }, resolve).once("error",reject);
  });
}

export async function fetchCreatorPage(raw: unknown, signal: AbortSignal, consume: Consume) {
  signal.throwIfAborted();
  const {url} = webFetchRequestSchema.parse(raw);
  return dispatchWebFetch(url, async cancellation => {
    const target = await publicTarget(url);
    cancellation.throwIfAborted();
    await consume({network_requests:1,bytes:0});
    const page = await getPage(target, cancellation);
    try {
      const status = page.statusCode;
      const type = page.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
      const encoding = page.headers["content-encoding"]?.toLowerCase() ?? "identity";
      if (!status || status < 200 || status >= 300 || encoding !== "identity" ||
          !type || !["text/html","text/plain","text/markdown","text/csv","application/json","application/xml","text/xml"].includes(type) ||
          Number(page.headers["content-length"]) > transferLimit) throw Error("research_fetch_response");
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of page) {
        cancellation.throwIfAborted();
        const buffer = Buffer.from(chunk);
        await consume({network_requests:0,bytes:buffer.length});
        bytes += buffer.length;
        if (bytes > transferLimit) throw Error("research_fetch_size");
        chunks.push(buffer);
      }
      const decoded = new TextDecoder("utf-8", {fatal:true}).decode(Buffer.concat(chunks));
      if (decoded.includes("\0") || isSecretBearingString(decoded)) throw Error("research_fetch_content");
      const { read } = new TextEncoder().encodeInto(decoded, new Uint8Array(textLimit));
      return {
        url, statusCode: status, truncated: read < decoded.length,
        body: {kind: type === "text/html" ? "html" : "text", content: decoded.slice(0, read)},
      };
    } finally { page.destroy(); }
  }, signal);
}
