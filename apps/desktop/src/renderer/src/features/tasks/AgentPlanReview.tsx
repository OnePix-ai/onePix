import type { AgentSessionViewV1 } from "@onepix/contracts";
import {
  AlertTriangle,
  Check,
  Clock3,
  Coins,
  FileCheck2,
  Pencil,
  Play,
  ShieldCheck,
  Wrench,
  X,
} from "lucide-react";

import { useI18n } from "../../localization/LocaleProvider.js";

interface AgentPlanReviewProps {
  readonly busy: boolean;
  readonly onApprove: () => void;
  readonly onReject: () => void;
  readonly onRevise: () => void;
  readonly session: AgentSessionViewV1;
}

export function AgentPlanReview({
  busy,
  onApprove,
  onReject,
  onRevise,
  session,
}: AgentPlanReviewProps): React.JSX.Element | null {
  const { t } = useI18n();
  const plan = session.plan;
  if (plan === undefined) return null;
  const estimatedSeconds = Math.ceil(plan.estimates.time_ms / 1_000);

  return (
    <section aria-labelledby="agent-plan-heading" className="agent-plan-review">
      <div className="agent-plan-heading">
        <div>
          <p className="section-kicker">{t("agent.review.kicker")}</p>
          <h3 id="agent-plan-heading">{t("agent.review.heading")}</h3>
        </div>
        <span className="agent-plan-status">
          <Check aria-hidden="true" size={15} />
          {t("agent.status.awaitingApproval")}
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
        <h4><ShieldCheck aria-hidden="true" size={16} />{t("agent.review.requirements")}</h4>
        <p className="agent-inline-list">
          {plan.capability_requirements.length === 0
            ? t("common.none")
            : plan.capability_requirements.join(", ")}
        </p>
      </div>

      <dl className="agent-plan-metrics" aria-label={t("agent.review.estimates")}>
        <div>
          <dt><Coins aria-hidden="true" size={15} />{t("agent.review.cost")}</dt>
          <dd>{plan.estimates.cost_microunits.toLocaleString()}</dd>
        </div>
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

      {plan.citations.length > 0 ? (
        <div className="agent-review-section">
          <h4>{t("agent.review.citations")}</h4>
          <ul className="agent-citation-list">
            {plan.citations.map((citation) => (
              <li key={`${citation.document_id}:${citation.chunk_id}`}>
                <span className="agent-citation-label">{citation.display_label}</span>
                <small>{citation.chunk_id}</small>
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

      <div className="agent-plan-actions">
        <button
          className="secondary-button"
          disabled={busy}
          onClick={onRevise}
          type="button"
        >
          <Pencil aria-hidden="true" size={16} />
          {t("agent.action.revise")}
        </button>
        <button
          className="secondary-button secondary-button--danger"
          disabled={busy}
          onClick={onReject}
          type="button"
        >
          <X aria-hidden="true" size={16} />
          {t("agent.action.reject")}
        </button>
        <button
          className="action-button"
          disabled={busy || session.status !== "awaiting_approval"}
          onClick={onApprove}
          type="button"
        >
          <Play aria-hidden="true" size={16} />
          {t("agent.action.approve")}
        </button>
      </div>
    </section>
  );
}
