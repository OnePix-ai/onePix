export interface ProtectedUserDataEntry {
  readonly kind: "directory" | "file";
  readonly mode: number;
  readonly path: string;
  readonly sha256: string | null;
  readonly size: number;
}

export interface ProtectedUserDataManifestV1 {
  readonly entries: readonly ProtectedUserDataEntry[];
  readonly schema_version: 1;
}

export function snapshotProtectedUserData(
  root: string,
  options?: {
    readonly afterFileOpened?: (relativePath: string) => void | Promise<void>;
  },
): Promise<ProtectedUserDataManifestV1>;

export function assertProtectedUserDataUnchanged(
  before: unknown,
  after: unknown,
): true;
