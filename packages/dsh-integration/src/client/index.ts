import type { ConversationNodeDefinition, ConversationViewDefinition, ConversationViewNode } from "@deepseek-ai/dsh-client-ui-conversation/client";
import { getClient } from "./modules.js";
import { createChat } from "./chat.js";
import { disposeConversationSlots } from "./composer-slots.js";
export * from "./management.js";
export { PreviewLightbox, PreviewZoomControls } from "./image-preview.js";
export { ReceiptTree } from "./receipt-tree.js";

export interface Workspace {
  readonly chat: ReturnType<typeof createChat>;
  messages<T extends { id: string; index: number }>(input: readonly T[]): readonly T[];
  dispose(): void;
}

const target = "onepix.timeline";
const event: ConversationNodeDefinition = {
  kind: "onepix.message", target,
  match(value) { return { id: value.data.id, role: "start" }; },
  start(_, { event }) { return event.data; },
  update(_, { event }) { return event.data; },
  buildViewNode({ key, kind, id, state }) { return { key, kind, id, data: state, target }; },
};
const view: ConversationViewDefinition = {
  target,
  create() {
    const rows = new Map<string, unknown>();
    const merge = (nodes: readonly ConversationViewNode[]) => {
      for (const node of nodes) rows.set(node.id, node.data);
      return [...rows.values()];
    };
    return {
      empty: [],
      replace({ nodes }) { rows.clear(); return merge(nodes); },
      apply({ upserts }) { return merge(upserts); },
    };
  },
};

/** One window owns the official plugin registrations. The video task JSON
 * remains authoritative when another project or conversation is selected. */
export function createWorkspace(): Workspace {
  const client = getClient();
  const { conversation } = client;
  let closed = false;
  let chat: Workspace["chat"] | undefined;
  return {
    get chat() {
      if (closed) throw Error("workspace_closed");
      return chat ??= createChat(client);
    },
    messages<T extends { id: string; index: number }>(input: readonly T[]) {
      if (closed) throw Error("workspace_closed");
      const assembler = new conversation.ConversationNodeAssembler(
        { entries: () => [event], fallbackEntry: () => undefined },
        { entries: () => [view] },
      );
      const seen = new Set<string>();
      const rows = input.filter(row => !seen.has(row.id) && seen.add(row.id));
      assembler.replaceWindow(rows.map(row => ({ event: { seq: row.index, type: event.kind, data: row } })), false);
      assembler.activateTarget(target);
      return assembler.snapshot(target) as readonly T[];
    },
    dispose() {
      if (closed) return;
      closed = true;
      disposeConversationSlots(client);
    },
  };
}
export { WorkspaceFileIcon, WorkspaceNavigation } from "./navigation.js";
export { ConversationComposer, type ConversationComposerProps } from "./composer.js";
export { StudioFrame, type StudioPanel } from "./frame.js";
export { TextDifference } from "./text-difference.js";
export { matchInputSource } from "./input-source.js";
