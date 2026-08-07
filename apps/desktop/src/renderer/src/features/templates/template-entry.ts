import type { TemplateSummary } from "@onepix/contracts";

export interface TemplateEntryRequest {
  readonly digest: string;
  readonly id: string;
  readonly requestId: number;
  readonly version: string;
}

export function templateEntryRequest(
  template: TemplateSummary,
  requestId: number,
): TemplateEntryRequest {
  if (!Number.isSafeInteger(requestId) || requestId < 1) {
    throw new TypeError("Template entry request ID is invalid");
  }
  return Object.freeze({
    digest: template.digest,
    id: template.id,
    requestId,
    version: template.version,
  });
}

export function matchesTemplateEntry(
  template: TemplateSummary,
  request: TemplateEntryRequest,
): boolean {
  return template.digest === request.digest &&
    template.id === request.id &&
    template.version === request.version;
}
