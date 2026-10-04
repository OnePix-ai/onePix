import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "../../src/renderer/src/App.js";

const root = document.getElementById("root");

if (root === null) {
  throw new Error("Renderer layout fixture root is unavailable");
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
