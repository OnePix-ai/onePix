import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  mkdir,
  open,
  rename,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { isAbsolute, join, normalize } from "node:path";

import type { AtomicFileAdapter } from "./credential-service.js";

const MAX_ATOMIC_FILE_BYTES = 1_048_576;
const VALID_FILE_NAME = /^[a-z0-9][a-z0-9.-]{0,63}$/u;

class AtomicFileError extends Error {
  constructor() {
    super("Atomic persistence failed");
    this.name = "AtomicFileError";
  }
}

export function createAtomicFileAdapter(
  root: string,
  fileName: string,
): AtomicFileAdapter {
  if (
    !isAbsolute(root) ||
    normalize(root) !== root ||
    root.includes("\u0000") ||
    !VALID_FILE_NAME.test(fileName)
  ) {
    throw new Error("Invalid atomic file");
  }

  const target = join(root, fileName);
  return {
    async readAtomic(): Promise<Uint8Array | undefined> {
      let handle: FileHandle | undefined;
      try {
        handle = await open(
          target,
          constants.O_RDONLY | constants.O_NOFOLLOW,
        );
      } catch (error) {
        if (errorCode(error) === "ENOENT") {
          return undefined;
        }
        throw new AtomicFileError();
      }

      try {
        const metadata = await handle.stat();
        if (!metadata.isFile() || metadata.size > MAX_ATOMIC_FILE_BYTES) {
          throw new AtomicFileError();
        }
        const buffer = Buffer.allocUnsafe(MAX_ATOMIC_FILE_BYTES + 1);
        let offset = 0;
        while (offset <= MAX_ATOMIC_FILE_BYTES) {
          const { bytesRead } = await handle.read(
            buffer,
            offset,
            buffer.byteLength - offset,
            offset,
          );
          if (bytesRead === 0) {
            return Uint8Array.from(buffer.subarray(0, offset));
          }
          offset += bytesRead;
        }
        throw new AtomicFileError();
      } catch (error) {
        if (error instanceof AtomicFileError) {
          throw error;
        }
        throw new AtomicFileError();
      } finally {
        await handle.close().catch(() => undefined);
      }
    },

    async writeAtomic(value: Uint8Array): Promise<void> {
      if (!(value instanceof Uint8Array) || value.byteLength > MAX_ATOMIC_FILE_BYTES) {
        throw new AtomicFileError();
      }

      const temporary = join(root, `.${fileName}.${randomUUID()}.tmp`);
      let handle: FileHandle | undefined;
      try {
        await mkdir(root, { mode: 0o700, recursive: true });
        handle = await open(
          temporary,
          constants.O_CREAT |
            constants.O_EXCL |
            constants.O_WRONLY |
            constants.O_NOFOLLOW,
          0o600,
        );
        await handle.writeFile(value);
        await handle.sync();
        await handle.close();
        handle = undefined;
        await rename(temporary, target);
        await syncDirectory(root);
      } catch {
        await handle?.close().catch(() => undefined);
        await unlink(temporary).catch(() => undefined);
        throw new AtomicFileError();
      }
    },
  };
}

function errorCode(error: unknown): string | undefined {
  if (error === null || typeof error !== "object") {
    return undefined;
  }
  const code = Reflect.get(error, "code");
  return typeof code === "string" ? code : undefined;
}

async function syncDirectory(path: string): Promise<void> {
  let directory: FileHandle | undefined;
  try {
    directory = await open(path, constants.O_RDONLY);
    await directory.sync();
  } catch {
    // Some supported filesystems do not permit directory fsync after atomic rename.
  } finally {
    await directory?.close().catch(() => undefined);
  }
}
