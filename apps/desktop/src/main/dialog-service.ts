import { isAbsolute } from "node:path";

export interface DialogAdapter {
  showOpenDialog(options: {
    properties: readonly ["openFile", "multiSelections"];
  }): Promise<{ canceled: boolean; filePaths: string[] }>;
}

export interface FileSystemAdapter {
  canonicalize(path: string): Promise<string>;
  isFile(path: string): Promise<boolean>;
}

export class DialogServiceError extends Error {
  readonly code = "INVALID_FILE_SELECTION";

  constructor() {
    super("Invalid file selection");
  }
}

function isSafeAbsolutePath(value: string): boolean {
  return (
    isAbsolute(value) &&
    !value.includes("\u0000") &&
    !value.split(/[\\/]+/u).some((part) => part === "." || part === "..")
  );
}

export class DialogService {
  readonly #dialog: DialogAdapter;
  readonly #filesystem: FileSystemAdapter;

  constructor(dialog: DialogAdapter, filesystem: FileSystemAdapter) {
    this.#dialog = dialog;
    this.#filesystem = filesystem;
  }

  async selectFiles(): Promise<string[]> {
    try {
      const result = await this.#dialog.showOpenDialog({
        properties: ["openFile", "multiSelections"],
      });
      if (result.canceled) {
        return [];
      }

      const paths: string[] = [];
      const seen = new Set<string>();
      for (const selectedPath of result.filePaths) {
        if (!isSafeAbsolutePath(selectedPath)) {
          throw new DialogServiceError();
        }
        const canonicalPath = await this.#filesystem.canonicalize(selectedPath);
        if (!isSafeAbsolutePath(canonicalPath) || !(await this.#filesystem.isFile(canonicalPath))) {
          throw new DialogServiceError();
        }
        if (seen.has(canonicalPath)) {
          throw new DialogServiceError();
        }
        seen.add(canonicalPath);
        paths.push(canonicalPath);
      }
      return paths;
    } catch (error) {
      if (error instanceof DialogServiceError) {
        throw error;
      }
      throw new DialogServiceError();
    }
  }
}
