import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectTag } from "@tellfix/shared";

import { api } from "../lib/api";
import { ProjectTagsSettings } from "./ProjectTagsSettings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const TAG: ProjectTag = {
  id: "tag1",
  projectId: "p1",
  name: "Checkout",
  slug: "checkout",
  createdAt: "2026-07-01T00:00:00.000Z",
};

async function render(canManage: boolean) {
  vi.spyOn(api, "listProjectTags").mockResolvedValue([TAG]);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => {
    root.render(<ProjectTagsSettings projectId="p1" canManage={canManage} />);
  });
  return host;
}

describe("ProjectTagsSettings", () => {
  it("lets an owner or admin add, rename and delete tags", async () => {
    const host = await render(true);
    expect(host.textContent).toContain("Checkout");
    expect(host.querySelector('[aria-label="New tag name"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Rename tag Checkout"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Delete tag Checkout"]')).not.toBeNull();
  });

  it("shows a member the tags without the controls the backend would refuse", async () => {
    const host = await render(false);
    expect(host.textContent).toContain("Checkout");
    expect(host.querySelector('[aria-label="New tag name"]')).toBeNull();
    expect(host.querySelector('[aria-label="Rename tag Checkout"]')).toBeNull();
    expect(host.querySelector('[aria-label="Delete tag Checkout"]')).toBeNull();
  });

  it("exposes an accessible name on the cancel editing tag button and hides its icon", async () => {
    const host = await render(true);
    const renameBtn = host.querySelector<HTMLButtonElement>('[aria-label="Rename tag Checkout"]')!;
    act(() => renameBtn.click());

    const cancelBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Cancel editing tag"]');
    expect(cancelBtn).not.toBeNull();
    expect(cancelBtn?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");

    act(() => cancelBtn?.click());
    expect(host.querySelector('button[aria-label="Cancel editing tag"]')).toBeNull();
  });
});
