import type { AgentDocumentViewV1, TaskWorkspaceSelectionV1 } from "@onepix/contracts";
import type { ResourceRef, TaskId, TaskAgentFileReference, ResourceScope } from "@onepix/domain";

export function appendAgentFileReference(current: readonly TaskAgentFileReference[], reference: TaskAgentFileReference): TaskAgentFileReference[] {
  if (current.some(row => row.id === reference.id || row.digest === reference.digest && row.display_name === reference.display_name && row.kind === reference.kind && JSON.stringify(row.scope) === JSON.stringify(reference.scope))) return [...current];
  if (current.length >= 16) throw Error("agent_file_reference_limit");
  return [...current, reference];
}

export interface DirectFileReferenceValue {
  readonly displayName: string;
  readonly mediaType: string;
  readonly resource: ResourceRef;
}

export type TaskFileReferenceTarget =
  | {
    readonly kind: "creation";
    readonly taskSessionId?: string;
    readonly scope: ResourceScope;
    receive(reference: TaskAgentFileReference): void | Promise<void>;
  }
  | {
    readonly kind: "agent";
    readonly planning: {
      readonly workspace: TaskWorkspaceSelectionV1;
      readonly task_session_id?: string;
    };
    receive(document: AgentDocumentViewV1): void;
  }
  | ({
    accepts(mediaType: string): boolean;
    readonly assetAnalysisSelection?: import("@onepix/application").CapabilitySelection;
    importPurpose?(mediaType: string): Exclude<import("@onepix/domain").VideoSourceImportPurpose, "qwen-vision"> | undefined;
    readonly kind: "direct";
    receive(reference: DirectFileReferenceValue): void;
  } & (
    | { readonly taskId: TaskId; prepareReference?: never }
    // Each locked clip has its own permanent resource owner. Prepare that
    // single-use owner only after the user selects a file.
    | { readonly taskId?: never; readonly scope: ResourceScope; prepareReference(): Promise<{ task_id: TaskId }> }
  ));
