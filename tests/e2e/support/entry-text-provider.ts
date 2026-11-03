/** Configure the controlled provider through the same public settings operations as the App. */
export async function configureEntryTextProvider({ alias, origin }: { alias: string; origin: string }): Promise<void> {
  const profile = await window.onePix.providers.create({ alias, template_id: "ollama" });
  await window.onePix.providers.update({ profile_id: profile.profile_id, enabled: true, endpoint: { origin }, model_ids: ["entry-model"] });
  const catalog = await window.onePix.providers.refreshModels(profile.profile_id);
  if (!catalog.models.some(model => model.model_id === "entry-model")) throw Error("entry_model_catalog_missing");
  await window.onePix.providers.setDefault({ capability: "text", model_id: "entry-model", profile_id: profile.profile_id });
  const probe = await window.onePix.providers.probeModelCapabilities({ schema_version: 1, profile_id: profile.profile_id, model_id: "entry-model", reuse_verified: true,
    probe_authorization: { allow_unknown_cost: true, max_calls: 1 } });
  if (probe.observation.state !== "supported") throw Error(`entry_model_probe:${probe.observation.reason}`);
}
