import { expect, test } from "vitest";
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { AgentDocumentIngestionError } from "@onepix/retrieval";
import { FileDocumentStore, FilePlanningAttachmentStore } from "@onepix/persistence";
import { AgentDocumentGrantReader, AgentDocumentImportService } from "../../src/main/agent-document-import-service.js";
import { installCleanupNativeEvidence, runCleanupOwnerOperation } from "../../../../tests/support/configuration-cleanup-native-evidence.js";
test("Main revalidates workspace after actual receipt commit and preserves original committed chunks", async () => {
  const h = await installCleanupNativeEvidence("main-import-postcommit-scope", { evidence_root: ".superpowers/sdd/2026-09-07-creation-resource-integration/configuration-cleanup/fix1/failed-fixtures" });
  await runCleanupOwnerOperation(h, async () => {
    try {
      const root = join(h.path, "store");
      const path = join(h.path, "source.md");
      await writeFile(path, "Retained original receipt fact.");
      const documents = new FileDocumentStore(root);
      const attachments = new FilePlanningAttachmentStore(root);
      let workspaceDigest = "b".repeat(64);
      let dialogs = 0;
      const service = new AgentDocumentImportService({
        documents,
        attachments,
        nextOwner: () => ({
          owner_id: "original",
          owner_token: "a".repeat(64)
        }),
        nextDocumentId: () => "original-source",
        now: () => "2026-09-30T00:00:00Z",
        resolveWorkspace: async () => ({
          scope: {
            kind: "global"
          },
          workspace_digest: workspaceDigest
        }),
        reader: new AgentDocumentGrantReader({
          nextGrantId: () => `agent_grant_${"a".repeat(32)}`,
          now: () => Date.now(),
          dialog: {
            showOpenDialog: async () => {
              dialogs += 1;
              return {
                canceled: false,
                filePaths: [path]
              };
            }
          }
        })
      });
      const owner = await service.beginDraft({
        workspace: {
          display_title: "Original",
          output_policy: "global"
        }
      });
      const originalCommit = attachments.commitImport.bind(attachments);
      attachments.commitImport = async (...args) => {
        const receipt = await originalCommit(...args);
        workspaceDigest = "c".repeat(64);
        return receipt;
      };
      const request = {
        owner,
        operation_id: "original_import"
      };
      await expect(service.importSelectedDocument(request)).rejects.toThrow();
      const original = await attachments.lookupImport(owner, request.operation_id);
      expect(original?.status).toBe("committed");
      expect(await documents.get("original-source.chunk-0001")).toBeDefined();
      workspaceDigest = "b".repeat(64);
      expect((await service.importSelectedDocument(request))?.receipt).toEqual(original?.receipt);
      expect(dialogs).toBe(1);
    } finally {
      /* The enclosing owner fence performs the final original-child drain. */
    }
  }, {
    deadline_ms: 180_000
  });
});
test("Main persists an original owner before file choice and reuses only its durable import receipt after restart", async () => {
  const harness = await installCleanupNativeEvidence("main-planning-import", { evidence_root: ".superpowers/sdd/2026-09-07-creation-resource-integration/configuration-cleanup/fix1/failed-fixtures" });
  await runCleanupOwnerOperation(harness, async () => {
    try {
      const source = join(harness.path, "original.md"),
        bytes = Buffer.from("A genuine human attachment source.");
      await writeFile(source, bytes);
      const root = join(harness.path, "owner"),
        documents = new FileDocumentStore(root),
        attachments = new FilePlanningAttachmentStore(root);
      let dialogs = 0;
      const reader = new AgentDocumentGrantReader({
        nextGrantId: () => `agent_grant_${"1".repeat(32)}`,
        now: () => Date.now(),
        dialog: {
          showOpenDialog: async () => {
            dialogs++;
            expect((await service.beginDraft({
              workspace: {
                display_title: "Plan",
                output_policy: "global"
              }
            })).owner_id).toMatch(/^planning_draft_/u);
            return {
              canceled: false,
              filePaths: [source]
            };
          }
        }
      });
      const dependencies = {
        documents,
        attachments,
        reader,
        nextDocumentId: () => "admitted-original",
        nextOwner: () => ({
          owner_id: "planning_owner_original",
          owner_token: "a".repeat(64)
        }),
        now: () => "2026-09-30T00:00:00Z",
        resolveWorkspace: async () => ({
          scope: {
            kind: "global" as const
          },
          workspace_digest: "b".repeat(64)
        })
      };
      const service = new AgentDocumentImportService(dependencies) as AgentDocumentImportService & {
        beginDraft: (request: unknown) => Promise<{
          owner_id: string;
          owner_token: string;
        }>;
      };
      const owner = await service.beginDraft({
        workspace: {
          display_title: "Plan",
          output_policy: "global"
        }
      });
      const request = {
        owner,
        operation_id: "import_original"
      };
      const first = await service.importSelectedDocument(request as never);
      expect(first?.source_sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
      const restarted = new AgentDocumentImportService({
        ...dependencies,
        attachments: new FilePlanningAttachmentStore(root),
        nextOwner: () => {
          throw Error("cannot replace recovered owner");
        }
      });
      expect(await restarted.beginDraft({
        workspace: {
          display_title: "Plan",
          output_policy: "global"
        }
      })).toEqual(owner);
      expect(await restarted.importSelectedDocument(request as never)).toEqual(first);
      expect(dialogs).toBe(1);
      await attachments.reserveImport(owner, "import_unknown");
      await expect(restarted.importSelectedDocument({
        owner,
        operation_id: "import_unknown"
      } as never)).rejects.toThrow("planning_attachment_import_unknown");
      expect(dialogs).toBe(1);
      await expect(restarted.importSelectedDocument({
        owner: {
          ...owner,
          owner_token: "f".repeat(64)
        },
        operation_id: "import_foreign"
      } as never)).rejects.toThrow();
      expect(dialogs).toBe(1);
      const admit = service as AgentDocumentImportService & {
        admitPlanningRequest: (request: unknown) => Promise<unknown>;
      };
      const originalRequest = {
        workspace: {
          display_title: "Plan",
          output_policy: "global"
        },
        request: {
          schema_version: 1,
          goal: "Use my genuine attachment",
          budget: {
            max_approval_points: 0,
            max_cost_microunits: 0,
            max_time_ms: 1000,
            max_tool_calls: 1
          },
          capability_requirements: [],
          constraints: {},
          context_scopes: [{
            kind: "user",
            id: "global"
          }],
          desired_artifact_kinds: ["video"],
          prompt_version: "1.0.0",
          skill_set_version: "1.0.0"
        }
      };
      const selectionRequest = {
        owner,
        plan_operation_id: "plan_original",
        receipts: [{
          operation_id: first!.receipt.operation_id,
          receipt_digest: first!.receipt.receipt_digest
        }],
        original_request: originalRequest
      };
      const selected = await admit.admitPlanningRequest(selectionRequest);
      expect(await attachments.getSelection(owner.owner_id, "plan_original")).toEqual(selected);
      await expect(admit.admitPlanningRequest({
        ...selectionRequest,
        receipts: []
      })).rejects.toThrow("planning_attachment_selection_conflict");
      expect(await attachments.verifySelection(selected as never, documents)).toEqual([expect.objectContaining({
        chunk_id: first!.chunks[0]!.chunk_id,
        display_label: first!.chunks[0]!.label,
        source_sha256: first!.source_sha256
      })]);
      expect(JSON.stringify(selected)).not.toContain(owner.owner_token);
      const {
        writeAgentRecord
      } = await import("../../../../packages/persistence/src/agent-record-file.js");
      const chunk = await documents.get(first!.chunks[0]!.chunk_id);
      await documents.put({
        ...chunk!,
        display_label: "forged equal-length label"
      });
      await writeAgentRecord(root, "planning-attachments-v1", `import:${owner.owner_id}:${request.operation_id}`, {
        schema_version: 1,
        owner_id: owner.owner_id,
        operation_id: request.operation_id,
        status: "committed",
        input: first!.receipt.import_input,
        receipt: {
          ...first!.receipt,
          chunks: first!.receipt.chunks.map(proof => ({
            ...proof,
            display_label: "forged equal-length label"
          }))
        }
      });
      await expect(restarted.importSelectedDocument(request as never)).rejects.toThrow("planning_attachment_source_changed");
      expect(dialogs).toBe(1);
      expect(await readFile(source)).toEqual(bytes);
    } finally {/* The enclosing owner fence performs the final original-child drain. */}
  }, {
    deadline_ms: 180_000
  });
});
test("Main restart completes exactly the original candidate after actual immutable index publication was interrupted", async () => {
  let interrupted = false;
  const h = await installCleanupNativeEvidence("main-draft-interruption", {
    evidence_root: ".superpowers/sdd/2026-09-07-creation-resource-integration/configuration-cleanup/fix1/failed-fixtures",
    wrapPort: port => ({
      acquire: async request => {
        const guard = await port.acquire(request);
        return {
          ...guard,
          write: async (publication, prepared) => {
            const record = JSON.parse(new TextDecoder().decode(publication.bytes)).record;
            if (record.owner_token && !interrupted) {
              interrupted = true;
              throw Error("controlled interruption after real index commit");
            }
            return guard.write(publication, prepared);
          },
          delete: input => guard.delete(input),
          quarantine: name => guard.quarantine(name),
          close: () => guard.close()
        };
      }
    })
  });
  await runCleanupOwnerOperation(h, async () => {
    try {
      const root = join(h.path, "store"),
        attachments = new FilePlanningAttachmentStore(root),
        documents = new FileDocumentStore(root);
      let minted = 0;
      const dependencies = {
        attachments,
        documents,
        nextOwner: () => {
          minted++;
          return {
            owner_id: "discarded_generated_id",
            owner_token: "a".repeat(64)
          };
        },
        nextDocumentId: () => "unused",
        now: () => "2026-09-30T00:00:00Z",
        resolveWorkspace: async () => ({
          scope: {
            kind: "global" as const
          },
          workspace_digest: "b".repeat(64)
        }),
        reader: new AgentDocumentGrantReader({
          dialog: {
            showOpenDialog: async () => {
              throw Error("must not select files");
            }
          },
          nextGrantId: () => `agent_grant_${"a".repeat(32)}`,
          now: () => Date.now()
        })
      };
      const original = new AgentDocumentImportService(dependencies),
        request = {
          workspace: {
            display_title: "Plan",
            output_policy: "global"
          }
        };
      await expect(original.beginDraft(request)).rejects.toThrow("controlled interruption after real index commit");
      const {
        readdir
      } = await import("node:fs/promises");
      const files = await readdir(join(root, "planning-attachments-v1"));
      expect(files.filter(file => file.endsWith(".json"))).toHaveLength(1);
      const indexPath = join(root, "planning-attachments-v1", files.find(file => file.endsWith(".json"))!),
        before = await readFile(indexPath),
        candidate = JSON.parse(before.toString()).record.owner;
      const restarted = new AgentDocumentImportService({
        ...dependencies,
        attachments: new FilePlanningAttachmentStore(root),
        nextOwner: () => {
          throw Error("must never mint replacement");
        }
      });
      expect(await restarted.beginDraft(request)).toEqual({
        owner_id: candidate.owner_id,
        owner_token: candidate.owner_token
      });
      expect(await attachments.getOwner(candidate.owner_id)).toEqual(candidate);
      expect(await readFile(indexPath)).toEqual(before);
      expect(minted).toBe(1);
    } finally {/* The enclosing owner fence performs the final original-child drain. */}
  }, {
    deadline_ms: 180_000
  });
});
test("Main keeps the original prepared owner publication unknown and never recovers by rewriting its temporary bytes", async () => {
  let interrupted = false;
  const h = await installCleanupNativeEvidence("main-draft-prepared-unknown", {
    evidence_root: ".superpowers/sdd/2026-09-07-creation-resource-integration/configuration-cleanup/fix1/failed-fixtures",
    wrapPort: port => ({
      acquire: async request => {
        const guard = await port.acquire(request);
        return {
          ...guard,
          write: async (publication, prepared) => {
            const record = JSON.parse(new TextDecoder().decode(publication.bytes)).record;
            if (record.owner_token && !interrupted) {
              interrupted = true;
              return guard.write(publication, identity => {
                prepared?.(identity);
                throw Error("controlled stop after actual native owner prepared");
              });
            }
            return guard.write(publication, prepared);
          },
          delete: input => guard.delete(input),
          quarantine: name => guard.quarantine(name),
          close: () => guard.close()
        };
      }
    })
  });
  await runCleanupOwnerOperation(h, async () => {
    try {
      const root = join(h.path, "store"),
        attachments = new FilePlanningAttachmentStore(root),
        documents = new FileDocumentStore(root);
      let minted = 0;
      const dependencies = {
        attachments,
        documents,
        nextOwner: () => {
          minted++;
          return {
            owner_id: "discarded_generated_id",
            owner_token: "a".repeat(64)
          };
        },
        nextDocumentId: () => "unused",
        now: () => "2026-09-30T00:00:00Z",
        resolveWorkspace: async () => ({
          scope: {
            kind: "global" as const
          },
          workspace_digest: "b".repeat(64)
        }),
        reader: new AgentDocumentGrantReader({
          dialog: {
            showOpenDialog: async () => {
              throw Error("must not select files");
            }
          },
          nextGrantId: () => `agent_grant_${"a".repeat(32)}`,
          now: () => Date.now()
        })
      };
      const original = new AgentDocumentImportService(dependencies),
        request = {
          workspace: {
            display_title: "Plan",
            output_policy: "global"
          }
        };
      await expect(original.beginDraft(request)).rejects.toThrow("controlled stop after actual native owner prepared");
      const {
        readdir
      } = await import("node:fs/promises");
      const files = await readdir(join(root, "planning-attachments-v1"));
      expect(files.filter(file => file.endsWith(".json"))).toHaveLength(1);
      const indexPath = join(root, "planning-attachments-v1", files.find(file => file.endsWith(".json"))!),
        before = await readFile(indexPath),
        candidate = JSON.parse(before.toString()).record.owner;
      const restarted = new AgentDocumentImportService({
        ...dependencies,
        attachments: new FilePlanningAttachmentStore(root),
        nextOwner: () => {
          throw Error("must never mint replacement");
        }
      });
      await expect(restarted.beginDraft(request)).rejects.toThrow("planning_attachment_draft_pending");
      expect(files.some(file => file.endsWith(".tmp"))).toBe(true);
      expect(await attachments.getOwner(candidate.owner_id)).toBeUndefined();
      expect(await readFile(indexPath)).toEqual(before);
      expect(minted).toBe(1);
    } finally {/* The enclosing owner fence performs the final original-child drain. */}
  }, {
    deadline_ms: 180_000
  });
});
test("restart without renderer control refs discovers original pending import and immutable admission without file effects", async () => {
  const h = await installCleanupNativeEvidence("planning-original-controls", { evidence_root: ".superpowers/sdd/2026-09-07-creation-resource-integration/configuration-cleanup/fix1/failed-fixtures" });
  await runCleanupOwnerOperation(h, async () => {
    try {
      const root = join(h.path, "store");
      const attachments = new FilePlanningAttachmentStore(root),
        documents = new FileDocumentStore(root);
      let dialogs = 0;
      const dependencies = {
        attachments,
        documents,
        nextOwner: () => ({
          owner_id: "initial",
          owner_token: "a".repeat(64)
        }),
        nextDocumentId: () => "unused",
        now: () => "2026-09-30T00:00:00Z",
        resolveWorkspace: async () => ({
          scope: {
            kind: "global" as const
          },
          workspace_digest: "b".repeat(64)
        }),
        reader: new AgentDocumentGrantReader({
          dialog: {
            showOpenDialog: async () => {
              dialogs++;
              throw Error("original picker unavailable after admission");
            }
          },
          nextGrantId: () => `agent_grant_${"a".repeat(32)}`,
          now: () => Date.now()
        })
      };
      const workspace = {
        display_title: "Plan",
        output_policy: "global" as const
      };
      const original = new AgentDocumentImportService(dependencies),
        owner = await original.beginDraft({
          workspace
        });
      // Actual native reservation is retained across an interruption before any picker result exists.
      await attachments.reserveImport(owner, "original_pending");
      const request = {
        workspace,
        request: {
          schema_version: 1,
          goal: "Original empty selection",
          budget: {
            max_approval_points: 0,
            max_cost_microunits: 0,
            max_time_ms: 1000,
            max_tool_calls: 1
          },
          capability_requirements: [],
          constraints: {},
          context_scopes: [{
            kind: "user",
            id: "global"
          }],
          desired_artifact_kinds: ["video"],
          prompt_version: "1.0.0",
          skill_set_version: "1.0.0"
        }
      };
      const selection = await original.admitPlanningRequest({
        owner,
        plan_operation_id: "original_plan",
        receipts: [],
        original_request: request
      });
      const restarted = new AgentDocumentImportService({
        ...dependencies,
        attachments: new FilePlanningAttachmentStore(root),
        nextOwner: () => {
          throw Error("must not mint");
        }
      });
      const restored = await restarted.recoverPlanningControls({
        workspace
      });
      expect(restored.owner).toEqual(owner);
      expect(restored.imports).toEqual([{
        operation_id: "original_pending",
        status: "pending",
        kind: "file_picker"
      }]);
      expect(restored.plans).toEqual([{
        plan_operation_id: "original_plan",
        status: "admitted",
        selection
      }]);
      expect(dialogs).toBe(0);
    } finally {/* The enclosing owner fence performs the final original-child drain. */}
  }, {
    deadline_ms: 180_000
  });
});
test("real host control index partial publication stays original unknown after refs are lost and never republishes companions", async () => {
  const h = await installCleanupNativeEvidence("planning-control-partial", {
    evidence_root: ".superpowers/sdd/2026-09-07-creation-resource-integration/configuration-cleanup/fix1/failed-fixtures",
    wrapPort: port => ({
      acquire: async request => {
        const guard = await port.acquire(request);
        return {
          ...guard,
          write: async (publication, prepared) => {
            const record = JSON.parse(new TextDecoder().decode(publication.bytes)).record;
            if (record.status === "pending" || record.original_request_digest) throw Error("controlled original companion stop");
            return guard.write(publication, prepared);
          },
          delete: input => guard.delete(input),
          quarantine: name => guard.quarantine(name),
          close: () => guard.close()
        };
      }
    })
  });
  await runCleanupOwnerOperation(h, async () => {
    try {
      const root = join(h.path, "store"),
        documents = new FileDocumentStore(root),
        attachments = new FilePlanningAttachmentStore(root);
      let dialogs = 0;
      const dependencies = {
        attachments,
        documents,
        nextOwner: () => ({
          owner_id: "initial",
          owner_token: "a".repeat(64)
        }),
        nextDocumentId: () => "unused",
        now: () => "2026-09-30T00:00:00Z",
        resolveWorkspace: async () => ({
          scope: {
            kind: "global" as const
          },
          workspace_digest: "b".repeat(64)
        }),
        reader: new AgentDocumentGrantReader({
          dialog: {
            showOpenDialog: async () => {
              dialogs++;
              throw Error("no file effects allowed");
            }
          },
          nextGrantId: () => `agent_grant_${"a".repeat(32)}`,
          now: () => Date.now()
        })
      };
      const workspace = {
          display_title: "Plan",
          output_policy: "global" as const
        },
        service = new AgentDocumentImportService(dependencies),
        owner = await service.beginDraft({
          workspace
        });
      await expect(service.importSelectedDocument({
        owner,
        operation_id: "partial_import"
      })).rejects.toThrow("controlled original companion stop");
      const request = {
        workspace,
        request: {
          schema_version: 1,
          goal: "Original plan",
          budget: {
            max_approval_points: 0,
            max_cost_microunits: 0,
            max_time_ms: 1000,
            max_tool_calls: 1
          },
          capability_requirements: [],
          constraints: {},
          context_scopes: [{
            kind: "user",
            id: "global"
          }],
          desired_artifact_kinds: ["video"],
          prompt_version: "1.0.0",
          skill_set_version: "1.0.0"
        }
      };
      const original = {
        owner,
        plan_operation_id: "partial_plan",
        receipts: [],
        original_request: request
      };
      await expect(service.admitPlanningRequest(original)).rejects.toThrow("controlled original companion stop");
      const restarted = new AgentDocumentImportService({
        ...dependencies,
        attachments: new FilePlanningAttachmentStore(root),
        nextOwner: () => {
          throw Error("must not mint");
        }
      });
      expect(await restarted.recoverPlanningControls({
        workspace
      })).toEqual({
        owner,
        imports: [{
          operation_id: "partial_import",
          status: "unknown"
        }],
        plans: [{
          plan_operation_id: "partial_plan",
          status: "unknown"
        }]
      });
      await expect(restarted.importSelectedDocument({
        owner,
        operation_id: "partial_import"
      })).rejects.toThrow("planning_attachment_import_unknown");
      await expect(restarted.admitPlanningRequest(original)).rejects.toThrow("planning_attachment_plan_unknown");
      expect(dialogs).toBe(0);
    } finally {/* The enclosing owner fence performs the final original-child drain. */}
  }, {
    deadline_ms: 180_000
  });
});
test("original native plan submission claim binds exact Main request and resolves one deterministic session identity without recapturing authorization", async () => {
  const h = await installCleanupNativeEvidence("planning-submission-claim", { evidence_root: ".superpowers/sdd/2026-09-07-creation-resource-integration/configuration-cleanup/fix1/failed-fixtures" });
  await runCleanupOwnerOperation(h, async () => {
    try {
      const root = join(h.path, "store"),
        documents = new FileDocumentStore(root),
        attachments = new FilePlanningAttachmentStore(root);
      const workspace = {
        display_title: "Original",
        output_policy: "global" as const
      };
      const service = new AgentDocumentImportService({
        attachments,
        documents,
        nextOwner: () => ({
          owner_id: "initial",
          owner_token: "a".repeat(64)
        }),
        nextDocumentId: () => "unused",
        now: () => "2026-09-30T00:00:00Z",
        resolveWorkspace: async () => ({
          scope: {
            kind: "global" as const
          },
          workspace_digest: "b".repeat(64)
        }),
        reader: new AgentDocumentGrantReader({
          dialog: {
            showOpenDialog: async () => {
              throw Error("no picker");
            }
          },
          nextGrantId: () => `agent_grant_${"a".repeat(32)}`,
          now: () => Date.now()
        })
      });
      const owner = await service.beginDraft({
        workspace
      });
      const originalRequest = {
        workspace,
        request: {
          schema_version: 1,
          goal: "Exact original requested goal",
          budget: {
            max_approval_points: 0,
            max_cost_microunits: 0,
            max_time_ms: 1000,
            max_tool_calls: 1
          },
          capability_requirements: [],
          constraints: {},
          context_scopes: [{
            kind: "user",
            id: "global"
          }],
          desired_artifact_kinds: ["video"],
          prompt_version: "1.0.0",
          skill_set_version: "1.0.0"
        }
      };
      const selection = await service.admitPlanningRequest({
        owner,
        plan_operation_id: "original_plan",
        receipts: [],
        original_request: originalRequest
      });
      const first = await attachments.reservePlanningSubmission(selection, selection.host_request, originalRequest.request, documents);
      expect(first.created).toBe(true);
      expect(first.agent_session_id).toMatch(/^agt_[a-f0-9]{32}$/u);
      expect(first.admission).toMatchObject({
        schema_version: 1,
        host_selection: selection,
        original_request: selection.host_request,
        submitted_goal: originalRequest.request
      });
      expect(first.admission.submitted_goal_digest).toMatch(/^[a-f0-9]{64}$/u);
      expect(await new FilePlanningAttachmentStore(root).reservePlanningSubmission(selection, selection.host_request, originalRequest.request, documents)).toEqual({
        ...first,
        created: false
      });
      await expect(attachments.reservePlanningSubmission(selection, {
        ...selection.host_request,
        request: {
          ...originalRequest.request,
          goal: "Changed request"
        }
      }, originalRequest.request, documents)).rejects.toThrow("planning_original_request_conflict");
      const foreign = {
        ...selection,
        owner_id: "foreign"
      };
      await expect(attachments.reservePlanningSubmission(foreign, selection.host_request, originalRequest.request, documents)).rejects.toThrow();
    } finally {/* The enclosing owner fence performs the final original-child drain. */}
  }, {
    deadline_ms: 180_000
  });
});
test("original submission control survives a known marker publication interruption and never replaces the attempt after restart", async () => {
  let writes = 0;
  const h = await installCleanupNativeEvidence("planning-submission-interruption", {
    evidence_root: ".superpowers/sdd/2026-09-07-creation-resource-integration/configuration-cleanup/fix1/failed-fixtures",
    wrapPort: port => ({
      acquire: async request => {
        const guard = await port.acquire(request);
        return {
          ...guard,
          write: async (publication, prepared) => {
            const record = JSON.parse(new TextDecoder().decode(publication.bytes)).record;
            if (record.admission && record.agent_session_id) {
              writes++;
              throw Error("controlled original submission publication stop");
            }
            return guard.write(publication, prepared);
          },
          delete: input => guard.delete(input),
          quarantine: name => guard.quarantine(name),
          close: () => guard.close()
        };
      }
    })
  });
  await runCleanupOwnerOperation(h, async () => {
    try {
      const root = join(h.path, "store"),
        documents = new FileDocumentStore(root),
        attachments = new FilePlanningAttachmentStore(root);
      const workspace = {
        display_title: "Original",
        output_policy: "global" as const
      };
      const service = new AgentDocumentImportService({
        attachments,
        documents,
        nextOwner: () => ({
          owner_id: "initial",
          owner_token: "a".repeat(64)
        }),
        nextDocumentId: () => "unused",
        now: () => "2026-09-30T00:00:00Z",
        resolveWorkspace: async () => ({
          scope: {
            kind: "global" as const
          },
          workspace_digest: "b".repeat(64)
        }),
        reader: new AgentDocumentGrantReader({
          dialog: {
            showOpenDialog: async () => {
              throw Error("no picker");
            }
          },
          nextGrantId: () => `agent_grant_${"a".repeat(32)}`,
          now: () => Date.now()
        })
      });
      const owner = await service.beginDraft({
          workspace
        }),
        originalRequest = {
          workspace,
          request: {
            schema_version: 1,
            goal: "Original submission",
            budget: {
              max_approval_points: 0,
              max_cost_microunits: 0,
              max_time_ms: 1000,
              max_tool_calls: 1
            },
            capability_requirements: [],
            constraints: {},
            context_scopes: [{
              kind: "user",
              id: "global"
            }],
            desired_artifact_kinds: ["video"],
            prompt_version: "1.0.0",
            skill_set_version: "1.0.0"
          }
        };
      const selection = await service.admitPlanningRequest({
        owner,
        plan_operation_id: "original_plan",
        receipts: [],
        original_request: originalRequest
      });
      await expect(attachments.reservePlanningSubmission(selection, selection.host_request, originalRequest.request, documents)).rejects.toThrow("controlled original submission publication stop");
      await expect(new FilePlanningAttachmentStore(root).reservePlanningSubmission(selection, selection.host_request, originalRequest.request, documents)).rejects.toThrow("planning_original_submission_unknown");
      expect(writes).toBe(1);
    } finally {/* The enclosing owner fence performs the final original-child drain. */}
  }, {
    deadline_ms: 180_000
  });
});


function refusedImportFixture(root: string, source: string,
  selectedFiles?: () => Promise<{ canceled: boolean; filePaths: readonly string[] }>) {
  const attachments = new FilePlanningAttachmentStore(join(root, "store"));
  const documents = new FileDocumentStore(join(root, "store"));
  let dialogs = 0;
  let documentIds = 0;
  const createService = () => new AgentDocumentImportService({ attachments, documents,
    nextOwner: () => ({ owner_id: "original", owner_token: "a".repeat(64) }),
    nextDocumentId: () => `source-${++documentIds}`, now: () => "2026-10-01T00:00:00Z",
    resolveWorkspace: async () => ({ scope: { kind: "global" }, workspace_digest: "b".repeat(64) }),
    reader: new AgentDocumentGrantReader({ nextGrantId: () => `agent_grant_${"a".repeat(32)}`,
      now: () => Date.now(), dialog: { showOpenDialog: async () => {
        dialogs++; return selectedFiles ? selectedFiles() : { canceled: false, filePaths: [source] };
      } } }),
  });
  return { attachments, documents, createService, dialogs: () => dialogs };
}

test("actual Main settles malformed UTF8 before publication and fresh service can explicitly import valid bytes under the same owner", async () => {
  const h = await installCleanupNativeEvidence("known-attachment-refusal", { evidence_root: ".superpowers/sdd/2026-09-07-creation-resource-integration/configuration-cleanup/fix1/failed-fixtures" });
  await runCleanupOwnerOperation(h, async signal => {
    const source = join(h.path, "source.md");
    const originalBytes = Buffer.from([0xc3, 0x28]);
    await writeFile(source, originalBytes);
    const f = refusedImportFixture(h.path, source);
    const service = f.createService();
    const workspace = { display_title: "Same workspace", output_policy: "global" as const };
    const owner = await service.beginDraft({ workspace }, signal);
    const original = { owner, operation_id: "invalid_original" };
    await expect(service.importSelectedDocument(original, signal)).rejects.toThrow("malformed_utf8");
    const refusal = await f.attachments.lookupImport(owner, original.operation_id);
    expect(refusal).toMatchObject({ status: "failed", failure: { code: "malformed_utf8" }, publication_state: "not_started" });
    expect(refusal?.receipt).toBeUndefined();
    expect(await f.documents.get("source-1.chunk-0001")).toBeUndefined();
    expect(await readFile(source)).toEqual(originalBytes);
    const fresh = f.createService();
    expect(await fresh.beginDraft({ workspace }, signal)).toEqual(owner);
    await expect(fresh.importSelectedDocument(original, signal)).rejects.toThrow("malformed_utf8");
    expect(f.dialogs()).toBe(1);
    expect(await f.attachments.lookupImport(owner, original.operation_id)).toEqual(refusal);
    const deniedGrant = { grant_id: "agent_grant_" + "f".repeat(32) };
    await expect(fresh.importGrant(deniedGrant, { owner, operation_id: "invalid_grant" }, signal)).rejects.toThrow("invalid_resource_grant");
    expect(await f.attachments.lookupImport(owner, "invalid_grant")).toMatchObject({ status: "failed", failure:{code:"invalid_resource_grant"} });
    await expect(f.createService().importGrant(deniedGrant, { owner, operation_id: "invalid_grant" }, signal)).rejects.toThrow("invalid_resource_grant");
    await writeFile(source, "Explicit corrected human attachment.");
    const valid = await fresh.importSelectedDocument({ owner, operation_id: "valid_new_intent" }, signal);
    expect(valid?.receipt.owner_id).toBe(owner.owner_id);
    expect(f.dialogs()).toBe(2);
    expect((await f.attachments.recoverControls(owner, f.documents)).imports.map(row => row.status)).toEqual(["failed", "failed", "committed"]);
    expect(await f.attachments.lookupImport(owner, original.operation_id)).toEqual(refusal);
    // The existing bound project action uses the same pre-publication UTF8 boundary, without another picker.
    let projectReads = 0;
    const project = { node_id: "original_project_node", scope: { kind: "global" as const }, proof: "d".repeat(64),
      read: async () => { projectReads++; return { bytes: originalBytes, display_name: "project.md", scope: "user:global" }; } };
    await expect(fresh.importProjectDocument({ owner, operation_id: "project_invalid" }, project, signal)).rejects.toThrow("malformed_utf8");
    await expect(f.createService().importProjectDocument({ owner, operation_id: "project_invalid" }, { ...project,
      read: async () => { throw Error("Duplicate cannot read original project source again"); },
    }, signal)).rejects.toThrow("malformed_utf8");
    expect(projectReads).toBe(1);
    const { writeAgentRecord } = await import("../../../../packages/persistence/src/agent-record-file.js");
    await f.attachments.reserveImport(owner, "legacy_unfinished");
    const legacy = await f.attachments.lookupImport(owner, "legacy_unfinished");
    const { publication_state: _phase, ...withoutPhase } = legacy!;
    await writeAgentRecord(f.attachments.root, "planning-attachments-v1",
      `import:${owner.owner_id}:legacy_unfinished`, withoutPhase);
    await expect(f.attachments.refuseImport(owner, "legacy_unfinished", {
      schema_version: 1, code: "malformed_utf8",
    })).rejects.toThrow("planning_attachment_import_unknown");
    await expect(f.createService().importSelectedDocument({ owner, operation_id: "legacy_unfinished" }, signal))
      .rejects.toThrow("planning_attachment_import_unknown");
    expect(await f.attachments.lookupImport(owner, "legacy_unfinished")).toEqual(withoutPhase);
    expect(f.dialogs()).toBe(2);
  }, { deadline_ms: 180_000 });
});

test("a typed failure after first actual chunk write remains original pending with retained bytes and no picker retry", async () => {
  const h = await installCleanupNativeEvidence("ambiguous-attachment-write", { evidence_root: ".superpowers/sdd/2026-09-07-creation-resource-integration/configuration-cleanup/fix1/failed-fixtures" });
  await runCleanupOwnerOperation(h, async signal => {
    const source = join(h.path, "source.md"); await writeFile(source, "Retain an ambiguous committed chunk.");
    const f = refusedImportFixture(h.path, source), service = f.createService();
    const owner = await service.beginDraft({ workspace: { display_title: "Original", output_policy: "global" } }, signal);
    const originalPut = f.documents.put.bind(f.documents);
    f.documents.put = async chunk => { await originalPut(chunk); throw new AgentDocumentIngestionError("empty_document"); };
    const request = { owner, operation_id: "ambiguous_original" };
    await expect(service.importSelectedDocument(request, signal)).rejects.toThrow("empty_document");
    expect(await f.attachments.lookupImport(owner, request.operation_id)).toMatchObject({ status: "pending", publication_state: "started" });
    expect(await f.documents.get("source-1.chunk-0001")).toBeDefined();
    await expect(f.createService().importSelectedDocument(request, signal)).rejects.toThrow("planning_attachment_import_unknown");
    await expect(f.createService().importSelectedDocument({ owner, operation_id: "blocked_new" }, signal)).rejects.toThrow("planning_attachment_import_unknown");
    expect(f.dialogs()).toBe(1);
  }, { deadline_ms: 180_000 });
});


test("an attempted publication fence write cannot become a refusal even when old stored proof still says unstarted", async () => {
  const h = await installCleanupNativeEvidence("unknown-attachment-fence", {
    evidence_root: ".superpowers/sdd/2026-09-07-creation-resource-integration/configuration-cleanup/fix1/failed-fixtures",
    wrapPort: port => ({ acquire: async request => {
      const guard = await port.acquire(request);
      return { ...guard, write: async (publication, prepared) => {
        const record = JSON.parse(new TextDecoder().decode(publication.bytes)).record;
        if (record.publication_state === "started") throw new AgentDocumentIngestionError("empty_document");
        return guard.write(publication, prepared);
      }, delete: value => guard.delete(value), quarantine: name => guard.quarantine(name), close: () => guard.close() };
    } }),
  });
  await runCleanupOwnerOperation(h, async signal => {
    const source = join(h.path, "source.md"); await writeFile(source, "Valid human bytes before an unknown fence write.");
    const f = refusedImportFixture(h.path, source), service = f.createService();
    const owner = await service.beginDraft({ workspace: { display_title: "Fence", output_policy: "global" } }, signal);
    const original = { owner, operation_id: "original_fence" };
    await expect(service.importSelectedDocument(original, signal)).rejects.toThrow("empty_document");
    const retained = await f.attachments.lookupImport(owner, original.operation_id);
    expect(retained).toMatchObject({ status: "pending", publication_state: "not_started" });
    expect(retained?.failure).toBeUndefined();
    expect(await f.documents.get("source-1.chunk-0001")).toBeUndefined();
    await expect(f.createService().importSelectedDocument(original, signal)).rejects.toThrow("planning_attachment_import_unknown");
    await expect(f.createService().importSelectedDocument({ owner, operation_id: "fresh_after_unknown" }, signal)).rejects.toThrow("planning_attachment_import_unknown");
    expect(f.dialogs()).toBe(1);
  }, { deadline_ms: 180_000 });
});


test("known picker and read refusals are distinct from user cancellation and an aborted original remains unknown", async () => {
  const h = await installCleanupNativeEvidence("picker-read-cancel-boundaries", {
    evidence_root: ".superpowers/sdd/2026-09-07-creation-resource-integration/configuration-cleanup/fix1/failed-fixtures",
  });
  await runCleanupOwnerOperation(h, async signal => {
    const source = join(h.path, "source.md");
    let cancelled = false;
    let abortPicker: AbortController | undefined;
    const f = refusedImportFixture(h.path, source, async () => {
      abortPicker?.abort(new DOMException("Original picker aborted", "AbortError"));
      return cancelled ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [source] };
    });
    const service = f.createService();
    const owner = await service.beginDraft({ workspace: { display_title: "Read refusal", output_policy: "global" } }, signal);
    const missing = { owner, operation_id: "missing_picker_file" };
    await expect(service.importSelectedDocument(missing, signal)).rejects.toThrow("invalid_resource_grant");
    expect(await f.attachments.lookupImport(owner, missing.operation_id)).toMatchObject({ status: "failed", failure:{code:"invalid_resource_grant"} });
    await expect(f.createService().importSelectedDocument(missing, signal)).rejects.toThrow("invalid_resource_grant");
    expect(f.dialogs()).toBe(1);
    const large = Buffer.alloc(262145, 65);
    await writeFile(source, large);
    const tooLarge = { owner, operation_id: "original_read_refusal" };
    await expect(service.importSelectedDocument(tooLarge, signal)).rejects.toThrow("document_too_large");
    expect(await f.attachments.lookupImport(owner, tooLarge.operation_id)).toMatchObject({ status: "failed", failure:{code:"document_too_large"} });
    expect(await readFile(source)).toEqual(large);
    await writeFile(join(h.path, "retained-too-large-source.md"), large);
    await expect(f.createService().importSelectedDocument(tooLarge, signal)).rejects.toThrow("document_too_large");
    expect(f.dialogs()).toBe(2);
    cancelled = true;
    const userCancelled = { owner, operation_id: "original_user_cancel" };
    expect(await service.importSelectedDocument(userCancelled, signal)).toBeUndefined();
    const cancellation = await f.attachments.lookupImport(owner, userCancelled.operation_id);
    expect(cancellation?.status).toBe("cancelled");
    expect(cancellation?.failure).toBeUndefined();
    expect(await f.createService().importSelectedDocument(userCancelled, signal)).toBeUndefined();
    expect(f.dialogs()).toBe(3);
    cancelled = false;
    await writeFile(source, "A valid explicit attachment after rejected and cancelled inputs.");
    expect((await service.importSelectedDocument({ owner, operation_id: "new_valid" }, signal))?.receipt.owner_id).toBe(owner.owner_id);
    abortPicker = new AbortController();
    const aborted = { owner, operation_id: "aborted_original" };
    await expect(service.importSelectedDocument(aborted, abortPicker.signal)).rejects.toThrow("Original picker aborted");
    expect(await f.attachments.lookupImport(owner, aborted.operation_id)).toMatchObject({ status: "pending", publication_state: "not_started" });
    await expect(f.createService().importSelectedDocument(aborted, signal)).rejects.toThrow("planning_attachment_import_unknown");
    expect(f.dialogs()).toBe(5);
  }, { deadline_ms: 180_000 });
});
