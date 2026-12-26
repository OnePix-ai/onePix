import { useContext, useState, type ReactNode } from "react";
import type { Client } from "./modules.js";
import { ConversationShell } from "./composer.js";
import { MessageFactory } from "./composer-surface.js";

type Content = { readonly children: ReactNode };
type Tone = "done" | "warning" | "ongoing" | "error" | "idle";

const labels = {
  en: { code: { copyLabel: "Copy code", copiedLabel: "Copied" }, footnotes: "Footnotes" },
  zh: { code: { copyLabel: "复制代码", copiedLabel: "已复制" }, footnotes: "脚注" },
};

export function createChat(client: Client) {
  const { AnimatedRows, UserMessageBubble, UserTextRun, DisclosureRow, MarkdownText, StateDot } = client.primitives;
  function Rows({ keys, sessionId, children }: Content & { keys: readonly string[]; sessionId: string }) {
    return <div className="conversation-row-list">
      <AnimatedRows ready rowKeys={keys} resetKey={sessionId} className="conversation-rows">{children}</AnimatedRows>
    </div>;
  }

  function User({ text, children }: { text: string; children?: ReactNode }) {
    const renderFactory = useContext(MessageFactory);
    return <UserMessageBubble className="agent-message-bubble">
      {renderFactory ? renderFactory("conversation.user.text", { text, facts: {}, interactive: true }) : <UserTextRun text={text} />}
      {children}
    </UserMessageBubble>;
  }

  function Reply({ text, streaming = false, locale = "zh-CN", protectedContent }: {
    text: string; streaming?: boolean; locale: string; protectedContent: ReactNode;
  }) {
    // The upstream Markdown renderer enables image loading and links. Only
    // the local non-navigable renderer may process link-bearing source.
    if (/[\[<@]|(?:https?|ftp):|www\./iu.test(text)) return <>{protectedContent}</>;
    return <div className="assistant-markdown">
      <MarkdownText text={text} labels={locale.startsWith("zh") ? labels.zh : labels.en}
        streaming={streaming} textInteractionSource omitHtml />
    </div>;
  }

  function Disclosure({ title, running = false, initiallyOpen, state, className, children }: Content & {
    title: string; running?: boolean; initiallyOpen?: boolean; state: Tone; className: string;
  }) {
    // A persistent row keeps the user's choice as its status changes.
    // Other rows keep a manual decision local to their live/settled phase.
    const [choice, setChoice] = useState<{ running: boolean; open: boolean }>();
    const open = initiallyOpen === undefined ? (choice?.running === running ? choice.open : running) : choice?.open ?? initiallyOpen;
    return <DisclosureRow className={className} rowClassName="conversation-disclosure" icon={<StateDot state={state} />} title={title}
      running={running} open={open} expandable expandOnRowClick onToggle={() => setChoice({ running, open: !open })}>
      {children}
    </DisclosureRow>;
  }

  function Tool({ title, state, children }: Content & { title: string; state: Tone }) {
    return <DisclosureRow rowClassName="conversation-disclosure" icon={<StateDot state={state} />} title={title}
      titleClassName="conversation-tool-title" running={state === "ongoing"}
      open expandable={false} onToggle={() => {}}>
      <div className="conversation-tool-details">{children}</div>
    </DisclosureRow>;
  }

  const {
    Button, Tag, useClipboardCopy, IconCheckOutlineRegular: Copied, IconCopyOutlineRegular: Copy,
    IconGaugeOutlineRegular: Gauge, IconInspectOutlineRegular: Inspect, IconDatabaseOutlineRegular: Database,
  } = client.primitives;
  return { Shell: ConversationShell, Rows, User, Reply, Tool, Disclosure, Indicator: StateDot, Button, Tag,
    useClipboardCopy, Copied, Copy, Gauge, Inspect, Database };
}
