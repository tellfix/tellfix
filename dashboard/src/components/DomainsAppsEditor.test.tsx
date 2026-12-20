import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@tellfix/shared";

const updateProjectMock = vi.fn();

vi.mock("../lib/api", () => ({
  api: {
    updateProject: (...args: unknown[]) => updateProjectMock(...args),
  },
  isAuthRedirect: () => false,
}));

import { AppsEditor } from "./AppsEditor";
import { DomainsEditor } from "./DomainsEditor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

function mount(node: React.ReactElement) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(node));
  return host;
}

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
  updateProjectMock.mockReset();
});

function assertChipRemoveButton(btn: HTMLButtonElement | null, label: string) {
  expect(btn, label).not.toBeNull();
  const classes = btn!.className.split(/\s+/);
  expect(btn!.getAttribute("data-slot")).toBe("button");
  expect(btn!.type).toBe("button");
  expect(classes).toContain("size-6");
  expect(classes).toContain("min-h-[24px]");
  expect(classes).toContain("min-w-[24px]");
  expect(classes).toContain("focus-ring");
  expect(btn!.querySelector("svg")?.getAttribute("class")).toContain("size-3");
}

describe("DomainsEditor and AppsEditor target sizes", () => {
  it("renders 24x24px Button icon-sm chip remove buttons in DomainsEditor and removes a domain", async () => {
    const onChange = vi.fn();
    updateProjectMock.mockResolvedValueOnce({
      allowedOrigins: ["https://beta.example.com"],
    } as Partial<Project>);

    const host = mount(
      <DomainsEditor
        projectId="proj_1"
        origins={["https://app.example.com", "https://beta.example.com"]}
        onChange={onChange}
      />,
    );

    const removeApp = host.querySelector<HTMLButtonElement>('button[aria-label="Remove app.example.com"]');
    const removeBeta = host.querySelector<HTMLButtonElement>('button[aria-label="Remove beta.example.com"]');
    assertChipRemoveButton(removeApp, "Remove app.example.com");
    assertChipRemoveButton(removeBeta, "Remove beta.example.com");

    await act(async () => removeApp!.click());
    expect(updateProjectMock).toHaveBeenCalledWith("proj_1", {
      allowedOrigins: ["https://beta.example.com"],
    });
    expect(onChange).toHaveBeenCalledWith(["https://beta.example.com"]);
  });

  it("renders 24x24px Button icon-sm chip remove buttons in AppsEditor and removes an app ID", async () => {
    const onChange = vi.fn();
    updateProjectMock.mockResolvedValueOnce({
      allowedApps: ["com.acme.ios"],
    } as Partial<Project>);

    const host = mount(
      <AppsEditor projectId="proj_1" apps={["com.acme.android", "com.acme.ios"]} onChange={onChange} />,
    );

    const removeAndroid = host.querySelector<HTMLButtonElement>('button[aria-label="Remove com.acme.android"]');
    const removeIos = host.querySelector<HTMLButtonElement>('button[aria-label="Remove com.acme.ios"]');
    assertChipRemoveButton(removeAndroid, "Remove com.acme.android");
    assertChipRemoveButton(removeIos, "Remove com.acme.ios");

    await act(async () => removeAndroid!.click());
    expect(updateProjectMock).toHaveBeenCalledWith("proj_1", {
      allowedApps: ["com.acme.ios"],
    });
    expect(onChange).toHaveBeenCalledWith(["com.acme.ios"]);
  });
});
