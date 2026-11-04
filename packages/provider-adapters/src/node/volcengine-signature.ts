import { createHash, createHmac } from "node:crypto";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";

const envelopeSchema = z.object({ schema_version: z.literal(1), kind: z.literal("volcengine-access-secret"), access_key: z.string().min(1).max(256).regex(/^[A-Za-z0-9._~+/=-]+$/u), secret_key: z.string().min(1).max(512).regex(/^[A-Za-z0-9._~+/=-]+$/u) }).strict();
const encode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/gu, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);

/** Node-only credential placement. The transport separately pins the authorized action and origin. */
export function signVolcengineRequest(envelope: Uint8Array, request: { readonly now: number; readonly host: string; readonly method: string; readonly path: string; readonly query: Readonly<Record<string, string>>; readonly body: Uint8Array; readonly region: string; readonly service: string }): { authorization: string; headers: Readonly<Record<string, string>> } {
  const sensitive: Uint8Array[] = [];
  try {
    if (envelope.byteLength > 2048 || !Number.isSafeInteger(request.now) || request.now < 0) throw new TypeError();
    const credential = envelopeSchema.parse(parseWithoutDuplicateKeys(new TextDecoder("utf-8", { fatal: true }).decode(envelope), false));
    const date = new Date(request.now).toISOString().replace(/[:-]|\.\d{3}/gu, ""), shortDate = date.slice(0, 8);
    const scope = `${shortDate}/${request.region}/${request.service}/request`;
    const query = Object.entries(request.query).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, value]) => `${encode(key)}=${encode(value)}`).join("&");
    const canonical = [request.method, request.path.split("/").map(encode).join("/"), query, `host:${request.host}\nx-date:${date}\n`, "host;x-date", createHash("sha256").update(request.body).digest("hex")].join("\n");
    const text = ["HMAC-SHA256", date, scope, createHash("sha256").update(canonical).digest("hex")].join("\n");
    let key: Uint8Array = new TextEncoder().encode(credential.secret_key);sensitive.push(key);
    for (const value of [shortDate, request.region, request.service, "request"]) { key = createHmac("sha256", key).update(value).digest();sensitive.push(key); }
    const signature = createHmac("sha256", key).update(text).digest("hex");
    return { authorization: `HMAC-SHA256 Credential=${credential.access_key}/${scope}, SignedHeaders=host;x-date, Signature=${signature}`, headers: Object.freeze({ "x-date": date }) };
  } catch { throw new TypeError("Volcengine signing credential is invalid"); }
  finally { envelope.fill(0);for (const bytes of sensitive) bytes.fill(0); }
}
