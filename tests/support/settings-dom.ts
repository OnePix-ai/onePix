// Keep DSH's hidden sprite in the document for icon lookup and disposal.
// Scanning thousands of symbols on every Testing Library query against
// document.body otherwise delays unrelated form and editor updates.
if (typeof window !== "undefined" && "happyDOM" in window && document.body) {
  const prepend = document.body.prepend.bind(document.body);
  document.body.prepend = (...nodes) => {
    const [sprite] = nodes;
    if (nodes.length === 1 && sprite instanceof Element &&
        sprite.matches('svg[data-dsh-icon-sprite][aria-hidden="true"]')) {
      document.head.append(sprite);
      return;
    }
    prepend(...nodes);
  };
}

// happy-dom treats the first compound in :has(A > B) as the whole test.
// DSH's empty-group rule then hides every preference, including filled cards.
// For this fixture there is one card per group. Check its leaf's emptiness
// directly, leaving the real shell and all other selectors untouched.
if (typeof document !== "undefined" && typeof CSSStyleSheet !== "undefined") {
  const probe = document.createElement("div");
  probe.innerHTML = '<div class="card"><div data-slot><span></span></div></div>';
  if (probe.matches(":has(.card > [data-slot]:empty)")) {
    const original = CSSStyleSheet.prototype.replaceSync;
    CSSStyleSheet.prototype.replaceSync = function (text) {
      original.call(this, text.replace(
        /:has\(\.[\w-]+\s*>\s*\[data-slot=['"]?settings\.general\.group['"]?\]\s*>\s*\[data-slot-item\](?:\s*>\s*(\[data-slot\]:only-child))?:empty\)/g,
        (_, leaf: string | undefined) => `:has(${leaf ?? "[data-slot-item]"}:empty)`,
      ));
    };
  }
}
