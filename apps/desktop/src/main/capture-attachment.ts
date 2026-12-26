import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { IpcRequest, ipcChannels } from "@onepix/contracts";
import { attachmentErrorCode, type NativeCreationFileReferences } from "../../../../packages/node-engine/src/internal/main/creation-file-references.js";

/** Only transient clipboard blobs need a staging file. Real media stays off IPC. */
export async function captureAttachment(
  request: IpcRequest<typeof ipcChannels.projectAttachmentCapture>,
  capture: NativeCreationFileReferences["captureLocal"],
  signal: AbortSignal,
) {
  const { source, ...target } = request;
  let stage: string | undefined;
  try {
    signal.throwIfAborted();
    let path: string;
    if (source.kind === "local") {
      if (!isAbsolute(source.absolute_path)) throw Error("attachment_unreadable");
      path = source.absolute_path;
    } else {
      stage = await mkdtemp(join(await realpath(tmpdir()), "onepix-attachment-"));
      path = join(stage, source.name);
      await writeFile(path, source.bytes, {flag:"wx", mode:0o600, signal});
    }
    const reference = await capture({...target, absolute_path:path}, signal);
    return {status:"ready", reference} as const;
  } catch (error) {
    signal.throwIfAborted();
    return {status:"rejected", reason:attachmentErrorCode(error)} as const;
  } finally {
    if (stage) await rm(stage, {recursive:true, force:true});
  }
}
