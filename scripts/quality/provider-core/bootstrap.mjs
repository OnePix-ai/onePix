import {
  capturePROVIDER_COREBootstrapSnapshot,
  createPROVIDER_COREExecutionContext,
} from "./execution-context.mjs";
import { installPROVIDER_CORENetworkGuard } from "./network-policy.mjs";

export { capturePROVIDER_COREBootstrapSnapshot } from "./execution-context.mjs";

export async function bootstrapPROVIDER_COREGuard(options, dependencies = {}) {
  const capture = dependencies.capture ?? capturePROVIDER_COREBootstrapSnapshot;
  const createContext = dependencies.createContext ?? createPROVIDER_COREExecutionContext;
  const install = dependencies.install ?? installPROVIDER_CORENetworkGuard;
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
