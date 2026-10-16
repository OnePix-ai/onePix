import type {StyleExecutionSummaryV1} from "@onepix/domain";
import {useI18n} from "../../localization/LocaleProvider.js";
/** Text-only projection; original prompts, artifact paths and provider requests stay in task records. */
export function StyleExecutionStatus({summary}:{readonly summary:StyleExecutionSummaryV1}){
 const {t}=useI18n();
 return <details className="task-style-effects"><summary>{t("styleAssets.executionSummary")}</summary>
  {summary.layout_shots?<p>{t("styleAssets.appliedLayout")} · {summary.layout_shots}</p>:null}
  {summary.prompt_guidance_shots?<p>{t("styleAssets.submittedGuidance")} · {summary.prompt_guidance_shots}</p>:null}
  {summary.local_motion_shots?<p>{t("styleAssets.appliedLocalMotion")} · {summary.local_motion_shots}</p>:null}
  {summary.transition_boundaries?<p>{t("styleAssets.appliedTransitions")} · {summary.transition_boundaries}</p>:null}
  {summary.skipped_effects?<p>{t("styleAssets.skippedEffects")} · {summary.skipped_effects}</p>:null}
  {summary.pending_effects?<p>{t("styleAssets.pendingEffects")} · {summary.pending_effects}</p>:null}
  <p>{t("styleAssets.visualNotAssessed")}</p>
 </details>;
}
