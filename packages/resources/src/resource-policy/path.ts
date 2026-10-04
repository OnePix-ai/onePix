export type LogicalPath = string & { readonly __brand: "LogicalPath" };

const encodedSeparator = /%(?:2f|5c)/iu;

export function parseLogicalPath(value: unknown): LogicalPath {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError("Logical paths must be non-empty strings");
  }
  if (
    value.includes("\\") ||
    value.includes("\0") ||
    value.startsWith("/") ||
    /^[a-z]:/iu.test(value) ||
    encodedSeparator.test(value) ||
    value.normalize("NFC") !== value
  ) {
    throw new TypeError("Logical path is not normalized");
  }

  const segments = value.split("/");
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
    throw new TypeError("Logical path contains an unsafe segment");
  }

  return value as LogicalPath;
}

/**
 * Collision-only fold for NFC logical paths. The supported Node 24-25 and
 * Electron 43 runtimes use ECMAScript's locale-independent Unicode default
 * upper/lower mappings; the final NFC pass makes expansion output canonical.
 */
export function foldLogicalPathCase(value: LogicalPath): string {
  return value.normalize("NFC").toUpperCase().toLowerCase().normalize("NFC");
}

export function compareUtf8Path(left: string, right: string): number {
  const encoder = new TextEncoder();
  const leftBytes = encoder.encode(left);
  const rightBytes = encoder.encode(right);
  const length = Math.min(leftBytes.length, rightBytes.length);
  for (let index = 0; index < length; index += 1) {
    const difference = leftBytes[index]! - rightBytes[index]!;
    if (difference !== 0) {
      return difference;
    }
  }
  return leftBytes.length - rightBytes.length;
}
