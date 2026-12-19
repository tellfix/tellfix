import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { Feedback } from "./feedback";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
    <Feedback />
  </StrictMode>,
);
