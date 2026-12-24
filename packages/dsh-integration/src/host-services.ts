import { Context } from "@deepseek-ai/cordis";
import AgentRegistry from "@deepseek-ai/dsh-agent";
import AgentLoop from "@deepseek-ai/dsh-agent-loop";
import PersistedSessionDataService from "@deepseek-ai/dsh-session-data-persisted";
import SessionProjectionRegistry from "@deepseek-ai/dsh-session-projection";
import SessionStore from "@deepseek-ai/dsh-session-store";
import SystemPrompt from "@deepseek-ai/dsh-system-prompt";
import * as NativeToolRegistry from "@deepseek-ai/dsh-tool-registry-native";
import ToolRuntime from "@deepseek-ai/dsh-tools";
import LlmRuntime from "@deepseek-ai/dsh-llm";

/** Common, request-scoped services, with no credentials or ambient workspace. */
export async function registerHostServices(host: Context) {
  await host.plugin(LlmRuntime);
  await host.plugin(SessionStore);
  await host.plugin(PersistedSessionDataService);
  await host.plugin(SessionProjectionRegistry);
  await host.plugin(SystemPrompt, {});
  await host.plugin(ToolRuntime);
  await host.plugin(NativeToolRegistry);
  await host.plugin(AgentRegistry);
  await host.plugin(AgentLoop, { maxParallelToolCalls: 4 });
}
