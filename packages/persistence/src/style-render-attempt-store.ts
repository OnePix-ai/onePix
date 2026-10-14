import { readdir } from "node:fs/promises";
import { z } from "zod";
import { resourceRefSchema, sha256Schema } from "@onepix/domain";
import { snapshotResourceOwnerInput } from "@onepix/application";
import { styleRenderAttemptAdmissionSchema, styleRenderAttemptSchema, styleRenderBudgetSchema, type StyleRenderAttempt, type StyleRenderBudget } from "@onepix/library-management";
import { getExistingAgentRecordNamespaceReference, canonicalAgentJson, readAgentRecord, recordFileName, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";

const namespace = "style-render-attempts-v1";
const journalSchema = z.object({ schema_version: z.literal(1), budget: styleRenderBudgetSchema, attempts: z.array(styleRenderAttemptSchema).max(256) }).strict().superRefine((value, context) => {
  const planes = new Set<string>(), requests = new Set<string>(), correlations = new Set<string>();
  let bytes = 0, duration = 0;
  for (const [index, attempt] of value.attempts.entries()) {
    if (attempt.ordinal !== index + 1 || planes.has(attempt.plane_id) || requests.has(attempt.request_id) || correlations.has(attempt.correlation_id) || attempt.request.task_id !== value.budget.task_id || (attempt.terminal && attempt.terminal.task_id !== value.budget.task_id)) {
      context.addIssue({ code: "custom", message: "Style render journal task or attempt identity is invalid" });
    }
    planes.add(attempt.plane_id); requests.add(attempt.request_id); correlations.add(attempt.correlation_id);
    bytes += attempt.max_bytes; duration += attempt.max_duration_ms;
  }
  if (value.attempts.length > value.budget.max_attempts || bytes > value.budget.max_bytes || duration > value.budget.max_duration_ms) context.addIssue({ code: "custom", message: "Style render journal exceeds its admitted budget" });
});
type Journal = z.infer<typeof journalSchema>;
const same = (left: unknown, right: unknown) => canonicalAgentJson(left) === canonicalAgentJson(right);

/** Protected host journal. Request/output JSON bytes live in the actual task resource store. */
export class FileStyleRenderAttemptStore {
  readonly #root: string;
  constructor(root: string) { this.#root = root; }
  async admit(rawBudget: unknown): Promise<StyleRenderBudget> {
    const budget = snapshotResourceOwnerInput(rawBudget, styleRenderBudgetSchema);
    const existing = await this.#read(budget);
    if (existing) return existing.budget;
    return withAgentRecordLease(this.#root, namespace, budget.id, async () => {
      const previous = await this.#read(budget);
      if (!previous) await writeAgentRecord(this.#root, namespace, budget.id, { schema_version: 1, budget, attempts: [] });
      return previous?.budget ?? budget;
    });
  }
  async lookup(rawBudget: unknown, planeId: string, rawDigest: string): Promise<StyleRenderAttempt | undefined> {
    const budget = snapshotResourceOwnerInput(rawBudget, styleRenderBudgetSchema), digest = sha256Schema.parse(rawDigest);
    const journal = await this.#required(budget);
    const attempt = journal.attempts.find(value => value.plane_id === planeId);
    if (attempt && attempt.binding_digest !== digest) throw new Error("Style plane operation conflict");
    return attempt;
  }
  async reserve(rawBudget: unknown, rawAttempt: unknown): Promise<{ status: "reserved" | "existing"; attempt: StyleRenderAttempt }> {
    const budget = snapshotResourceOwnerInput(rawBudget, styleRenderBudgetSchema);
    const admission = snapshotResourceOwnerInput(rawAttempt, styleRenderAttemptAdmissionSchema);
    if (admission.request.task_id !== budget.task_id) throw new Error("Style render request belongs to another task");
    return withAgentRecordLease(this.#root, namespace, budget.id, async () => {
      const journal = await this.#required(budget);
      const previous = journal.attempts.find(value => value.plane_id === admission.plane_id);
      if (previous) {
        const { ordinal: _ordinal, terminal: _terminal, ...original } = previous;
        if (!same(original, admission)) throw new Error("Style render attempt conflict");
        return { status: "existing", attempt: previous };
      }
      const reservedBytes = journal.attempts.reduce((sum, value) => sum + value.max_bytes, 0);
      const reservedTime = journal.attempts.reduce((sum, value) => sum + value.max_duration_ms, 0);
      if (journal.attempts.length >= budget.max_attempts || reservedBytes + admission.max_bytes > budget.max_bytes || reservedTime + admission.max_duration_ms > budget.max_duration_ms) throw new Error("Style render budget exhausted");
      if (journal.attempts.some(value => value.request_id === admission.request_id || value.correlation_id === admission.correlation_id)) throw new Error("Style render request identity conflict");
      const attempt = styleRenderAttemptSchema.parse({ ...admission, ordinal: journal.attempts.length + 1 });
      const updated = journalSchema.parse({ ...journal, attempts: [...journal.attempts, attempt] });
      await writeAgentRecord(this.#root, namespace, budget.id, updated);
      return { status: "reserved", attempt };
    });
  }
  async complete(rawBudget: unknown, rawAttempt: unknown, rawTerminal: unknown): Promise<StyleRenderAttempt> {
    const budget = snapshotResourceOwnerInput(rawBudget, styleRenderBudgetSchema);
    const admission = snapshotResourceOwnerInput(rawAttempt, styleRenderAttemptAdmissionSchema);
    const terminal = snapshotResourceOwnerInput(rawTerminal, resourceRefSchema);
    if (terminal.task_id !== budget.task_id) throw new Error("Style render terminal belongs to another task");
    return withAgentRecordLease(this.#root, namespace, budget.id, async () => {
      const journal = await this.#required(budget);
      const previous = journal.attempts.find(value => value.plane_id === admission.plane_id);
      if (!previous) throw new Error("Style render attempt admission is missing");
      const { ordinal: _ordinal, terminal: _terminal, ...original } = previous;
      if (!same(original, admission) || (previous.terminal && !same(previous.terminal, terminal))) throw new Error("Style render terminal conflict");
      if (previous.terminal) return previous;
      const completed = styleRenderAttemptSchema.parse({ ...previous, terminal });
      await writeAgentRecord(this.#root, namespace, budget.id, journalSchema.parse({ ...journal, attempts: journal.attempts.map(value => value.plane_id === admission.plane_id ? completed : value) }));
      return completed;
    });
  }
  async #required(budget: StyleRenderBudget): Promise<Journal> {
    const journal = await this.#read(budget);
    if (!journal) throw new Error("Style render budget admission is missing");
    return journal;
  }
  async #read(budget: StyleRenderBudget): Promise<Journal | undefined> {
    const directory = await getExistingAgentRecordNamespaceReference(this.#root, namespace);
    if (directory === undefined) return undefined;
    const name = recordFileName(budget.id);
    if ((await readdir(directory.path)).some(entry => entry.startsWith(`${name}.`) && entry.endsWith(".bad"))) throw new Error("Style render budget has quarantined evidence");
    const journal = await readAgentRecord(this.#root, namespace, budget.id, value => journalSchema.parse(value), value => value.budget.id, directory.identity);
    if (journal && !same(journal.budget, budget)) throw new Error("Style render budget admission conflict");
    return journal;
  }
}
