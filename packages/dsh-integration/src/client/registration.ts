// The browser distributions are self-registering factories. Import this module
// immediately before the pinned client entries, then seal registration.
export const packages = {
  shortcuts: "@deepseek-ai/dsh-client-shortcuts",
  layout: "@deepseek-ai/dsh-client-ui-layout",
  renderer: "@deepseek-ai/dsh-client-ui-renderer",
  theme: "@deepseek-ai/dsh-client-ui-theme",
  sidebar: "@deepseek-ai/dsh-client-ui-sidebar",
  slots: "@deepseek-ai/dsh-client-ui-slots",
  primitives: "@deepseek-ai/dsh-client-ui-primitives",
  conversation: "@deepseek-ai/dsh-client-ui-conversation",
  triggers: "@deepseek-ai/dsh-client-ui-input-trigger",
  secrets: "@deepseek-ai/dsh-client-ui-secret-mask",
  settings: "@deepseek-ai/dsh-client-ui-settings-general",
} as const;

interface ClientPlugin {
  id: string;
  chunk?: string;
  factory(require: (id: string) => unknown): unknown;
  meta?(): { stylesheets?: Record<string, { text(context: object): string }> };
}

const registry = new Map<string, ClientPlugin>();
const allowed = new Set<string>(Object.values(packages));
const loader = Object.freeze({
  load(plugin: ClientPlugin) {
    if (!allowed.has(plugin.id)) throw Error("client_module_unavailable");
    const key = plugin.id + "/" + (plugin.chunk ?? "client");
    if (registry.has(key)) throw Error("duplicate_client_module");
    registry.set(key, plugin);
  },
});

if ("__ModuleLoader__" in window) throw Error("client_loader_already_owned");
Object.defineProperty(window, "__ModuleLoader__", { configurable: true, value: loader });
export function finishRegistration() {
  Reflect.deleteProperty(window, "__ModuleLoader__");
  return registry;
}
