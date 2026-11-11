import { describe, expect, it } from "vitest";
import * as contracts from "../src/index.js";

import { sourcePage } from "./creation-source-fixture.js";
const resource = sourcePage();
describe("applied creation resources", () => {
  it("exports an SDK-independent parser for trusted application-resolved resources", () => {
    expect(contracts).toHaveProperty("parseCreationAppliedResources");
  });
  it("keeps a trial candidate visibly distinct in its prospective model request proof", () => {
    const trial = { ...sourcePage("Trial candidate method"), trial_id: "trial_original" };
    expect(contracts.parseCreationAppliedResources([trial])[0]).toEqual(trial);
    expect(contracts.creationAppliedResourceProof(trial)).toMatchObject({ trial_id: "trial_original" });
    expect(() => contracts.parseCreationAppliedResources([{ ...sourcePage("guidance", "style"), trial_id: "trial_original" }])).toThrow();
  });
  it("detaches selected content and rejects grants, accessors, duplicate identities and invalid metadata", () => {
    const raw = [{ ...resource }];
    const parsed = contracts.parseCreationAppliedResources(raw);
    raw[0]!.text = "changed";
    expect(parsed[0]?.text).toBe("Use a three-act structure.");
    for (const value of [[{ ...resource, policy: "auto" }], [resource, resource], [{ ...resource, page_digest: "bad" }], [{ ...resource, ref: { ...resource.ref, revision: -1 } }]]) {
      expect(() => contracts.parseCreationAppliedResources(value)).toThrow();
    }
    let reads = 0;
    expect(() => contracts.parseCreationAppliedResources([{ ...resource, get text() { reads++; return "secret"; } }])).toThrow();
    expect(reads).toBe(0);
  });
  it("enforces selected count, UTF-8 content and aggregate serialized envelope bounds", () => {
    const resources = (count: number, content: string) => Array.from({ length: count }, (_, i) => ({ ...sourcePage(content), ref: { ...resource.ref, id: `skill.${i}` } }));
    expect(contracts.parseCreationAppliedResources(resources(32, ""))).toHaveLength(32);
    expect(() => contracts.parseCreationAppliedResources(resources(33, ""))).toThrow();
    expect(contracts.parseCreationAppliedResources(resources(7, "x".repeat(32768)))).toHaveLength(7);
    expect(() => contracts.parseCreationAppliedResources(resources(8, "x".repeat(32768)))).toThrow();
    expect(() => contracts.parseCreationAppliedResources(resources(2, "\\".repeat(32768)))).not.toThrow();
    expect(() => contracts.parseCreationAppliedResources(resources(4, "\\".repeat(32768)))).toThrow();
    expect(() => contracts.parseCreationAppliedResources(resources(9, "x".repeat(32768)))).toThrow();
    expect(() => contracts.parseCreationAppliedResources(resources(1, "字".repeat(10923)))).toThrow();
  });
});

it("preserves scopes and distinct ranges, exports shared text-free proofs", () => {
  const first = { ...sourcePage("first"), total_bytes: 11, next_offset: 5, completeness: "partial" as const };
  const second = { ...sourcePage("second"), offset: 5, total_bytes: 11, completeness: "partial" as const };
  const project = { ...first, ref: { ...first.ref, scope: { kind: "project", project_id: `project_${"a".repeat(26)}` } } };
  expect(contracts.parseCreationAppliedResources([first, second, project])).toEqual([first, second, project]);
  const proof = contracts.creationAppliedResourceProof(first);
  const { text: _text, ...expected } = first;
  expect(proof).toEqual(expected);
  expect(proof).not.toHaveProperty("text");
});

it("retains only the bounded versioned ordinary trial claim as decision data",()=>{
 const decision={schema_version:2,type:"command",assistant_message:"Run exact admitted case",tool:{id:"web.search",version:"1.0.0"},input:{schema_version:1,query:"Declared sample"},skill_trial:{schema_version:1,trial_id:"trial_original",example_id:"sample",check_id:"source",input_digest:"a".repeat(64)}};
 expect(contracts.creationDecisionSchema.parse(decision)).toEqual(decision);
 expect(contracts.creationDecisionSchema.safeParse({...decision,skill_trial:{...decision.skill_trial,input_digest:"model-guessed"}}).success).toBe(false);
 expect(contracts.creationDecisionSchema.safeParse({...decision,skill_trial:{...decision.skill_trial,grant:true}}).success).toBe(false);
 expect(contracts.creationDecisionSchema.safeParse({...decision,skill_trial:{...decision.skill_trial,schema_version:2}}).success).toBe(false);
});
