import type { ThemeSettings } from "@deepseek-ai/dsh-client-ui-theme/client";
import * as react from "react";
import * as domClient from "react-dom/client";
import * as dom from "react-dom";
import * as jsx from "react/jsx-runtime";
import * as zod from "zod";
import * as cordis from "@deepseek-ai/cordis";
import * as store from "@deepseek-ai/dsh-client-store";
import { finishRegistration, packages } from "./registration.js";
import "@deepseek-ai/dsh-client-ui-slots/client";
import "@deepseek-ai/dsh-client-shortcuts/client";
import "@deepseek-ai/dsh-client-ui-primitives/client";
import "@deepseek-ai/dsh-client-ui-conversation/client";
import "@deepseek-ai/dsh-client-ui-input-trigger/client";
import "@deepseek-ai/dsh-client-ui-secret-mask/client";
import "@deepseek-ai/dsh-client-ui-settings-general/client";
import "@deepseek-ai/dsh-client-ui-theme/client";
import "@deepseek-ai/dsh-client-ui-renderer/client";
import "@deepseek-ai/dsh-client-ui-layout/client";
import "@deepseek-ai/dsh-client-ui-sidebar/client";

export type Client = {
  shortcuts: typeof import("@deepseek-ai/dsh-client-shortcuts/client").default;
  renderer: typeof import("@deepseek-ai/dsh-client-ui-renderer/client");
  layout: typeof import("@deepseek-ai/dsh-client-ui-layout/client");
  sidebar: typeof import("@deepseek-ai/dsh-client-ui-sidebar/client");
  theme: typeof import("@deepseek-ai/dsh-client-ui-theme/client");
  slots: typeof import("@deepseek-ai/dsh-client-ui-slots/client");
  primitives: typeof import("@deepseek-ai/dsh-client-ui-primitives/client");
  conversation: typeof import("@deepseek-ai/dsh-client-ui-conversation/client");
  triggers: typeof import("@deepseek-ai/dsh-client-ui-input-trigger/client");
  secrets: typeof import("@deepseek-ai/dsh-client-ui-secret-mask/client");
  settings: typeof import("@deepseek-ai/dsh-client-ui-settings-general/client");
};

const registry = finishRegistration();
const values = new Map<string, unknown>([
  ["react", react], ["react-dom", dom], ["react-dom/client", domClient], ["react/jsx-runtime", jsx], ["zod", zod],
  ["@deepseek-ai/cordis", cordis], ["@deepseek-ai/dsh-client-store", store],
]);
function resolve(key: string): unknown {
  if (values.has(key)) return values.get(key);
  const entry = registry.get(key);
  if (!entry) throw Error("client_module_unavailable: " + key);
  const result = entry.factory(name => resolve(name.startsWith("./") ? entry.id + name.slice(1) : name));
  values.set(key, result);
  return result;
}

// CSS modules and their generated class names come from the very same local
// bundle. Exclude third-party font distributions that need an asset server.
function installStyles() {
  const styles: string[] = [];
  for (const module of registry.values()) {
    for (const [file, sheet] of Object.entries(module.meta?.().stylesheets ?? {})) {
      const palette = module.id === packages.theme && ["src/styles/base.css", "src/styles/design-platform.css", "src/styles/shiki.css"].includes(file);
      if (!palette && (!file.startsWith("src/client/") || !file.endsWith(".css"))) continue;
      const css = sheet.text({});
      if (/@import\b|url\(\s*["']?(?!data:image\/svg\+xml)[a-z]+:/iu.test(css)) {
        throw Error("client_external_stylesheet");
      }
      styles.push(css);
    }
  }
  // Map the public palette here so no production panel knows vendor tokens.
  styles.push(`body {
    --workspace-message: var(--dsw-specific-bubble);
    --workspace-canvas: var(--dsw-alias-bg-base);
    --workspace-surface: var(--dsw-alias-bg-layer-1);
    --workspace-subtle: var(--dsw-alias-bg-module-platform);
    --workspace-ink: var(--dsw-alias-label-primary);
    --workspace-muted: var(--dsw-alias-label-secondary);
  }`);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(styles.join("\n"));
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

let instance: Client | undefined;
export function getClient(): Client {
  if (instance) return instance;
  const client = {
    shortcuts: resolve(packages.shortcuts + "/client") as Client["shortcuts"],
    renderer: resolve(packages.renderer + "/client") as Client["renderer"],
    layout: resolve(packages.layout + "/client") as Client["layout"],
    sidebar: resolve(packages.sidebar + "/client") as Client["sidebar"],
    theme: resolve(packages.theme + "/client") as Client["theme"],
    slots: resolve(packages.slots + "/client") as Client["slots"],
    primitives: resolve(packages.primitives + "/client") as Client["primitives"],
    conversation: resolve(packages.conversation + "/client") as Client["conversation"],
    triggers: resolve(packages.triggers + "/client") as Client["triggers"],
    secrets: resolve(packages.secrets + "/client") as Client["secrets"],
    settings: resolve(packages.settings + "/client") as Client["settings"],
  };
  if (typeof client.shortcuts !== "function" || !client.renderer.apply || !client.layout.apply || !client.slots.SlotCore || !client.conversation.ConversationNodeAssembler ||
      !client.conversation.apply || !client.settings.apply || !client.primitives.Input) throw Error("client_contract_mismatch");
  installStyles();
  themeContext = installTheme(client);
  instance = client;
  return client;
}

// The host already persists color preference. Run the official typography and
// icon presenter without registering duplicate controls or writing a DSH profile.
function installTheme(client: Client) {
  const ctx = new cordis.Context();
  ctx.provide("configForms", {
    get: () => themeSource,
  });
  ctx.provide("locale", { register: () => () => {} });
  ctx.provide("slots", { provideRoot: () => () => {}, inject: () => {} });
  client.theme.apply(ctx);
  window.addEventListener("pagehide", event => {
    if (!event.persisted) void ctx.fiber.dispose();
  });
  return ctx;
}

const themeSource = store.createSnapshotStore<{ value?: ThemeSettings }>({});
let themeContext: cordis.Context | undefined;
export function getThemeContext(): cordis.Context {
  getClient();
  if (!themeContext) throw Error("client_theme_unavailable");
  return themeContext;
}

export function syncTheme(theme: "light" | "dark") {
  if (themeSource.getSnapshot().value?.preference === theme) return;
  const { fontSizes, fontFamilies } = getThemeContext().theme.getTheme();
  themeSource.set({ value: {
    preference: theme, fontSize: fontSizes.text, codeFontSize: fontSizes.code,
    terminalFontSize: fontSizes.terminal, textFontFamily: fontFamilies.text,
    codeFontFamily: fontFamilies.code, terminalFontFamily: fontFamilies.terminal,
  } });
}
