export function isHistoricalNamingPath(path: string): boolean;

export function findActiveMilestoneReferences(
  entries: readonly {
    readonly path: string;
    readonly text: string;
  }[],
): {
  readonly match: string;
  readonly path: string;
}[];
