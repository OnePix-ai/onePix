export function canonicalJson(value: unknown): string;

export function writeCanonicalJsonAtomic(
  path: string,
  value: unknown,
  options?: { readonly prefix?: string },
): Promise<void>;
