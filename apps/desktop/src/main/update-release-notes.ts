import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";

const blockTags = new Set(["p", "div", "li", "ul", "ol", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "pre", "blockquote", "tr"]);

/** GitHub's Atom feed supplies HTML. Parse inertly; never render or execute it. */
export function updateReleaseNotesText(value: string): string {
  const root = parseFragment(value.slice(0, 65_536));
  const stack: Array<DefaultTreeAdapterTypes.Node | string> = [...root.childNodes].reverse();
  const parts: string[] = [];
  while (stack.length) {
    const node = stack.pop()!;
    if (typeof node === "string") { parts.push(node); continue; }
    if (node.nodeName === "#text" && "value" in node) { parts.push(node.value); continue; }
    if (["script", "style", "template"].includes(node.nodeName)) continue;
    const block = blockTags.has(node.nodeName);
    if (block) { parts.push("\n"); stack.push("\n"); }
    if ("childNodes" in node) stack.push(...[...node.childNodes].reverse());
  }
  return parts.join("").replace(/[\t \r]+/gu, " ").replace(/ *\n */gu, "\n")
    .replace(/\n{2,}/gu, "\n").trim().slice(0, 16_384);
}
