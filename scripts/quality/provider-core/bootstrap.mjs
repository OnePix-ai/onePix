import {
  captureProviderCoreBootstrapSnapshot,
  createProviderCoreExecutionContext,
} from "./execution-context.mjs";
import { installProviderCoreNetworkGuard } from "./network-policy.mjs";

export { captureProviderCoreBootstrapSnapshot } from "./execution-context.mjs";

export async function bootstrapProviderCoreGuard(options, dependencies = {}) {
  const capture = dependencies.capture ?? captureProviderCoreBootstrapSnapshot;
  const createContext = dependencies.createContext ?? createProviderCoreExecutionContext;
  const install = dependencies.install ?? installProviderCoreNetworkGuard;
  const snapshot = capture(dependencies.runtime ?? process);
  const context = await createContext({
    repositoryRoot: options.repositoryRoot,
    requireGitHubCli: options.requireGitHubCli === true,
    snapshot,
  }, dependencies);
  install(options.audit, {
    ...options,
    allowedExecutablesJson: options.allowedExecutablesJson ??
      JSON.stringify([
        context.nodeExecutable,
        context.gitExecutable,
        ...(context.ghExecutable === undefined ? [] : [context.ghExecutable]),
      ]),
    context,
    nodeExecutable: context.nodeExecutable,
  }, dependencies);
  const audit = options.audit;
  if (dependencies.loadRuntime === undefined) {
    return Object.freeze({ audit, context });
  }
  const runtime = await dependencies.loadRuntime();
  return runtime.run(context, audit, options);
}
