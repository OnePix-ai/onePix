import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { link, lstat, mkdtemp, open, realpath, rm, type FileHandle } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, normalize, sep } from "node:path";
import { skillArchiveMaxBytes, type MaterialFileRequest } from "@onepix/contracts";
import { MAX_AGENT_DOCUMENT_BYTES } from "@onepix/retrieval";
import { MaterialFileHost } from "./internal/main/material-files.js";
import { creationPreviewMediaType } from "./internal/utility/task-session/creation-preview.js";

type FileErrorCode = "LIBRARY_FILE_INVALID" | "LIBRARY_FILE_UNAVAILABLE" | "LIBRARY_FILE_CHANGED" | "LIBRARY_DESTINATION_EXISTS";
class LibraryFileError extends Error {
  constructor(readonly code: FileErrorCode) { super(code); }
}

async function transfer<T>(signal: AbortSignal | undefined, operation: () => Promise<T>): Promise<T> {
  signal?.throwIfAborted();
  try {
    return await operation();
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof LibraryFileError) throw error;
    if ((error as NodeJS.ErrnoException | null)?.code === "ERR_ENCODING_INVALID_ENCODED_DATA") {
      throw new LibraryFileError("LIBRARY_FILE_INVALID");
    }
    if (error instanceof Error) {
      switch (error.message) {
        case "source_identity_changed": case "source_content_changed": case "material_root_changed":
        case "material_import_root_changed": case "material_import_conflict": case "material_package_changed":
          throw new LibraryFileError("LIBRARY_FILE_CHANGED");
        case "source_bytes_exceeded": case "material_import_unsupported":
        case "material_import_invalid_document": case "material_import_invalid_text":
          throw new LibraryFileError("LIBRARY_FILE_INVALID");
      }
    }
    throw new LibraryFileError("LIBRARY_FILE_UNAVAILABLE");
  }
}

function requirePath(path: string, extensions: readonly string[]) {
  if (!isAbsolute(path) || normalize(path) !== path || path.endsWith(sep) || path.includes("\0") ||
      !extensions.includes(extname(path).toLowerCase())) throw new LibraryFileError("LIBRARY_FILE_INVALID");
}

function sameFile(first: BigIntStats, second: BigIntStats) {
  return first.dev === second.dev && first.ino === second.ino;
}

async function selectedFile(path: string, limit: number, usage: "source" | "compare" = "source") {
  const before = await lstat(path, { bigint: true });
  // A competing export may still own its staging link. Never use such a file
  // for import, only compare its exact bytes with the authorized export.
  const publishing = usage === "compare" && before.nlink === 2n;
  if (!before.isFile() || (!publishing && before.nlink !== 1n) || before.size < 1n || before.size > limit) {
    throw new LibraryFileError("LIBRARY_FILE_INVALID");
  }
  async function verify(handle: FileHandle) {
    const [opened, current] = await Promise.all([handle.stat({ bigint: true }), lstat(path, { bigint: true })]);
    for (const file of [opened, current]) {
      const linkReleased = publishing && file.nlink === 1n;
      if (!sameFile(before, file) || !file.isFile() || file.size !== before.size || file.mtimeNs !== before.mtimeNs ||
          (!linkReleased && (file.nlink !== before.nlink || file.ctimeNs !== before.ctimeNs))) {
        throw new LibraryFileError("LIBRARY_FILE_CHANGED");
      }
    }
  }
  return { size: Number(before.size), verify };
}

interface Source {
  read(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }>;
}

async function readRange(source: Source, start: number, size: number, signal?: AbortSignal) {
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < bytes.length) {
    signal?.throwIfAborted();
    const length = Math.min(65_536, bytes.length - offset);
    const { bytesRead } = await source.read(bytes, offset, length, start + offset);
    if (!bytesRead || bytesRead > length) throw new LibraryFileError("LIBRARY_FILE_CHANGED");
    offset += bytesRead;
  }
  return bytes;
}

/** Read exactly the observed length, even if a writer grows the file during the read. */
async function readBounded(path: string, limit: number, signal?: AbortSignal, usage: "source" | "compare" = "source") {
  const selection = await selectedFile(path, limit, usage);
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    await selection.verify(handle);
    const bytes = await readRange(handle, 0, selection.size, signal);
    await selection.verify(handle);
    signal?.throwIfAborted();
    return bytes;
  } finally {
    await handle.close();
  }
}

export function readKnowledgeSource(path: string, signal?: AbortSignal) {
  return transfer(signal, async () => {
    requirePath(path, [".txt", ".md", ".srt", ".vtt"]);
    const display_name = basename(path);
    if (Buffer.byteLength(display_name) > 192 || /[\\/\p{Cc}]/u.test(display_name)) throw new LibraryFileError("LIBRARY_FILE_INVALID");
    const bytes = await readBounded(path, MAX_AGENT_DOCUMENT_BYTES, signal);
    return { display_name, base64: bytes.toString("base64") };
  });
}

const archiveExtensions = [".zip", ".skill"];
export function readSkillArchive(path: string, signal?: AbortSignal) {
  return transfer(signal, async () => {
    requirePath(path, archiveExtensions);
    return (await readBounded(path, skillArchiveMaxBytes, signal)).toString("base64");
  });
}

export function writeSkillArchive(path: string, base64: string, signal?: AbortSignal) {
  return transfer(signal, async () => {
    requirePath(path, archiveExtensions);
    if (!base64 || base64.length > Math.ceil(skillArchiveMaxBytes / 3) * 4) throw new LibraryFileError("LIBRARY_FILE_INVALID");
    const bytes = Buffer.from(base64, "base64");
    if (bytes.length > skillArchiveMaxBytes || bytes.toString("base64") !== base64) throw new LibraryFileError("LIBRARY_FILE_INVALID");

    const parent = dirname(path);
    const directory = await lstat(parent, { bigint: true });
    if (!directory.isDirectory()) throw new LibraryFileError("LIBRARY_FILE_INVALID");
    const canonical = await realpath(parent);
    const destination = join(canonical, basename(path));
    const scratch = await mkdtemp(join(canonical, ".onepix-skill-"));
    try {
      const staging = join(scratch, "skill.zip");
      const handle = await open(staging, "wx", 0o600);
      try {
        await handle.writeFile(bytes, { signal });
        await handle.sync();
      } finally {
        await handle.close();
      }
      const verified = await readBounded(staging, skillArchiveMaxBytes, signal);
      if (!verified.equals(bytes) || await realpath(parent) !== canonical ||
          !sameFile(directory, await lstat(canonical, { bigint: true }))) throw new LibraryFileError("LIBRARY_FILE_CHANGED");
      signal?.throwIfAborted();
      try {
        // Atomic create-only publication. A competing writer can never be replaced.
        await link(staging, destination);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const previous = await readBounded(destination, skillArchiveMaxBytes, signal, "compare").catch(() => undefined);
        if (!previous?.equals(bytes)) throw new LibraryFileError("LIBRARY_DESTINATION_EXISTS");
      }
      return { byte_count: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
}

type MaterialOptions = Omit<MaterialFileHost["options"], "picker" | "preview" | "shell">;
type PickInput = Omit<Extract<MaterialFileRequest, { kind: "pick_import" }>, "kind"> & { path: string };
type PreviewInput = Omit<Extract<MaterialFileRequest, { kind: "preview" }>, "kind"> & {
  offset?: number | undefined;
  limit?: number | undefined;
};

export function createCliMaterialFiles(options: MaterialOptions) {
  function host(path?: string) {
    return new MaterialFileHost({
      ...options,
      picker: {
        reselectOnReplay: true,
        async showOpenDialog({ filters }) {
          if (!path) throw new LibraryFileError("LIBRARY_FILE_INVALID");
          requirePath(path, filters.flatMap(filter => filter.extensions.map(extension => "." + extension)));
          const { verify } = await selectedFile(path, Number.MAX_SAFE_INTEGER);
          return { canceled: false, filePaths: [path], verify };
        },
      },
      preview: undefined,
      shell: { openPath: async () => { throw new LibraryFileError("LIBRARY_FILE_UNAVAILABLE"); } },
    });
  }

  function read(mode: "preview" | "open_file", { scope, version, entry_id, offset = 0, limit = 262_144 }: PreviewInput, signal?: AbortSignal) {
    return transfer(signal, async () => {
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 1_048_576) {
        throw new LibraryFileError("LIBRARY_FILE_INVALID");
      }
      return host().withPublishedFile({ kind: mode, scope, version, entry_id }, async (entry, source) => {
        const { media_type, byte_count } = entry;
        if (offset > byte_count) throw new LibraryFileError("LIBRARY_FILE_INVALID");
        if (mode === "preview") {
          const kind = media_type.startsWith("image/") ? "image" : media_type.startsWith("audio/") ? "audio" : "video";
          const maximum = { image: 20, audio: 64, video: 128 }[kind] * 1024 * 1024;
          if (byte_count > maximum) throw new LibraryFileError("LIBRARY_FILE_INVALID");
          const header = await readRange(source, 0, Math.min(16, byte_count), signal);
          if (creationPreviewMediaType(kind, header) !== media_type ||
              (media_type === "image/jpeg" && header[2] !== 255) || (media_type === "audio/mp4" && header.length < 12)) {
            throw new LibraryFileError("LIBRARY_FILE_INVALID");
          }
        }
        const bytes = await readRange(source, offset, Math.min(limit, byte_count - offset), signal);
        const next = offset + bytes.length;
        return {
          schema_version: 1 as const, version, entry_id: entry.id, media_type, byte_count, sha256: entry.digest, offset,
          data_base64: bytes.toString("base64"), next_offset: next < byte_count ? next : null,
        };
      }, signal);
    });
  }

  return {
    scopes(signal?: AbortSignal) {
      return transfer(signal, async () => {
        const value = await host().execute({ kind: "list_scopes" }, signal);
        if (value.kind !== "scopes") throw new LibraryFileError("LIBRARY_FILE_UNAVAILABLE");
        return value;
      });
    },
    pick({ path, scope, operation_id }: PickInput, signal?: AbortSignal) {
      return transfer(signal, async () => {
        const value = await host(path).execute({ kind: "pick_import", scope, operation_id }, signal);
        if (value.kind !== "picked") throw new LibraryFileError("LIBRARY_FILE_UNAVAILABLE");
        return value;
      });
    },
    preview: (input: PreviewInput, signal?: AbortSignal) => read("preview", input, signal),
    readFile: (input: PreviewInput, signal?: AbortSignal) => read("open_file", input, signal),
  };
}
