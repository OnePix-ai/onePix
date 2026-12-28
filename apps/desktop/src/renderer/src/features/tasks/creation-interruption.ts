import type { CreationConversationInterruption, CreationStage } from "@onepix/domain";
import type { Translate } from "../../localization/core.js";

export function formatCreationInterruption(
  evidence: CreationConversationInterruption, t: Translate, locale: string, stage?: CreationStage, revision?: number,
) {
  const lease = evidence.reason === "execution_lease_lost" ? evidence : undefined;
  const details = [
    stage && t(`skill.stage.${stage}`),
    revision !== undefined && t("creation.process.revision", {value:revision}),
    evidence.model_id && t("creation.interruption.model", {model:evidence.model_id}),
  ].filter(Boolean).join(" · ");
  const diagnostic = [
    lease?.lease_reason && lease.lease_reason !== "other" && t(`creation.interruption.${lease.lease_reason}`),
    lease?.heartbeat_gap_ms !== undefined && t("creation.interruption.heartbeat", {ms:lease.heartbeat_gap_ms.toLocaleString(locale)}),
  ].filter(Boolean).join(" · ");
  return {
    title: t(lease ? "creation.interruption.execution_lease_lost" : "creation.interruption.title"),
    details, diagnostic,
    dispatch: t(`creation.interruption.${evidence.request_status}`),
    action: t(evidence.request_status === "not_dispatched" ? "creation.interruption.resume" : "creation.interruption.inspect"),
  };
}
