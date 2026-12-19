import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Feedback } from "./feedback";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Feedback />
  </StrictMode>,
);
