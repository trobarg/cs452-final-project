import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { releaseMenusAfterMouseUse } from "./keys.ts";
import "./styles.css";

releaseMenusAfterMouseUse();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
