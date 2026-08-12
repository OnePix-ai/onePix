export function scanReleaseHardeningProductionSources(
  repositoryRoot: string,
  options?: {
    readonly readText?: (path: string) => Promise<string>;
    readonly scanBaseline?: (
      repositoryRoot: string,
      options: { readonly readText: (path: string) => Promise<string> },
    ) => Promise<unknown>;
    readonly validateWorkflow?: (workflow: unknown) => unknown;
  },
): Promise<"pass">;
