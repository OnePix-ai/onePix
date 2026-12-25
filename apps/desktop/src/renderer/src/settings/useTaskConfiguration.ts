import {DEFAULT_TASK_CONFIGURATION,taskConfigurationSchema} from "@onepix/contracts/settings";
import {useSettings} from "./SettingsProvider.js";

/** Missing preferences use product defaults; invalid saved limits must not silently loosen authorization. */
export function useTaskConfiguration() {
  const settings=useSettings();
  const parsed=taskConfigurationSchema.safeParse(settings.snapshot.task_configuration === undefined ? DEFAULT_TASK_CONFIGURATION : settings.snapshot.task_configuration);
  return {...settings, configuration:parsed.success?parsed.data:undefined,
    ready:settings.state==="ready"&&!settings.saving&&parsed.success};
}
