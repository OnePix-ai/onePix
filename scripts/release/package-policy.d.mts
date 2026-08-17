import type {
  PackageSizeSubject,
} from "@onepix/release/budgets";

export type ReleaseRuntimeTarget =
  | "darwin-x64"
  | "darwin-arm64"
  | "win32-x64"
  | "linux-x64";

export const releasePackageTargets: readonly ReleaseRuntimeTarget[];

export function assertPackageEnvironment(input: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly mode: "local";
}): Readonly<{ mode: "local" }>;
export function assertPackageEnvironment(input: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly mode: "release";
  readonly target: ReleaseRuntimeTarget;
}): Readonly<{ mode: "release"; target: ReleaseRuntimeTarget }>;

export function readExpectedDesktopPackageMetadata(
  repositoryRoot: string,
): Promise<Readonly<{
  main: "out/main/index.js";
  name: "@onepix/desktop";
  version: string;
}>>;

export function assertReleaseFileSize(
  subject: PackageSizeSubject,
  bytes: number,
): Readonly<{
  actual_bytes: number;
  budget_bytes: number;
  pass: true;
  subject: PackageSizeSubject;
}>;
