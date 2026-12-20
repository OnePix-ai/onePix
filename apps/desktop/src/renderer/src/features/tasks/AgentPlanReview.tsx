import type {
  AgentAvailabilityV1,
  AgentSessionViewV1,
} from "@onepix/contracts";
import {
  AlertTriangle,
  Check,
  Clock3,
  FileCheck2,
  Pencil,
  Play,
  ShieldCheck,
  Wrench,
  X,
} from "lucide-react";
import { ConversationDetails } from "./ConversationDetails.js";

import { useI18n } from "../../localization/LocaleProvider.js";
import { localizedProviderAlias, localizedProviderName } from "../../localization/provider-names.js";

interface AgentPlanReviewProps {
  readonly busy: boolean;
  readonly capabilityCatalog: Extract<
    AgentAvailabilityV1,
    { readonly available: true }
  >["capability_catalog"];
  readonly onApprove: () => void;
  readonly onReject: () => void;
  readonly onRevise: () => void;
  readonly readOnly?: boolean;
  readonly session: AgentSessionViewV1;
  readonly statusText?: string;
}

export function AgentPlanReview({
  busy,
  capabilityCatalog,
  onApprove,
  onReject,
  onRevise,
  readOnly = false,
  session,
  statusText,
}: AgentPlanReviewProps): React.JSX.Element | null {
  const { t, locale } = useI18n();
  const plan = session.plan;
  if (plan === undefined) return null;
  const estimatedSeconds = Math.ceil(plan.estimates.time_ms / 1_000);
  const plannedProfiles = plan.capability_selections.map((selection) => ({
    entry: capabilityCatalog.find((candidate) =>
      candidate.profile_id === selection.profile_id &&
      candidate.provider_id === selection.provider_id &&
      candidate.model_id === selection.model_id &&
      candidate.workflow?.workflow_id === selection.workflow_id
    ),
    selection,
  }));
  const catalogDrifted = plannedProfiles.some(({ entry }) => entry === undefined);
  const actions = (close?: () => void) => readOnly ? null : <div className="agent-plan-actions">
    <button className="secondary-button" disabled={busy} onClick={()=>{close?.();onRevise();}} type="button">
      <Pencil aria-hidden="true" size={16} />{t("agent.action.revise")}
    </button>
    <button className="secondary-button secondary-button--danger" disabled={busy} onClick={()=>{close?.();onReject();}} type="button">
      <X aria-hidden="true" size={16} />{t("agent.action.reject")}
    </button>
    <button className="action-button" disabled={busy || catalogDrifted || session.status !== "awaiting_approval"} onClick={()=>{close?.();onApprove();}} type="button">
      <Play aria-hidden="true" size={16} />{t("agent.action.approve")}
    </button>
  </div>;

  return (
    <ConversationDetails actions={actions()} ownerKey={`${session.agent_session_id}:${plan.plan_id}:${plan.bundle_digest}`} title={t("agent.review.heading")} summary={`${t("conversation.review.summary", {steps:plan.steps.length,seconds:estimatedSeconds})} · ${statusText ?? t("agent.status.awaitingApproval")}`}>{close=><section className="agent-plan-review">
      <div className="agent-plan-heading">
        <span className="agent-plan-status">
          <Check aria-hidden="true" size={15} />
          {statusText ?? t("agent.status.awaitingApproval")}
        </span>
      </div>

      <dl className="agent-plan-overview">
        <div>
          <dt>{t("agent.review.mode")}</dt>
          <dd>{plan.pipeline.id}</dd>
        </div>
        <div>
          <dt>{t("agent.review.output")}</dt>
          <dd>{plan.output_kinds.join(", ")}</dd>
        </div>
        <div>
          <dt>{t("agent.review.skill")}</dt>
          <dd>{plan.skill.id}</dd>
        </div>
      </dl>

      <div className="agent-review-section">
        <h4><FileCheck2 aria-hidden="true" size={16} />{t("agent.review.steps")}</h4>
        <ol className="agent-step-list">
          {plan.steps.map((step) => (
            <li key={step.id}>
              <div>
                <strong>{step.description}</strong>
                <span>{step.stage}</span>
              </div>
              <small>{step.tools.map(({ id }) => id).join(", ")}</small>
            </li>
          ))}
        </ol>
      </div>

      <div className="agent-review-section">
        <h4><ShieldCheck aria-hidden="true" size={16} />{t("agent.review.profiles")}</h4>
        <ul className="agent-profile-selection-list">
          {plannedProfiles.map(({ entry, selection }) => (
            <li key={JSON.stringify([
              selection.purpose,
              selection.profile_id,
              selection.provider_id,
              selection.model_id,
              selection.workflow_id ?? null,
            ])}>
              <strong>{selection.purpose}</strong>
              <span>{entry === undefined
                ? t("agent.review.profileUnavailable")
                : [
                    ...new Set([
                      localizedProviderAlias({ ...entry, display_name: entry.provider_display_name }, locale),
                      localizedProviderName({ ...entry, display_name: entry.provider_display_name }, locale),
                    ]),
                    entry.model_display_name,
                    entry.workflow?.display_name,
                  ].filter((value): value is string => value !== undefined).join(" — ")}</span>
              <small>{selection.profile_id}</small>
            </li>
          ))}
        </ul>
      </div>

      <div className="agent-review-section">
        <h4><ShieldCheck aria-hidden="true" size={16} />{t("agent.review.requirements")}</h4>
        <p className="agent-inline-list">
          {plan.capability_requirements.length === 0
            ? t("common.none")
            : plan.capability_requirements.join(", ")}
        </p>
      </div>

      {plan.episode_plans?.map((episode,index)=>(
        <section key={episode.episode_id??index} className="agent-plan-section">
          <h4>{episode.episode_id??t("agent.review.assembly")}</h4>
          <p>{t(episode.estimated_clock?"agent.review.minimumFrames":"agent.review.frames",{frames:episode.frames})}
            {" · "}{t("agent.review.sources",{sources:episode.sources,visual:episode.visual_inputs,audio:episode.audio_inputs,planes:episode.planes})}</p>
          <p>{t("agent.review.voices",{count:episode.speech_calls})}
            {episode.native_shots.length>0&&" · "+t("agent.review.original",{shots:episode.native_shots.join(", ")})}
            {episode.reused_shots.length>0&&" · "+t("agent.review.reuse",{shots:episode.reused_shots.join(", ")})}</p>
          {episode.blocked&&<p role="alert">{t("agent.review.capacity")}</p>}
          {episode.reasons.length>0&&<p>{t("agent.review.split")} · {episode.reasons.map(reason=>t(`agent.review.split.${reason}`)).join(" · ")}</p>}
          {episode.premix.length>1&&<p>{t("agent.review.premix")} · {episode.premix.join(" + ")}</p>}
          <ol>{episode.video.map(part=><li key={part.start_frame}>
            {part.start_frame}–{part.end_frame-1} · {part.clip_ids.join(", ")} · {t("agent.review.pass",{visual:part.visual_inputs,planes:part.planes})}
          </li>)}</ol>
          {episode.seams.length>0&&<details><summary>{t("agent.review.seams")}</summary>
            <ul>{episode.seams.map(cut=><li key={cut.frame}>{cut.from} → {cut.to} · {cut.frame} · {t(cut.scene_break?"agent.review.scene":"agent.review.cut")}</li>)}</ul>
          </details>}
        </section>
      ))}
      <p className="quiet-text">{t("settings.task.maxTools")}: {plan.budget.max_tool_calls}</p>
      <dl className="agent-plan-metrics" aria-label={t("agent.review.estimates")}>
        <div>
          <dt><Clock3 aria-hidden="true" size={15} />{t("agent.review.time")}</dt>
          <dd>{t(
            estimatedSeconds === 1
              ? "agent.review.durationOne"
              : "agent.review.durationMany",
            { seconds: estimatedSeconds },
          )}</dd>
        </div>
        <div>
          <dt><Wrench aria-hidden="true" size={15} />{t("agent.review.tools")}</dt>
          <dd>{plan.estimates.tool_calls}</dd>
        </div>
        <div>
          <dt><ShieldCheck aria-hidden="true" size={15} />{t("agent.review.approvals")}</dt>
          <dd>{plan.estimates.approval_points}</dd>
        </div>
      </dl>
      <p className="quiet-text agent-plan-estimate-note">
        {t("agent.review.estimateNote")}
      </p>

      {plan.citations.length > 0 ? (
        <div className="agent-review-section">
          <h4>{t("agent.review.citations")}</h4>
          <ul className="agent-citation-list">
            {plan.citations.map((citation) => (
              <li key={JSON.stringify(citation)}>
                <span className="agent-citation-label">{citation.display_label}</span>
                {"kind" in citation ? <>
                  <small>{citation.proof.kind === "indexed_excerpt" ? `${citation.proof.resource_ref.id} / ${citation.proof.section_id} / ${citation.proof.chunk_id}` : `${citation.proof.page.ref.id} / ${citation.proof.page.source.kind === "knowledge_section" ? citation.proof.page.source.section_id : ""} / ${citation.proof.page.offset}`}</small>
                  <p>{citation.supplied_text}</p>
                  <small>{citation.metadata.interpretation} · {citation.metadata.evidence.authority.level} · {citation.metadata.attribution} · {citation.metadata.origin.kind} · {citation.metadata.usage.state}</small>
                </> : <small>{citation.chunk_id}</small>}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {plan.warnings.length > 0 ? (
        <div className="agent-review-section agent-review-warnings">
          <h4><AlertTriangle aria-hidden="true" size={16} />{t("agent.review.warnings")}</h4>
          <ul>{plan.warnings.map((warning, index) => <li key={index}>{warning.code}</li>)}</ul>
        </div>
      ) : null}

      {plan.approval_points.length > 0 ? (
        <div className="agent-review-section">
          <h4>{t("agent.review.approvalPoints")}</h4>
          <ul className="agent-approval-list">
            {plan.approval_points.map((point) => (
              <li key={point.checkpoint_id}>{point.description}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {actions(close)}
    </section>}</ConversationDetails>
  );
}
