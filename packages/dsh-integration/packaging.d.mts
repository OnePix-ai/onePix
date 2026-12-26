export const runnerModuleFilter: RegExp;
export const optionalLoader: RegExp;
export function packagedRunnerSource(id: string, source: string): string | undefined;
export function hostRecurrenceEntry(repositoryRoot: string): string;
export function hostAttributionEntry(repositoryRoot: string): string;
export function hostPackageMetadata(repositoryRoot: string): string;
export function voiceHostFiles(repositoryRoot: string, target?: Pick<NodeJS.Process, "platform" | "arch">): {
  entry: string;
  sherpa: string;
  native: string;
  binding: string;
};
