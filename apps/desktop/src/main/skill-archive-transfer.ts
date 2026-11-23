import { link, lstat, mkdtemp, open, realpath, rename, rm } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, normalize } from "node:path";
import {
  ipcChannels,
  skillArchiveMaxBytes,
  taskResourceResultSchema,
  type IpcRequest,
  type IpcResponse,
  type TaskResourceInput,
  type TaskResourceResult,
} from "@onepix/contracts";
import { sameResourceScope } from "@onepix/domain";
import { openImportSource } from "./resource-import-service.js";

type ImportChannel = typeof ipcChannels.taskResourcesImportSkill;
type ExportChannel = typeof ipcChannels.taskResourcesExportSkill;
type TransferValue<Channel extends ImportChannel | ExportChannel> = Extract<IpcResponse<Channel>, { ok: true }>["value"];
type TransferFailure = Extract<TransferValue<ImportChannel>, { kind: "error" }>;

interface SkillArchiveTransferOptions {
  readonly selectImport: () => Promise<string | undefined>;
  readonly selectExport: (defaultName: string) => Promise<string | undefined>;
  readonly invoke: (input: TaskResourceInput, signal: AbortSignal) => Promise<TaskResourceResult>;
}

/** The main process owns native file selection and disk I/O for skill archives. */
export class SkillArchiveTransfer {
  constructor(private readonly options: SkillArchiveTransferOptions) {}

  async import({ target }: IpcRequest<ImportChannel>, signal: AbortSignal): Promise<TransferValue<ImportChannel>> {
    let bytes: Buffer | undefined;
    try {
      signal.throwIfAborted();
      const selected = await this.options.selectImport();
      signal.throwIfAborted();
      if (selected === undefined) return { kind: "cancelled" };
      if (![".zip", ".skill"].includes(extname(selected).toLowerCase())) return failure("invalid_archive");
      bytes = await readArchive(selected, signal);
    } catch {
      signal.throwIfAborted();
      return failure("io_failed");
    }
    if (!bytes) return failure("invalid_archive");

    const result = await this.run({ kind: "import_skill", target, base64: bytes.toString("base64") }, signal);
    const scope = target.project_id ? { kind: "project" as const, project_id: target.project_id } : { kind: "global" as const };
    if (result?.kind !== "import_skill") return utilityFailure(result);
    if (result.descriptor.ref.kind !== "skill" || !sameResourceScope(scope, result.descriptor.ref.scope)) return failure("unavailable");
    return { kind: "import", descriptor: result.descriptor };
  }

  async export({ ref }: IpcRequest<ExportChannel>, signal: AbortSignal): Promise<TransferValue<ExportChannel>> {
    const target = { kind: "workspace" as const, ...(ref.scope.kind === "project" ? { project_id: ref.scope.project_id } : {}) };
    const result = await this.run({ kind: "export_skill", target, ref }, signal);
    if (result?.kind !== "export_skill") return utilityFailure(result);
    const bytes = Buffer.from(result.base64, "base64");
    if (bytes.length === 0 || bytes.length > skillArchiveMaxBytes || bytes.toString("base64") !== result.base64) return failure("unavailable");

    try {
      const selected = await this.options.selectExport(`${result.name}.zip`);
      signal.throwIfAborted();
      if (selected === undefined) return { kind: "cancelled" };
      await saveArchive(selected, bytes, signal);
      return { kind: "export" };
    } catch {
      signal.throwIfAborted();
      return failure("io_failed");
    }
  }

  private async run(input: TaskResourceInput, signal: AbortSignal): Promise<TaskResourceResult | undefined> {
    try {
      signal.throwIfAborted();
      const result = await this.options.invoke(input, signal);
      signal.throwIfAborted();
      const parsed = taskResourceResultSchema.safeParse(result);
      return parsed.success ? parsed.data : undefined;
    } catch {
      signal.throwIfAborted();
      return undefined;
    }
  }
}

const failure = (code: TransferFailure["code"]): TransferFailure => ({ kind: "error", code });

function utilityFailure(result: TaskResourceResult | undefined): TransferFailure {
  return failure(result?.kind === "error" && (result.code === "invalid_archive" || result.code === "name_conflict") ? result.code : "unavailable");
}

async function readArchive(path: string, signal: AbortSignal): Promise<Buffer | undefined> {
  const selected = await openImportSource(path, "application/zip");
  const { handle, assertIdentity } = selected.source;
  try {
    const before = await handle.stat();
    if (before.size < 1 || before.size > skillArchiveMaxBytes) return undefined;
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      signal.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) throw Error("Skill archive changed during read");
      offset += bytesRead;
    }
    await assertIdentity();
    const after = await handle.stat();
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw Error("Skill archive changed during read");
    signal.throwIfAborted();
    return bytes;
  } finally {
    await selected.close();
  }
}

async function saveArchive(path: string, bytes: Buffer, signal: AbortSignal): Promise<void> {
  if (!isAbsolute(path) || normalize(path) !== path || path.includes("\0")) throw Error("Invalid archive destination");
  const hasExtension = extname(path).toLowerCase() === ".zip";
  const destination = hasExtension ? path : `${path}.zip`;
  const parent = dirname(destination);
  const canonical = await realpath(parent);
  const directory = await lstat(canonical);
  if (!directory.isDirectory()) throw Error("Invalid archive destination directory");
  const original = await currentFile(destination);
  if (original && !hasExtension) throw Error("Archive destination already exists");

  const scratch = await mkdtemp(join(canonical, ".onepix-skill-"));
  try {
    const temporary = join(scratch, "skill.zip");
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    const currentDirectory = await lstat(canonical);
    if (await realpath(parent) !== canonical || directory.dev !== currentDirectory.dev || directory.ino !== currentDirectory.ino) throw Error("Archive destination directory changed");
    if (original) {
      const current = await currentFile(destination);
      if (!current || current.dev !== original.dev || current.ino !== original.ino || current.ctimeMs !== original.ctimeMs) throw Error("Archive destination changed");
      signal.throwIfAborted();
      await rename(temporary, destination);
    } else {
      signal.throwIfAborted();
      await link(temporary, destination);
    }
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function currentFile(path: string) {
  try {
    const metadata = await lstat(path);
    if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1) throw Error("Invalid archive destination");
    return metadata;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}
