import type { AgentDocumentViewV1 } from "@onepix/contracts";
import type { ResourceRef, TaskId } from "@onepix/domain";

export interface DirectFileReferenceValue {
  readonly displayName: string;
  readonly mediaType: string;
  readonly resource: ResourceRef;
}

export type TaskFileReferenceTarget =
  | {
    readonly kind: "agent";
    receive(document: AgentDocumentViewV1): void;
  }
  | {
    accepts(mediaType: string): boolean;
    readonly kind: "direct";
    receive(reference: DirectFileReferenceValue): void;
    readonly taskId: TaskId;
  };
