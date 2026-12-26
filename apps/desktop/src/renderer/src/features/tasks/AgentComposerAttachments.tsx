import type { TaskAgentFileReference } from "@onepix/domain";
import { BookOpen, Box, FileText, Film, Folder, Image, Music, Palette, Paperclip, Puzzle, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useI18n } from "../../localization/LocaleProvider.js";
import { readBlobDataUrl } from "../media/blob-data-url.js";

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
  readonly fileKind?: TaskAgentFileReference["kind"];
  readonly isDirectory?: boolean;
  readonly removeLabel?: string;
}

const fileIcons = { text: FileText, audio: Music, video: Film, image: Image, directory: Folder };
type PreviewKind = Exclude<TaskAgentFileReference["kind"], "directory">;
const textLimit = 256 * 1024;

function canPreview(file: File, kind: TaskAgentFileReference["kind"]): kind is PreviewKind {
  if (kind === "directory") return false;
  if (kind === "text") return /\.(md|markdown|txt|json|ya?ml|srt|vtt)$/iu.test(file.name);
  if (kind === "image") return /^image\/(png|jpeg|webp|gif|bmp|tiff|heif|heic)$/u.test(file.type);
  return !file.type || file.type === "application/octet-stream" || file.type.startsWith(kind + "/");
}

interface PreviewProps {
  file: File;
  kind: PreviewKind;
  label: string;
}

// Keep a batch of large stills from retaining a full base64 copy per chip.
async function thumbnailUrl(file: File) {
  if (file.size <= 512 * 1024) return readBlobDataUrl(file);
  const bitmap = await createImageBitmap(file, { resizeWidth: 64 });
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = Math.min(bitmap.height, 64);
    const context = canvas.getContext("2d");
    if (!context) return "";
    context.drawImage(bitmap, 0, (canvas.height - bitmap.height) / 2);
    return canvas.toDataURL("image/png");
  } finally {
    bitmap.close();
  }
}

function FileDialog({ file, kind, label, close }: PreviewProps & { close(): void }) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [src, setSrc] = useState<string>();
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => {
      element.querySelector<HTMLMediaElement>("audio, video")?.pause();
      element.close();
    };
  }, []);
  useEffect(() => {
    if (kind === "image" || kind === "text") {
      let active = true;
      const source = kind === "image" ? readBlobDataUrl(file) : file.slice(0, textLimit).text();
      void source.then(
        value => { if (active) setSrc(value); },
        () => { if (active) setFailed(true); },
      );
      return () => { active = false; };
    }
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file, kind]);
  const onError = () => setFailed(true);
  return createPortal(
    <dialog ref={dialog} className="project-file-preview-dialog composer-file-preview" aria-label={label}
      onCancel={event => { event.preventDefault(); close(); }}>
      <div className="project-file-preview-dialog-heading">
        <h2 title={label}>{label}</h2>
        <button type="button" className="icon-button" aria-label={t(kind === "image" ? "agent.images.close" : "common.close")}
          onClick={close}><X size={16}/></button>
      </div>
      <div className="project-file-preview-dialog-content">
        {failed ? <p role="status">{t("workspace.files.previewFailed")}</p>
          : src === undefined ? <p role="status">{t("workspace.files.previewLoading")}</p>
          : kind === "text" ? <>
            <pre className="project-file-text-preview">{src}</pre>
            {file.size > textLimit && <p>{t("assets.file.truncated")}</p>}
          </>
          : kind === "image" ? <img src={src} alt={label} onError={onError}/>
          : kind === "video" ? <video controls playsInline preload="metadata" aria-label={label} src={src} onError={onError}/>
          : <audio controls preload="metadata" aria-label={label} src={src} onError={onError}/>}
      </div>
    </dialog>,
    document.body,
  );
}

export function FilePreviewButton({ file, kind, label }: PreviewProps) {
  const { t } = useI18n();
  const [activeFile, setActiveFile] = useState<File>();
  const [thumbnail, setThumbnail] = useState<{ file: File; src: string }>();
  const image = thumbnail?.file === file ? thumbnail.src : undefined;
  useEffect(() => {
    if (kind !== "image") return;
    let active = true;
    const complete = (src: string) => { if (active) setThumbnail({ file, src }); };
    void thumbnailUrl(file).then(complete, () => complete(""));
    return () => { active = false; };
  }, [kind, file]);
  const Icon = fileIcons[kind];
  return <>
    <button type="button" className="composer-file-open" aria-label={t("agent.images.preview", {name: label})}
      aria-haspopup="dialog" onClick={() => setActiveFile(file)}>
      {image ? <img src={image} alt={label} draggable={false} onError={() => setThumbnail({ file, src: "" })}/> : <Icon aria-hidden size={14}/>}
      <span>{label}</span>
    </button>
    {activeFile === file && <FileDialog file={file} kind={kind} label={label} close={() => setActiveFile(undefined)}/>}
  </>;
}

export function AgentComposerAttachments({ items, disabled = false, onRemove, previewFiles }: {
  readonly items: readonly AgentComposerAttachment[];
  readonly disabled?: boolean;
  readonly onRemove: (ids: readonly string[]) => void;
  readonly previewFiles?: ReadonlyMap<string, File> | undefined;
}): React.JSX.Element | null {
  const { t } = useI18n();
  if (!items.length) return null;
  return (
    <div className="agent-composer-attachments" role="group" aria-label={t("agent.composer.attachments")}>
      {items.map(({ id, kind, fileKind, label, isDirectory, removeLabel }) => {
        const Icon = isDirectory ? Folder : fileKind ? fileIcons[fileKind] : attachmentIcons[kind];
        const file = kind === "file" && !isDirectory ? previewFiles?.get(id) : undefined;
        return (
          <span className="agent-skill-tag agent-composer-attachment" data-kind={kind} key={id} title={label}>
            {file && fileKind && canPreview(file, fileKind)
              ? <FilePreviewButton file={file} kind={fileKind} label={label} />
              : <><Icon aria-hidden="true" size={12} /><span>{label}</span></>}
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
