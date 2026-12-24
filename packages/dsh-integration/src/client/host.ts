import { createElement, useSyncExternalStore, type ReactNode } from "react";
import { Context } from "@deepseek-ai/cordis";
import { createSnapshotStore, type SnapshotStore } from "@deepseek-ai/dsh-client-store";
import type { SlotScopeAdapter, Translate } from "@deepseek-ai/dsh-client-ui-slots/client";
import { getClient, getThemeContext, syncTheme } from "./modules.js";

type Dictionary = Record<string, Record<string, string>>;

function createLocale(initial: string) {
  const dictionaries = new Map<string, Dictionary>();
  const version = createSnapshotStore({ revision: 0 });
  const changed = () => version.update(state => { state.revision++; });
  let language = initial;
  return {
    getSnapshot: version.getSnapshot,
    subscribe: version.subscribe,
    setLocale(locale: string) {
      if (language === locale) return;
      language = locale;
      changed();
    },
    register(namespace: string, words: Dictionary) {
      dictionaries.set(namespace, words);
      changed();
      return () => {
        if (dictionaries.get(namespace) !== words) return;
        dictionaries.delete(namespace);
        changed();
      };
    },
    bind(namespace: string): Translate {
      return (key, params) => {
        const words = dictionaries.get(namespace);
        const text = words?.[language.startsWith("zh") ? "zh" : "en"]?.[key] ?? words?.en?.[key] ?? key;
        return params ? text.replace(/\{(\w+)\}/gu, (part, name: string) => String(params[name] ?? part)) : text;
      };
    },
  };
}

export type SlotHost = Context & { readonly locale: ReturnType<typeof createLocale> };

// DSH isolates a failed registration and leaves an empty outlet in its place.
// Surface that state to the enclosing recovery boundary without forwarding
// exception text or task data. Register before the first commit so an initial
// mount failure is observable even before React starts its subscription.
const failures = new WeakMap<SlotHost, SnapshotStore<boolean>>();
function SlotTree({ failed, children }: { failed: SnapshotStore<boolean>; children?: ReactNode }) {
  if (useSyncExternalStore(failed.subscribe, failed.getSnapshot)) {
    throw Error("workspace_plugin_failed");
  }
  return children;
}
export function renderSlotTree(ctx: SlotHost) {
  const failed = failures.get(ctx);
  if (!failed) throw Error("workspace_host_unavailable");
  return createElement(SlotTree, { failed }, ctx.slots.renderSlot("root", {}));
}

// The renderer always mounts its session-maybe provider, including in a
// standalone Settings tree. Only a conversation host supplies a live session.
function noSelection(): SlotScopeAdapter {
  const current = createSnapshotStore({ key: undefined, hooks: {}, keyedHooks: {}, props: {} });
  return { current, bindingSource: () => current, renderArea: (_, props) => props.empty?.() };
}

/** Each isolated slot tree owns its registrations until its Cordis fiber is disposed. */
export function createSlotHost(locale = document.documentElement.lang, session = noSelection()): SlotHost {
  const ctx = new Context() as SlotHost;
  try {
    getClient().renderer.apply(ctx);
    const failed = createSnapshotStore(false);
    failures.set(ctx, failed);
    ctx.effect(() => ctx.slots.onEntryError(() => failed.set(true)));
    const face = createLocale(locale);
    ctx.provide("locale", face);
    ctx.slots.installLocale(face);
    ctx.slots.installScope("session", session);
    return ctx;
  } catch (error) {
    void ctx.fiber.dispose();
    throw error;
  }
}

// DSH infers both native keyboard support and title-bar geometry from the same
// attribute. onePix uses its own preload, so only the layout should see it.
// The shortcuts constructor chooses its adapter synchronously on each mount.
function installWindowShortcuts(ctx: SlotHost) {
  const Shortcuts = getClient().shortcuts;
  const { dataset } = document.documentElement;
  const platform = dataset.platform;
  if (platform !== undefined) delete dataset.platform;
  try {
    new Shortcuts(ctx, { stopSequenceMs: { get: () => undefined } });
  } finally {
    if (platform !== undefined) dataset.platform = platform;
  }
}

/** Reuse the window's theme, keyboard handling and React root. The layout
 * receives no remote sessions, account or access to the desktop bridge. */
export function createHost(locale?: string): SlotHost {
  const ctx = createSlotHost(locale);
  try {
    const shared = getThemeContext();
    ctx.provide("theme", shared.theme);
    ctx.effect(() => shared.on("theme/change", snapshot => ctx.emit("theme/change", snapshot)));
    installWindowShortcuts(ctx);
    ctx.slots.provideRoot({
      hooks: {
        sessions: createSnapshotStore({ byId: {} }),
        theme: {
          getSnapshot: () => shared.theme.getTheme(),
          subscribe: listener => ctx.on("theme/change", listener),
        },
      },
    });
    // The upstream first-open default gives 45% to the right rail. Seed its
    // own width preference once, before layout claims the persistent store.
    // Future changes and all drag handling belong exclusively to AppFrame.
    const widths = createSnapshotStore<unknown>(null, { persist: { name: "dsh.layout.widths" } });
    if (widths.getSnapshot() === null) widths.set({ sidebar: 280, rightbar: 328 });
    getClient().layout.apply(ctx);
    return ctx;
  } catch (error) {
    void ctx.fiber.dispose();
    throw error;
  }
}

export function updateHost(ctx: SlotHost, preferences: { locale?: string; theme?: "light" | "dark" }): void {
  if (preferences.locale !== undefined) ctx.locale.setLocale(preferences.locale);
  if (preferences.theme !== undefined) syncTheme(preferences.theme);
}
