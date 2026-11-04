import { waveSpeedUploadResponseSchema, parseWaveSpeedProviderJson } from "./schemas.js";
export interface WaveSpeedUploadTicket {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly expires_at_ms: number;
  readonly download_url: string;
}

/** Pure parser; the native transport alone retains authenticated receipt authority. */
export function parseWaveSpeedUploadTicket(body: Uint8Array, declaration: {
  readonly size: number;
  readonly content_type: string;
  readonly kind: string;
}, now: number): WaveSpeedUploadTicket {
  const parsed = waveSpeedUploadResponseSchema.parse(parseWaveSpeedProviderJson(body)).data;
  if (parsed.size !== declaration.size || parsed.type !== declaration.kind) throw new TypeError("Invalid upload ticket");
  const url = new URL(parsed.upload.url);
  const download = new URL(parsed.download_url);
  if ([url, download].some(target => target.protocol !== "https:" || target.username !== "" || target.password !== "" || target.hash !== "") || url.href !== parsed.upload.url || download.href !== parsed.download_url) throw new TypeError("Invalid upload URL");
  const expires = Date.parse(parsed.upload.expires_at);
  if (!Number.isSafeInteger(expires) || expires <= now) throw new TypeError("Expired upload ticket");
  const headers: Record<string, string> = {};
  const names = new Set<string>();
  let bytes = 0;
  for (const [name, value] of Object.entries(parsed.upload.headers)) {
    const key = name.toLowerCase();
    // Preserve vendor-required headers; reject credentials, framing and routing overrides.
    if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/u.test(key) || /^(?:authorization|proxy-authorization|cookie|cookie2|host|connection|content-length|transfer-encoding|trailer|te|upgrade|expect|origin|referer|sec-.*|proxy-.*)$/u.test(key) || names.has(key) || /[\r\n\u0000]/u.test(value)) throw new TypeError("Invalid upload headers");
    if (key === "content-type" && value !== declaration.content_type) throw new TypeError("Upload type mismatch");
    names.add(key);
    bytes += name.length + value.length;
    if (bytes > 32_768) throw new TypeError("Invalid upload headers");
    headers[name] = value;
  }
  if (!names.has("content-type")) headers["content-type"] = declaration.content_type;
  return Object.freeze({
    url: parsed.upload.url,
    headers: Object.freeze(headers),
    expires_at_ms: expires,
    download_url: parsed.download_url
  });
}
