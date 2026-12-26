import { creationAssetReferenceKey, type AssetVersionRefV1 } from "@onepix/domain";
import { useMaterialReferenceLabels, type AgentMaterialPickerApi } from "./AgentMaterialPicker.js";
import type { ResourceDescriptor, ResourceRevisionRef, TaskAgentFileReference, TaskSourceSelections } from "@onepix/domain";
import { useCallback, useMemo, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { AgentComposerAttachment } from "./AgentComposerAttachments.js";
import { sourceIdentity } from "./task-source-composition.js";

export type TaskSourceLabelListener = (
  records: readonly ResourceDescriptor[],
  unavailable?: readonly ResourceRevisionRef[],
) => void;

interface ResourceLabel {
  readonly name?: string;
  readonly unavailable: boolean;
}

export function useMaterialAttachments(
  api: AgentMaterialPickerApi,
  selected: readonly AssetVersionRefV1[],
): AgentComposerAttachment[] {
  const labels = useMaterialReferenceLabels(api, selected);
  return selected.map(ref => {
    const id = creationAssetReferenceKey(ref);
    return { id, label: labels.get(id) ?? ref.asset_id, kind: "material" };
  });
}

export function useTaskSourceAttachments(
  selected: TaskSourceSelections,
  files?: readonly TaskAgentFileReference[],
) {
  const { t } = useI18n();
  const [labels, setLabels] = useState<ReadonlyMap<string, ResourceLabel>>(() => new Map());
  const onResourceLabels = useCallback<TaskSourceLabelListener>((records, unavailable = []) => {
    setLabels(current => {
      const next = new Map(current);
      for (const record of records) {
        const id = sourceIdentity(record.ref);
        const existing = next.get(id);
        if (existing?.name !== record.name || existing.unavailable) {
          next.set(id, { name: record.name, unavailable: false });
        }
      }
      for (const ref of unavailable) {
        const id = sourceIdentity(ref);
        const existing = next.get(id);
        if (!existing?.unavailable) next.set(id, { ...existing, unavailable: true });
      }
      return [...next].some(([id, label]) => current.get(id) !== label) ? next : current;
    });
  }, []);

  const items = useMemo<readonly AgentComposerAttachment[]>(() => {
    const attachments = new Set(selected.context_attachments?.map(sourceIdentity));
    const resourceAttachment = (
      reference: ResourceRevisionRef,
      kind: "context" | "knowledge" | "skill" | "style",
    ): AgentComposerAttachment => {
      const id = sourceIdentity(reference);
      const resourceLabel = labels.get(id);
      const label = resourceLabel?.name ?? reference.id;
      const picker = kind === "context" ? "knowledge" : kind;
      return {
        id,
        label: resourceLabel?.unavailable ? `${label} · ${t(`agent.${picker}Picker.unavailable`)}` : label,
        kind,
        removeLabel: t(`agent.${picker}Picker.remove`, { name: label }),
      };
    };

    return [
      ...(files ?? []).map(({ id, display_name: label, kind }): AgentComposerAttachment => ({
        id, label, kind: "file", fileKind: kind, isDirectory: kind === "directory", removeLabel: t("agent.files.remove", { name: label }),
      })),
      ...selected.knowledge.map(ref => resourceAttachment(ref, attachments.has(sourceIdentity(ref)) ? "context" : "knowledge")),
      ...selected.skills.map(ref => resourceAttachment(ref, "skill")),
      ...(selected.style?.preset ? [resourceAttachment(selected.style.preset, "style")] : []),
    ];
  }, [files, labels, selected, t]);

  return { items, onResourceLabels };
}

export function removeTaskSourceAttachments(
  selected: TaskSourceSelections,
  ids: readonly string[],
): TaskSourceSelections {
  const removed = new Set(ids);
  const keep = (ref: ResourceRevisionRef) => !removed.has(sourceIdentity(ref));
  return {
    ...selected,
    knowledge: selected.knowledge.filter(keep),
    skills: selected.skills.filter(keep),
    ...(selected.context_attachments ? { context_attachments: selected.context_attachments.filter(keep) } : {}),
    ...(selected.style?.preset && !keep(selected.style.preset) ? { style: { ...selected.style, preset: null } } : {}),
  };
}
