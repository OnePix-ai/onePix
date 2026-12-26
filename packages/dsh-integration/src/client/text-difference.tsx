import { useState } from "react";
import { getClient } from "./modules.js";

interface DifferenceProps {
  heading: string;
  before: string | null;
  after: string | null;
  labels: {
    before: string;
    after: string;
    copy: string;
    copied: string;
    wrap: string;
    unwrap: string;
    collapse: string;
    expand: (hidden: number) => string;
  };
  source?: {label: string; open: () => void} | undefined;
}

/** Public text and host-owned navigation only. A heading is never resolved as a path. */
export function TextDifference({heading, before, after, labels, source}: DifferenceProps) {
  const {DiffBlock, QuotePreview, ReferenceChip} = getClient().primitives;
  const [excerpt, setExcerpt] = useState<"before" | "after">();
  const selected = excerpt === "before" ? before : after;
  return <>
    <DiffBlock diffs={[{path:heading, oldText:before, newText:after ?? ""}]} labels={{
      codeLabel:heading, copy:labels.copy, copied:labels.copied, wrapLabel:labels.wrap, unwrapLabel:labels.unwrap,
      collapse:labels.collapse, collapseAria:labels.collapse, expand:labels.expand, expandAria:labels.expand,
    }}/>
    <div>
      {(["before", "after"] as const).map(side => (side === "before" ? before : after) !== null &&
        <ReferenceChip key={side} appearance="file" label={labels[side]} title={labels[side]}
          onActivate={() => setExcerpt(current => current === side ? undefined : side)}/>)}
      {source && <ReferenceChip appearance="session" label={source.label} title={source.label} onActivate={source.open}/>}
    </div>
    {excerpt && selected !== null && <QuotePreview text={selected} />}
  </>;
}
