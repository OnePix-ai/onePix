import { creationAdmissionAuthorization, creationAdmissionIdentity, creationDirectInputSchema, type CreationAdmissionV2 } from "@onepix/agent-contracts";
import { seriesProductionInputSchema, shortDramaPipelineInputSchema } from "@onepix/application";
import { pipelineCheckpointSchema, seriesRunJournalSchema } from "@onepix/domain";
import { FileSeriesRecoveryStore, FileWorkspaceOwnerStore, type FsCheckpointStore } from "@onepix/persistence";
import { seriesProductionContextSchema } from "@onepix/pipelines";
import { productionDigest } from "../short-drama/files.js";
import { assertCreationAdmissionNotCancelled } from "../task-session/creation-cancellation.js";
import type { NativeSeriesHost } from "./host.js";
import { planRecoveredDialogue, seriesRecoveryApprovalSchema, type RecoverySpeechInspection, type SeriesRecoveryEpisode } from "./recovery-plan.js";

interface Options {
  host: NativeSeriesHost;
  checkpoints: Pick<FsCheckpointStore, "load">;
  inspectSpeech(child: CreationAdmissionV2, signal: AbortSignal): Promise<readonly RecoverySpeechInspection[]>;
}
const same = (a: unknown, b: unknown) => a === undefined || b === undefined ? a === b : productionDigest(a) === productionDigest(b);

/** A new generation in the existing parent session shares its cumulative allowance. */
export class NativeSeriesRecovery {
  private readonly store: FileSeriesRecoveryStore;
  constructor(private readonly options: Options) {
    this.store = new FileSeriesRecoveryStore(options.host.options.root);
  }

  private async source(root: CreationAdmissionV2, signal: AbortSignal) {
    const host = this.options.host, entry = host.options.entry();
    await host.authorize(root, signal, "retain");
    await assertCreationAdmissionNotCancelled(root, entry.journal);
    if ("kind" in root.request || root.request.pipeline_id !== "series-production" ||
        root.identity_digest !== productionDigest(creationAdmissionIdentity(root)) ||
        root.input_digest !== productionDigest(root.request)) throw Error("series_recovery_original_admission");
    const input = seriesProductionInputSchema.parse(root.request.input);
    const [rawCheckpoint, run, metadata, state] = await Promise.all([
      this.options.checkpoints.load(root.task_id), entry.dependencies.tasks.loadRun(root.task_id),
      entry.dependencies.tasks.loadMetadata(root.task_id), entry.sessions.get(root.task_session_id),
    ]);
    const checkpoint = pipelineCheckpointSchema.parse(rawCheckpoint);
    const context = seriesProductionContextSchema.parse(checkpoint.context);
    const operation = state?.operations.find(row => row.id === root.operation_id);
    if (input.recovery || !state || !operation || operation.cancel_requested_at ||
        operation.status !== "failed" || !run || run.status !== "failed" ||
        run.origin?.kind !== "creation" || run.origin.operation_id !== root.operation_id ||
        run.origin.task_session_id !== root.task_session_id || metadata?.created_at !== run.created_at ||
        !same(metadata?.input, input) || checkpoint.task_id !== root.task_id ||
        checkpoint.completed_stage !== "assess_series" || checkpoint.next_stage !== "finalize" ||
        checkpoint.request_sha256 !== root.input_digest || !same(checkpoint.original_request, root.request) ||
        context.task_id !== root.task_id || !same(context.input, input) || !context.scripts || !context.journal || !context.sealed) {
      throw Error("series_recovery_original_checkpoint");
    }
    const [journal, plan] = await Promise.all([
      host.json(context.journal, signal).then(value => seriesRunJournalSchema.parse(value)),
      host.plans(root).readOriginal(context.sealed, signal),
    ]);
    if (journal.cancelled || journal.cancelled_episode_ids.length || journal.active_media_node ||
        !same(journal.root, plan.value.root) || !same(journal.plan, context.sealed) ||
        journal.root.task_id !== root.task_id || journal.root.identity_digest !== root.identity_digest ||
        context.scripts.task_id !== root.task_id || context.journal.task_id !== root.task_id) {
      throw Error("series_recovery_original_plan");
    }
    const shared = journal.nodes.find(row => row.id === "shared_assets");
    if (shared?.status !== "succeeded" || !shared.result) throw Error("series_recovery_shared_source");
    return { input, state, checkpoint, context, journal, scripts: context.scripts, sharedResult: shared.result };
  }

  async speechSource(child: CreationAdmissionV2, signal: AbortSignal) {
    const root = await this.options.host.authority.resolve(child, signal);
    const source = await this.source(root, signal);
    if (!source.journal.nodes.some(node => node.task_id === child.task_id && node.status === "failed" &&
        node.pipeline_id === "short-drama" && !node.cancel_requested)) throw Error("series_recovery_original_episode");
    return { root, state: source.state };
  }

  async prepare(root: CreationAdmissionV2, signal: AbortSignal) {
    const host = this.options.host, entry = host.options.entry();
    if ("kind" in root.request || root.request.pipeline_id !== "series-production" ||
        seriesProductionInputSchema.parse(root.request.input).recovery) return undefined;
    const checkpoint = await this.options.checkpoints.load(root.task_id);
    if (checkpoint?.completed_stage !== "assess_series" || checkpoint.next_stage !== "finalize") return undefined;
    const original = await this.source(root, signal);
    if (original.journal.nodes.filter(node => node.pipeline_id === "short-drama").some(node => node.status !== "failed")) return undefined;
    if (original.input.shared_assets.plan.assets.some(asset => asset.nodes.some(node => node.kind !== "adopt"))) return undefined;
    await host.children.readCompleted(original.sharedResult, signal);
    const document = original.state.document;
    if (document.work_kind !== "series" || !same(document, root.document) || original.state.session.pending_review ||
        original.state.session.phase !== "working" ||
        !same(original.state.parent_allowance, creationAdmissionAuthorization(root).parent_allowance)) {
      throw Error("series_recovery_current_work");
    }
    await host.authorize(root, signal, "read");
    const successorTaskId = `task_${productionDigest(["series-recovery-v1", root.identity_digest]).slice(0, 26)}`;
    const operationId = `direct_${productionDigest(successorTaskId).slice(0, 40)}`;
    const assertCurrent = async () => {
      signal.throwIfAborted();
      const state = await entry.sessions.get(root.task_session_id);
      const latest = state?.operations.findLast(row => row.capability === "series-production");
      if (!state || !same(state.document, document) ||
          (latest?.id !== root.operation_id && latest?.id !== operationId) ||
          !same(state.parent_allowance, creationAdmissionAuthorization(root).parent_allowance) ||
          state.session.pending_review || (await entry.journal.readHead(root.task_session_id))?.continuation?.status === "active") {
        throw Error("series_recovery_current_work");
      }
      await assertCreationAdmissionNotCancelled(root, entry.journal);
    };
    await assertCurrent();
    let reference = (await this.store.load(root.task_id))?.approval;
    if (!reference) {
      const episodes: SeriesRecoveryEpisode[] = [];
      for (const episodeId of original.input.requested_episode_ids) {
        const node = original.journal.nodes.find(row => row.episode_id === episodeId);
        const child = node && await entry.originalAdmission(node.task_id);
        if (!node || !child || node.status !== "failed" || node.cancel_requested ||
            child.series_parent?.task_id !== root.task_id || "kind" in child.request) {
          throw Error("series_recovery_original_episode");
        }
        await host.authority.resolve(child, signal);
        const stopped = pipelineCheckpointSchema.parse(await this.options.checkpoints.load(child.task_id));
        if (stopped.request_sha256 !== child.input_digest || !same(stopped.original_request, child.request)) {
          throw Error("series_recovery_original_episode_checkpoint");
        }
        if (stopped.completed_stage === "produce_assets" && stopped.next_stage === "post_production") {
          episodes.push({ episode_id: episodeId, original_task_id: child.task_id, kind: "retained_export" });
        } else if (stopped.completed_stage === "prepare_assets" && stopped.next_stage === "synthesize_dialogue") {
          const recipe = shortDramaPipelineInputSchema.parse(child.request.input);
          const recovery = planRecoveredDialogue(recipe, await this.options.inspectSpeech(child, signal));
          episodes.push({ episode_id: episodeId, original_task_id: child.task_id, kind: "dialogue", ...recovery });
        } else {
          return undefined;
        }
      }
      if (!episodes.some(episode => episode.kind === "retained_export")) return undefined;
      const approval = seriesRecoveryApprovalSchema.parse({
        schema_version: 1, original_task_id: root.task_id, original_identity: root.identity_digest,
        successor_task_id: successorTaskId, work_digest: productionDigest(document),
        checkpoint_digest: productionDigest(original.checkpoint), scripts: original.scripts,
        shared_result: original.sharedResult, episodes,
      });
      reference = await host.options.resources.putJson(root.task_id, approval, signal, assertCurrent);
      await this.store.retain(root.task_id, reference, assertCurrent);
    }
    const approval = seriesRecoveryApprovalSchema.parse(await host.json(reference, signal));
    if (approval.successor_task_id !== successorTaskId || approval.work_digest !== productionDigest(document) ||
        approval.checkpoint_digest !== productionDigest(original.checkpoint)) throw Error("series_recovery_approval_changed");
    const provider = await entry.dependencies.savedSnapshots?.loadForTask(root.task_id);
    if (!provider || provider.snapshot_id !== root.provider_snapshot?.id ||
        productionDigest(provider) !== root.provider_snapshot.digest) throw Error("series_recovery_provider_snapshot");
    return {
      provider, assertCurrent,
      input: creationDirectInputSchema.parse({
        task_id: successorTaskId, operation_id: operationId, task_session_id: root.task_session_id,
        scope: root.scope, project_id: root.project_id, document, input_revision: document.revision,
        resource_catalog_revision: root.resource_catalog_revision, provider_snapshot: root.provider_snapshot,
        resources: root.resources, models: root.models, budget: root.budget,
        parent_allowance: creationAdmissionAuthorization(root).parent_allowance, estimated_cost: root.estimated_cost,
        ...(root.workspace_output_owner ? { workspace_output_owner: root.workspace_output_owner } : {}),
        ...(root.local_tool_policy ? { local_tool_policy: root.local_tool_policy } : {}),
        request: {
          schema_version: 1, pipeline_id: "series-production", pipeline_version: "1.0.0",
          input: { ...original.input, work: { id: document.id, revision: document.revision, digest: productionDigest(document) },
            recovery: { schema_version: 1, original_task_id: root.task_id, approval: reference } },
        },
      }),
    };
  }

  async approved(root: CreationAdmissionV2, signal: AbortSignal) {
    const host = this.options.host;
    if ("kind" in root.request) throw Error("series_recovery_original_admission");
    const input = seriesProductionInputSchema.parse(root.request.input);
    if (!input.recovery) return undefined;
    const { original_task_id: id, approval: ref } = input.recovery;
    const record = await this.store.load(id);
    const original = await host.options.entry().originalAdmission(id);
    if (!record || !original || !same(record.approval, ref) || original.task_session_id !== root.task_session_id ||
        original.project_id !== root.project_id || root.source.kind !== "direct" ||
        !same(original.provider_snapshot, root.provider_snapshot) ||
        !same(creationAdmissionAuthorization(original).parent_allowance, creationAdmissionAuthorization(root).parent_allowance)) {
      throw Error("series_recovery_approval_required");
    }
    const source = await this.source(original, signal);
    const approval = seriesRecoveryApprovalSchema.parse(await host.json(ref, signal));
    const { recovery: _recovery, work, ...body } = input;
    const { work: _previousWork, ...previous } = source.input;
    if (approval.original_identity !== original.identity_digest || approval.original_task_id !== id ||
        approval.successor_task_id !== root.task_id || approval.work_digest !== productionDigest(root.document) ||
        approval.checkpoint_digest !== productionDigest(source.checkpoint) ||
        !same(approval.scripts, source.scripts) || !same(approval.shared_result, source.sharedResult) ||
        !same(body, previous) || !same(work, { id: root.document.id, revision: root.document.revision, digest: approval.work_digest }) ||
        !same(approval.episodes.map(row => row.episode_id), input.requested_episode_ids)) {
      throw Error("series_recovery_approval_changed");
    }
    return { approval, original, source };
  }

  async childSource(target: CreationAdmissionV2, signal: AbortSignal, mode: "read" | "dispatch") {
    const host = this.options.host, root = await host.authority.resolve(target, signal);
    const recovered = await this.approved(root, signal);
    if (!recovered || "kind" in target.request) throw Error("series_recovery_approval_required");
    await host.authorize(root, signal, mode === "dispatch" ? "dispatch" : "retain");
    await assertCreationAdmissionNotCancelled(root, host.options.entry().journal);
    if (root.workspace_output_owner) {
      const owner = await new FileWorkspaceOwnerStore(host.options.root).get(root.task_session_id);
      if (!owner || owner.revoked || owner.source_read_revoked ||
          owner.original_sha256 !== root.workspace_output_owner.original_sha256) {
        throw Error("series_recovery_workspace_revoked");
      }
    }
    const plan = await host.plans(root).readOriginal(target.series_parent!.plan, signal);
    const node = plan.value.nodes.find(row => row.id === target.series_parent!.node_id);
    const directive = recovered.approval.episodes.find(row => row.episode_id === node?.episode_id);
    const recipe = shortDramaPipelineInputSchema.parse(target.request.input);
    if (!directive || !same(
      directive.kind === "dialogue" ? recipe.dialogue_recovery : recipe.retained_export,
      directive.kind === "dialogue"
        ? { schema_version: 1, original_task_id: directive.original_task_id, decisions: directive.decisions, padding: directive.padding }
        : { schema_version: 1, original_task_id: directive.original_task_id },
    )) throw Error("series_recovery_child_directive");
    const original = await host.options.entry().originalAdmission(directive.original_task_id);
    if (!original || original.series_parent?.task_id !== recovered.original.task_id ||
        !recovered.source.journal.nodes.some(row => row.episode_id === directive.episode_id && row.task_id === original.task_id &&
          row.status === "failed" && !row.cancel_requested)) throw Error("series_recovery_original_episode");
    await host.authority.resolve(original, signal);
    return original;
  }
}
