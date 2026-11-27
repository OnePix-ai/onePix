import type { AgentCapabilityCatalogV1, AgentExactModelSelectionV1 } from "@onepix/agent-contracts";
import type { PipelineAuthoring } from "@onepix/application";
import { creationShotContinuitySchema, type VideoCreationDocumentV2 } from "@onepix/domain";
import { z } from "zod";

const visualRole = creationShotContinuitySchema.shape.visuals.element.shape.role;
export const requiredVisualInputsSchema = z.partialRecord(visualRole, z.number().int().min(1).max(64))
  .refine(counts => Object.keys(counts).length > 0, "Expected at least one required visual input role");
type RequiredVisualInputs = z.infer<typeof requiredVisualInputsSchema>;

interface CreationVisualInputs {
  readonly required: RequiredVisualInputs;
  readonly hasFirstFrame: boolean;
}

/** Capture only the facts needed to validate the selected model. */
export function requiredCreationVisualInputs(document: VideoCreationDocumentV2, shot: VideoCreationDocumentV2["shots"][number]): CreationVisualInputs | undefined {
  const continuity = document.continuity;
  const scoped = continuity?.requirements?.filter(row => row.shot_ids.includes(shot.id)).flatMap(row => row.visual_inputs) ?? [];
  const associations = shot.continuity?.visuals ?? [];
  const locked = associations.filter(row => continuity?.visual_pins.some(pin => pin.id === row.pin_id && pin.locked));
  const inputs = new Map([...scoped, ...locked].map(input => [`${input.pin_id}:${input.role}`, input.role]));
  if (inputs.size === 0) return undefined;
  const required: RequiredVisualInputs = {};
  for (const role of inputs.values()) required[role] = (required[role] ?? 0) + 1;
  return { required, hasFirstFrame: associations.some(input => input.role === "first_frame") };
}

type StandardContinuityCapabilityReason = "shot_selection_unavailable" | "singular_role_conflict" | "video_selection_unavailable" |
  "video_roles_unknown" | "video_role_unsupported" | "last_frame_requires_first" | "visual_roles_not_retained";

export class StandardContinuityVideoCapabilityError extends Error {
  readonly reason: StandardContinuityCapabilityReason;
  readonly shotNumber: number | undefined;

  constructor(reason: StandardContinuityCapabilityReason, shotId: string, role?: z.infer<typeof visualRole>, shotNumber?: number) {
    super(`creation_continuity_capability:${reason}:${shotId}${role ? `:${role}` : ""}`);
    this.reason = reason;
    this.shotNumber = shotNumber;
  }
}

/** The native Workflow descriptor owns its positional slots. Direct models use catalog role evidence. */
export function assertStandardContinuityVideoCapabilities(
  standard: { readonly authoring?: Pick<PipelineAuthoring, "shots"> | undefined; readonly visual: AgentExactModelSelectionV1 | { readonly mode: "none" } },
  catalog: AgentCapabilityCatalogV1,
  shotId: string,
  { required, hasFirstFrame }: CreationVisualInputs,
  shotNumber?: number,
): void {
  const planned = standard.authoring?.shots?.find(row => row.id === shotId);
  const fail = (reason: StandardContinuityCapabilityReason, role?: z.infer<typeof visualRole>) => {
    throw new StandardContinuityVideoCapabilityError(reason, shotId, role, shotNumber);
  };
  if (!planned) return fail("shot_selection_unavailable");
  if (planned.visual_kind !== "video" || planned.source || planned.source_artifact || planned.source_work || planned.animation) return;
  for (const role of ["first_frame", "last_frame"] as const) {
    if ((required[role] ?? 0) > 1) fail("singular_role_conflict", role);
  }
  const selection = planned.selection ?? ("mode" in standard.visual ? undefined : standard.visual);
  const matches = selection ? catalog.filter(row => row.provider_id === selection.provider_id && row.profile_id === selection.profile_id &&
    row.model_id === selection.model_id && row.workflow?.workflow_id === selection.workflow_id && row.capabilities.includes("video")) : [];
  if (matches.length !== 1) return fail("video_selection_unavailable");
  if (selection?.workflow_id) return;
  const capability = matches[0]!;
  const supported = capability.video_input_roles;
  if (!supported) return fail("video_roles_unknown");
  for (const role of visualRole.options) {
    if (required[role] !== undefined && !supported.includes(role)) fail("video_role_unsupported", role);
  }
  if (required.last_frame && capability.direct_video?.last_frame_requires_first && (!hasFirstFrame || !supported.includes("first_frame"))) {
    fail("last_frame_requires_first", "last_frame");
  }
}
