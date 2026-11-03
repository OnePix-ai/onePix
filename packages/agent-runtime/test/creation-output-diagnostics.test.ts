import { describe, expect, it } from "vitest";
import { z } from "zod";
import { creationDecisionSchema, creationOutputDiagnosticSchema, portableJsonSchemaFromZod } from "@onepix/agent-contracts";
import { creationFixture } from "../../domain/test/creation-fixture.js";
import { creationOutputDiagnosticIssues } from "../src/creation-output-diagnostics.js";

const issue = (path: PropertyKey[], constraint: unknown = "not_a_host_constraint"): z.ZodIssue => ({ code: "custom", path, message: "private_rejected_prose", params: { constraint, secret: "private_rejected_parameter" } });
const object = (properties: Record<string, unknown>, additionalProperties: unknown = false) => ({ type: "object", properties, additionalProperties });

describe("bounded schema-owned creation diagnostic paths", () => {
  it("projects expected JSON types for missing required fields without reflecting issue prose or rejected types", () => {
    const contract = z.object({ continuity: z.object({ voice_pins: z.array(z.string()) }).strict() }).strict();
    const parsed = contract.safeParse({ continuity: {} });
    if (parsed.success) throw Error("expected required array rejection");
    expect(creationOutputDiagnosticIssues(portableJsonSchemaFromZod(contract), parsed.error.issues))
      .toEqual([{ code: "invalid_type", path: ["continuity", "voice_pins"], expected_type: "array" }]);
    expect(creationOutputDiagnosticIssues({}, [{ code: "invalid_type", path: [], message: "private_rejected_prose", expected: "private_rejected_type" } as unknown as z.ZodIssue]))
      .toEqual([{ code: "invalid_type", path: [] }]);
  });
  it("resolves actual nested decision constraints through reused schema definitions", () => {
    const document = creationFixture();
    document.artifacts[0]!.dependencies = [{ id: "private_missing_artifact", revision: 0 }];
    document.shots[0]!.candidates = [];
    document.timeline.clips[1]!.start_frame = 199;
    const parsed = creationDecisionSchema.safeParse({ schema_version: 2, type: "revise_document", assistant_message: "private_rejected_message", document });
    expect(parsed.success).toBe(false);
    if (parsed.success) throw Error("expected rejection");
    const schema = portableJsonSchemaFromZod(creationDecisionSchema, { reuseDefinitions: true });
    expect(JSON.stringify(schema)).toContain("#/$defs/");
    const diagnostics = creationOutputDiagnosticIssues(schema, parsed.error.issues);
    expect(diagnostics).toEqual(expect.arrayContaining([
      { code: "custom", path: ["document", "artifacts", 0, "dependencies", 0], constraint: "artifact_reference_unresolved" },
      { code: "custom", path: ["document", "shots", 0, "selected_visual"], constraint: "selected_visual_requires_candidate" },
      { code: "custom", path: ["document", "timeline", "clips", 1, "start_frame"], constraint: "visual_clip_order_invalid" },
    ]));
    expect(creationOutputDiagnosticSchema.safeParse({ schema_version: 1, issues: diagnostics }).success).toBe(true);
    expect(JSON.stringify(diagnostics)).not.toContain("private_");
  });

  it.each([true, {}, { type: "string" }])("redacts dictionary keys for additionalProperties=%j", additionalProperties => {
    const schema = object({ parameters: object({ private_dictionary_key: { type: "number" } }, additionalProperties) });
    expect(creationOutputDiagnosticIssues(schema, [issue(["parameters", "private_dictionary_key"])]))
      .toEqual([{ code: "custom", path: ["parameters", "field"] }]);
  });

  it.each([true, {}, object({}, true), object({}, {})])("redacts names ambiguous with an open union branch %j", open => {
    const schema = object({ values: { anyOf: [object({ private_dictionary_key: object({ private_nested_key: { type: "string" } }) }), open] } });
    expect(creationOutputDiagnosticIssues(schema, [issue(["values", "private_dictionary_key", "private_nested_key"])]))
      .toEqual([{ code: "custom", path: ["values", "field", "field"] }]);
  });

  it("follows referenced dictionary value schemas without echoing their keys", () => {
    const schema = { ...object({ settings: { $ref: "#/$defs/Dictionary" } }), $defs: { Dictionary: object({}, { $ref: "#/$defs/Value" }), Value: object({ gain: { type: "number" } }) } };
    expect(creationOutputDiagnosticIssues(schema, [issue(["settings", "private_dictionary_key", "gain"])]))
      .toEqual([{ code: "custom", path: ["settings", "field", "gain"] }]);
  });

  it("resolves escaped local definition names and nested union arrays", () => {
    const schema = { oneOf: [object({ document: { $ref: "#/$defs/a~1b~0c" } })], $defs: { "a/b~c": object({ shots: { type: "array", items: { anyOf: [object({ duration_frames: { type: "number" } }), object({ caption: { type: "string" } })] } } }) } };
    expect(creationOutputDiagnosticIssues(schema, [issue(["document", "shots", 2, "duration_frames"])]))
      .toEqual([{ code: "custom", path: ["document", "shots", 2, "duration_frames"] }]);
  });

  it("does not reflect unknown fields, issue prose, values or unapproved constraint parameters", () => {
    const schema = object({ shots: { type: "array", items: object({ id: { type: "string" } }) } });
    const diagnostics = creationOutputDiagnosticIssues(schema, [issue(["shots", 0, "private_unknown_key", "private_nested_key"], "private_fake_constraint"), issue(["shots", 0, "id"], "artifact_reference_unresolved")]);
    expect(diagnostics).toEqual([
      { code: "custom", path: ["shots", 0, "field", "field"] },
      { code: "custom", path: ["shots", 0, "id"], constraint: "artifact_reference_unresolved" },
    ]);
    expect(JSON.stringify(diagnostics)).not.toContain("private_");
  });

  it.each(["https://private.example/schema", "#/$defs/Missing", "#/$defs/Loop"])("fails closed for unresolved or recursive ref %s", $ref => {
    const schema = { ...object({ document: { $ref } }), $defs: { Loop: { $ref: "#/$defs/Loop" } } };
    expect(creationOutputDiagnosticIssues(schema, [issue(["document", "private_key", "private_nested_key"])]))
      .toEqual([{ code: "custom", path: ["document", "field", "field"] }]);
  });

  it("bounds issues, path depth and recursive or excessively broad schema traversal", () => {
    const recursive: Record<string, unknown> = {};
    recursive.anyOf = [recursive, object({ private_key: { type: "string" } })];
    const broad = { anyOf: [...Array.from({ length: 1000 }, () => object({ private_key: { type: "string" } })), {}] };
    for (const schema of [recursive, broad]) {
      const diagnostics = creationOutputDiagnosticIssues(schema, Array.from({ length: 30 }, () => issue(Array.from({ length: 30 }, () => "private_key"))));
      expect(diagnostics).toHaveLength(16);
      expect(diagnostics.every(value => value.path.length === 16)).toBe(true);
      expect(JSON.stringify(diagnostics)).not.toContain("private_key");
      expect(creationOutputDiagnosticSchema.safeParse({ schema_version: 1, issues: diagnostics }).success).toBe(true);
    }
  });

  it("redacts unsafe path parts while retaining only bounded nonnegative array indices", () => {
    expect(creationOutputDiagnosticIssues({}, [issue([Symbol("private_symbol"), -1, Infinity, Number.MAX_SAFE_INTEGER + 1, 0])]))
      .toEqual([{ code: "custom", path: ["field", "field", "field", "field", 0] }]);
  });
});
