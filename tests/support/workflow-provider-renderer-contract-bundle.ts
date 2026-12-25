import { build, type Plugin } from "esbuild";

export const WORKFLOW_PROVIDER_RENDERER_EXTERNAL_IMPORTS = Object.freeze([
  "@deepseek-ai/cordis",
  "@deepseek-ai/dsh-client-shortcuts/client",
  "@deepseek-ai/dsh-client-store",
  "@deepseek-ai/dsh-client-ui-conversation/client",
  "@deepseek-ai/dsh-client-ui-layout/client",
  "@deepseek-ai/dsh-client-ui-primitives/client",
  "@deepseek-ai/dsh-client-ui-renderer/client",
  "@deepseek-ai/dsh-client-ui-settings-general/client",
  "@deepseek-ai/dsh-client-ui-sidebar/client",
  "@deepseek-ai/dsh-client-ui-slots/client",
  "@deepseek-ai/dsh-client-ui-theme/client",
  "lucide-react",
  "react",
  "react-dom",
  "react-dom/client",
  "react/jsx-runtime",
  "zod",
]);

export const externalizeWorkflowProviderThirdPartyImports: Plugin = {
  name: "externalize-workflow-provider-third-party-imports",
  setup(buildContext) {
    for (const path of WORKFLOW_PROVIDER_RENDERER_EXTERNAL_IMPORTS) {
      buildContext.onResolve(
        { filter: new RegExp(`^${path.replace("/", "\\/")}$`) },
        () => ({ external: true, path }),
      );
    }
  },
};

export function buildWorkflowProviderRendererContractBundle(repositoryRoot: string) {
  return build({
    absWorkingDir: repositoryRoot,
    bundle: true,
    entryPoints: [
      "apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx",
    ],
    format: "esm",
    // Contract scope is executable JavaScript. Stylesheets ship in the desktop build.
    loader: { ".css": "empty" },
    logLevel: "silent",
    metafile: true,
    platform: "browser",
    plugins: [externalizeWorkflowProviderThirdPartyImports],
    treeShaking: true,
    write: false,
  });
}
