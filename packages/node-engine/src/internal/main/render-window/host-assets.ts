import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
} from "node:fs";
import { isAbsolute, join, normalize } from "node:path";

import type {
  RenderHostPath,
  RenderHostPort,
} from "../protocols/index.js";

const maxHostAssetBytes = 8 * 1024 * 1024;
const mediaTypes: Readonly<Record<RenderHostPath, string>> = Object.freeze({
  "host.css": "text/css",
  "host.js": "text/javascript",
  "index.html": "text/html",
});

export function createFileRenderHost(root: string): RenderHostPort {
  if (
    typeof root !== "string" ||
    root.includes("\0") ||
    !isAbsolute(root) ||
    normalize(root) !== root
  ) {
    throw new TypeError("Invalid render host root");
  }
  return Object.freeze({
    async read(path: RenderHostPath) {
      const descriptor = openSync(
        join(root, path),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      try {
        const before = fstatSync(descriptor);
        if (
          !before.isFile() ||
          before.size <= 0 ||
          before.size > maxHostAssetBytes
        ) {
          throw new TypeError("Render host asset unavailable");
        }
        const bytes = new Uint8Array(before.size);
        let offset = 0;
        while (offset < bytes.byteLength) {
          const bytesRead = readSync(
            descriptor,
            bytes,
            offset,
            bytes.byteLength - offset,
            offset,
          );
          if (bytesRead <= 0) {
            throw new TypeError("Render host asset changed during read");
          }
          offset += bytesRead;
        }
        const after = fstatSync(descriptor);
        if (
          before.dev !== after.dev ||
          before.ino !== after.ino ||
          before.size !== after.size ||
          bytes.byteLength !== before.size
        ) {
          throw new TypeError("Render host asset changed during read");
        }
        return {
          bytes: new Uint8Array(bytes),
          mediaType: mediaTypes[path],
        };
      } finally {
        closeSync(descriptor);
      }
    },
  });
}
