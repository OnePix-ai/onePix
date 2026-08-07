import {
  captureM5ABootstrapSnapshot,
  createM5AExecutionContext,
} from "./execution-context.mjs";
import { installM5ANetworkGuard } from "./network-policy.mjs";

export { captureM5ABootstrapSnapshot } from "./execution-context.mjs";

export async function bootstrapM5AGuard(options, dependencies = {}) {
  const capture = dependencies.capture ?? captureM5ABootstrapSnapshot;
  const createContext = dependencies.createContext ?? createM5AExecutionContext;
  const install = dependencies.install ?? installM5ANetworkGuard;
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
