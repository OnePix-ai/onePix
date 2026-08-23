import {
  createOnePixAgentsModelProvider,
  OpenAiAgentsRenderStyleAdapter,
} from "@onepix/agent-runtime";
import type {
  RenderStyleAgentCatalogSnapshotV2,
  RenderStyleAgentProposalV2,
  RenderStyleAgentRequestV2,
} from "@onepix/domain";
import type { ProviderRegistryLease } from "@onepix/model-ports";

export interface RenderStyleAgentPlanner {
  propose(
    request: RenderStyleAgentRequestV2,
    snapshot: RenderStyleAgentCatalogSnapshotV2,
    signal?: AbortSignal,
  ): Promise<RenderStyleAgentProposalV2>;
}

export function createRenderStyleAgentPlanner(dependencies: {
  readonly providerHost: { retainAgentCurrent(): ProviderRegistryLease };
}): RenderStyleAgentPlanner {
  return Object.freeze({
    async propose(
      request: RenderStyleAgentRequestV2,
      snapshot: RenderStyleAgentCatalogSnapshotV2,
      signal?: AbortSignal,
    ) {
      let lease: ProviderRegistryLease | undefined;
      try {
        lease = dependencies.providerHost.retainAgentCurrent();
        const selected = lease.snapshot.agent_defaults.planning;
        if (selected === undefined) throw new Error("render_style_agent_unavailable");
        const profile = lease.snapshot.profiles.find((candidate) =>
          candidate.enabled &&
          candidate.profile_id === selected.profile_id &&
          candidate.provider_id === selected.provider_id &&
          candidate.models.some((model) =>
            model.model_id === selected.model_id &&
            model.verified &&
            model.capabilities.includes("text")
          )
        );
        if (profile === undefined) throw new Error("render_style_agent_unavailable");
        const adapter = new OpenAiAgentsRenderStyleAdapter({
          model_id: selected.model_id,
          model_provider: createOnePixAgentsModelProvider({
            max_output_tokens: 4_096,
            model_id: selected.model_id,
            profile_id: selected.profile_id,
            provider_id: selected.provider_id,
            text_generation: lease.resolveText(selected),
          }),
        });
        return await adapter.propose(request, snapshot, {
          signal: signal ?? new AbortController().signal,
        });
      } finally {
        lease?.release();
      }
    },
  });
}
