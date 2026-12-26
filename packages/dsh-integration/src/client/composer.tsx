import { useContext, useLayoutEffect, useRef, useState, type ClipboardEventHandler, type DragEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { getClient } from "./modules.js";
import { createConversationSlots } from "./composer-slots.js";
import { BarContext, Conversation, type ShellProps } from "./composer-surface.js";

export function ConversationShell(props: ShellProps) {
  const slots = createConversationSlots(getClient());
  const [binding, setBinding] = useState<ReturnType<typeof slots.open>>();
  useLayoutEffect(() => {
    let active = true;
    let scope: ReturnType<typeof slots.open> | undefined;
    const start = () => {
      if (!active) return;
      scope = slots.open(props.sessionId);
      setBinding(scope);
    };
    if (slots.isReady()) start();
    else void slots.ready.then(start);
    return () => { active = false; scope?.dispose(); };
  }, [slots, props.sessionId]);
  if (!binding || binding.taskId !== props.sessionId) return <div aria-busy="true" />;
  return <Conversation.Provider value={{ ...props, id: binding.id, input: binding.input }}>
    {slots.render()}
  </Conversation.Provider>;
}

export interface ConversationComposerProps {
  id: string;
  label: string;
  describedBy?: string;
  editorRef?: RefObject<HTMLElement | null>;
  value: string;
  placeholder: string;
  disabled: boolean;
  /** Keep a pending operation immutable while still allowing a retry. */
  readOnly?: boolean;
  canSend: boolean;
  actionLabel: string;
  beforeSend?: ReactNode;
  sendKey?: "enter" | "mod-enter";
  running?: boolean;
  hideAction?: boolean;
  onSend(): void;
  onStop?: () => void;
  onChange(text: string): void;
  onPaste?: ClipboardEventHandler;
  /** Synchronous host intake, before the browser clears the transfer's file list. */
  onFiles?: (files: readonly File[], directories: ReadonlySet<File>, source: "paste" | "drop") => void;
  groupLabel?: string;
  classNames?: { card: string; body: string; actions: string };
  header?: ReactNode;
  attachments?: ReactNode;
  footer?: ReactNode;
  children?: ReactNode;
}

function hasFiles(data: DataTransfer | null) {
  return !!data && (data.types?.includes("Files") || !!data.files?.length ||
    Array.from(data.items ?? []).some(item => item.kind === "file"));
}

// React capture also receives events from portalled pickers and previews.
function isCardTransfer(event: DragEvent<HTMLDivElement>) {
  return event.target instanceof Node && event.currentTarget.contains(event.target) && hasFiles(event.dataTransfer);
}

// The DSH document route targets the last active conversation and its default
// addFiles can insert host paths. Keep admission scoped to this composer and
// deliver browser objects to the host's attachment slot instead.
function receiveFiles(data: DataTransfer, source: "paste" | "drop", add: NonNullable<ConversationComposerProps["onFiles"]>) {
  const items = Array.from(data.items ?? []).filter(item => item.kind === "file");
  const files: File[] = [];
  const directories = new Set<File>();
  for (const [index, item] of items.entries()) {
    const file = item.getAsFile() ?? (data.files?.length === items.length ? data.files[index] : null);
    if (!file) continue;
    files.push(file);
    if (item.webkitGetAsEntry?.()?.isDirectory) directories.add(file);
  }
  if (!items.length) files.push(...Array.from(data.files ?? []));
  if (files.length) add(files, directories, source);
}

/** A new task has no transcript yet but uses the same registered input as a reply. */
export function ConversationComposer(props: ConversationComposerProps) {
  const bar = useContext(BarContext);
  return bar ? <Editor {...props} /> : <ConversationShell><Editor {...props} /></ConversationShell>;
}

function Editor(props: ConversationComposerProps) {
  const bar = useContext(BarContext);
  if (!bar?.keyboard) throw Error("conversation_editor_missing");
  const { input, keyboard, renderSlot, useInput } = bar;
  const { editor } = keyboard;
  const { Button, IconSendOutlineMedium, IconStopFillRegular } = getClient().primitives;
  const element = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  const [composing, setComposing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const draft = useInput(state => state.draft) ?? "";
  const locked = props.disabled || !!props.running;
  const editable = !locked && !props.readOnly;
  const canAttach = editable && !!props.onFiles;
  const canSend = !locked && !props.hideAction && props.canSend && !!draft.trim();

  // React owns this element and its accessibility state. The per-session
  // Lexical editor owns its selection, undo history and text reconciliation.
  useLayoutEffect(() => {
    editor.setRootElement(element.current);
    return () => { editor.setRootElement(null); };
  }, [editor]);
  useLayoutEffect(() => { editor.setEditable(editable); }, [editor, editable]);
  useLayoutEffect(() => { if (!canAttach) setDragging(false); }, [canAttach]);
  useLayoutEffect(() => {
    const ref = props.editorRef;
    if (!ref) return;
    ref.current = element.current;
    return () => { ref.current = null; };
  }, [props.editorRef]);
  useLayoutEffect(() => { latest.current = props; });
  useLayoutEffect(() => {
    if (input.state.getSnapshot().draft !== props.value) input.setDraft(props.value);
  }, [input, props.value]);
  useLayoutEffect(() => input.state.subscribe(() => {
    const text = input.state.getSnapshot().draft;
    if (text !== latest.current.value) latest.current.onChange(text);
  }), [input]);

  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Enter") return;
    const modified = event.ctrlKey || event.metaKey;
    if (composing || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
        event.altKey || (modified && props.sendKey !== "mod-enter")) {
      event.stopPropagation();
      return;
    }
    // Leave Shift+Enter to the editor's built-in line-break command.
    if (editable && (event.shiftKey || (props.sendKey === "mod-enter" && !modified))) return;
    event.stopPropagation();
    event.preventDefault();
    if (editable && canSend && !event.repeat) props.onSend();
  }

  function dragFiles(event: DragEvent<HTMLDivElement>) {
    if (!isCardTransfer(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = canAttach ? "copy" : "none";
    setDragging(canAttach);
  }

  return <div className={props.classNames?.card ?? "conversation-composer"} role="group" aria-label={props.groupLabel}
    data-composer-card="" data-running={props.running || undefined}
    data-onepix-file-target={canAttach || undefined} data-file-drag={(canAttach && dragging) || undefined}
    onDragEnterCapture={dragFiles} onDragOverCapture={dragFiles}
    onDragLeaveCapture={event => {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
      setDragging(false);
    }}
    onDropCapture={event => {
      setDragging(false);
      if (!isCardTransfer(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (editable && props.onFiles) receiveFiles(event.dataTransfer, "drop", props.onFiles);
    }}>
    <div className={props.classNames?.body}>
      {props.header}
      <div className="conversation-draft">
        <div ref={element} className="conversation-draft-editor" data-composer-input=""
          id={props.id} role="textbox" aria-multiline="true" aria-label={props.label}
          aria-placeholder={props.placeholder} aria-describedby={props.describedBy}
          aria-disabled={locked || undefined} aria-readonly={props.readOnly || undefined}
          contentEditable={editable} suppressContentEditableWarning
          onCompositionStartCapture={() => setComposing(true)}
          onCompositionEndCapture={() => setComposing(false)}
          onKeyDownCapture={onKey}
          onPasteCapture={event => {
            event.stopPropagation();
            const data = event.clipboardData;
            if (props.onFiles && hasFiles(data)) {
              event.preventDefault();
              if (editable) receiveFiles(data, "paste", props.onFiles);
              return;
            }
            if (editable) props.onPaste?.(event);
            if (event.defaultPrevented) return;
            const text = data?.getData?.("text/plain");
            if (!editable || text || data?.types?.length || data?.files?.length) event.preventDefault();
            if (editable && text) keyboard.paste(text);
          }}
        />
        {!draft && !composing && <div className="conversation-draft-placeholder" aria-hidden>{props.placeholder}</div>}
      </div>
      {renderSlot("onepix.composer.attachments", { content: props.attachments })}
      {props.footer}
    </div>
    <div className={props.classNames?.actions}>
      {renderSlot("onepix.composer.left", { content: props.children })}
      {renderSlot("onepix.composer.right", { content: !props.hideAction && (
        <div className="conversation-submit-group">
        {editable && props.beforeSend}
        <Button className="conversation-submit" variant="primary" aria-label={props.actionLabel}
          aria-busy={props.running && !props.onStop || undefined} title={props.actionLabel}
          disabled={props.running ? !props.onStop : !canSend}
          onClick={props.running ? props.onStop : props.onSend}
          icon={props.running ? <IconStopFillRegular size={16} /> : <IconSendOutlineMedium size={18} />} />
        </div>
      ) })}
    </div>
  </div>;
}
