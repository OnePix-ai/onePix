import { readdir } from "node:fs/promises";
import { planningAttachmentImportFailureSchema } from "@onepix/agent-contracts";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import { agentPlanningAdmissionSchema, agentGoalRequestSchema, planningOriginalHostRequestSchema, type PlanningOriginalHostRequestV1, agentSessionIdSchema, planningAttachmentImportInputSchema, type PlanningAttachmentImportInputV1, planningAttachmentOwnerSchema, planningAttachmentOwnerReferenceSchema, planningAttachmentReceiptSchema, planningAttachmentSelectionSchema, type PlanningAttachmentOwnerV1, type PlanningAttachmentOwnerReferenceV1, type PlanningAttachmentReceiptV1, type PlanningAttachmentSelectionV1 } from "@onepix/agent-contracts";
import { resourceScopeSchema, sha256Schema, taskSessionIdSchema, sameResourceScope } from "@onepix/domain";
import { sha256Utf8, type DocumentStore } from "@onepix/retrieval";
import { canonicalAgentJson, readAgentRecord, writeAgentRecord, withAgentRecordLease, recordFileName } from "./agent-record-file.js";
const namespace = "planning-attachments-v1";
const id = z.string().min(1).max(128).regex(/^[a-z][a-z0-9._-]*$/u);
const operationSchema = z.object({
  schema_version: z.literal(1),
  owner_id: id,
  operation_id: id,
  status: z.enum(["pending", "cancelled", "committed", "failed"]),
  publication_state: z.enum(["not_started", "started"]).optional(),
  failure: planningAttachmentImportFailureSchema.optional(),
  input: planningAttachmentImportInputSchema,
  receipt: planningAttachmentReceiptSchema.optional()
}).strict()
  .refine(value => (value.status === "committed") === (value.receipt !== undefined), "Only committed imports carry receipts")
  .refine(value => (value.status === "failed") === (value.failure !== undefined), "Only failed imports carry refusal proof")
  .refine(value => value.status !== "failed" || value.publication_state === "not_started", "Only unstarted imports can be refused");
const controlsSchema = z.object({
  schema_version: z.literal(1),
  owner_id: id,
  imports: z.array(id).max(1024),
  plans: z.array(id).max(1024),
  submissions: z.array(id).max(1024)
}).strict().refine(value => new Set(value.imports).size === value.imports.length && new Set(value.plans).size === value.plans.length && new Set(value.submissions).size === value.submissions.length, "Unique original controls required");
const submissionSchema = z.object({
  schema_version: z.literal(1),
  owner_id: id,
  plan_operation_id: id,
  agent_session_id: agentSessionIdSchema,
  admission: agentPlanningAdmissionSchema
}).strict();
const digest = (value: unknown) => createHash("sha256").update(canonicalAgentJson(value)).digest("hex");
const draftBindingSchema = z.object({
  scope: resourceScopeSchema,
  workspace_digest: sha256Schema,
  task_session_id: taskSessionIdSchema.optional()
}).strict();
const draftSchema = z.object({
  schema_version: z.literal(1),
  binding: draftBindingSchema,
  owner: planningAttachmentOwnerSchema
}).strict();
const draftDigest = (binding: z.infer<typeof draftBindingSchema>) => digest({
  ...binding,
  domain: binding.task_session_id ? "task" : "standalone"
});
export interface AdmittedPlanningChunk {
  readonly chunk_id: string;
  readonly document_id: string;
  readonly source_sha256: string;
  readonly content_digest: string;
  readonly byte_length: number;
  readonly display_label: string;
  readonly scope: string;
}
/** Host-only durable attachment provenance. This does not grant models, tools or creation effects. */
export class FilePlanningAttachmentStore {
  readonly root: string;
  constructor(root: string) { this.root = root; }
  async getOrCreateDraft(raw: z.infer<typeof draftBindingSchema>, next: (ownerId: string) => PlanningAttachmentOwnerV1) {
    const binding = draftBindingSchema.parse(raw),
      bindingDigest = draftDigest(binding),
      key = `draft:${bindingDigest}`,
      ownerId = `planning_draft_${bindingDigest}`;
    return withAgentRecordLease(this.root, namespace, key, async () => {
      const readIndex = () => readAgentRecord(this.root, namespace, key, draftSchema.parse, value => `draft:${draftDigest(value.binding)}`);
      const original = await readIndex();
      const entries = await readdir(join(this.root, namespace)),
        indexFile = recordFileName(key),
        ownerFile = recordFileName(`owner:${ownerId}`);
      if (entries.some(name => [indexFile, ownerFile].some(file => name.startsWith(`.${file}.`) || name.startsWith(`${file}.`)))) throw Error("planning_attachment_draft_pending");
      if (original) {
        if (canonicalAgentJson(original.binding) !== canonicalAgentJson(binding) || original.owner.owner_id !== ownerId || !sameResourceScope(original.owner.scope, binding.scope) || original.owner.workspace_digest !== binding.workspace_digest || original.owner.task_session_id !== binding.task_session_id) throw Error("planning_attachment_draft_conflict");
        let owner = await this.getOwner(ownerId);
        // Full immutable index is original authority for this pure missing publication, never for any import/model effect.
        if (!owner) {
          await this.createOwner(original.owner);
          owner = await this.getOwner(ownerId);
        }
        if (!owner || canonicalAgentJson(owner) !== canonicalAgentJson(original.owner) || canonicalAgentJson(await readIndex()) !== canonicalAgentJson(original)) throw Error("planning_attachment_draft_conflict");
        return owner;
      }
      // A missing index with retained candidate is an original unknown, never fresh authority.
      if (await this.getOwner(ownerId)) throw Error("planning_attachment_draft_pending");
      const owner = planningAttachmentOwnerSchema.parse(next(ownerId));
      if (owner.owner_id !== ownerId || !sameResourceScope(owner.scope, binding.scope) || owner.workspace_digest !== binding.workspace_digest || owner.task_session_id !== binding.task_session_id) throw Error("planning_attachment_draft_conflict");
      // Publish original candidate identity first. A partial index remains discoverable and cannot authorize token recovery alone.
      await writeAgentRecord(this.root, namespace, key, {
        schema_version: 1,
        binding,
        owner
      });
      await this.createOwner(owner);
      if (canonicalAgentJson(await this.getOwner(ownerId)) !== canonicalAgentJson(owner) || canonicalAgentJson(await readIndex()) !== canonicalAgentJson({
        schema_version: 1,
        binding,
        owner
      })) throw Error("planning_attachment_draft_conflict");
      return owner;
    });
  }
  getOwner(ownerId: string) {
    const owner = id.parse(ownerId);
    return readAgentRecord(this.root, namespace, `owner:${owner}`, planningAttachmentOwnerSchema.parse, value => `owner:${value.owner_id}`);
  }
  async #owner(raw: PlanningAttachmentOwnerReferenceV1) {
    const ref = planningAttachmentOwnerReferenceSchema.parse({
      owner_id: raw.owner_id,
      owner_token: raw.owner_token
    });
    const owner = await this.getOwner(ref.owner_id);
    if (!owner || owner.owner_token !== ref.owner_token) throw Error("planning_attachment_owner_denied");
    return owner;
  }
  async createOwner(raw: PlanningAttachmentOwnerV1) {
    const owner = planningAttachmentOwnerSchema.parse(raw);
    return withAgentRecordLease(this.root, namespace, `owner:${owner.owner_id}`, async () => {
      const before = await this.getOwner(owner.owner_id);
      if (before && canonicalAgentJson(before) !== canonicalAgentJson(owner)) throw Error("planning_attachment_owner_conflict");
      if (!before) await writeAgentRecord(this.root, namespace, `owner:${owner.owner_id}`, owner);
      return before ?? owner;
    });
  }
  async lookupImport(raw: PlanningAttachmentOwnerReferenceV1, operationId: string) {
    const owner = await this.#owner(raw),
      operation = id.parse(operationId);
    const key = `import:${owner.owner_id}:${operation}`;
    const original = await readAgentRecord(this.root, namespace, key, operationSchema.parse, value => `import:${value.owner_id}:${value.operation_id}`);
    await this.#assertNoPublicationEvidence(key);
    return original;
  }
  async verifyImport(raw: PlanningAttachmentOwnerReferenceV1, operationId: string, documents: DocumentStore) {
    const owner = await this.#owner(raw),
      original = await this.lookupImport(raw, operationId);
    if (original?.status !== "committed") throw Error("planning_attachment_import_unknown");
    const receipt = planningAttachmentReceiptSchema.parse(original.receipt);
    if (canonicalAgentJson(receipt.import_input) !== canonicalAgentJson(original.input)) throw Error("planning_attachment_source_changed");
    await this.#chunks(owner, receipt, documents);
    if (canonicalAgentJson(await this.lookupImport(raw, operationId)) !== canonicalAgentJson(original) || canonicalAgentJson(await this.getOwner(owner.owner_id)) !== canonicalAgentJson(owner)) throw Error("planning_attachment_source_changed");
    await this.#chunks(owner, receipt, documents);
    return receipt;
  }
  async reservePlanningSubmission(raw: PlanningAttachmentSelectionV1, originalRequest: unknown, submittedGoal: unknown, documents: DocumentStore) {
    const selection = planningAttachmentSelectionSchema.parse(raw);
    await this.verifySelection(selection, documents);
    const owner = await this.getOwner(selection.owner_id);
    if (!owner) throw Error("planning_attachment_owner_denied");
    const original = planningOriginalHostRequestSchema.parse(originalRequest),
      goal = agentGoalRequestSchema.parse(submittedGoal);
    if (canonicalAgentJson(original) !== canonicalAgentJson(selection.host_request) || original.kind === "agent_plan" && canonicalAgentJson(original.request) !== canonicalAgentJson(goal)) throw Error("planning_original_request_conflict");
    const admission = agentPlanningAdmissionSchema.parse({
      schema_version: 1,
      host_selection: selection,
      original_request: original,
      submitted_goal: goal,
      submitted_goal_digest: digest(goal)
    });
    const originalDigest = digest({
      original_request: admission.original_request,
      host_scope: owner.scope,
      host_workspace_digest: owner.workspace_digest,
      ...(owner.task_session_id ? {
        host_task_session_id: owner.task_session_id
      } : {})
    });
    if (originalDigest !== selection.original_request_digest) throw Error("planning_original_request_conflict");
    const sessionId = `agt_${digest({
      owner_id: owner.owner_id,
      plan_operation_id: selection.plan_operation_id
    }).slice(0, 32)}`;
    const candidate = submissionSchema.parse({
      schema_version: 1,
      owner_id: owner.owner_id,
      plan_operation_id: selection.plan_operation_id,
      agent_session_id: sessionId,
      admission
    });
    const key = `submission:${owner.owner_id}:${selection.plan_operation_id}`;
    return this.#track(owner, "submissions", selection.plan_operation_id, known => withAgentRecordLease(this.root, namespace, key, async () => {
      const original = await this.#readPlanningSubmission(selection, !known);
      if (original) {
        if (canonicalAgentJson(original) !== canonicalAgentJson(candidate)) throw Error("planning_original_request_conflict");
        return {
          created: false,
          ...original
        };
      }
      // Record original submitted authorization semantics before the session CAS; a missing later session is unknown.
      await writeAgentRecord(this.root, namespace, key, candidate);
      await this.verifySelection(selection, documents);
      if (canonicalAgentJson(await this.getOwner(owner.owner_id)) !== canonicalAgentJson(owner) || canonicalAgentJson(await this.getPlanningSubmission(selection)) !== canonicalAgentJson(candidate)) throw Error("planning_original_submission_unknown");
      return {
        created: true,
        ...candidate
      };
    }));
  }
  getPlanningSubmission(raw: PlanningAttachmentSelectionV1) {
    return this.#readPlanningSubmission(raw, false);
  }
  async #readPlanningSubmission(raw: PlanningAttachmentSelectionV1, allowFreshMissing: boolean) {
    const selection = planningAttachmentSelectionSchema.parse(raw),
      stored = await this.getSelection(selection.owner_id, selection.plan_operation_id);
    if (!stored || canonicalAgentJson(stored) !== canonicalAgentJson(selection)) throw Error("planning_attachment_selection_conflict");
    const key = `submission:${selection.owner_id}:${selection.plan_operation_id}`;
    const original = await readAgentRecord(this.root, namespace, key, submissionSchema.parse, value => `submission:${value.owner_id}:${value.plan_operation_id}`);
    await this.#assertNoPublicationEvidence(key);
    if (!original && !allowFreshMissing && (await this.#controls(selection.owner_id))?.submissions.includes(selection.plan_operation_id)) throw Error("planning_original_submission_unknown");
    if (original && (canonicalAgentJson(original.admission.host_selection) !== canonicalAgentJson(selection) || original.agent_session_id !== `agt_${digest({
      owner_id: selection.owner_id,
      plan_operation_id: selection.plan_operation_id
    }).slice(0, 32)}`)) throw Error("planning_original_submission_unknown");
    return original;
  }
  async #assertNoPublicationEvidence(key: string) {
    const names = await readdir(join(this.root, namespace)),
      file = recordFileName(key);
    if (names.some(name => name.startsWith(`.${file}.`) || name.startsWith(`${file}.`))) throw Error("planning_attachment_control_unknown");
  }
  async #controls(ownerId: string) {
    const key = `controls:${ownerId}`;
    const original = await readAgentRecord(this.root, namespace, key, controlsSchema.parse, value => `controls:${value.owner_id}`);
    await this.#assertNoPublicationEvidence(key);
    return original;
  }
  async #track<T>(owner: PlanningAttachmentOwnerV1, kind: "imports" | "plans" | "submissions", operation: string, apply: (known: boolean) => Promise<T>) {
    return withAgentRecordLease(this.root, namespace, `controls:${owner.owner_id}`, async () => {
      const previous = (await this.#controls(owner.owner_id)) ?? {
        schema_version: 1 as const,
        owner_id: owner.owner_id,
        imports: [],
        plans: [],
        submissions: []
      };
      const known = previous[kind].includes(operation);
      if (!known) {
        if (kind === "imports") {
          for (const originalId of previous.imports) {
            const original = await this.lookupImport(owner, originalId);
            if (!original || original.status === "pending") {
              throw Error("planning_attachment_import_unknown");
            }
          }
        }
        const next = controlsSchema.parse({
          ...previous,
          [kind]: [...previous[kind], operation]
        });
        await writeAgentRecord(this.root, namespace, `controls:${owner.owner_id}`, next);
      }
      // IDs discover only originals. A partial companion cannot authorize a new effect.
      return apply(known);
    });
  }
  async recoverControls(raw: PlanningAttachmentOwnerReferenceV1, documents: DocumentStore) {
    const owner = await this.#owner(raw),
      control = await this.#controls(owner.owner_id);
    const imports = [];
    for (const operation_id of control?.imports ?? []) {
      const original = await this.lookupImport(raw, operation_id);
      if (!original) {
        imports.push({
          operation_id,
          status: "unknown" as const
        });
        continue;
      }
      if (original.status === "committed") {
        const receipt = await this.verifyImport(raw, operation_id, documents);
        imports.push({
          operation_id,
          status: "committed" as const,
          kind: original.input.kind,
          receipt_digest: receipt.receipt_digest
        });
      } else imports.push({
        operation_id,
        status: original.status,
        kind: original.input.kind,
        ...(original.failure ? { failure: original.failure } : {}),
      });
    }
    const plans = [];
    for (const plan_operation_id of control?.plans ?? []) {
      const selection = await this.getSelection(owner.owner_id, plan_operation_id);
      if (!selection) {
        plans.push({
          plan_operation_id,
          status: "unknown" as const
        });
        continue;
      }
      await this.verifySelection(selection, documents);
      plans.push({
        plan_operation_id,
        status: "admitted" as const,
        selection
      });
    }
    if (canonicalAgentJson((await this.#controls(owner.owner_id)) ?? null) !== canonicalAgentJson(control ?? null) || canonicalAgentJson(await this.getOwner(owner.owner_id)) !== canonicalAgentJson(owner)) throw Error("planning_attachment_control_changed");
    return {
      imports,
      plans
    };
  }
  async reserveImport(raw: PlanningAttachmentOwnerReferenceV1, operationId: string, request?: PlanningAttachmentImportInputV1) {
    const owner = await this.#owner(raw),
      operation = id.parse(operationId);
    const input = planningAttachmentImportInputSchema.parse(request ?? {
      kind: "file_picker",
      request_digest: digest({
        owner_id: owner.owner_id,
        scope: owner.scope,
        workspace_digest: owner.workspace_digest,
        ...(owner.task_session_id ? {
          task_session_id: owner.task_session_id
        } : {})
      })
    });
    return this.#track(owner, "imports", operation, known => withAgentRecordLease(this.root, namespace, `import:${owner.owner_id}:${operation}`, async () => {
      const previous = await this.lookupImport(raw, operation);
      if (previous) {
        if (canonicalAgentJson(previous.input) !== canonicalAgentJson(input)) throw Error("planning_attachment_import_conflict");
        return false;
      }
      if (known) throw Error("planning_attachment_import_unknown");
      await writeAgentRecord(this.root, namespace, `import:${owner.owner_id}:${operation}`, {
        schema_version: 1,
        owner_id: owner.owner_id,
        operation_id: operation,
        status: "pending",
        publication_state: "not_started",
        input
      });
      return true;
    }));
  }
  async beginImportPublication(raw: PlanningAttachmentOwnerReferenceV1, operationId: string) {
    const owner = await this.#owner(raw);
    const operation = id.parse(operationId);
    const key = `import:${owner.owner_id}:${operation}`;
    return withAgentRecordLease(this.root, namespace, key, async () => {
      const original = await this.lookupImport(raw, operation);
      if (original?.status !== "pending" || original.publication_state !== "not_started") {
        throw Error("planning_attachment_import_unknown");
      }
      if (canonicalAgentJson(await this.getOwner(owner.owner_id)) !== canonicalAgentJson(owner)) {
        throw Error("planning_attachment_owner_denied");
      }
      await writeAgentRecord(this.root, namespace, key, { ...original, publication_state: "started" });
      const retained = await this.lookupImport(raw, operation);
      if (canonicalAgentJson(retained) !== canonicalAgentJson({ ...original, publication_state: "started" })) {
        throw Error("planning_attachment_import_unknown");
      }
    });
  }
  async refuseImport(raw: PlanningAttachmentOwnerReferenceV1, operationId: string,
    rawFailure: z.infer<typeof planningAttachmentImportFailureSchema>) {
    const owner = await this.#owner(raw);
    const operation = id.parse(operationId);
    const failure = planningAttachmentImportFailureSchema.parse(rawFailure);
    const key = `import:${owner.owner_id}:${operation}`;
    return withAgentRecordLease(this.root, namespace, key, async () => {
      const original = await this.lookupImport(raw, operation);
      if (original?.status !== "pending" || original.publication_state !== "not_started") {
        throw Error("planning_attachment_import_unknown");
      }
      if (canonicalAgentJson(await this.getOwner(owner.owner_id)) !== canonicalAgentJson(owner)) {
        throw Error("planning_attachment_owner_denied");
      }
      await writeAgentRecord(this.root, namespace, key, { ...original, status: "failed", failure });
      if (canonicalAgentJson(await this.lookupImport(raw, operation)) !==
        canonicalAgentJson({ ...original, status: "failed", failure })) {
        throw Error("planning_attachment_import_unknown");
      }
    });
  }
  async cancelImport(raw: PlanningAttachmentOwnerReferenceV1, operationId: string) {
    const owner = await this.#owner(raw),
      operation = id.parse(operationId);
    return withAgentRecordLease(this.root, namespace, `import:${owner.owner_id}:${operation}`, async () => {
      const previous = await this.lookupImport(raw, operation);
      if (previous?.status !== "pending" || previous.publication_state !== "not_started") throw Error("planning_attachment_import_conflict");
      await writeAgentRecord(this.root, namespace, `import:${owner.owner_id}:${operation}`, {
        schema_version: 1,
        owner_id: owner.owner_id,
        operation_id: operation,
        status: "cancelled",
        input: previous.input
      });
    });
  }
  async commitImport(raw: PlanningAttachmentOwnerReferenceV1, operationId: string, input: Omit<PlanningAttachmentReceiptV1, "schema_version" | "owner_id" | "operation_id" | "receipt_digest" | "import_input">, documents: DocumentStore) {
    const owner = await this.#owner(raw);
    const operation = id.parse(operationId);
    const admittedInput = await this.lookupImport(raw, operation);
    if (!admittedInput) throw Error("planning_attachment_import_conflict");
    const plain = {
      ...input,
      schema_version: 1 as const,
      owner_id: owner.owner_id,
      operation_id: operation,
      import_input: admittedInput.input
    };
    const receipt = planningAttachmentReceiptSchema.parse({
      ...plain,
      receipt_digest: digest(plain)
    });
    await this.#chunks(owner, receipt, documents);
    return withAgentRecordLease(this.root, namespace, `import:${owner.owner_id}:${operation}`, async () => {
      const check = async () => {
        const previous = await this.lookupImport(raw, operation);
        if (!previous || canonicalAgentJson(previous.input) !== canonicalAgentJson(admittedInput.input) || previous.status === "cancelled" || previous.status === "failed" || previous.status === "committed" && previous.receipt?.receipt_digest !== receipt.receipt_digest || canonicalAgentJson(await this.getOwner(owner.owner_id)) !== canonicalAgentJson(owner)) {
          throw Error("planning_attachment_import_conflict");
        }
        return previous;
      };
      await check();
      await this.#chunks(owner, receipt, documents);
      const previous = await check();
      if (previous.status !== "committed") {
        await writeAgentRecord(this.root, namespace, `import:${owner.owner_id}:${operation}`, {
          schema_version: 1,
          owner_id: owner.owner_id,
          operation_id: operation,
          status: "committed",
          input: admittedInput.input,
          receipt
        });
      }
      await this.verifyImport(raw, operation, documents);
      return receipt;
    });
  }
  async #chunks(owner: PlanningAttachmentOwnerV1, receipt: PlanningAttachmentReceiptV1, documents: DocumentStore) {
    const {
      receipt_digest,
      ...body
    } = receipt;
    if (digest(body) !== receipt_digest || receipt.owner_id !== owner.owner_id || receipt.scope !== (owner.scope.kind === "global" ? "user:global" : `project:${owner.scope.project_id}`)) throw Error("planning_attachment_source_changed");
    const proofs: AdmittedPlanningChunk[] = [];
    for (const proof of receipt.chunks) {
      const chunk = await documents.get(proof.chunk_id);
      if (!chunk || chunk.id !== proof.chunk_id || chunk.document_id !== receipt.document_id || chunk.source_sha256 !== receipt.source_sha256 || chunk.display_label !== proof.display_label || chunk.scope !== receipt.scope || chunk.content_sha256 !== proof.content_digest || Buffer.byteLength(chunk.content) !== proof.byte_length || (await sha256Utf8(chunk.content)) !== proof.content_digest) throw Error("planning_attachment_source_changed");
      proofs.push({
        ...proof,
        document_id: receipt.document_id,
        source_sha256: receipt.source_sha256,
        display_label: proof.display_label,
        scope: receipt.scope
      });
    }
    return proofs;
  }
  getSelection(ownerId: string, planOperationId: string) {
    const owner = id.parse(ownerId),
      operation = id.parse(planOperationId);
    return readAgentRecord(this.root, namespace, `selection:${owner}:${operation}`, planningAttachmentSelectionSchema.parse, value => `selection:${value.owner_id}:${value.plan_operation_id}`);
  }
  async admitSelection(raw: PlanningAttachmentOwnerReferenceV1, operationId: string, hostRequest: PlanningOriginalHostRequestV1, receipts: PlanningAttachmentSelectionV1["receipts"], documents: DocumentStore) {
    const owner = await this.#owner(raw),
      operation = id.parse(operationId);
    const request = planningOriginalHostRequestSchema.parse(hostRequest);
    const requestDigest = digest({
      original_request: request,
      host_scope: owner.scope,
      host_workspace_digest: owner.workspace_digest,
      ...(owner.task_session_id ? {
        host_task_session_id: owner.task_session_id
      } : {})
    });
    const plain = {
      schema_version: 1 as const,
      owner_id: owner.owner_id,
      plan_operation_id: operation,
      original_request_digest: requestDigest,
      host_request: request,
      scope: owner.scope,
      ...(owner.task_session_id ? {
        task_session_id: owner.task_session_id
      } : {}),
      receipts
    };
    const selection = planningAttachmentSelectionSchema.parse({
      ...plain,
      selection_digest: digest(plain)
    });
    return this.#track(owner, "plans", operation, known => withAgentRecordLease(this.root, namespace, `selection:${owner.owner_id}:${operation}`, async () => {
      const previous = await this.getSelection(owner.owner_id, operation);
      if (previous && canonicalAgentJson(previous) !== canonicalAgentJson(selection)) throw Error("planning_attachment_selection_conflict");
      if (known && !previous) throw Error("planning_attachment_plan_unknown");
      await this.#verify(selection, documents, owner);
      if (!previous) await writeAgentRecord(this.root, namespace, `selection:${owner.owner_id}:${operation}`, selection);
      return previous ?? selection;
    }));
  }
  #selectionBinding(selection: PlanningAttachmentSelectionV1, owner: PlanningAttachmentOwnerV1) {
    const {
      selection_digest,
      ...plain
    } = selection;
    if (digest({
      original_request: selection.host_request,
      host_scope: owner.scope,
      host_workspace_digest: owner.workspace_digest,
      ...(owner.task_session_id ? {
        host_task_session_id: owner.task_session_id
      } : {})
    }) !== selection.original_request_digest || digest(plain) !== selection_digest || !sameResourceScope(selection.scope, owner.scope) || selection.task_session_id !== owner.task_session_id) throw Error("planning_attachment_selection_conflict");
  }
  async #verify(selection: PlanningAttachmentSelectionV1, documents: DocumentStore, owner: PlanningAttachmentOwnerV1) {
    this.#selectionBinding(selection, owner);
    const proofs: AdmittedPlanningChunk[] = [];
    for (const chosen of selection.receipts) {
      const original = await this.lookupImport(owner, chosen.operation_id);
      if (original?.status !== "committed" || original.receipt?.receipt_digest !== chosen.receipt_digest) throw Error("planning_attachment_receipt_missing");
      const receipt = await this.verifyImport(owner, chosen.operation_id, documents);
      proofs.push(...(await this.#chunks(owner, receipt, documents)));
    }
    return proofs;
  }
  /** One fresh pass. The invocation-local import snapshots never authorize another call. */
  async #selectionRound(selection: PlanningAttachmentSelectionV1, documents: DocumentStore,
    owner: PlanningAttachmentOwnerV1, previous?: readonly z.infer<typeof operationSchema>[]) {
    this.#selectionBinding(selection, owner);
    const imports: z.infer<typeof operationSchema>[] = [];
    const proofs: AdmittedPlanningChunk[] = [];
    for (const chosen of selection.receipts) {
      // Preserve lookupImport's native key binding, owner-token check and publication-companion refusal.
      const original = await this.lookupImport(owner, chosen.operation_id);
      if (original?.status !== "committed" || original.receipt?.receipt_digest !== chosen.receipt_digest) {
        throw Error("planning_attachment_receipt_missing");
      }
      const receipt = planningAttachmentReceiptSchema.parse(original.receipt);
      if (receipt.operation_id !== chosen.operation_id ||
        canonicalAgentJson(receipt.import_input) !== canonicalAgentJson(original.input) ||
        (previous && canonicalAgentJson(previous[imports.length]) !== canonicalAgentJson(original))) {
        throw Error("planning_attachment_source_changed");
      }
      imports.push(original);
      proofs.push(...await this.#chunks(owner, receipt, documents));
    }
    return { imports, proofs };
  }
  async #selectionBoundary(selection: PlanningAttachmentSelectionV1, owner: PlanningAttachmentOwnerV1,
    imports: readonly z.infer<typeof operationSchema>[]) {
    // Every selected import, including earlier receipts, is reread AFTER the last chunk/hash await.
    for (const original of imports) {
      if (canonicalAgentJson(await this.lookupImport(owner, original.operation_id)) !== canonicalAgentJson(original)) {
        throw Error("planning_attachment_source_changed");
      }
    }
    // Run even for a zero-receipt selection; no cached owner or selected-plan state can stand in for these reads.
    if (canonicalAgentJson(await this.getOwner(owner.owner_id)) !== canonicalAgentJson(owner) ||
      canonicalAgentJson(await this.getSelection(selection.owner_id, selection.plan_operation_id)) !== canonicalAgentJson(selection)) {
      throw Error("planning_attachment_selection_conflict");
    }
  }
  async verifySelection(raw: PlanningAttachmentSelectionV1, documents: DocumentStore) {
    const selection = planningAttachmentSelectionSchema.parse(raw),
      owner = await this.getOwner(selection.owner_id),
      original = await this.getSelection(selection.owner_id, selection.plan_operation_id);
    if (!owner || !original || canonicalAgentJson(original) !== canonicalAgentJson(selection)) throw Error("planning_attachment_selection_conflict");
    const first = await this.#selectionRound(selection, documents, owner);
    await this.#selectionBoundary(selection, owner, first.imports);
    const second = await this.#selectionRound(selection, documents, owner, first.imports);
    await this.#selectionBoundary(selection, owner, second.imports);
    return first.proofs;
  }
}
