import type { ResourceDescriptor } from "@onepix/domain";
import type { ReactNode } from "react";
import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey, Translate } from "../../localization/core.js";

const labels = {
  validation: { unverified: "resourceSettings.validation.unverified", pending: "resourceSettings.validation.pending", passed: "resourceSettings.validation.passed", failed: "resourceSettings.validation.failed" },
  projection: { not_required: "resourceSettings.projection.not_required", pending: "resourceSettings.projection.pending", ready: "resourceSettings.projection.ready", failed: "resourceSettings.projection.failed" },
  origin: { system: "library.origin.packaged", user: "library.origin.human", agent: "library.origin.agentAdded" },
  basis: { explicit: "resourceSettings.basis.explicit", inferred: "resourceSettings.basis.inferred" },
  evidence: { user_message: "resourceSettings.evidence.user_message", user_edit: "resourceSettings.evidence.user_edit", inference: "resourceSettings.evidence.inference" },
  knowledgeOrigin: { imported_file: "resourceSettings.source.imported_file", url: "resourceSettings.source.url", file: "resourceSettings.source.file", media: "resourceSettings.source.media", authored: "resourceSettings.source.authored" },
  usage: { unknown: "resourceSettings.usage.unknown", restricted: "resourceSettings.usage.restricted", license_reference: "resourceSettings.usage.license_reference" },
  trial: { admitted: "resourceSettings.trial.admitted", running: "resourceSettings.trial.running", awaiting_evidence: "resourceSettings.trial.awaiting_evidence", passed: "resourceSettings.validation.passed", failed: "resourceSettings.validation.failed", closed: "resourceSettings.trial.closed", superseded: "resourceSettings.trial.superseded" },
  action: { running: "resourceSettings.trial.running", succeeded: "resourceSettings.action.succeeded", failed: "resourceSettings.validation.failed", unknown: "resourceSettings.action.unknown" },
} as const satisfies Record<string, Readonly<Record<string, MessageKey>>>;

export function resourceDetailLabel<Group extends keyof typeof labels>(t: Translate, group: Group, value: keyof typeof labels[Group]): string {
  return t(labels[group][value] as MessageKey);
}

// Match only diagnostics owned by the resource subsystem. Authored text and
// arbitrary provider messages must never be translated by substring matching.
const diagnostics: Readonly<Record<string, MessageKey>> = {
  "Template bundle storage verification failed": "resourceSettings.error.bundleVerification",
  protected_resource: "resourceSettings.error.protected_resource",
  scope_denied: "resourceSettings.error.scope_denied",
  revision_conflict: "resourceSettings.changed",
  validation_failed: "resourceSettings.error.validation_failed",
  dependency_conflict: "resourceSettings.error.dependency_conflict",
  not_found: "resourceSettings.error.not_found",
  operation_conflict: "resourceSettings.pending",
  cursor_invalid: "resourceSettings.error.cursor",
  cursor_expired: "resourceSettings.error.cursor",
  recovery_required: "resourceSettings.error.recovery_required",
  unsupported_capability: "resourceSettings.error.unsupported_capability",
};

export function ResourceDiagnostics({ issues }: { readonly issues: readonly string[] }) {
  const { t } = useI18n();
  return <>{issues.map((issue, index) => {
    const diagnostic = issue.replace(/^(?:Error|BundleStorageError): /u, "");
    const key = Object.hasOwn(diagnostics, diagnostic) ? diagnostics[diagnostic] : undefined;
    return key ? <div key={index}><p>{t(key)}</p><details><summary>{t("resourceSettings.diagnosticDetails")}</summary><p>{issue}</p></details></div> : <p key={index}>{issue}</p>;
  })}</>;
}

export function ResourceDetailStatus({ descriptor: base, originDetails, children }: { readonly descriptor: ResourceDescriptor; readonly originDetails?: string; readonly children?: ReactNode }) {
  const { t } = useI18n();
  return <div className="library-detail-state">
    <p>{t("resourceSettings.status", { revision: base.ref.revision, validation: resourceDetailLabel(t, "validation", base.status.validation.state), projection: resourceDetailLabel(t, "projection", base.status.projection.state) })}</p>
    {base.system_protected && base.status.effective_ref ? <p>{t("resourceSettings.builtinAvailable")}</p> : null}
    <p>{base.status.effective_ref ? t("resourceSettings.effective", { revision: base.status.effective_ref.revision }) : t("resourceSettings.candidate")}</p>
    <p>{t("resourceSettings.origin", { origin: resourceDetailLabel(t, "origin", base.origin) })}{originDetails}</p>
    {children}
    <ResourceDiagnostics issues={[...base.status.validation.issues, ...base.status.projection.issues]} />
  </div>;
}
