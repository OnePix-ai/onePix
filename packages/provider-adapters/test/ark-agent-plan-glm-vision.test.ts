import { describe, expect, it, vi } from "vitest";
import { generationResourceRefSchema } from "@onepix/model-ports";
import {
  createArkAgentPlanBindings, createArkAgentPlanRegistration, createProfileFromTemplate,
  createProviderConfigSnapshot, ImmutableProviderRegistrySnapshot, ProviderConcurrencyRegistry,
  type ProviderAdapterContext,
} from "../src/index.js";
import type { ProviderHttpRequestInput } from "../src/http/contracts.js";
import { createProviderMediaHttpBoundary } from "../src/node/utility-media-http-boundary.js";

describe.each([
  "glm-5.4", "minimax-m4", "deepseek-v4.1-flash", "deepseek-v4.1-flash-1214", "deepseek-v4.1-flash-economy", "glm-5.3-flash",
  "kimi-k2.8-preview", "kimi-k3.1-pro", "doubao-seed-evolving", "doubao-seed-2.1-pro",
  "doubao-seed-2.1-lite", "doubao-seed-2.0-mini",
])("Ark Agent Plan %s", modelId => {
  it("uses the plan credential and the same image on chat and vision requests and rejects video input", async () => {
    const profile = {...createProfileFromTemplate({alias:"Ark",template_id:"volcengine-agent-plan",
      profile_id:"provider_profile_01j00000000000000000000000"}),enabled:true,credential_ref:"credential_01j00000000000000000000000"};
    const snapshot = createProviderConfigSnapshot({schema_version:6,profiles:[profile],defaults:{},agent_defaults:{},revision:1});
    const selection = {profile_id:profile.profile_id,provider_id:profile.provider_id,model_id:modelId};
    const clock = {now:()=>0,setTimeout:()=>1,clearTimeout(){}};
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const request = vi.fn(async (_input:ProviderHttpRequestInput) => ({status:200,headers:{},body:new TextEncoder().encode(JSON.stringify({
      id:"response",object:"chat.completion",created:1,model:modelId,choices:[{index:0,finish_reason:"stop",message:{role:"assistant",reasoning_content:"Provider reasoning metadata.",content:"Blue sky."}}]
    }))}));
    const http = {request} as unknown as ProviderAdapterContext["http"];
    const task_id = "task_01j00000000000000000000000";
    const ref = generationResourceRefSchema.parse({task_id,id:"res_01j00000000000000000000000",schema_version:1,digest:"a".repeat(64)});
    const boundary = createProviderMediaHttpBoundary();
    const grant = boundary.grantIssuer.issue({kind:"image",filename:"sky.png",byte_length:3,content_type:"image/png",
      async *open(){yield Uint8Array.of(1,2,3);}});
    const resources = {resolve:vi.fn(async () => ({grant,filename:grant.filename,content_type:grant.content_type,size:grant.byte_length}))};
    const registration = createArkAgentPlanRegistration(profile,createArkAgentPlanBindings(profile),{http,clock,concurrency,resources,snapshot_id:snapshot.snapshot_id});
    const registry = new ImmutableProviderRegistrySnapshot({snapshot,concurrency,http,registrations:[registration],
      invocation_scopes_by_profile:{[profile.profile_id]:["agent-interactive","direct"]}});
    const input = {task_id,selection,prompt:"Describe the scene.",response_format:"text",temperature:0.7,
      correlation_id:"correlation_00000000000000000000000000",max_output_tokens:128} as const;
    const signal = new AbortController().signal;
    const vision = registry.resolveVision(selection);
    await expect(registry.resolveText(selection).generate(input,signal)).resolves.toMatchObject({response:"Blue sky."});
    await expect(vision.analyze({...input,inputs:[{kind:"image",resource:ref}]},signal)).resolves.toMatchObject({response:"Blue sky."});
    await expect(registry.resolveText(selection).generateWithImages!({...input,images:[ref]},signal)).resolves.toMatchObject({response:"Blue sky."});
    await expect(vision.analyze({...input,inputs:[{kind:"video",resource:ref}]},signal)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(3);
    for (const [index, [wire]] of request.mock.calls.entries()) {
      if (!("target" in wire)) throw Error("Expected canonical chat request");
      expect(String(wire.target)).toBe("https://ark.cn-beijing.volces.com/api/plan/v3/chat/completions");
      expect(wire.credential?.purpose.provider_id).toBe("volcengine-agent-plan");
      const body = JSON.parse(new TextDecoder().decode(wire.body));
      if (modelId.startsWith("kimi-")) expect(body).not.toHaveProperty("temperature");
      else expect(body.temperature).toBe(0.7);
      expect(body).toMatchObject({model:modelId,max_tokens:128,messages:[{
        role:"user",content:index === 0 ? input.prompt : [{type:"text",text:input.prompt},{type:"image_url",image_url:{url:"data:image/png;base64,AQID"}}],
      }]});
    }
  });
});
