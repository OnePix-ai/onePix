import { useContext, useLayoutEffect, useRef, useState, type ClipboardEventHandler, type KeyboardEvent, type ReactNode, type RefObject } from "react";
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
  groupLabel?: string;
  classNames?: { card: string; body: string; actions: string };
  header?: ReactNode;
  attachments?: ReactNode;
  footer?: ReactNode;
  children?: ReactNode;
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
  const draft = useInput(state => state.draft) ?? "";
  const locked = props.disabled || !!props.running;
  const editable = !locked && !props.readOnly;
  const canSend = !locked && !props.hideAction && props.canSend && !!draft.trim();

  // React owns this element and its accessibility state. The per-session
  // Lexical editor owns its selection, undo history and text reconciliation.
  useLayoutEffect(() => {
    editor.setRootElement(element.current);
    return () => { editor.setRootElement(null); };
  }, [editor]);
  useLayoutEffect(() => { editor.setEditable(editable); }, [editor, editable]);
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

  return <div className={props.classNames?.card ?? "conversation-composer"} role="group" aria-label={props.groupLabel}
    data-composer-card="" data-running={props.running || undefined}>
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
            if (editable) props.onPaste?.(event);
            event.stopPropagation();
            if (event.defaultPrevented) return;
            const data = event.clipboardData;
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
