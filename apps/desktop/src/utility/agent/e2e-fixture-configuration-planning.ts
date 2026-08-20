import {
  agentConfigurationPlanningRequestSchema,
  createAgentConfigurationPlan,
} from "@onepix/agent-contracts";
import type { AgentConfigurationPlanningPort } from "@onepix/agent-runtime";

const listCommand = Object.freeze({
  id: "task-template.list" as const,
  version: "1.0.0" as const,
});

export function createE2eConfigurationPlanningFixture(): AgentConfigurationPlanningPort {
  const fixture: AgentConfigurationPlanningPort = {
    async propose(rawRequest, options) {
      options.signal.throwIfAborted();
      const request = agentConfigurationPlanningRequestSchema.parse(rawRequest);
      if (!request.commands.some(({ command }) =>
        command.id === listCommand.id && command.version === listCommand.version
      )) throw new Error("Configuration fixture command catalog is unavailable");
      if (request.budget.max_tool_calls < 1) {
        throw new Error("Configuration fixture has an insufficient tool budget");
      }
      return createAgentConfigurationPlan({
        budget: request.budget,
        catalog_digest: request.catalog.catalog_digest,
        goal: request.goal,
        schema_version: 1,
        steps: [{
          command: listCommand,
          depends_on: [],
          input: request.catalog.query.project_id === undefined
            ? {}
            : { project_id: request.catalog.query.project_id },
          step_id: `cfgstep_${"0".repeat(31)}1`,
        }],
      });
    },
  };
  return Object.freeze(fixture);
}
