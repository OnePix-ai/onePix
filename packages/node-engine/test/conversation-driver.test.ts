import { it, expect } from "vitest";
import type { CreationStepFlow } from "@onepix/agent-execution";
import { driveConversation } from "../src/internal/utility/task-session/conversation-driver.js";

const tool = { id: "creation.tools.describe", version: "1.0.0" };
const command = { type: "command" as const, schema_version: 2 as const, assistant_message: "查看镜头", tool, input: { shot: "14" } };
function request(id: string) {
  return { id, prompt: "替换第 14 镜", tools: [{ tool, description: "查看素材" }], decide: async () => command };
}

it.each(["allow","deny","error"] as const)("presents the actual immutable proposal to the DSH reviewer and settles the original flow (%s)", async outcome => {
  const received: unknown[] = [], reviews: unknown[] = [];
  async function* run(): CreationStepFlow {
    try { received.push(yield request("call-1")); }
    catch (error) {
      expect(error).toMatchObject({name:"CreationToolReviewError"});
      return {status:"blocked",reason:"model_authorization_denied"};
    }
    return {status:"awaiting_review",reason:"artifact"};
  }
  const result = await driveConversation(run(), "pinned", async (id,review) => {
    reviews.push(id);
    expect(review.messages.at(-1)).toContain("shot");
    expect(review.messages.at(-1)).toContain("14");
    if(outcome==="error") throw Error("review_unavailable");
    return JSON.stringify({decision:outcome,risk:"medium"});
  });
  expect(reviews).toEqual(["call-1"]);
  expect(received).toEqual(outcome==="allow"?[command]:[]);
  expect(result.status).toBe(outcome==="allow"?"awaiting_review":"blocked");
});

it("sends the full source preparation plan to DSH as one local write, never as a stat-only review",async()=>{
  const locator={root_id:"root_global",path:"sample.png"};
  const batch={...command,tool:{id:"workspace.stat",version:"1.0.0"},input:{schema_version:1,operation:"stat",...locator},
    source_batch:{schema_version:1 as const,files:[{...locator,id:"scene"}]}};
  let allowed=false;
  async function* run():CreationStepFlow{
    try {
      yield {...request("batch"), tools:[{tool:batch.tool,description:"Inspect file"}],decide:async()=>batch};
      allowed=true;
    } catch { return {status:"blocked",reason:"model_authorization_denied"}; }
    return {status:"yielded",reason:"reply"};
  }
  const seen:string[]=[];
  const result=await driveConversation(run(),"pinned",async(_id,input)=>{
    seen.push(input.messages.at(-1)!);
    return JSON.stringify({decision:"deny",risk:"medium"});
  });
  expect(result.status).toBe("blocked");
  expect(allowed).toBe(false);
  expect(seen).toHaveLength(1);
  expect(seen[0]).toContain("prepare_sources");
  expect(seen[0]).toContain("sample.png");
  expect(seen[0]).toContain("revise_document");
});

it("drives two commands in order and stops on durable review without another model call", async () => {
  const received: unknown[] = [];
  async function* run(): CreationStepFlow {
    received.push(yield request("call-1"));
    received.push(yield request("call-2"));
    return { status: "awaiting_review", reason: "artifact" };
  }
  expect(await driveConversation(run())).toEqual({ status: "awaiting_review", reason: "artifact" });
  expect(received).toEqual([command, command]);
});

it("returns the original model error to the host for durable recovery", async () => {
  const rejected = new Error("rejected by model");
  async function* run(): CreationStepFlow {
    try {
      yield { ...request("call-1"), decide: async () => { throw rejected; } };
    } catch (error) {
      expect(error).toBe(rejected);
      return { status: "unknown", reason: "model_reply_unknown" };
    }
    throw Error("unexpected retry");
  }
  expect((await driveConversation(run())).status).toBe("unknown");
});

it("never repeats an operation after an ambiguous failure", async () => {
  let calls = 0;
  async function* run(): CreationStepFlow {
    yield { ...request("call-1"), decide: async () => { calls++; return command; } };
    throw Error("lost commit acknowledgement");
  }
  await expect(driveConversation(run())).rejects.toThrow("lost commit acknowledgement");
  expect(calls).toBe(1);
});

it.each([true,false])("keeps the repair event and the authorized retry separate (auto-review %s)", async automatic => {
  const applied: unknown[] = [];
  const reviewed: string[] = [];
  async function* run(): CreationStepFlow {
    try {
      yield { ...request("first"), decide: async () => { throw Error("malformed"); } };
    } catch {
      applied.push(yield request("retry"));
    }
    return { status: "awaiting_review", reason: "artifact" };
  }
  expect((await driveConversation(run(), "test", automatic ? async requestId => {
    reviewed.push(requestId);
    return '{"risk":"low","decision":"allow"}';
  } : undefined)).status).toBe("awaiting_review");
  expect(applied).toEqual([command]);
  expect(reviewed).toEqual(automatic ? ["retry"] : []);
});
