import { build, type OnResolveArgs, type Plugin } from "esbuild";

function thirdPartyBareImport(args: OnResolveArgs) {
  if (args.path.startsWith("@onepix/")) return undefined;
  return { external: true, path: args.path };
}

export const externalizeWorkflowProviderThirdPartyImports: Plugin = {
  name: "externalize-workflow-provider-third-party-imports",
  setup(buildContext) {
    buildContext.onResolve({ filter: /^[^./]/ }, thirdPartyBareImport);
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
