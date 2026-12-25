import { createWorkspace, type Workspace } from "@onepix/dsh-integration/client";

// Each desktop window has its own module graph. Keep a single registration
// lifetime across StrictMode remounts and navigation between projects.
let workspace: Workspace | undefined;
export function useWorkspaceClient(): Workspace {
  return workspace ??= createWorkspace();
}

export function disposeWorkspace(): void {
  workspace?.dispose();
  workspace = undefined;
}
