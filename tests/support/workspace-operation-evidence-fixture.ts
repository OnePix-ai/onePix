import { workspaceMutationReceiptSchema } from "@onepix/agent-contracts";
import type { FileWorkspaceOperationStore, WorkspaceOperationEvidence } from "@onepix/persistence";
/** Unit store retains only receipts returned by the test's original native boundary. */
export function workspaceOperationEvidenceFixture(): Pick<FileWorkspaceOperationStore, "get" | "create" | "getCompletion" | "finishCompletion"> {
  const records = new Map<string, WorkspaceOperationEvidence>();
  const completed = new Map<string, ReturnType<typeof workspaceMutationReceiptSchema.parse>>();
  return {
    get: async id => records.get(id),
    create: async value => {
      const old = records.get(value.operation_id);
      if (old && JSON.stringify(old) !== JSON.stringify(value)) throw Error("workspace_operation_conflict");
      records.set(value.operation_id, value);
      return value;
    },
    getCompletion: async id => completed.get(id),
    finishCompletion: async (id, raw) => {
      const receipt = workspaceMutationReceiptSchema.parse(raw), original = records.get(id);
      if (!original || receipt.operation_id !== id || original.binding_sha256 !== receipt.binding_sha256 || receipt.status !== "committed") throw Error("workspace_completion_conflict");
      const old = completed.get(id);
      if (old && JSON.stringify(old) !== JSON.stringify(receipt)) throw Error("workspace_completion_conflict");
      completed.set(id, receipt);
    },
  };
}
