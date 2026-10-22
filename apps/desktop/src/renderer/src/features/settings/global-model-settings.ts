import type {
  RendererProviderProfile,
  RendererProviderTemplate,
} from "./provider-form-state.js";

type Api = Window["onePix"];

export type GlobalModelSettings = Awaited<
  ReturnType<Api["providers"]["settings"]>
>["global_model_settings"];
export type GlobalModelSelection = NonNullable<
  GlobalModelSettings["defaults"]["text"]
>;
export type GlobalModelCapability = Exclude<
  keyof GlobalModelSettings["defaults"],
  "workflow"
>;
export type ManagedToolName = NonNullable<
  RendererProviderProfile["models"][number]["managed_tools"]
>[number];

export interface GlobalModelChoice {
  readonly alias: string;
  readonly key: string;
  readonly label: string;
  readonly managed_tools: readonly ManagedToolName[];
  readonly selection: GlobalModelSelection;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function globalModelSelectionKey(
  selection: GlobalModelSelection | undefined,
): string {
  if (selection === undefined) return "";
  return JSON.stringify([
    selection.provider_id,
    selection.profile_id,
    selection.model_id,
    selection.workflow_id ?? "",
  ]);
}

function supportsScope(
  profile: RendererProviderProfile,
  templates: readonly RendererProviderTemplate[],
  scope: "agent-interactive" | "direct",
): boolean {
  const template = templates.find(({ template_id }) =>
    template_id === profile.template_id
  );
  return template?.invocation_scopes.includes(scope) ?? scope === "direct";
}

export function globalModelChoices(
  profiles: readonly RendererProviderProfile[],
  templates: readonly RendererProviderTemplate[],
  capability: GlobalModelCapability | "planning",
): readonly GlobalModelChoice[] {
  const requiredCapability = capability === "planning" ? "text" : capability;
  const scope = capability === "planning" ? "agent-interactive" : "direct";
  return profiles
    .filter((profile) => profile.enabled && supportsScope(profile, templates, scope))
    .flatMap((profile) => profile.models
      .filter((model) =>
        model.verified && model.capabilities.includes(requiredCapability) &&
        (capability !== "planning" || model.output_modalities.includes("json"))
      )
      .map((model): GlobalModelChoice => {
        const selection = {
          model_id: model.model_id,
          profile_id: profile.profile_id,
          provider_id: profile.provider_id,
        };
        return {
          alias: profile.alias,
          key: globalModelSelectionKey(selection),
          label: model.model_id,
          managed_tools: capability === "planning" ? model.managed_tools ?? [] : [],
          selection,
        };
      }))
    .sort((left, right) =>
      compareText(left.alias, right.alias) || compareText(left.label, right.label)
    );
}

export function globalModelChoiceByKey(
  choices: readonly GlobalModelChoice[],
  key: string,
): GlobalModelChoice | undefined {
  return choices.find((choice) => choice.key === key);
}
