export function isHistoricalNamingPath(path: string): boolean;

export function isApprovedOpaqueMilestoneMatch(path: string, match: string): boolean;

export function findActiveMilestoneReferences(
  entries: readonly {
    readonly path: string;
    readonly text: string;
  }[],
): {
  readonly match: string;
  readonly path: string;
}[];

export function scanActiveCapabilityNames(repositoryRoot: string): Promise<ReadonlyArray<{
  readonly match: string;
  readonly path: string;
}>>;
