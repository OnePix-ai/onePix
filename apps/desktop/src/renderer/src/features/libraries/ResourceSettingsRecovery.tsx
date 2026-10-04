import { useEffect, useRef, useState } from "react";
import type { SettingsResourceAction, SettingsResourceValue } from "@onepix/contracts";
import type { ResourceRevisionRef, ResourceScope } from "@onepix/domain";
import { useI18n } from "../../localization/LocaleProvider.js";
import { settingsCall, type ResourceSettingsProps } from "./ResourceSettingsData.js";
type RecoveryPage = Extract<SettingsResourceValue, {
  kind: "recovery_list";
}>;
export function ResourceSettingsRecovery({
  api,
  kind,
  scope,
  collection,
  busy,
  mutate
}: {
  api: ResourceSettingsProps["api"];
  kind: "memory" | "knowledge" | "skill" | "style";
  scope: ResourceScope;
  collection?: ResourceRevisionRef | undefined;
  busy: boolean;
  mutate: (scope: ResourceScope, action: SettingsResourceAction) => Promise<boolean>;
}) {
  const {
    t
  } = useI18n();
  const [page, setPage] = useState<RecoveryPage>();
  const [source, setSource] = useState<RecoveryPage["items"][number]>();
  const [text, setText] = useState("");
  const [newId, setNewId] = useState("");
  const [error, setError] = useState<string>();
  const epoch = useRef(0);
  const inspection = useRef(0);
  const [readySource, setReadySource] = useState<string>();
  const scopeKey = JSON.stringify(scope);
  useEffect(() => {
    epoch.current++;
    inspection.current++;
    setReadySource(undefined);
    setPage(undefined);
    setSource(undefined);
    setText("");
    setError(undefined);
  }, [api, scopeKey]);
  const load = async (offset = 0) => {
    const generation = epoch.current;
    try {
      const value = await settingsCall(api, scope, {
        kind: "recovery_list",
        resource_kind: kind,
        offset
      });
      if (generation === epoch.current && value.kind === "recovery_list") setPage(value);
    } catch (failure) {
      if (generation === epoch.current) setError(String(failure));
    }
  };
  const inspect = async (item: RecoveryPage["items"][number]) => {
    const generation = epoch.current,
      selection = ++inspection.current;
    const sourceKey = JSON.stringify([item.id, item.revision, item.digest]);
    setReadySource(undefined);
    setError(undefined);
    setSource(item);
    setNewId(`recovered.${item.id}`.slice(0, 128));
    setText("");
    try {
      let content = "",
        offset = 0;
      for (let count = 0; count < 128; count++) {
        const value = await settingsCall(api, scope, {
          kind: "recovery_read",
          resource_kind: kind,
          source_id: item.id,
          source_revision: item.revision,
          source_digest: item.digest,
          offset
        });
        if (generation !== epoch.current || selection !== inspection.current) return;
        if (value.kind !== "recovery_read") throw Error("recovery_required");
        content += value.page.text;
        if (value.page.next_offset === undefined) {
          setText(content);
          setReadySource(sourceKey);
          return;
        }
        if (value.page.next_offset <= offset) throw Error("cursor_invalid");
        offset = value.page.next_offset;
      }
      throw Error("recovery_required");
    } catch (failure) {
      if (generation === epoch.current && selection === inspection.current) setError(String(failure));
    }
  };
  return <details className="library-detail-state"><summary onClick={() => {
      if (!page) void load();
    }}>{t("resourceSettings.recovery")}</summary><p>{t("resourceSettings.recoveryNotice")}</p>{kind==="skill"||kind==="style"?<p>{t("resourceSettings.preservedManual")}</p>:null}{error ? <p role="alert">{error}</p> : null}{page?.items.map(item => <button type="button" key={item.digest} onClick={() => void inspect(item)}>{item.name} · {item.kind} · {item.origin} @{item.revision}</button>)}{page?.next_offset !== undefined ? <button type="button" onClick={() => void load(page.next_offset)}>{t("resourceSettings.next")}</button> : null}{source ? <div><pre>{text}</pre>{kind==="skill"||kind==="style"?null:<><label>{t("resourceSettings.cloneId")}<input value={newId} onChange={event => setNewId(event.currentTarget.value)} /></label><button type="button" disabled={busy || readySource !== JSON.stringify([source.id, source.revision, source.digest]) || !text || !newId || source.kind === "knowledge-document" && !collection} onClick={() => void mutate(scope, {
        kind: "recover",
        resource_kind: kind,
        id: newId,
        source_id: source.id,
        source_revision: source.revision,
        source_digest: source.digest,
        ...(collection ? {
          collection: {
            ...collection,
            kind: "knowledge"
          }
        } : {})
      })}>{t("resourceSettings.recoverCopy")}</button></>}</div> : null}</details>;
}
