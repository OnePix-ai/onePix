// happy-dom omits FontFaceSet. The official DSH input toolbar listens for
// font load completion to recompute the space available for its controls.
if (typeof document !== "undefined" && !document.fonts) {
  Object.defineProperty(document, "fonts", { configurable: true, value: new window.EventTarget() });
}
// Node may expose a storage placeholder without methods. Use the renderer
// window's actual origin-scoped Storage for DSH's unload checks.
if (typeof window !== "undefined" && typeof globalThis.localStorage?.getItem !== "function") {
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: new window.Storage() });
}
