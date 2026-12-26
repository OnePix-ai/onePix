import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { currentTaskComposition, taskAgentFileReferenceSchema } from "@onepix/domain";
import { agentRecordNamespaceReference } from "./agent-record-file.js";
import { DirectoryGuard } from "./atomic-json.js";
import { FileTaskSessionStore } from "./task-session-store.js";
import type { CreationFileCapture } from "./creation-file-reference-store.js";
import { MAX_TASK_RESOURCE_BYTES, type TaskResourceImportHandle, type TaskResourceStore } from "./task-resource-store.js";

const staleAfter = 7 * 24 * 60 * 60 * 1000;
const noFollow = constants.O_NOFOLLOW ?? 0;

/** A local paste can precede task creation. Stage immutable bytes next to the
 * existing capture receipt; only a bound task can turn them into a resource. */
export class CreationFileDrafts {
  #nextSweep = 0;
  constructor(
    private readonly root: string,
    private readonly namespace: string,
    private readonly claimed: (id: string) => Promise<boolean>,
  ) {}

  async #withFile<T>(id: string, operation: (path: string, guard: DirectoryGuard) => Promise<T>) {
    const name = taskAgentFileReferenceSchema.shape.id.parse(id) + ".attachment";
    const directory = await agentRecordNamespaceReference(this.root, this.namespace);
    const guard = await DirectoryGuard.tryOpen(directory.path, directory.identity);
    if (!guard) throw Error("attachment_unreadable");
    try {
      return await operation(join(directory.path, name), guard);
    } finally { await guard.close(); }
  }

  async stage(id: string, source: Pick<TaskResourceImportHandle, "read">, size: number, digest: string, signal: AbortSignal) {
    const now = Date.now();
    if (now >= this.#nextSweep) {
      this.#nextSweep = now + 3600000;
      // If a session or claim cannot be checked, leave drafts alone.
      await this.#sweep(now - staleAfter).catch(() => {});
    }
    return this.#withFile(id, async (path, guard) => {
      signal.throwIfAborted();
      const handle = await open(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollow, 0o600);
      try {
        const hash = createHash("sha256");
        const buffer = Buffer.alloc(Math.min(65536, size));
        let offset = 0;
        while (offset < size) {
          signal.throwIfAborted();
          const { bytesRead } = await source.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
          if (!bytesRead) throw Error("attachment_unreadable");
          const chunk = buffer.subarray(0, bytesRead);
          await handle.writeFile(chunk);
          hash.update(chunk);
          offset += bytesRead;
        }
        if (hash.digest("hex") !== digest) throw Error("attachment_unreadable");
        await handle.sync();
        await guard.assertStable(true);
      } catch (error) {
        await guard.assertStable(true);
        await unlink(path).catch(() => {});
        throw error;
      } finally { await handle.close(); }
    });
  }

  async discard(id: string) {
    return this.#withFile(id, async (path, guard) => {
      await guard.assertStable(true);
      await unlink(path);
    });
  }

  async import(capture: CreationFileCapture, taskId: string, resources: TaskResourceStore, admit: () => Promise<void>, signal: AbortSignal) {
    if (!capture.staged || capture.reference.kind === "directory") throw Error("attachment_unreadable");
    return this.#withFile(capture.id, async (path, guard) => {
      const handle = await open(path, constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0));
      try {
        const first = await handle.stat();
        const assertIdentity = async () => {
          signal.throwIfAborted();
          await guard.assertStable(true);
          for (const stat of [await lstat(path), await handle.stat()]) {
            if (!stat.isFile() || stat.nlink !== 1 || stat.size !== capture.byte_count ||
                stat.dev !== first.dev || stat.ino !== first.ino || stat.mtimeMs !== first.mtimeMs ||
                stat.ctimeMs !== first.ctimeMs) throw Error("attachment_unreadable");
          }
        };
        await assertIdentity();
        const { digest, display_name, kind } = capture.reference;
        const source = { handle, expectedDigest: digest, displayName: display_name, mediaType: capture.media_type, assertIdentity, admit };
        if (kind === "text") return await resources.importDocument(taskId, source, signal);
        if (kind === "directory") throw Error("attachment_unreadable");
        if (capture.byte_count <= MAX_TASK_RESOURCE_BYTES) return await resources.import(taskId, source, signal);
        return await resources.importProductionMedia({
          task_id: taskId, kind, media_type: capture.media_type, byte_count: capture.byte_count, expected_digest: digest,
          display_name, purpose: "storage", admit,
          source: { read: (...args) => handle.read(...args), stat: () => handle.stat(), verify: assertIdentity },
        }, signal);
      } finally { await handle.close(); }
    });
  }

  async #sweep(before: number) {
    const directory = await agentRecordNamespaceReference(this.root, this.namespace);
    const stale = new Set<string>();
    for (const name of await readdir(directory.path)) {
      if (!/^agent_file_[a-f0-9]{32}\.attachment$/u.test(name)) continue;
      const stat = await lstat(join(directory.path, name));
      if (stat.isFile() && stat.nlink === 1 && stat.mtimeMs < before) stale.add(name.slice(0, -".attachment".length));
    }
    if (!stale.size) return;
    const sessions = new FileTaskSessionStore(this.root);
    let cursor: string | undefined;
    do {
      const page = await sessions.list({limit: 100, ...(cursor ? {cursor} : {})});
      for (const session of page.items) {
        for (const ref of currentTaskComposition(session.agent_composition)?.file_references ?? []) stale.delete(ref.id);
      }
      cursor = page.next_cursor;
    } while (cursor);
    for (const id of stale) if (!await this.claimed(id)) await this.discard(id);
  }
}
