import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.js";
import { disposeWorkspace } from "./workspace-client.js";
import { RendererErrorBoundary } from "./RendererErrorBoundary.js";
import "./app.css";
import "./features/render-styles/render-style.css";

const root = document.getElementById("root");
if (root === null) throw new Error("Renderer root is unavailable");

createRoot(root).render(
  <StrictMode>
    <RendererErrorBoundary>
      <App />
    </RendererErrorBoundary>
  </StrictMode>,
);

window.addEventListener("pagehide", event => {
  if (!event.persisted) disposeWorkspace();
});
