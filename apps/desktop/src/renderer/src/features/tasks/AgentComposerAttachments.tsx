import { BookOpen, Box, FileText, Folder, Palette, Paperclip, Puzzle, X } from "lucide-react";

import { useI18n } from "../../localization/LocaleProvider.js";

const attachmentIcons = {
  file: FileText,
  material: Box,
  context: Paperclip,
  knowledge: BookOpen,
  skill: Puzzle,
  style: Palette,
};

export interface AgentComposerAttachment {
  readonly id: string;
  readonly label: string;
  readonly kind: keyof typeof attachmentIcons;
  readonly isDirectory?: boolean;
  readonly removeLabel?: string;
}

export function AgentComposerAttachments({ items, disabled = false, onRemove }: {
  readonly items: readonly AgentComposerAttachment[];
  readonly disabled?: boolean;
  readonly onRemove: (ids: readonly string[]) => void;
}): React.JSX.Element | null {
  const { t } = useI18n();
  if (!items.length) return null;
  return (
    <div className="agent-composer-attachments" role="group" aria-label={t("agent.composer.attachments")}>
      {items.map(({ id, kind, label, isDirectory, removeLabel }) => {
        const Icon = isDirectory ? Folder : attachmentIcons[kind];
        return (
          <span className="agent-skill-tag agent-composer-attachment" data-kind={kind} key={id} title={label}>
            <Icon aria-hidden="true" size={12} />
            <span>{label}</span>
            <button className="icon-button" type="button" disabled={disabled}
              aria-label={removeLabel ?? t("agent.files.remove", { name: label })}
              onClick={() => onRemove([id])}>
              <X aria-hidden="true" size={12} />
            </button>
          </span>
        );
      })}
    </div>
  );
}
