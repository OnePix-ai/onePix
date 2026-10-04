import type { TemplateParameterSummary, TemplateSummary } from "@onepix/contracts";
import type { TemplateBundleRef } from "@onepix/domain";

export type TemplateParameterValue = boolean | number | string;
export type TemplateParameterValues = Readonly<Record<string, TemplateParameterValue>>;

export interface TemplateEntryRequest {
  readonly digest: string;
  readonly id: string;
  readonly parameters: TemplateParameterValues;
  readonly requestId: number;
  readonly version: string;
}

function defaultTemplateParameterValue(
  schema: TemplateParameterSummary,
): TemplateParameterValue {
  if (schema.default !== undefined) return schema.default;
  if (schema.enum !== undefined) return schema.enum[0]!;
  if (schema.type === "boolean") return false;
  if (schema.type === "integer") {
    const minimum = schema.minimum === undefined ? undefined : Math.ceil(schema.minimum);
    const maximum = schema.maximum === undefined ? undefined : Math.floor(schema.maximum);
    return minimum ?? (maximum === undefined ? 0 : Math.min(0, maximum));
  }
  if (schema.type === "number") {
    return schema.minimum ??
      (schema.maximum === undefined ? 0 : Math.min(0, schema.maximum));
  }
  return "";
}

export function defaultTemplateParameterValues(
  template: TemplateSummary,
): TemplateParameterValues {
  return Object.freeze(Object.fromEntries(
    Object.entries(template.parameters).map(([name, schema]) => [
      name,
      defaultTemplateParameterValue(schema),
    ]),
  ));
}

function parameterValueMatches(
  schema: TemplateParameterSummary,
  value: TemplateParameterValue,
): boolean {
  if (schema.enum !== undefined &&
    !schema.enum.some((candidate) => Object.is(candidate, value))) return false;
  if (schema.type === "boolean") return typeof value === "boolean";
  if (schema.type === "string") return typeof value === "string";
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  if (schema.type === "integer" && !Number.isInteger(value)) return false;
  if (schema.minimum !== undefined && value < schema.minimum) return false;
  if (schema.maximum !== undefined && value > schema.maximum) return false;
  return true;
}

function validatedTemplateParameterValues(
  template: TemplateSummary,
  candidate: TemplateParameterValues,
): TemplateParameterValues {
  const expectedNames = Object.keys(template.parameters).sort();
  const candidateNames = Object.keys(candidate).sort();
  if (expectedNames.length !== candidateNames.length ||
    expectedNames.some((name, index) => name !== candidateNames[index])) {
    throw new TypeError("Template entry parameters do not match the template schema");
  }
  for (const name of expectedNames) {
    const schema = template.parameters[name]!;
    const value = candidate[name]!;
    if (!parameterValueMatches(schema, value)) {
      throw new TypeError(`Template entry parameter is invalid: ${name}`);
    }
  }
  return Object.freeze({ ...candidate });
}

export function templateEntryRequest(
  template: TemplateSummary,
  requestId: number,
  parameters: TemplateParameterValues = defaultTemplateParameterValues(template),
): TemplateEntryRequest {
  if (!Number.isSafeInteger(requestId) || requestId < 1) {
    throw new TypeError("Template entry request ID is invalid");
  }
  return Object.freeze({
    digest: template.digest,
    id: template.id,
    parameters: validatedTemplateParameterValues(template, parameters),
    requestId,
    version: template.version,
  });
}

export function matchesTemplateEntry(
  template: TemplateSummary,
  request: TemplateEntryRequest,
): boolean {
  return matchesTemplateBundle(template, request);
}

export function matchesTemplateBundle(
  template: TemplateSummary,
  bundle: Pick<TemplateBundleRef, "digest" | "id" | "version">,
): boolean {
  return template.digest === bundle.digest &&
    template.id === bundle.id &&
    template.version === bundle.version;
}
