import { AgentPlanningFailure } from "@onepix/agent-contracts";
import { selectStandardDefaultTemplate } from "@onepix/application";
import {
  templateBundleRefSchema,
  type TemplateBundleRef,
} from "@onepix/domain";

const assetDefaultTemplateId = "onepix.1080x1920.asset-default";

interface DesktopAgentPlanningTemplateCandidate {
  readonly category: "static" | "image" | "video";
  readonly digest: string;
  readonly id: string;
  readonly version: string;
}

export interface DesktopAgentPlanningTemplateCatalog {
  list(): Promise<readonly DesktopAgentPlanningTemplateCandidate[]>;
}

export type DesktopAgentPlanningDefaultTemplateResolver = (
  kind: "standard" | "asset-based",
) => Promise<TemplateBundleRef>;
export type DesktopAgentPlanningTemplateCategoryResolver = (
  template: TemplateBundleRef,
) => Promise<DesktopAgentPlanningTemplateCandidate["category"]>;

function boundedTemplateReference(
  candidate: DesktopAgentPlanningTemplateCandidate,
): TemplateBundleRef | undefined {
  const parsed = templateBundleRefSchema.safeParse({
    digest: candidate.digest,
    id: candidate.id,
    version: candidate.version,
  });
  return parsed.success ? parsed.data : undefined;
}

export class DesktopAgentPlanningTemplateUnavailable extends AgentPlanningFailure {
  constructor(){super({
    code: "invalid_request",
    diagnostic: {
      reason: "invalid_planning_input",
      schema_version: 1,
      stage: "plan_validation",
    },
    retryable: false,
  });}
}
function missingDefaultTemplate(): AgentPlanningFailure {return new DesktopAgentPlanningTemplateUnavailable();}

export function createDesktopAgentPlanningDefaultTemplateResolver(
  catalog: DesktopAgentPlanningTemplateCatalog,
): DesktopAgentPlanningDefaultTemplateResolver {
  return async (kind) => {
    const candidates = await catalog.list();
    // Absence is a bounded availability issue; corrupt identity/digest remains an error.
    for(const candidate of candidates.filter(row=>row.id===(kind==="standard"?"onepix.1080x1920.image-default":assetDefaultTemplateId)))templateBundleRefSchema.parse({id:candidate.id,version:candidate.version,digest:candidate.digest});
    const selected = kind === "standard"
      ? selectStandardDefaultTemplate(candidates)
      : candidates.find((candidate) =>
          candidate.id === assetDefaultTemplateId &&
          boundedTemplateReference(candidate) !== undefined
        );
    if (selected === undefined) throw missingDefaultTemplate();
    const reference = boundedTemplateReference(selected);
    if (reference === undefined) throw missingDefaultTemplate();
    return reference;
  };
}

export function createDesktopAgentPlanningTemplateCategoryResolver(
  catalog: DesktopAgentPlanningTemplateCatalog,
): DesktopAgentPlanningTemplateCategoryResolver {
  return async (template) => {
    const selected = (await catalog.list()).find((candidate) =>
      candidate.id === template.id &&
      candidate.version === template.version &&
      candidate.digest === template.digest
    );
    if (selected === undefined) throw missingDefaultTemplate();
    return selected.category;
  };
}
