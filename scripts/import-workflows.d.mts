export declare function verifyCommittedImport(input: {
  readonly inventoryPath: string;
  readonly sourceRoot: string;
  readonly workflowsRoot: string;
}): Promise<readonly unknown[]>;
