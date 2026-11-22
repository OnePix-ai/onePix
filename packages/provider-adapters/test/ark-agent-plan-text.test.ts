import { describe, expect, it } from "vitest";
import type { TextGenerationRequest } from "@onepix/model-ports";
import type { ProviderAdapterContext } from "../src/index.js";
import type { ProviderHttpRequestInput, ProviderHttpStreamResponse } from "@onepix/provider-adapters/node";
import { assertProfileMatchesTemplate, createArkAgentPlanBindings, createArkAgentPlanRegistration, createProfileFromTemplate, createProviderConfigSnapshot, ProviderConcurrencyRegistry } from "../src/index.js";
import { withJsonObjectEvidence } from "./fixtures/capability-evidence.js";

describe("Agent Plan text through combined registration", () => {
  it.each([
    { stream: false, omitCatalogEdition: false, mode: undefined, effort: undefined },
    { stream: true, omitCatalogEdition: false, mode: "auto", effort: undefined },
    { stream: false, omitCatalogEdition: true, mode: "fast", effort: "low" },
    { stream: true, omitCatalogEdition: true, mode: "deep", effort: "high" },
  ] as const)("executes Agent JSON with the selected thinking mode on the dedicated route (stream=$stream, mode=$mode)", async ({ stream, omitCatalogEdition, mode, effort }) => {
    const defaults = createProfileFromTemplate({ alias: "Plan", profile_id: "provider_profile_01j00000000000000000000000", template_id: "volcengine-agent-plan" });
    const created = assertProfileMatchesTemplate({ ...defaults, limits: { ...defaults.limits, first_byte_timeout_ms: 120_000, idle_timeout_ms: 120_000, total_timeout_ms: 300_000 } });
    const { model_catalog_edition: _edition, ...config } = created.config;
    const profile = withJsonObjectEvidence({ ...created, ...(omitCatalogEdition ? { config } : {}), enabled: true, credential_ref: "credential_01j00000000000000000000000" });
    const model = profile.models[0]!;
    const snapshot = createProviderConfigSnapshot({ schema_version: 6, profiles: [profile], defaults: {}, agent_defaults: {}, revision: 1 });
    const requests: ProviderHttpRequestInput[] = [];
    const clock = { now: () => 0, clearTimeout() {}, setTimeout: () => 1 };
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const http = {
      async request(input: ProviderHttpRequestInput) {
        requests.push(input);
        return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ model: model.model_id, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: '{"script":"ready"}', reasoning_content: "inert provider metadata" } }] })) };
      },
      async consumeStream<T>(input: ProviderHttpRequestInput, _signal: AbortSignal, consume: (response: ProviderHttpStreamResponse) => Promise<T>): Promise<T> {
        requests.push(input);
        const chunks = [
          { model: model.model_id, choices: [{ index: 0, delta: { role: "assistant", content: '{"script":' }, finish_reason: null }] },
          { model: model.model_id, choices: [{ index: 0, delta: { content: '"ready"}' }, finish_reason: null }] },
          { model: model.model_id, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        ];
        return consume({ status: 200, headers: { "content-type": "text/event-stream" }, body: (async function* () { for (const chunk of chunks) yield new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`); yield new TextEncoder().encode("data: [DONE]\n\n"); })() });
      },
    };
    const registration = createArkAgentPlanRegistration(profile, createArkAgentPlanBindings(profile), { clock, concurrency, http, snapshot_id: snapshot.snapshot_id });
    const adapter = registration.createText!(model, { profile, concurrency, http: http as unknown as ProviderAdapterContext["http"], snapshot_id: snapshot.snapshot_id });
    const request: TextGenerationRequest = { correlation_id: "correlation_00000000000000000000000000", task_id: "task_00000000000000000000000000", selection: { profile_id: profile.profile_id, provider_id: profile.provider_id, model_id: model.model_id }, prompt: "Return a script as JSON", max_output_tokens: 128, temperature: 0, response_format: "json", ...(mode === undefined ? {} : { reasoning: { schema_version: 1, mode } }) };
    if (stream) {
      const events = [];
      for await (const event of adapter.stream!(request, new AbortController().signal)) events.push(event);
      expect(events.at(-1)).toMatchObject({ type: "response.completed", result: { response_format: "json", response: { script: "ready" } } });
    } else {
      await expect(adapter.generate(request, new AbortController().signal)).resolves.toMatchObject({ response_format: "json", response: { script: "ready" } });
    }
    expect(requests).toHaveLength(1);
    expect(requests[0]!.limits).toEqual({ connect_timeout_ms: 5_000, first_byte_timeout_ms: 300_000, idle_timeout_ms: 300_000, total_timeout_ms: 300_000 });
    expect("target" in requests[0]! && String(requests[0].target)).toBe("https://ark.cn-beijing.volces.com/api/plan/v3/chat/completions");
    const body = JSON.parse(new TextDecoder().decode(requests[0]!.body));
    expect(body).toMatchObject({ stream, model: model.model_id, response_format: { type: "json_object" } });
    if (effort === undefined) expect(body).not.toHaveProperty("reasoning_effort");
    else expect(body).toHaveProperty("reasoning_effort", effort);
    expect(body).not.toHaveProperty("thinking");
    expect(requests[0]!.credential?.purpose.provider_id).toBe("volcengine-agent-plan");
  });
});
