import { describe, expect, it } from "vitest";

import {
  planningResearchResultSchema,
  planningWorkerDecisionSchema,
} from "../src/index.js";

const commandDecision = {
  request: {
    command: { id: "web.search", version: "1.0.0" },
    command_id: `cmd_${"a".repeat(32)}`,
    input: {
      max_results: 5,
      query: "onePix video research",
      safe_search: "strict",
      schema_version: 1,
    },
    schema_version: 1,
    task_id: `agtask_${"b".repeat(32)}`,
  },
  schema_version: 1,
  type: "command",
} as const;

describe("planning research contracts", () => {
  it("admits one command decision without callback authority", () => {
    expect(planningWorkerDecisionSchema.parse(commandDecision)).toEqual(commandDecision);
    expect(() => planningWorkerDecisionSchema.parse({
      ...commandDecision,
      callback: "file:///tmp/research.js",
    })).toThrow();
  });

  it("requires declared artifacts and attributable sources on completion", () => {
    const result = {
      artifacts: [{
        artifact_id: "research.main",
        content: { claims: [{ source_ids: ["source_0123456789abcdef"], text: "A fact" }] },
        digest: "c".repeat(64),
        kind: "research-dossier",
        source_ids: ["source_0123456789abcdef"],
      }],
      request_count: 2,
      schema_version: 1,
      sources: [{
        canonical_url: "https://example.com/source",
        content_digest: "d".repeat(64),
        retrieved_at: "2026-08-31T00:00:00.000Z",
        source_id: "source_0123456789abcdef",
        title: "Primary source",
      }],
      status: "completed",
      tool_call_count: 1,
    } as const;
    expect(planningResearchResultSchema.parse(result)).toEqual(result);
    expect(() => planningResearchResultSchema.parse({
      ...result,
      sources: [],
    })).toThrow();
  });
});
