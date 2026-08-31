import { build, type Plugin } from "esbuild";

export const WORKFLOW_PROVIDER_RENDERER_EXTERNAL_IMPORTS = Object.freeze([
  "lucide-react",
  "react",
  "react-dom",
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
    logLevel: "silent",
    metafile: true,
    platform: "browser",
    plugins: [externalizeWorkflowProviderThirdPartyImports],
    treeShaking: true,
    write: false,
  });
}
