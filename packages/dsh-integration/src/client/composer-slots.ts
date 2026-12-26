import { Context } from "@deepseek-ai/cordis";
import { createSnapshotStore, type ObservableSnapshot } from "@deepseek-ai/dsh-client-store";
import type { ComposerBarInjected, SessionInput } from "@deepseek-ai/dsh-client-ui-conversation/client";
import type { ScopedStandardSourceBinding, StandardSourceBinding } from "@deepseek-ai/dsh-client-ui-slots/client";
import { createSlotHost, renderSlotTree } from "./host.js";
import type { Client } from "./modules.js";
import { registerConversationSurface } from "./composer-surface.js";

declare module "@deepseek-ai/dsh-client-ui-slots/client" {
  interface SlotScopeTargetMap { session: string }
}

const hosts = new WeakMap<Client, ReturnType<typeof mount>>();
let nextEditor = 0;

export function createConversationSlots(client: Client) {
  const existing = hosts.get(client);
  if (existing) return existing;
  const host = mount(client);
  hosts.set(client, host);
  return host;
}

export function disposeConversationSlots(client: Client) {
  hosts.get(client)?.dispose();
  hosts.delete(client);
}

function editorBinding(sessionId: string) {
  const ctx = new Context();
  const emptyProjection = createSnapshotStore(undefined);
  const session = {
    ...createSnapshotStore({ sessionId, removed: false, running: false, subagent: null, pendingSubmissions: [] }),
    sessionId,
    projections: { faceOf: () => emptyProjection },
  };
  return { ctx, sessionId, session };
}

type EditorBinding = ReturnType<typeof editorBinding>;
type SessionSources = Pick<StandardSourceBinding, "hooks" | "props">;

// Only the displayed occurrence borrows a DSH input session. Its identity is
// never used as the durable task key or as an authority to send a prompt.
function mount(client: Client) {
  const scopes = new Map<string, EditorBinding>();
  const sources = new Map<string, ObservableSnapshot<StandardSourceBinding>>();
  const absent = createSnapshotStore<StandardSourceBinding>({ key: undefined, hooks: {}, keyedHooks: {}, props: {} });
  const root = createSlotHost(document.documentElement.lang, {
    current: absent,
    bindingSource: id => (id && sources.get(id)) || absent,
    renderArea: (binding, area) => binding.key === undefined ? area.empty?.() : area.children,
  });
  const retained = createSnapshotStore({ retainedFacets: {} });
  const list = createSnapshotStore({ byId: {} });
  let resolveSources: ((binding: EditorBinding) => SessionSources) | undefined;
  root.provide("sessions", {
    binding: (id: string) => scopes.get(id),
    sessionOf: (ctx: Context) => Array.from(scopes.values()).find(binding => binding.ctx === ctx)?.session,
    scope: (id: string) => scopes.get(id)?.ctx,
    retainInfo: () => retained,
    list,
  });
  root.provide("configForms", {
    get: () => undefined,
    developerTools: { enabled: createSnapshotStore(false) },
  });
  root.provide("uiSession", {
    provide(descriptor: { resolve(binding: EditorBinding): SessionSources }) {
      resolveSources = descriptor.resolve;
    },
  });
  root.slots.provideRoot({ hooks: {
    sessions: list,
    sessionStatus: createSnapshotStore(new Map()),
    workspaces: createSnapshotStore({ items: [], phase: "ready" }),
  } });
  try {
    registerConversationSurface(root.slots, () => {
      client.conversation.apply(root, { maxConcurrentFileUploads: createSnapshotStore(undefined) });
      client.secrets.apply(root);
      // The registered bar supplies a scope-addressed editor. Keep the
      // entire inject face with the renderer, including its hook sources.
      const inject: unknown = root.slots.entriesOfSlot("conversation.composer.bar")[0]?.inject;
      if (typeof inject !== "function") throw Error("conversation_composer_missing");
      return inject as (id: string | undefined) => ComposerBarInjected;
    });
    const ready = new Promise<void>(resolve => { root.inject(["conversation"], () => resolve()); });
    return {
      ready, isReady: () => root.get("conversation") !== undefined,
      render: () => renderSlotTree(root),
      open(taskId?: string) {
        const id = "editor-" + (++nextEditor);
        const binding = editorBinding(id);
        scopes.set(id, binding);
        const dispose = () => {
          sources.delete(id);
          if (scopes.delete(id)) void binding.ctx.fiber.dispose();
        };
        try {
          const conversation = root.get("conversation");
          if (!conversation || !resolveSources) throw Error("conversation_input_missing");
          binding.ctx.provide("conversation", conversation);
          const input: SessionInput = conversation.input.for(binding.ctx);
          const { hooks, props } = resolveSources(binding);
          const source: ScopedStandardSourceBinding = {
            ctx: binding.ctx,
            key: id,
            hooks: { session: binding.session, ...hooks },
            keyedHooks: { projection: binding.session.projections.faceOf },
            props: { sessionId: taskId ?? id, ...props },
          };
          root.slots.bindStoreScope(source);
          sources.set(id, createSnapshotStore(source));
          return { id, taskId, input, dispose };
        } catch (error) { dispose(); throw error; }
      },
      dispose,
    };
  } catch (error) { dispose(); throw error; }
  function dispose() {
    for (const scope of scopes.values()) void scope.ctx.fiber.dispose();
    scopes.clear();
    sources.clear();
    void root.fiber.dispose();
  }
}
