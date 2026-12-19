import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App.tsx";
import { configureDisplayFont } from "./utils/displayFont";
import { initSentry } from "./utils/sentry";

initSentry();
configureDisplayFont();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
