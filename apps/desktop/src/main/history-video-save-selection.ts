import { normalize } from "node:path";

interface HistoryVideoSaveDestinationMetadata {
  isFile(): boolean;
  isSymbolicLink(): boolean;
}

export interface HistoryVideoSaveDestinationInspector {
  lstat(path: string): Promise<HistoryVideoSaveDestinationMetadata>;
}

export interface HistoryVideoSaveSelection {
  readonly destinationPath: string;
  readonly replace: boolean;
}

export async function resolveHistoryVideoSaveSelection(
  filePath: string,
  inspector: HistoryVideoSaveDestinationInspector,
): Promise<HistoryVideoSaveSelection> {
  if (filePath.length === 0 || filePath.includes("\0")) {
    throw new TypeError("Invalid history video destination");
  }
  const suffix = filePath.match(/(?:\.mp4)+$/iu)?.[0];
  const destinationPath = normalize(suffix === undefined
    ? `${filePath}.mp4`
    : `${filePath.slice(0, -suffix.length)}.mp4`);
  let replace = false;
  try {
    const metadata = await inspector.lstat(destinationPath);
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new TypeError("Invalid history video destination");
    }
    replace = true;
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
  return Object.freeze({ destinationPath, replace });
}

function errorCode(error: unknown): unknown {
  return error !== null && typeof error === "object"
    ? Reflect.get(error, "code")
    : undefined;
}
