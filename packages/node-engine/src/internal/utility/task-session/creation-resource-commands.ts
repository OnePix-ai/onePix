import { createHash } from "node:crypto";
import type { AgentCommandDefinition } from "@onepix/agent-execution";
import { canonicalCreationValue, creationSessionSchema, snapshotResourceOwnerInput, type CreationSessionService, type CreationSessionV1, type TaskSessionStore } from "@onepix/application";
import type { ResourceToolkit } from "@onepix/library-management";
import { createResourceAgentCommands } from "../agent/resource-commands.js";

export interface CreationResourceReadCommandDependencies {
  readonly toolkit: ResourceToolkit;
  readonly original: CreationSessionV1;
  readonly metadata: Pick<TaskSessionStore, "get">;
  readonly sessions: Pick<CreationSessionService, "get">;
  now(): string;
}

/** Bind reads to the original creator owner; command grants remain the registry's responsibility. */
export function createCreationResourceReadCommands(deps: CreationResourceReadCommandDependencies): readonly AgentCommandDefinition<unknown, unknown>[] {
  const original = snapshotResourceOwnerInput(deps.original, creationSessionSchema);
  if (deps.toolkit.operations.some(operation => operation.effect !== "read")) {
    throw new Error("creation_resource_read_toolkit_required");
  }
  const id = original.task_session_id;
  const taskId = `agtask_${createHash("sha256").update(canonicalCreationValue(id)).digest("hex").slice(0, 32)}`;
  const metadata = deps.metadata, sessions = deps.sessions;
  return createResourceAgentCommands({
    toolkit: deps.toolkit,
    now: deps.now,
    async access(context) {
      const signal = context.signal;
      signal.throwIfAborted();
      if (context.task.id !== taskId || context.request.task_id !== taskId) {
        throw new Error("creation_resource_owner_mismatch");
      }
      const currentMetadata = await metadata.get(id);
      signal.throwIfAborted();
      if (!currentMetadata || currentMetadata.task_session_id !== id || currentMetadata.project_id !== original.project_id) {
        throw new Error("creation_resource_owner_mismatch");
      }
      const current = await sessions.get(id);
      signal.throwIfAborted();
      if (!current || current.session.task_session_id !== id || current.session.scope !== original.scope || current.session.project_id !== original.project_id) {
        throw new Error("creation_resource_owner_mismatch");
      }
      return {
        task_scope: original.project_id === undefined ? { kind: "global" } : { kind: "project", project_id: original.project_id },
        allow_global: true,
      };
    },
  });
}
