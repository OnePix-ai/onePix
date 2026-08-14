import { z } from "zod";

import { modelDescriptorSchema, type ModelDescriptor } from "./descriptor.js";
import { providerProfileIdSchema, type ProviderProfileId } from "./profile-id.js";
import { providerAliasSchema, type ProviderAlias } from "./template.js";
import { workflowDescriptorSchema, type WorkflowDescriptor } from "./workflow-descriptor.js";

export interface ConfiguredModelCatalogEntry {
  readonly alias: ProviderAlias;
  readonly model: ModelDescriptor;
  readonly profile_id: ProviderProfileId;
}

export const configuredModelCatalogEntrySchema = z.object({
  alias: providerAliasSchema,
  model: modelDescriptorSchema,
  profile_id: providerProfileIdSchema,
}).strict();

export interface ConfiguredWorkflowCatalogEntry {
  readonly alias: ProviderAlias;
  readonly profile_id: ProviderProfileId;
  readonly workflow: WorkflowDescriptor;
}

export const configuredWorkflowCatalogEntrySchema = z.object({
  alias: providerAliasSchema,
  profile_id: providerProfileIdSchema,
  workflow: workflowDescriptorSchema,
}).strict();
