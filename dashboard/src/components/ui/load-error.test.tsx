import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LoadError } from "./load-error";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  document.body.innerHTML = "";
});

describe("LoadError", () => {
  it.each(["page", "section", "inline"] as const)(
    "renders role=alert and invokes onRetry for %s variant",
    (variant) => {
      const onRetry = vi.fn();
      const host = document.body.appendChild(document.createElement("div"));
      const root = createRoot(host);
      roots.push(root);

      act(() => {
        root.render(<LoadError variant={variant} message="Network failed" onRetry={onRetry} />);
      });

      const alert = host.querySelector('[role="alert"]');
      expect(alert).not.toBeNull();
      expect(alert?.textContent).toContain("Network failed");

      const button = host.querySelector("button");
      expect(button?.textContent).toBe("Try again");
      act(() => {
        button?.click();
      });
      expect(onRetry).toHaveBeenCalledTimes(1);
    },
  );
});
