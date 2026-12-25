import { html, parse, serialize, type DefaultTreeAdapterTypes } from "parse5";
import { parse as parseCss } from "postcss";

// Keep this as a document snapshot. An HTML file grants no access to its siblings,
// remote resources, onePix protocols, forms, executable code or further documents.
const elements = new Set([
  "html", "head", "style", "body", "header", "footer", "nav", "main", "aside", "section", "article",
  "address", "h1", "h2", "h3", "h4", "h5", "h6", "div", "span", "p", "pre", "blockquote", "br", "hr",
  "a", "b", "bdi", "bdo", "del", "em", "i", "ins", "s", "u", "code", "kbd", "mark", "small", "strong",
  "sub", "sup", "wbr", "time", "output", "label", "button", "select", "option", "details", "summary",
  "ol", "ul", "li", "dl", "dt", "dd", "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption",
  "colgroup", "col", "figure", "figcaption", "img", "video", "audio", "progress", "meter",
]);
const attributes = new Set([
  "lang", "dir", "title", "id", "class", "hidden", "alt", "aria-label", "width", "height",
  "colspan", "rowspan", "open", "selected", "disabled", "start", "reversed", "controls",
]);
const embeddedImage = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/iu;
const resourceCss = /[\\<]|(?:url|image-set|image|src|attr|paint|element|cross-fade)\s*\(/iu;

function staticStyles(source: string): string {
  try {
    const sheet = parseCss(source);
    sheet.walkComments(comment => { comment.remove(); });
    sheet.walkAtRules(rule => {
      if (!["media", "supports", "container", "layer"].includes(rule.name)) rule.remove();
    });
    sheet.walkDecls(property => {
      if (resourceCss.test(property.value)) property.remove();
    });
    const result = sheet.toString();
    return resourceCss.test(result) ? "" : result;
  } catch {
    // An invalid stylesheet must not prevent previewing the rest of the document.
    return "";
  }
}

/** Use a non-browser parser before passing any markup to the Renderer or CLI. */
export function staticHtmlPreview(source: string): string {
  const document = parse(source);
  let remaining = 20_000;
  function clean(parent: DefaultTreeAdapterTypes.ParentNode, depth: number): void {
    if (depth > 100) throw Error("html_preview_depth_exceeded");
    parent.childNodes = parent.childNodes.filter(node => {
      if (--remaining < 0) throw Error("html_preview_nodes_exceeded");
      if (!("tagName" in node)) {
        if (node.nodeName !== "#text") return false;
        if ("tagName" in parent && parent.tagName === "style") node.value = staticStyles(node.value);
        return true;
      }
      if (node.namespaceURI !== html.NS.HTML || !elements.has(node.tagName)) return false;
      node.attrs = node.attrs.filter(attribute => {
        if (attribute.namespace || attribute.prefix) return false;
        if (attribute.name === "style") {
          attribute.value = staticStyles(attribute.value);
          return attribute.value !== "";
        }
        if (node.tagName === "img" && attribute.name === "src") return embeddedImage.test(attribute.value);
        return attributes.has(attribute.name);
      });
      clean(node, depth + 1);
      return true;
    });
  }
  clean(document, 0);
  return "<!doctype html>" + serialize(document);
}
