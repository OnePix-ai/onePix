import { createContext, useContext, type ReactNode } from "react";
import type { ComposerBarInjected, ComposerBarProps, SessionInput } from "@deepseek-ai/dsh-client-ui-conversation/client";
import type { SlotRegistry } from "@deepseek-ai/dsh-client-ui-renderer/client";
import type { PropsRenderFactories, PropsRenderSlots, RenderFactorySlot } from "@deepseek-ai/dsh-client-ui-slots/client";

type Content = { content: ReactNode };
declare module "@deepseek-ai/dsh-client-ui-slots/client" {
  interface SlotMap {
    "onepix.conversation": { kind: "single"; scope: "session" };
    "onepix.composer.left": { kind: "list"; scope: "session"; owner: Content };
    "onepix.composer.right": { kind: "list"; scope: "session"; owner: Content };
    "onepix.composer.attachments": { kind: "single"; scope: "session"; owner: Content };
  }
}

const controls = {
  "onepix.composer.left": { kind: "list", scope: "session" },
  "onepix.composer.right": { kind: "list", scope: "session" },
  "onepix.composer.attachments": { kind: "single", scope: "session" },
} as const;

export type ShellProps = { sessionId?: string; transcript?: ReactNode; children: ReactNode };
type Bar = Pick<ComposerBarProps, "keyboard" | "useInput"> & Pick<PropsRenderSlots<keyof typeof controls>, "renderSlot">;
export const Conversation = createContext<(ShellProps & { id: string; input: SessionInput }) | null>(null);
export const BarContext = createContext<(Bar & { input: SessionInput }) | null>(null);
export const MessageFactory = createContext<RenderFactorySlot | null>(null);

function Root({ SessionProvider, renderSlot }: PropsRenderSlots<"main" | "onepix.conversation">) {
  const scope = useContext(Conversation);
  if (!scope) return null;
  return <SessionProvider session={scope.id}>{renderSlot("onepix.conversation", {})}</SessionProvider>;
}

function Views({ renderFactorySlot }: PropsRenderFactories) {
  const scope = useContext(Conversation);
  return <MessageFactory.Provider value={renderFactorySlot}>{scope?.transcript}</MessageFactory.Provider>;
}

function EmbeddedConversation({ renderFactorySlot }: PropsRenderFactories) {
  return renderFactorySlot("conversation.content", {
    variant: "embedded", phase: "active", hero: false,
    // The embedded occurrence has no workspace picker. Workspace changes
    // are owned by the existing project navigation.
    onWorkspaceSelected: async () => {},
  }, { slots: { views: Views } });
}

function InputBar({ renderSlot, keyboard, useInput }: Bar) {
  const scope = useContext(Conversation);
  if (!scope || !keyboard?.editor) throw Error("conversation_editor_missing");
  return <BarContext.Provider value={{ renderSlot, keyboard, useInput, input: scope.input }}>
    {scope.children}
  </BarContext.Provider>;
}

function Contribution({ content }: Content) { return content; }

export function registerConversationSurface(
  slots: SlotRegistry, apply: () => (id: string | undefined) => ComposerBarInjected,
) {
  slots.register({ name: "root", children: {
    main: { kind: "keyed", scope: "root" },
    "onepix.conversation": { kind: "single", scope: "session" },
  } }, Root);
  const inject = apply();
  slots.register({ name: "onepix.conversation" }, EmbeddedConversation);
  slots.register({ name: "conversation.composer.bar", priority: -1, inject, children: controls }, InputBar);
  slots.register({ name: "onepix.composer.attachments" }, Contribution);
  slots.register({ name: "onepix.composer.left", id: "video" }, Contribution);
  slots.register({ name: "onepix.composer.right", id: "submit" }, Contribution);
}
