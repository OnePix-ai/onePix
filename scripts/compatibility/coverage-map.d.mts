export interface CharacterizationCoverageEntry {
  readonly fixtures: readonly string[];
  readonly legacy_artifact: string;
  readonly replacement_tests: readonly string[];
}

export interface CharacterizationCoverageMap {
  readonly entries: readonly CharacterizationCoverageEntry[];
  readonly schema_version: 1;
}

export type RequiredCharacterizationMapping = readonly [
  legacyArtifact: string,
  replacementTests: readonly string[],
];

export const requiredCharacterizationMappings: readonly RequiredCharacterizationMapping[];

export function verifyCharacterizationCoverageMap(
  repositoryRoot: string | URL,
  value: unknown,
): Promise<CharacterizationCoverageMap>;
export function readCharacterizationCoverageMap(
  repositoryRoot: string | URL,
  mapPath: string | URL,
): Promise<CharacterizationCoverageMap>;
