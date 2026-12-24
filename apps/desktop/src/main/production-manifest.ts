import { productionManifestRequestSchema, productionManifestResultSchema, type ProductionManifestRequest } from "@onepix/contracts";
import { pipelineRequestSchema } from "@onepix/domain";
import type { CreationCliHost, CreationCliRequest } from "@onepix/agent-execution";

function commandFor(request: ProductionManifestRequest): CreationCliRequest {
  if (request.action === "episode-status") {
    const { action, ...identity } = request;
    return { command: action, input: { schema_version: 1, ...identity } };
  }
  const { action, pipeline_id, workspace, task_id, input } = request;
  return { command: action, input: {
    task_id, workspace,
    input: pipelineRequestSchema.parse({ schema_version: 1, pipeline_version: "1.0.0", pipeline_id, input }),
  } };
}

export function createDesktopManifestService(
  open: () => Promise<Pick<CreationCliHost, "execute"> & { close(): Promise<void> }>,
) {
  return async (raw: ProductionManifestRequest) => {
    const request = productionManifestRequestSchema.parse(raw);
    const command = commandFor(request);
    const host = await open();
    try {
      const { status, value } = await host.execute(command);
      return productionManifestResultSchema.parse({
        ...(value && typeof value === "object" ? value : {}),
        ...("task_id" in request ? { task_id: request.task_id } : {}),
        status,
      });
    } finally {
      await host.close();
    }
  };
}
