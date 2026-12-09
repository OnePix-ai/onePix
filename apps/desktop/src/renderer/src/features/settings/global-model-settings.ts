import type { ModelReasoningCapabilityV1, PlanningVerificationConfigurations } from "@onepix/model-ports";
import { isModelCapabilityCandidate, isProviderModelAvailableForScope } from "@onepix/model-ports";
import type { AppLocale } from "../../localization/core.js";
import { localizedProviderAlias } from "../../localization/provider-names.js";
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
  readonly context_window_tokens?: number | undefined;
  readonly reasoning_capability?: ModelReasoningCapabilityV1 | undefined;
  readonly alias: string;
  readonly key: string;
  readonly label: string;
  readonly managed_tools: readonly ManagedToolName[];
  readonly planning_capability?: "unknown" | "supported" | "unsupported" | undefined;
  readonly image_probe_state?: "unknown" | "supported" | "unsupported" | undefined;
  readonly planning_verification_key?: string | undefined;
  readonly planning_configurations?: PlanningVerificationConfigurations | undefined;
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
  locale: AppLocale = "en-US",
): readonly GlobalModelChoice[] {
  const requiredCapability = capability === "planning" ? "text" : capability;
  const scope = capability === "planning" ? "agent-interactive" : "direct";
  return profiles
    .filter((profile) => profile.enabled && supportsScope(profile, templates, scope))
    .flatMap((profile) => profile.models
      .filter((model) =>
        isProviderModelAvailableForScope(profile, model.model_id, scope) &&
        isModelCapabilityCandidate(model, requiredCapability)
      )
      .map((model): GlobalModelChoice => {
        const selection = {
          model_id: model.model_id,
          profile_id: profile.profile_id,
          provider_id: profile.provider_id,
        };
        return {
          alias: localizedProviderAlias(profile, locale),
          key: globalModelSelectionKey(selection),
          label: model.model_id,
          managed_tools: capability === "planning" ? model.managed_tools ?? [] : [],
          ...(capability === "planning" ? { planning_capability: model.planning_capability ?? "unknown", image_probe_state: model.image_probe_state, planning_verification_key: model.planning_verification_key, planning_configurations: model.planning_configurations, context_window_tokens: model.context_window_tokens, reasoning_capability: model.reasoning_capability } : {}),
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
