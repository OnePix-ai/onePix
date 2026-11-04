import { describe, expect, it } from "vitest";
import { createProfileFromTemplate } from "../src/catalog/profile-template.js";
import { ProviderConcurrencyRegistry } from "../src/core/semaphore.js";
import { ArkAgentPlanEmbeddingAdapter } from "../src/ark-agent-plan/embedding-adapter.js";

function setup(respond:(index:number)=>unknown=()=>({data:{object:"embedding",embedding:Array.from({length:1024},(_,i)=>i===0?1:0)}})) {
  const profile={...createProfileFromTemplate({alias:"Plan",template_id:"volcengine-agent-plan",profile_id:"provider_profile_01j00000000000000000000000"}),enabled:true,credential_ref:"credential_01j00000000000000000000000"};
  const model=profile.models.find(value=>value.model_id==="doubao-embedding-vision")!;
  const requests:Record<string,unknown>[]=[];
  const clock={now:()=>0,setTimeout:(fn:()=>void,ms:number)=>setTimeout(fn,ms),clearTimeout:(handle:unknown)=>clearTimeout(handle as ReturnType<typeof setTimeout>)};
  const adapter=new ArkAgentPlanEmbeddingAdapter(profile,model,{clock,concurrency:new ProviderConcurrencyRegistry(clock),snapshot_id:"provider_snapshot_"+"a".repeat(64),http:{async request(input){requests.push(input as unknown as Record<string,unknown>);return{status:200,headers:{},body:new TextEncoder().encode(JSON.stringify(respond(requests.length-1)))};}}});
  return{adapter,requests};
}

describe("Ark Agent Plan text embeddings",()=>{
  it("embeds independent retrieval texts independently using the dedicated Plan multimodal endpoint",async()=>{
    const {adapter,requests}=setup();
    const vectors=await adapter.embed(["query","document"],{signal:new AbortController().signal});
    expect(vectors).toHaveLength(2);
    expect(vectors[0]).toHaveLength(1024);
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({origin:"https://ark.cn-beijing.volces.com",path:"/api/plan/v3/embeddings/multimodal",method:"POST",redirectPolicy:"reject",json:{model:"doubao-embedding-vision",dimensions:1024,encoding_format:"float",input:[{type:"text",text:"query"}]},credential:{placements:[{kind:"bearer"}],purpose:{provider_id:"volcengine-agent-plan",authorization:"bearer"}}});
    expect(requests[1]).toMatchObject({json:{input:[{type:"text",text:"document"}]}});
  });

  it.each([{}, {data:{embedding:[1,2]}},{data:{embedding:Array(1024).fill(0)}},{data:{embedding:Array(1024).fill("secret")}}, {data:[{embedding:Array(1024).fill(1)}]}])("rejects malformed vectors without publishing partial results: %j",async body=>{
    const {adapter,requests}=setup(()=>body);
    await expect(adapter.embed(["query","document"])).rejects.toMatchObject({failure:{code:"OUTPUT_INVALID",phase:"decode"}});
    expect(requests).toHaveLength(1);
  });

  it("never dispatches an empty batch or cancelled retrieval",async()=>{
    const {adapter,requests}=setup(),controller=new AbortController();controller.abort();
    await expect(adapter.embed(["query"],{signal:controller.signal})).rejects.toMatchObject({failure:{code:"CANCELLED"}});
    await expect(adapter.embed([])).rejects.toMatchObject({failure:{code:"CONFIG_INVALID"}});
    expect(requests).toHaveLength(0);
  });

  it.each([
    {model:"unrelated-model"},
    {object:"not-list"},
    {data:{object:"not-embedding",embedding:Array(1024).fill(1)}},
  ])("rejects a successful envelope from another model or output kind: %j",async invalid=>{
    const {adapter}=setup(()=>({data:{embedding:Array(1024).fill(1)},...invalid}));
    await expect(adapter.embed(["query"])).rejects.toMatchObject({failure:{code:"OUTPUT_INVALID",phase:"decode"}});
  });

  it("stops between batch inputs if the caller cancels after a response",async()=>{
    const controller=new AbortController();
    const {adapter,requests}=setup(()=>{controller.abort();return{data:{embedding:Array(1024).fill(1)}};});
    await expect(adapter.embed(["query","document"],{signal:controller.signal})).rejects.toMatchObject({failure:{code:"CANCELLED"}});
    expect(requests).toHaveLength(1);
  });
});
