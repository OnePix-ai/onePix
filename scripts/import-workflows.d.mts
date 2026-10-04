export interface ReviewedWorkflowEntry {
  readonly path: string;
  readonly sha256: string;
  readonly size: number;
}

export type WorkflowWritePhase =
  | "before-manifest-publication"
  | "before-reviewed-file-open"
  | "before-source-publication"
  | "before-staging-write";

export declare function setWorkflowWriteHookForTest(
  hook: (event: {
    readonly path: string;
    readonly phase: WorkflowWritePhase;
  }) => void | Promise<void>,
): () => void;

export declare function verifyCommittedImport(input: {
  readonly inventoryPath: string;
  readonly sourceRoot: string;
  readonly workflowsRoot: string;
}): Promise<readonly ReviewedWorkflowEntry[]>;

export declare function writeReviewedSources(input: {
  readonly frozen: readonly { readonly path: string; readonly sha256: string }[];
  readonly sourceRoot: string;
  readonly upstreamRoot: string | undefined;
  readonly workflowsRoot: string;
}): Promise<readonly ReviewedWorkflowEntry[]>;
