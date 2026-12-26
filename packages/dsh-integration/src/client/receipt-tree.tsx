import { getClient } from "./modules.js";

/** The host owns the sole copy action and the allowlist behind it. */
export function ReceiptTree({ data, label, expand, collapse }: {
  data: object;
  label: string;
  expand: string;
  collapse: string;
}) {
  const { JsonTree } = getClient().primitives;
  return <JsonTree data={data} label={label} copyable={false} expandTopLevel labels={{
    expandNode: expand, collapseNode: collapse,
    copyValue: "", copyJson: "", copyPath: "", copyPrettyJson: "", copyCompactJson: "",
    copied: "", copyFailed: "", copyButtonTitle: action => action,
  }} />;
}
