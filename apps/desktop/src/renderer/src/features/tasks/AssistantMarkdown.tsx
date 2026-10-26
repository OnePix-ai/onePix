import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

const allowedElements = [
  "p", "h1", "h2", "h3", "h4", "h5", "h6", "ol", "ul", "li",
  "strong", "em", "blockquote", "code", "pre", "a", "img", "br", "hr",
  "table", "thead", "tbody", "tr", "th", "td", "del",
];

function safeWebUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? value : undefined;
  } catch {
    return undefined;
  }
}

interface MarkdownNode {
  type: string;
  value?: string;
  url?: string;
  children?: MarkdownNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}

function chineseAutolinkBoundary(value: string): number {
  const opening = "（【《〈「『〔〖〘〚";
  const closing = "）】》〉」』〕〗〙〛";
  const expected: string[] = [];
  for (let index = 0; index < value.length; index++) {
    const character = value[index]!;
    const opener = opening.indexOf(character);
    if (opener >= 0) expected.push(closing[opener]!);
    else if (closing.includes(character)) {
      if (expected.at(-1) === character) expected.pop();
      else return index;
    } else if (/[，。！？；、]/u.test(character)) return index;
  }
  return -1;
}

function remarkChineseAutolinkBoundaries() {
  return (tree: MarkdownNode, file: { value: unknown }): void => {
    if (typeof file.value !== "string") return;
    const source = file.value;
    const visit = (parent: MarkdownNode): void => {
      if (!parent.children) return;
      for (let index = 0; index < parent.children.length; index++) {
        const node = parent.children[index]!;
        const text = node.children?.length === 1 ? node.children[0] : undefined;
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        // Source positions distinguish GFM bare links from explicit Markdown and <autolinks>.
        if (node.type === "link" && text?.type === "text" && typeof text.value === "string"
          && start !== undefined && end !== undefined && /^https?:\/\//i.test(source.slice(start, end))) {
          const boundary = chineseAutolinkBoundary(text.value);
          if (boundary > 0) {
            const suffix = text.value.slice(boundary);
            node.url = text.value.slice(0, boundary);
            text.value = node.url;
            parent.children.splice(index + 1, 0, { type: "text", value: suffix });
          }
        }
        visit(node);
      }
    };
    visit(tree);
  };
}

const components: Components = {
  // The renderer has no arbitrary external-navigation capability. Keep destinations
  // selectable without presenting a link that the main window would silently deny.
  a: ({ children, href }) => href
    ? <span className="assistant-markdown-link">{children} (<span className="assistant-markdown-url">{href}</span>)</span>
    : <span>{children}</span>,
  // Assistant text is untrusted: image syntax must not trigger remote requests.
  img: ({ alt }) => alt ? <span>{alt}</span> : null,
  table: ({ children }) => <div className="assistant-markdown-table"><table>{children}</table></div>,
};

export function AssistantMarkdown({ children }: { readonly children: string }): React.JSX.Element {
  return (
    <div className="assistant-markdown">
      <Markdown
        allowedElements={allowedElements}
        components={components}
        remarkPlugins={[remarkGfm, remarkChineseAutolinkBoundaries]}
        skipHtml
        urlTransform={safeWebUrl}
      >
        {children}
      </Markdown>
    </div>
  );
}
