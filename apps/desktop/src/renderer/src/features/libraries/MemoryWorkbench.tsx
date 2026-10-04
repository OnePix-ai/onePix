import { ResourceSettingsWorkbench } from "./ResourceSettingsWorkbench.js";
import type { ResourceSettingsProps } from "./ResourceSettingsData.js";
export function MemoryWorkbench(props: ResourceSettingsProps): React.JSX.Element {
  return <ResourceSettingsWorkbench {...props} kind="memory"/>;
}
