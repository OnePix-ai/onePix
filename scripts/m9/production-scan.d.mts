export interface M9ScanOptions {
  readonly readText?: (path: string) => Promise<string>;
}

export function scanM9ProductionSources(
  repositoryRoot: string,
  options?: M9ScanOptions,
): Promise<readonly string[]>;
