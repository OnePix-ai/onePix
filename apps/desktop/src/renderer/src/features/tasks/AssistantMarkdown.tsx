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
        remarkPlugins={[remarkGfm]}
        skipHtml
        urlTransform={safeWebUrl}
      >
        {children}
      </Markdown>
    </div>
  );
}
