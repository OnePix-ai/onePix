import { ResourceSettingsWorkbench } from "./ResourceSettingsWorkbench.js";
import type { ResourceSettingsProps } from "./ResourceSettingsData.js";
export function KnowledgeWorkbench(props: ResourceSettingsProps): React.JSX.Element {
  return <ResourceSettingsWorkbench {...props} kind="knowledge"/>;
}
