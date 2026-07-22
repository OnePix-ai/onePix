import { constants } from "node:fs";
import { lstat, open, type FileHandle } from "node:fs/promises";
import { join } from "node:path";

import type { EventJournalPort } from "@onepix/application";
import {
  historyJsonValueSchema,
  taskEventPayloadSchema,
  taskEventRecordSchema,
  type TaskEventPayloadV1,
  type TaskEventRecordV1,
  type TaskId,
} from "@onepix/domain";

import {
  asStorageFailure,
  type DirectoryGuard,
  ensureTaskDirectory,
  errorCode,
  getExistingTaskDirectory,
  noFollowFlag,
  StorageFailure,
  validateTaskId,
  validateTasksRoot,
  withDirectoryGuard,
} from "./atomic-json.js";
import { withProcessTaskLock } from "./task-lock.js";

export const MAX_EVENT_LINE_BYTES = 256 * 1_024;

const READ_BUFFER_BYTES = 64 * 1_024;
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

interface OpenJournal {
  readonly handle: FileHandle;
  readonly identity: { readonly dev: number; readonly ino: number };
  readonly path: string;
}

interface JournalScan {
  readonly nextSequence: number;
  readonly records: readonly TaskEventRecordV1[];
}

export class FsEventStore implements EventJournalPort {
  readonly #tasksRoot: string;

  constructor(tasksRoot: string) {
    this.#tasksRoot = validateTasksRoot(tasksRoot);
  }

  async append(taskId: TaskId, payload: TaskEventPayloadV1): Promise<TaskEventRecordV1> {
    try {
      const parsedTaskId = validateTaskId(taskId);
      return await withProcessTaskLock(this.#tasksRoot, parsedTaskId, async () => {
        try {
          const parsedPayload = taskEventPayloadSchema.parse(payload);
          historyJsonValueSchema.parse(parsedPayload);
          const taskDirectory = await ensureTaskDirectory(this.#tasksRoot, parsedTaskId);
          return await withDirectoryGuard(taskDirectory.path, async (directoryGuard) => {
            const journal = await openJournal(taskDirectory.path, true, directoryGuard);
            if (journal === undefined) {
              throw new StorageFailure();
            }
            let appendJournal: OpenJournal | undefined;
            try {
              const scan = await scanAndRepair(journal, parsedTaskId, false, directoryGuard);
              const record = taskEventRecordSchema.parse({
                ...parsedPayload,
                journal_sequence: scan.nextSequence,
                schema_version: 1,
                task_id: parsedTaskId,
              });
              historyJsonValueSchema.parse(record);
              const encodedRecord = Buffer.from(JSON.stringify(record), "utf8");
              if (encodedRecord.byteLength > MAX_EVENT_LINE_BYTES) {
                throw new StorageFailure();
              }
              await directoryGuard.assertStable();
              await assertJournalIdentity(journal);
              appendJournal = await openAppendJournal(journal, directoryGuard);
              await assertJournalIdentity(journal);
              await assertJournalIdentity(appendJournal);
              await appendJournal.handle.writeFile(
                Buffer.concat([encodedRecord, Buffer.from("\n")]),
              );
              await directoryGuard.assertStable();
              await assertJournalIdentity(journal);
              await assertJournalIdentity(appendJournal);
              await appendJournal.handle.sync();
              await directoryGuard.assertStable();
              await assertJournalIdentity(journal);
              await assertJournalIdentity(appendJournal);
              await directoryGuard.sync();
              await directoryGuard.assertStable();
              await assertJournalIdentity(journal);
              await assertJournalIdentity(appendJournal);
              const persisted = taskEventRecordSchema.parse(
                JSON.parse(UTF8_DECODER.decode(encodedRecord)),
              );
              await appendJournal.handle.close();
              appendJournal = undefined;
              await journal.handle.close();
              return persisted;
            } catch (error) {
              await appendJournal?.handle.close().catch(() => undefined);
              await journal.handle.close().catch(() => undefined);
              throw error;
            }
          }, taskDirectory.identity);
        } catch (error) {
          throw asStorageFailure(error);
        }
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async read(taskId: TaskId): Promise<readonly TaskEventRecordV1[]> {
    try {
      const parsedTaskId = validateTaskId(taskId);
      return await withProcessTaskLock(this.#tasksRoot, parsedTaskId, async () => {
        try {
          const taskDirectory = await getExistingTaskDirectory(this.#tasksRoot, parsedTaskId);
          if (taskDirectory === undefined) {
            return [];
          }
          return await withDirectoryGuard(taskDirectory.path, async (directoryGuard) => {
            const journal = await openJournal(taskDirectory.path, false, directoryGuard);
            if (journal === undefined) {
              return [];
            }
            try {
              const scan = await scanAndRepair(journal, parsedTaskId, true, directoryGuard);
              await journal.handle.close();
              return scan.records;
            } catch (error) {
              await journal.handle.close().catch(() => undefined);
              throw error;
            }
          }, taskDirectory.identity);
        } catch (error) {
          throw asStorageFailure(error);
        }
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

}

async function openJournal(
  taskDirectory: string,
  create: boolean,
  directoryGuard: DirectoryGuard,
): Promise<OpenJournal | undefined> {
  const path = join(taskDirectory, "events.ndjson");
  let before: Awaited<ReturnType<typeof lstat>> | undefined;
  try {
    await directoryGuard.assertStable();
    before = await lstat(path);
    if (before.isSymbolicLink() || !before.isFile() || before.nlink !== 1) {
      throw new StorageFailure();
    }
  } catch (error) {
    if (errorCode(error) !== "ENOENT") {
      throw error;
    }
    if (!create) {
      await directoryGuard.assertStable();
      return undefined;
    }
  }

  let handle: FileHandle | undefined;
  try {
    await directoryGuard.assertStable();
    const flags =
      constants.O_RDWR |
      (before === undefined ? constants.O_CREAT | constants.O_EXCL : 0) |
      noFollowFlag();
    handle = await open(path, flags, 0o600);
    await directoryGuard.assertStable();
    const opened = await handle.stat();
    const after = await lstat(path);
    if (
      !opened.isFile() ||
      opened.nlink !== 1 ||
      after.isSymbolicLink() ||
      !after.isFile() ||
      after.nlink !== 1 ||
      opened.dev !== after.dev ||
      opened.ino !== after.ino ||
      (before !== undefined && (before.dev !== after.dev || before.ino !== after.ino))
    ) {
      throw new StorageFailure();
    }
    return {
      handle,
      identity: { dev: opened.dev, ino: opened.ino },
      path,
    };
  } catch (error) {
    await handle?.close().catch(() => undefined);
    throw asStorageFailure(error);
  }
}

async function openAppendJournal(
  journal: OpenJournal,
  directoryGuard: DirectoryGuard,
): Promise<OpenJournal> {
  let handle: FileHandle | undefined;
  try {
    await directoryGuard.assertStable();
    await assertJournalIdentity(journal);
    handle = await open(
      journal.path,
      constants.O_WRONLY | constants.O_APPEND | noFollowFlag(),
      0o600,
    );
    await directoryGuard.assertStable();
    const appendJournal: OpenJournal = {
      handle,
      identity: journal.identity,
      path: journal.path,
    };
    await assertJournalIdentity(journal);
    await assertJournalIdentity(appendJournal);
    return appendJournal;
  } catch (error) {
    await handle?.close().catch(() => undefined);
    throw asStorageFailure(error);
  }
}

async function scanAndRepair(
  journal: OpenJournal,
  taskId: TaskId,
  collectRecords: boolean,
  directoryGuard: DirectoryGuard,
): Promise<JournalScan> {
  const records: TaskEventRecordV1[] = [];
  const readBuffer = Buffer.allocUnsafe(READ_BUFFER_BYTES);
  let nextSequence = 0;
  let pending = Buffer.alloc(0);
  let position = 0;
  let validBytes = 0;

  while (true) {
    const { bytesRead } = await journal.handle.read(
      readBuffer,
      0,
      readBuffer.byteLength,
      position,
    );
    if (bytesRead === 0) {
      break;
    }
    position += bytesRead;
    pending = Buffer.concat([pending, readBuffer.subarray(0, bytesRead)]);

    let newline = pending.indexOf(0x0a);
    while (newline !== -1) {
      const line = pending.subarray(0, newline);
      if (line.byteLength === 0 || line.byteLength > MAX_EVENT_LINE_BYTES) {
        throw new StorageFailure();
      }
      const parsed = taskEventRecordSchema.parse(
        JSON.parse(UTF8_DECODER.decode(line)),
      );
      if (parsed.task_id !== taskId || parsed.journal_sequence !== nextSequence) {
        throw new StorageFailure();
      }
      if (collectRecords) {
        records.push(parsed);
      }
      nextSequence += 1;
      validBytes += newline + 1;
      pending = pending.subarray(newline + 1);
      newline = pending.indexOf(0x0a);
    }
    if (pending.byteLength > MAX_EVENT_LINE_BYTES) {
      throw new StorageFailure();
    }
  }

  if (pending.byteLength > 0) {
    let parsedTail: TaskEventRecordV1 | undefined;
    try {
      parsedTail = taskEventRecordSchema.parse(
        JSON.parse(UTF8_DECODER.decode(pending)),
      );
    } catch {}
    if (parsedTail !== undefined) {
      throw new StorageFailure();
    }
    await directoryGuard.assertStable();
    await assertJournalIdentity(journal);
    await journal.handle.truncate(validBytes);
    await directoryGuard.assertStable();
    await assertJournalIdentity(journal);
    await journal.handle.sync();
    await directoryGuard.assertStable();
    await assertJournalIdentity(journal);
  }
  await directoryGuard.assertStable();
  await assertJournalIdentity(journal);
  return { nextSequence, records };
}

async function assertJournalIdentity(journal: OpenJournal): Promise<void> {
  const [opened, current] = await Promise.all([
    journal.handle.stat(),
    lstat(journal.path),
  ]);
  if (
    !opened.isFile() ||
    opened.nlink !== 1 ||
    current.isSymbolicLink() ||
    !current.isFile() ||
    current.nlink !== 1 ||
    opened.dev !== journal.identity.dev ||
    opened.ino !== journal.identity.ino ||
    current.dev !== journal.identity.dev ||
    current.ino !== journal.identity.ino
  ) {
    throw new StorageFailure();
  }
}
