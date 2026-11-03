import { creationDocumentConstraintSchema } from "@onepix/domain";
import { creationOutputDiagnosticSchema, type CreationOutputDiagnostic } from "@onepix/agent-contracts";
import type { z } from "zod";

type SchemaNode = Record<string, unknown> | true;
const issueCodeSchema = creationOutputDiagnosticSchema.shape.issues.element.shape.code;
const expectedTypeSchema = creationOutputDiagnosticSchema.shape.issues.element.shape.expected_type.unwrap();
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const own = (value: Record<string, unknown>, key: string): unknown => Object.getOwnPropertyDescriptor(value, key)?.value;
const safeField = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u;

/** Resolve host-owned local definitions only; external refs are never loaded. */
function definition(root: unknown, ref: unknown): unknown {
  if (typeof ref !== "string" || !ref.startsWith("#/$defs/")) return true;
  const parts = ref.slice(2).split("/");
  if (parts.length > 16) return true;
  let value = root;
  for (const part of parts) {
    if (!isObject(value) || /~(?![01])/u.test(part)) return true;
    value = own(value, part.replace(/~1/gu, "/").replace(/~0/gu, "~"));
  }
  return value ?? true;
}

/** Expansions share a finite budget across a path and fail closed when incomplete. */
function schemaNodes(root: unknown, values: readonly unknown[], budget: { remaining: number }): SchemaNode[] {
  const nodes: SchemaNode[] = [];
  const pending = values.map(value => ({ value, exit: false }));
  const seen = new Set<unknown>();
  const active = new Set<unknown>();
  while (pending.length) {
    if (--budget.remaining < 0) return [true];
    const { value, exit } = pending.pop()!;
    if (exit) { active.delete(value); continue; }
    if (value === false) continue;
    if (!isObject(value)) { nodes.push(true); continue; }
    if (active.has(value)) { nodes.push(true); continue; }
    if (seen.has(value)) continue;
    seen.add(value);
    active.add(value);
    pending.push({ value, exit: true });
    const ref = own(value, "$ref");
    if (ref !== undefined) { pending.push({ value: definition(root, ref), exit: false }); continue; }
    const unions = [own(value, "oneOf"), own(value, "anyOf")].filter(Array.isArray);
    if (unions.length) {
      // Union siblings constrain the branches; an open wrapper is not another branch.
      for (const branches of unions) {
        if (branches.length > 128) return [true];
        pending.push(...branches.map(value => ({ value, exit: false })));
      }
      continue;
    }
    nodes.push(value);
  }
  return nodes;
}

/** Dictionary keys originate in rejected output; only unambiguous named properties may be echoed. */
function schemaOwnedPath(schema: unknown, path: readonly PropertyKey[]): (string | number)[] {
  const budget = { remaining: 512 };
  let nodes = schemaNodes(schema, [schema], budget);
  return path.slice(0, 16).map(part => {
    if (typeof part === "number" && Number.isSafeInteger(part) && part >= 0) {
      nodes = schemaNodes(schema, nodes.map(node => node === true ? true : own(node, "items")), budget);
      return part;
    }
    const properties: unknown[] = [];
    const dictionary: unknown[] = [];
    for (const node of nodes) {
      if (node === true) { dictionary.push(true); continue; }
      const fields = own(node, "properties");
      if (typeof part === "string" && isObject(fields) && Object.hasOwn(fields, part)) properties.push(own(fields, part));
      const additional = own(node, "additionalProperties");
      if (additional !== undefined && additional !== false) dictionary.push(additional);
      else if (additional === undefined && (own(node, "type") === "object" || fields !== undefined || Object.keys(node).length === 0)) dictionary.push(true);
    }
    nodes = schemaNodes(schema, [...properties, ...dictionary], budget);
    return properties.length && !dictionary.length && typeof part === "string" && safeField.test(part) ? part : "field";
  });
}

/** Project finite host validation facts, excluding issue prose, rejected values and arbitrary params. */
export function creationOutputDiagnosticIssues(schema: unknown, issues: readonly z.ZodIssue[]): CreationOutputDiagnostic["issues"] {
  return issues.slice(0, 16).map(issue => {
    const parsedCode = issueCodeSchema.safeParse(issue.code);
    const expectedType = issue.code === "invalid_type" ? expectedTypeSchema.safeParse(issue.expected) : undefined;
    const constraint = issue.code === "custom" ? creationDocumentConstraintSchema.safeParse(issue.params?.constraint) : undefined;
    return {
      code: parsedCode.success ? parsedCode.data : "custom",
      path: schemaOwnedPath(schema, issue.path),
      ...(expectedType?.success ? { expected_type: expectedType.data } : {}),
      ...(constraint?.success ? { constraint: constraint.data } : {}),
    };
  });
}
