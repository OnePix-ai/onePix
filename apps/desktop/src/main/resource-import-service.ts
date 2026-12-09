import { constants } from "node:fs";
import { lstat, open, type FileHandle } from "node:fs/promises";
import { basename, extname, isAbsolute, normalize } from "node:path";

import { videoSourceImportPolicy, type VideoSourceImportPurpose, type ResourceRef, taskIdSchema } from "@onepix/domain";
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
    purpose?: VideoSourceImportPurpose,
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
      readonly properties: readonly ("multiSelections" | "openFile")[];
    }): Promise<OpenDialogResult>;
  };
  readonly store: ResourceImportStore;
}

export interface SelectedResource {
  readonly displayName: string;
  readonly resource: ResourceRef;
}

export interface SelectedAsset extends SelectedResource {
  readonly kind: "image" | "video";
}

type SingleResourceKind = "audio" | "image" | "video";

interface SingleResourceDescriptor {
  readonly extensions: readonly string[];
  readonly mediaTypes: Readonly<Record<string, string>>;
  readonly name: string;
}

const singleResourceDescriptors: Readonly<Record<
  SingleResourceKind,
  SingleResourceDescriptor
>> = Object.freeze({
  audio: Object.freeze({
    extensions: Object.freeze(["aac", "flac", "m4a", "mp3", "ogg", "wav", "webm"]),
    mediaTypes: Object.freeze({
      ".aac": "audio/aac",
      ".flac": "audio/flac",
      ".m4a": "audio/mp4",
      ".mp3": "audio/mpeg",
      ".ogg": "audio/ogg",
      ".wav": "audio/wav",
      ".webm": "audio/webm",
    }),
    name: "Audio",
  }),
  image: Object.freeze({
    extensions: Object.freeze(["jpg", "jpeg", "png", "webp"]),
    mediaTypes: Object.freeze({
      ".jpeg": "image/jpeg",
      ".jpg": "image/jpeg",
      ".png": "image/png",
      ".webp": "image/webp",
    }),
    name: "Images",
  }),
  video: Object.freeze({
    extensions: Object.freeze(["mp4", "mov", "avi", "mkv", "webm"]),
    mediaTypes: Object.freeze({
      ".avi": "video/x-msvideo",
      ".mkv": "video/x-matroska",
      ".mov": "video/quicktime",
      ".mp4": "video/mp4",
      ".webm": "video/webm",
    }),
    name: "Videos",
  }),
});

function motionDescriptor(kind: SingleResourceKind, purpose: VideoSourceImportPurpose): SingleResourceDescriptor | undefined {
  const policy = videoSourceImportPolicy(purpose, kind);
  if (!policy) return undefined;
  const source = singleResourceDescriptors[kind];
  const formats: Record<string, string> = { ...source.mediaTypes };
  if (kind === "image") Object.assign(formats, {
    ".gif": "image/gif", ".bmp": "image/bmp", ".heic": "image/heic", ".heif": "image/heif",
    ".tif": "image/tiff", ".tiff": "image/tiff",
  });
  const allowed: readonly string[] = policy.mediaTypes;
  const mediaTypes = Object.fromEntries(Object.entries(formats).filter(([, mime]) => allowed.includes(mime)));
  return { mediaTypes, extensions: Object.keys(mediaTypes).map(ext => ext.slice(1)), name: source.name };
}

const assetMediaTypes = new Map<string, {
  readonly kind: SelectedAsset["kind"];
  readonly mediaType: string;
}>([
  [".jpg", { kind: "image", mediaType: "image/jpeg" }],
  [".jpeg", { kind: "image", mediaType: "image/jpeg" }],
  [".png", { kind: "image", mediaType: "image/png" }],
  [".gif", { kind: "image", mediaType: "image/gif" }],
  [".webp", { kind: "image", mediaType: "image/webp" }],
  [".mp4", { kind: "video", mediaType: "video/mp4" }],
  [".mov", { kind: "video", mediaType: "video/quicktime" }],
  [".avi", { kind: "video", mediaType: "video/x-msvideo" }],
  [".mkv", { kind: "video", mediaType: "video/x-matroska" }],
  [".webm", { kind: "video", mediaType: "video/webm" }],
]);
const assetExtensions = Object.freeze([
  "jpg", "jpeg", "png", "gif", "webp",
  "mp4", "mov", "avi", "mkv", "webm",
]);

interface OpenedImportSource {
  readonly close: () => Promise<void>;
  readonly source: Omit<TaskResourceImportSource, "handle"> & { readonly handle: FileHandle };
}

export class ResourceImportService {
  readonly #dependencies: ResourceImportServiceDependencies;

  constructor(dependencies: ResourceImportServiceDependencies) {
    this.#dependencies = dependencies;
  }

  async select(
    taskIdValue: string,
    kind: SingleResourceKind,
    signal: AbortSignal = new AbortController().signal,
    purpose?: VideoSourceImportPurpose,
  ): Promise<SelectedResource | undefined> {
    throwIfAborted(signal);
    const taskId = taskIdSchema.parse(taskIdValue);
    const descriptor: SingleResourceDescriptor | undefined =
      purpose ? motionDescriptor(kind, purpose) : singleResourceDescriptors[kind];
    if (descriptor === undefined) throw new StorageFailure();
    const result = await this.#dependencies.dialog.showOpenDialog({
      filters: [{
        extensions: descriptor.extensions,
        name: descriptor.name,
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
    const mediaType = descriptor.mediaTypes[extname(path).toLowerCase()];
    if (mediaType === undefined) {
      throw new StorageFailure();
    }
    const opened = await openImportSource(path, mediaType);
    try {
      const displayName = basename(path);
      const resource = await this.#dependencies.store.import(
        taskId,
        opened.source,
        signal,
        ...(purpose ? [purpose] as const : []),
      );
      throwIfAborted(signal);
      return Object.freeze({ displayName, resource });
    } catch (error) {
      if (signal.aborted) {
        throw abortReason(signal);
      }
      throw error instanceof StorageFailure ? error : new StorageFailure();
    } finally {
      await opened.close();
    }
  }

  async selectAssets(
    taskIdValue: string,
    signal: AbortSignal = new AbortController().signal,
    purpose?: "qwen-vision",
  ): Promise<readonly SelectedAsset[] | undefined> {
    return this.#selectMultiple(
      taskIdValue,
      { extensions: assetExtensions, name: "Images and videos" },
      signal,
      purpose,
    );
  }

  async selectImages(
    taskIdValue: string,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<readonly SelectedResource[] | undefined> {
    const selected = await this.#selectMultiple(
      taskIdValue,
      {
        extensions: singleResourceDescriptors.image.extensions,
        name: singleResourceDescriptors.image.name,
      },
      signal,
    );
    return selected === undefined
      ? undefined
      : Object.freeze(selected.map(({ displayName, resource }) =>
          Object.freeze({ displayName, resource })
        ));
  }

  async #selectMultiple(
    taskIdValue: string,
    descriptor: { readonly extensions: readonly string[]; readonly name: string },
    signal: AbortSignal,
    purpose?: "qwen-vision",
  ): Promise<readonly SelectedAsset[] | undefined> {
    throwIfAborted(signal);
    const taskId = taskIdSchema.parse(taskIdValue);
    const result = await this.#dependencies.dialog.showOpenDialog({
      filters: [{
        extensions: descriptor.extensions,
        name: descriptor.name,
      }],
      properties: ["openFile", "multiSelections"],
    });
    throwIfAborted(signal);
    if (result.canceled) {
      if (result.filePaths.length !== 0) throw new StorageFailure();
      return undefined;
    }
    if (
      result.filePaths.length < 1 ||
      result.filePaths.length > 16 ||
      new Set(result.filePaths).size !== result.filePaths.length
    ) {
      throw new StorageFailure();
    }
    const inputs = result.filePaths.map((path) => {
      const extension = extname(path).toLowerCase();
      const media = assetMediaTypes.get(extension);
      if (
        media === undefined ||
        !descriptor.extensions.includes(extension.slice(1))
      ) {
        throw new StorageFailure();
      }
      return { descriptor: media, path };
    });
    const opened: OpenedImportSource[] = [];
    try {
      for (const input of inputs) {
        throwIfAborted(signal);
        opened.push(await openImportSource(
          input.path,
          input.descriptor.mediaType,
        ));
        throwIfAborted(signal);
      }
      const selected: SelectedAsset[] = [];
      const resourceIds = new Set<string>();
      for (const [index, input] of inputs.entries()) {
        throwIfAborted(signal);
        const resource = await this.#dependencies.store.import(
          taskId,
          opened[index]!.source,
          signal,
          ...(purpose && ["video/mp4", "video/quicktime"].includes(input.descriptor.mediaType) ? [purpose] as const : []),
        );
        throwIfAborted(signal);
        if (resourceIds.has(resource.id) || resource.task_id !== taskId) {
          throw new StorageFailure();
        }
        resourceIds.add(resource.id);
        selected.push(Object.freeze({
          displayName: basename(input.path),
          kind: input.descriptor.kind,
          resource,
        }));
      }
      return Object.freeze(selected);
    } catch (error) {
      if (signal.aborted) throw abortReason(signal);
      throw error instanceof StorageFailure ? error : new StorageFailure();
    } finally {
      await Promise.all(opened.map((entry) => entry.close()));
    }
  }

  remove(taskId: string): Promise<void> {
    return this.#dependencies.store.remove(taskId);
  }
}

export async function openImportSource(
  path: string,
  mediaType: string,
): Promise<OpenedImportSource> {
  if (
    path.includes("\u0000") ||
    !isAbsolute(path) ||
    normalize(path) !== path
  ) {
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
  try {
    await assertIdentity();
    return {
      close: async () => {
        await handle.close().catch(() => undefined);
      },
      source: {
        assertIdentity,
        displayName: basename(path),
        handle,
        mediaType,
      },
    };
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error instanceof StorageFailure ? error : new StorageFailure();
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
