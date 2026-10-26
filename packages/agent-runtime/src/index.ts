import type { AgentRuntimePortV2 } from "@onepix/agent-contracts";
import type { TextGenerationPort } from "@onepix/model-ports";
import type { Model } from "@openai/agents";

type SdkModelCompatibility = Model extends object ? true : false;

export interface AgentRuntimeAdapterBoundaryV1 {
  readonly planning: AgentRuntimePortV2;
  readonly text_generation: TextGenerationPort;
}

export const AGENT_RUNTIME_ADAPTER_IDENTITY = Object.freeze({
  id: "openai-agents" as const,
  schema_version: 1 as const,
  sdk_model_compatible: true as SdkModelCompatibility,
});

export {
  OnePixAgentsModelProvider,
  createOnePixAgentsModelProvider,
  type ModelBridgeConfig,
} from "./model-bridge.js";
export {
  OpenAiAgentsConversationAdapter,
  type AgentConversationDecisionPort,
  type AgentConversationDecisionOptions,
  type OpenAiAgentsConversationAdapterConfig,
} from "./conversation-adapter.js";
export { AgentConversationJsonStreamDecoder } from "./conversation-json-stream.js";
export {
  OpenAiAgentsPlanningAdapter,
  type AgentPlanningExecutionKind,
  type AgentPlanningExecutionSchemaCatalog,
  type AgentPlanningExecutionRequestValidator,
  type AgentPlanningValidationIssue,
  type AgentPlanningRuntimeTracePort,
  type AgentPlanningRuntimeTraceV1,
  type OpenAiAgentsPlanningAdapterConfig,
} from "./openai-agents-planning-adapter.js";
export {
  OpenAiPlanningResearchAdapter,
  type OpenAiPlanningResearchAdapterConfig,
  type PlanningResearchDecisionPort,
} from "./planning-research-adapter.js";
export {
  OpenAiAgentsRenderStyleAdapter,
  RenderStyleAgentAdapterError,
  type OpenAiAgentsRenderStyleAdapterConfig,
  type RenderStyleAgentAdapterErrorCode,
} from "./render-style-agent-adapter.js";
export {
  OpenAiAgentsConfigurationPlanningAdapter,
  type AgentConfigurationPlanningPort,
  type ConfigurationPlanningInputDefinition,
  type OpenAiAgentsConfigurationPlanningAdapterConfig,
} from "./configuration-planning-adapter.js";
export { portableJsonSchemaFromZod } from "./portable-json-schema.js";
export {
  OpenAiAgentsCreationAdapter,
  type OpenAiAgentsCreationAdapterConfig,
} from "./creation-adapter.js";
export {BoundedSeriesScriptAdapter} from "./series-script-adapter.js";

export type {CreationContextMetrics} from "./creation-context-metrics.js";

export type {AgentPlanningContextMetrics} from "./planning-context-budget.js";
