import type { ConversationReceipt, ConversationTrace } from "@onepix/domain";
import { ReceiptTree } from "@onepix/dsh-integration/client";
import { useState } from "react";
import { useI18n } from "../../localization/LocaleProvider.js";

function Fields({ label, data }: { label: string; data: object }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{label}</summary>
    {open && <ReceiptTree data={data} label={label} expand={t("conversation.trace.expandField")}
      collapse={t("conversation.trace.collapseField")} />}
  </details>;
}

/** Use only the same bounded receipt returned by inspect, never the source event. */
export function TraceReceipt({ event }: {
  event: ConversationReceipt | ConversationTrace["boundaries"][number];
}) {
  const { t } = useI18n();
  const parameters: Record<string, unknown> = {};
  const result: Record<string, unknown> = {};
  const failure: Record<string, unknown> = {};
  if ("rate_limit" in event && event.rate_limit) failure.rate_limit = event.rate_limit;
  if (event.type === "creation.stage") {
    const { stage, document_revision, summary, collaboration } = event;
    if (event.interruption) failure.interruption = event.interruption;
    if (event.workspace_failure) failure.workspace_failure = event.workspace_failure;
    if (event.history_failure) failure.history_failure = event.history_failure;
    if (stage) Object.assign(parameters, { stage, document_revision });
    if (summary) {
      parameters.operation = summary.operation;
      if (summary.tool) parameters.tool = summary.tool;
      if (summary.context_budget) parameters.context_budget = summary.context_budget;
      for (const { kind, value } of summary.facts) {
        if (kind === "error") failure.error = value;
        else if (kind === "model_limit" || kind === "tool_limit" || kind === "input_tokens") parameters[kind] = value;
        else result[kind] = value;
      }
      if (summary.disposition) failure.disposition = summary.disposition;
    }
    if (collaboration) {
      const { role, round, ...report } = collaboration;
      Object.assign(parameters, { role, round });
      Object.assign(result, report);
    } else result.status = event.status;
  } else if (event.type === "assistant.failure") {
    Object.assign(failure, { code: event.code, stage: event.failure_stage, retryable: event.retryable });
  } else if (event.type === "system.notice" && event.code) {
    failure.code = event.code;
  } else if (event.type === "process.activity") {
    parameters.kind = event.kind;
    Object.assign(result, { status: event.status, item_count: event.item_count });
  } else if (event.type === "resource.activity") {
    result.actions = event.actions;
  }
  return <>
    {!!Object.keys(parameters).length && <Fields label={t("conversation.trace.parameters")} data={parameters} />}
    {!!Object.keys(result).length && <Fields label={t("conversation.trace.result")} data={result} />}
    {!!Object.keys(failure).length && <Fields label={t("conversation.trace.failure")} data={failure} />}
    <Fields label={t("conversation.trace.raw")} data={event} />
  </>;
}
