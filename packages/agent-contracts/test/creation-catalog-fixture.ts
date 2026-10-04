import { resourceChangesPageSchema } from "@onepix/domain";
export const catalogFixture = (through = 0, after = 0, snapshot = through, inventory = "a".repeat(64)) => resourceChangesPageSchema.parse({
  schema_version:1, scope:{kind:"global"}, system_inventory_digest:inventory, after_revision:after, through_revision:through, catalog_revision:snapshot,
  items: through > after ? [{catalog_revision:through,operation_id:"resource_operation_fixture",action:"update",resource_ref:{kind:"style",id:"style_1",scope:{kind:"global"},revision:through,digest:"b".repeat(64)},default_bindings:[],committed_at:"2026-09-10T00:00:00Z"}] : [],
  ...(through < snapshot ? {next_cursor:{schema_version:1,scope:{kind:"global"},system_inventory_digest:inventory,after_revision:through,catalog_revision:snapshot}} : {}),
});
