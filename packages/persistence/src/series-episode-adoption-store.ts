import { z } from "zod";
import { seriesEpisodeDeliverySchema } from "@onepix/application";
import { isoDateTimeSchema, productionHumanRecordLocatorSchema, productionIdSchema, resourceRefSchema, sha256Schema, taskIdSchema, taskSessionIdSchema } from "@onepix/domain";
import { canonicalAgentJson, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";
import { readCreationContextEvidence } from "./creation-context-evidence-file.js";

const namespace = "series-runs-v1";
const key = (root: string) => `series_episode_adoption_${root}`;
const operationId = z.string().min(1).max(128);
const revision = z.number().int().safe().nonnegative();
const proposalSchema = z.object({
  proposal_id: productionIdSchema, operation_id: operationId, request_digest: sha256Schema,
  episode_id: productionIdSchema, episode_title: z.string().min(1).max(256),
  child_task_session_id: taskSessionIdSchema, child_original_task_id: taskIdSchema, task_id: taskIdSchema,
  output_ordinal: revision.min(1), subject_digest: sha256Schema, document_revision: revision,
  assessment: productionHumanRecordLocatorSchema, submitted_at: isoDateTimeSchema,
  parent_document_digest: sha256Schema, base_episode: seriesEpisodeDeliverySchema,
}).strict().refine(value => value.episode_id === value.base_episode.episode_id &&
  value.child_task_session_id === value.assessment.task_session_id);
const confirmationSchema = z.object({
  proposal_id: productionIdSchema, operation_id: operationId, request_digest: sha256Schema,
  confirmed_at: isoDateTimeSchema, episode: seriesEpisodeDeliverySchema, selection: resourceRefSchema,
}).strict();
const recordSchema = z.object({
  schema_version: z.literal(1), root_task_id: taskIdSchema, original_delivery: resourceRefSchema,
  root_identity_digest: sha256Schema, revision,
  proposals: z.array(proposalSchema).max(256), confirmations: z.array(confirmationSchema).max(256),
}).strict().superRefine((record, ctx) => {
  const proposals = new Map(record.proposals.map(value => [value.proposal_id, value]));
  const operations = new Set([...record.proposals, ...record.confirmations].map(value => value.operation_id));
  if (record.original_delivery.task_id !== record.root_task_id || proposals.size !== record.proposals.length ||
      operations.size !== record.proposals.length + record.confirmations.length ||
      new Set(record.confirmations.map(value => value.proposal_id)).size !== record.confirmations.length ||
      record.confirmations.some(receipt => {
        const proposal = proposals.get(receipt.proposal_id);
        return receipt.selection.task_id !== record.root_task_id || !proposal ||
          receipt.episode.episode_id !== proposal.episode_id || receipt.episode.node_id !== proposal.base_episode.node_id ||
          receipt.episode.task_id !== proposal.task_id || receipt.episode.status !== "succeeded";
      })) ctx.addIssue({code: "custom", message: "series_adoption_record_scope"});
});

export type SeriesEpisodeAdoptionRecord = z.infer<typeof recordSchema>;
export type SeriesEpisodeAdoptionProposal = z.infer<typeof proposalSchema>;

/** Native CAS appends adoption evidence alongside the original, sealed series journal. */
export class FileSeriesEpisodeAdoptionStore {
  private readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  load(taskId: string): Promise<SeriesEpisodeAdoptionRecord | undefined> {
    const id = key(taskIdSchema.parse(taskId));
    return readCreationContextEvidence(this.root, namespace, id, value => recordSchema.parse(value), value => key(value.root_task_id));
  }

  async save(before: SeriesEpisodeAdoptionRecord | undefined, raw: SeriesEpisodeAdoptionRecord, authorize: () => Promise<void>): Promise<boolean> {
    const next = recordSchema.parse(raw);
    const id = key(next.root_task_id);
    return withAgentRecordLease(this.root, namespace, id, async () => {
      const current = await this.load(next.root_task_id);
      if (current?.revision !== before?.revision) return false;
      const proposalsAdded = next.proposals.length - (current?.proposals.length ?? 0);
      const confirmationsAdded = next.confirmations.length - (current?.confirmations.length ?? 0);
      const added = proposalsAdded + confirmationsAdded;
      const paired = proposalsAdded === 1 && confirmationsAdded === 1 &&
        next.proposals.at(-1)?.proposal_id === next.confirmations.at(-1)?.proposal_id;
      if (!(added === 1 || paired) || next.revision !== (current?.revision ?? 0) + added) throw Error("series_adoption_record_revision");
      if (current && (current.root_identity_digest !== next.root_identity_digest ||
          canonicalAgentJson(current.original_delivery) !== canonicalAgentJson(next.original_delivery) ||
          canonicalAgentJson(current.proposals) !== canonicalAgentJson(next.proposals.slice(0, current.proposals.length)) ||
          canonicalAgentJson(current.confirmations) !== canonicalAgentJson(next.confirmations.slice(0, current.confirmations.length)))) {
        throw Error("series_adoption_original_record_changed");
      }
      if (next.proposals.length + next.confirmations.length !== next.revision) throw Error("series_adoption_record_revision");
      await writeAgentRecord(this.root, namespace, id, next, {check: authorize, assertActive: () => undefined});
      return true;
    });
  }
}
