import type { AgentDocumentViewV1, TaskWorkspaceSelectionV1 } from "@onepix/contracts";
import type { ResourceRef, TaskId, TaskAgentFileReference, ResourceScope } from "@onepix/domain";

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
  | {
    accepts(mediaType: string): boolean;
    readonly kind: "direct";
    receive(reference: DirectFileReferenceValue): void;
    readonly taskId: TaskId;
  };
