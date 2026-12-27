import type { ConversationModelRateLimit } from "@onepix/domain";
import type { Translate } from "../../localization/core.js";

/** Scheduled waits are not proof that another model request was sent. */
export function formatModelRateLimit(limit: ConversationModelRateLimit, t: Translate, locale: string, compaction = false) {
  const title = compaction
    ? t(limit.outcome === "paused" ? "creation.rateLimit.compactionPaused" : "creation.rateLimit.compaction")
    : t(`creation.rateLimit.${limit.outcome}`);
  const details = [
    limit.model_id,
    limit.http_status && `HTTP ${limit.http_status}`,
    limit.reason !== "unknown" && t(`creation.rateLimit.${limit.reason}`),
    limit.attempt > 1 && t("creation.rateLimit.retries", {count:limit.attempt - 1}),
    limit.outcome === "retrying" && limit.delay_ms !== undefined &&
      t("creation.rateLimit.delay", {seconds:(limit.delay_ms / 1000).toLocaleString(locale)}),
    limit.retry_at && t(limit.outcome === "retrying" ? "creation.rateLimit.scheduled" : "creation.rateLimit.retryAt", {
      time:new Date(limit.retry_at).toLocaleString(locale,{hourCycle:"h23"}),
    }),
    limit.request_id_hash && t("creation.rateLimit.requestHash", {hash:limit.request_id_hash}),
  ].filter(Boolean).join(" · ");
  const action = limit.reason === "quota" ? t("taskSession.failure.action.checkQuota")
    : t("creation.rateLimit.resume");
  return {title, details, action};
}
