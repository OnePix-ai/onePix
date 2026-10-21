import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { FileDocumentStore, FilePlanningAttachmentStore, FileTaskSessionStore } from "@onepix/persistence";
import { agentPlanRequestHostSchema, type AgentPlanRequestIpcV1 } from "@onepix/contracts";
import { AgentDocumentGrantReader, AgentDocumentImportService } from "../../apps/desktop/src/main/agent-document-import-service.js";
import { resolvePlanningWorkspace } from "../../apps/desktop/src/main/planning-workspace-resolution.js";
import { DesktopPlanningGuidance } from "../../apps/desktop/src/utility/resources/planning-guidance.js";
import { createDesktopCreationResourceSources } from "../../apps/desktop/src/utility/resources/sources.js";
import type { AgentUtilitySessionRepository } from "../../apps/desktop/src/utility/agent/service.js";

/** Real host attachment/admission stores; the caller owns the unique fixture and native drain. */
export async function createCleanupPlanningOwner(root: string, sessions: AgentUtilitySessionRepository, signal: AbortSignal) {
  const workspaceRoot = join(root, "workspace");
  await mkdir(workspaceRoot, {
    recursive: true
  });
  const storeRoot = join(root, "store");
  const documents = new FileDocumentStore(storeRoot);
  const attachments = new FilePlanningAttachmentStore(storeRoot);
  const sources = await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,
    root: storeRoot,
    resourcesRoot: resolve("resources"),
    policyKeys: {
      knowledge: "1".repeat(64),
      style: "2".repeat(64),
      skill: "3".repeat(64)
    }
  });
  const main = new AgentDocumentImportService({
    documents,
    attachments,
    nextOwner: () => ({
      owner_id: `owner_${randomUUID()}`,
      owner_token: randomUUID().replaceAll("-", "").repeat(2)
    }),
    nextDocumentId: () => {
      throw Error("This planning fixture authorizes no file import");
    },
    now: () => "2026-09-30T00:00:00Z",
    resolveWorkspace: (request, currentSignal) => resolvePlanningWorkspace({
      globalWorkspaceRoot: workspaceRoot,
      projects: {
        get: async () => undefined
      },
      tasks: new FileTaskSessionStore(storeRoot)
    }, request, currentSignal),
    reader: new AgentDocumentGrantReader({
      dialog: {
        showOpenDialog: async () => {
          throw Error("No picker authorized");
        }
      },
      nextGrantId: () => {
        throw Error("No file grant authorized");
      },
      now: () => Date.now()
    })
  });
  const guidance = new DesktopPlanningGuidance({
    attachments,
    documents,
    sessions,
    sources: async () => sources,
    tasks: {
      get: async () => undefined
    },
    projectExists: async () => false,
    signal
  });
  return {
    main,
    guidance,
    documents,
    sources,
    async admit(raw: AgentPlanRequestIpcV1) {
      const {
        planning,
        ...request
      } = raw;
      const owner = await main.beginDraft({
        workspace: request.workspace
      });
      const selection = await main.admitPlanningRequest({
        owner,
        plan_operation_id: planning?.plan_operation_id ?? `plan_${randomUUID()}`,
        receipts: [],
        original_request: request
      });
      return agentPlanRequestHostSchema.parse({
        ...request,
        host_selection: selection
      });
    }
  };
}
