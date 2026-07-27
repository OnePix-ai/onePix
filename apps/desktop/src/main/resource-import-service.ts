import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { basename, extname, isAbsolute, normalize } from "node:path";

import { type ResourceRef, taskIdSchema } from "@onepix/domain";
import {
  StorageFailure,
  type TaskResourceImportSource,
} from "@onepix/persistence";

interface OpenDialogResult {
  readonly canceled: boolean;
  readonly filePaths: readonly string[];
}

export interface ResourceImportStore {
  import(
    taskId: string,
    source: TaskResourceImportSource,
    signal?: AbortSignal,
  ): Promise<ResourceRef>;
  remove(taskId: string): Promise<void>;
}

export interface ResourceImportServiceDependencies {
  readonly dialog: {
    showOpenDialog(options: {
      readonly filters: readonly {
        readonly extensions: readonly string[];
        readonly name: string;
      }[];
      readonly properties: readonly ["openFile"];
    }): Promise<OpenDialogResult>;
  };
  readonly store: ResourceImportStore;
}

export interface SelectedResource {
  readonly displayName: string;
  readonly resource: ResourceRef;
}

const mediaTypes = new Map<string, string>([
  [".aac", "audio/aac"],
  [".flac", "audio/flac"],
  [".m4a", "audio/mp4"],
  [".mp3", "audio/mpeg"],
  [".ogg", "audio/ogg"],
  [".wav", "audio/wav"],
  [".webm", "audio/webm"],
]);

export class ResourceImportService {
  readonly #dependencies: ResourceImportServiceDependencies;

  constructor(dependencies: ResourceImportServiceDependencies) {
    this.#dependencies = dependencies;
  }

  async select(
    taskIdValue: string,
    kind: "audio",
    signal: AbortSignal = new AbortController().signal,
  ): Promise<SelectedResource | undefined> {
    throwIfAborted(signal);
    const taskId = taskIdSchema.parse(taskIdValue);
    if (kind !== "audio") {
      throw new StorageFailure();
    }
    const result = await this.#dependencies.dialog.showOpenDialog({
      filters: [{
        extensions: ["aac", "flac", "m4a", "mp3", "ogg", "wav", "webm"],
        name: "Audio",
      }],
      properties: ["openFile"],
    });
    throwIfAborted(signal);
    if (result.canceled) {
      if (result.filePaths.length !== 0) {
        throw new StorageFailure();
      }
      return undefined;
    }
    if (result.filePaths.length !== 1) {
      throw new StorageFailure();
    }
    const path = result.filePaths[0]!;
    if (
      path.includes("\u0000") ||
      !isAbsolute(path) ||
      normalize(path) !== path
    ) {
      throw new StorageFailure();
    }
    const mediaType = mediaTypes.get(extname(path).toLowerCase());
    if (mediaType === undefined) {
      throw new StorageFailure();
    }
    const before = await lstat(path).catch(() => {
      throw new StorageFailure();
    });
    if (before.isSymbolicLink() || !before.isFile() || before.nlink !== 1) {
      throw new StorageFailure();
    }
    const handle = await open(
      path,
      constants.O_RDONLY |
        (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0),
    ).catch(() => {
      throw new StorageFailure();
    });
    try {
      const assertIdentity = async (): Promise<void> => {
        const [opened, current] = await Promise.all([handle.stat(), lstat(path)]);
        if (
          !opened.isFile() ||
          !current.isFile() ||
          current.isSymbolicLink() ||
          opened.nlink !== 1 ||
          current.nlink !== 1 ||
          opened.dev !== before.dev ||
          opened.ino !== before.ino ||
          current.dev !== before.dev ||
          current.ino !== before.ino
        ) {
          throw new StorageFailure();
        }
      };
      await assertIdentity();
      const displayName = basename(path);
      const resource = await this.#dependencies.store.import(
        taskId,
        { assertIdentity, displayName, handle, mediaType },
        signal,
      );
      throwIfAborted(signal);
      return Object.freeze({ displayName, resource });
    } catch (error) {
      if (signal.aborted) {
        throw abortReason(signal);
      }
      throw error instanceof StorageFailure ? error : new StorageFailure();
    } finally {
      await handle.close().catch(() => undefined);
    }
  }

  remove(taskId: string): Promise<void> {
    return this.#dependencies.store.remove(taskId);
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw abortReason(signal);
  }
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException("Operation cancelled", "AbortError");
}
