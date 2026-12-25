import { useEffectEvent, useLayoutEffect, useRef } from "react";
import { useI18n } from "../../localization/LocaleProvider.js";

interface Props {
  readonly html: string;
  readonly label: string;
  readonly onClose: () => void;
  readonly onError: () => void;
}

/**
 * The owner has already parsed the file and removed all active content. Never load a
 * URL or give source markup to srcdoc. The parent needs DOM access to the blank frame
 * to install scoped styles without loosening the application's inline-style CSP.
 */
function showSnapshot(frame: HTMLIFrameElement, html: string, close: () => void): () => void {
  const doc = frame.contentDocument;
  const view = frame.contentWindow;
  if (!doc || !view || doc.URL !== "about:blank") throw Error("html_preview_unavailable");
  const policy = doc.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = "default-src 'none'; img-src data:; base-uri 'none'; form-action 'none'";
  doc.head.replaceChildren(policy);

  const source = new DOMParser().parseFromString(html, "text/html");
  const sheets: CSSStyleSheet[] = [];
  for (const style of source.querySelectorAll("style")) {
    const sheet = new (view as Window & typeof globalThis).CSSStyleSheet();
    sheet.replaceSync(style.textContent);
    sheets.push(sheet);
    style.remove();
  }
  doc.adoptedStyleSheets = sheets;
  const body = doc.importNode(source.body, true);
  const inline = [body, ...body.querySelectorAll<HTMLElement>("[style]")].map(node => {
    const value = node.getAttribute("style");
    node.removeAttribute("style");
    return { node, value };
  });
  for (const attr of source.documentElement.attributes) {
    if (attr.name === "style") doc.documentElement.style.cssText = attr.value;
    else doc.documentElement.setAttribute(attr.name, attr.value);
  }
  doc.body.replaceWith(body);
  for (const { node, value } of inline) if (value) node.style.cssText = value;
  const keydown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  };
  doc.addEventListener("keydown", keydown);
  return () => doc.removeEventListener("keydown", keydown);
}

export function StaticHtmlPreview({ html, label, onClose, onError }: Props): React.JSX.Element {
  const { t } = useI18n();
  const frame = useRef<HTMLIFrameElement>(null);
  const close = useEffectEvent(onClose);
  const fail = useEffectEvent(onError);
  useLayoutEffect(() => {
    // A frame without a URL can have finished loading before React binds onLoad.
    try { return showSnapshot(frame.current!, html, close); }
    catch { fail(); return undefined; }
  }, [html]);
  return <>
    <p className="project-html-preview-note">{t("workspace.files.staticPreview")}</p>
    <iframe
      className="project-html-preview"
      title={label}
      sandbox="allow-same-origin"
      referrerPolicy="no-referrer"
      ref={frame}
    />
  </>;
}
