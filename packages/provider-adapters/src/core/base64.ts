const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Validate encoded media with a linear scan and canonical padding bits. */
export function isCanonicalBase64(value: string): boolean {
  if (value.length < 4 || value.length % 4 !== 0) return false;
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const contentLength = value.length - padding;
  if (/[^A-Za-z0-9+/]/u.test(value.slice(0, contentLength))) return false;
  if (padding === 0) return true;
  const last = alphabet.indexOf(value.charAt(contentLength - 1));
  const unusedBits = padding === 2 ? 0x0f : 0x03;
  return (last & unusedBits) === 0;
}
