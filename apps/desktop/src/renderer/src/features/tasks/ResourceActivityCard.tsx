import type { ManagedReference, ResourceActivity } from "@onepix/domain";
import { useI18n } from "../../localization/LocaleProvider.js";

/** Receipt identity and state originate in the host journal, never assistant Markdown. */
export function ResourceActivityCard({ activity, onOpen, onRestore, busy = false }: {
  readonly activity: ResourceActivity;
  readonly onOpen?: ((reference: ManagedReference) => void) | undefined;
  readonly onRestore?: ((activity: ResourceActivity) => void) | undefined;
  readonly busy?: boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  const reference = activity.reference, ref = reference.ref;
  const kind = reference.kind === "asset" ? "media" : reference.ref.kind;
  const id = reference.kind === "asset" ? reference.ref.asset_id : reference.ref.id;
  const revision = ref.revision;
  const before=activity.previous?.ref;
  return <section className="creation-stage-card resource-activity-card" data-resource-state={activity.state}>
    <div className="resource-activity-heading"><strong>{t(`resourceActivity.kind.${kind}`)} · {activity.name??id}</strong><span>{t(`resourceActivity.state.${activity.state === "read" && activity.coverage === "partial" ? "partial" : activity.state}`)}</span></div>
    {activity.replayed?<small>{t("resourceActivity.replayed")}</small>:null}
    <small>{t(ref.scope.kind === "global" ? "library.scope.global" : "resourceActivity.project")} · {before?`@${before.revision} → `:""}@{revision}{ref.scope.kind === "project" ? ` · ${ref.scope.project_id}` : ""}</small>
    <div className="resource-activity-status">
      <span>{t(`resourceActivity.action.${activity.action}`)}</span>
      {activity.enabled===undefined?null:<span>{t(activity.enabled?"resourceActivity.enabled":"resourceActivity.disabled")}</span>}
      {activity.structural_validation?<span>{t(`resourceActivity.structure.${activity.structural_validation}`)}</span>:null}
      {activity.evaluation?<span>{t("resourceActivity.evaluationNotRun")}</span>:null}
      {activity.validation ? <span>{t(`resourceActivity.validation.${activity.validation}`)}</span> : null}
      {activity.projection ? <span>{t(`resourceActivity.projection.${activity.projection}`)}</span> : null}
      <span>{t(activity.applied ? "resourceActivity.applied" : "resourceActivity.notApplied")}</span>
    </div>
    <details><summary>{t("resourceActivity.exactReference")}</summary><code>{id}</code><code>{ref.digest}</code><small>{activity.command_id} · {activity.operation_id}</small></details>
    <div className="resource-activity-actions">
      {onOpen ? <button className="secondary-button" type="button" onClick={() => onOpen(reference)}>{t(reference.kind === "asset" ? "resourceActivity.openAssets" : "resourceActivity.open")}</button> : null}
      {activity.state === "archived" && onRestore ? <button className="secondary-button" disabled={busy} type="button" onClick={() => onRestore(activity)}>{t("resourceSettings.restore")}</button> : null}
    </div>
  </section>;
}
