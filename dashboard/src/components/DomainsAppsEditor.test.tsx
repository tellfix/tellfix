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

    await act(async () => removeApp?.click());
    expect(updateProjectMock).not.toHaveBeenCalled();
    expect(host.textContent).toContain("app.example.com");
    const confirmBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Remove domain",
    );
    expect(confirmBtn).toBeDefined();

    await act(async () => confirmBtn?.click());
    expect(updateProjectMock).toHaveBeenCalledWith("proj_1", {
      allowedOrigins: ["https://beta.example.com"],
    });
    expect(onChange).toHaveBeenCalledWith(["https://beta.example.com"]);
  });

  it("cancels domain removal on Cancel or Escape without calling updateProject and restores focus", async () => {
    const onChange = vi.fn();
    const host = mount(
      <DomainsEditor
        projectId="proj_1"
        origins={["https://app.example.com", "https://beta.example.com"]}
        onChange={onChange}
      />,
    );

    const removeApp = host.querySelector<HTMLButtonElement>('button[aria-label="Remove app.example.com"]');
    expect(removeApp).not.toBeNull();
    removeApp?.focus();
    await act(async () => removeApp?.click());

    const cancelBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Cancel");
    expect(document.activeElement).toBe(cancelBtn);

    await act(async () => cancelBtn?.click());
    expect(updateProjectMock).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement).toBe(removeApp);

    // Re-open and dismiss with Escape
    await act(async () => removeApp?.click());
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    await act(async () => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(updateProjectMock).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement).toBe(removeApp);
  });

  it("warns about Allow localhost and open ingestion when removing the last domain", async () => {
    const onChange = vi.fn();
    updateProjectMock.mockResolvedValueOnce({ allowedOrigins: [] } as Partial<Project>);

    const host = mount(
      <DomainsEditor
        projectId="proj_1"
        origins={["https://app.example.com", "http://localhost:*"]}
        onChange={onChange}
      />,
    );

    const removeApp = host.querySelector<HTMLButtonElement>('button[aria-label="Remove app.example.com"]');
    await act(async () => removeApp?.click());

    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("app.example.com");
    expect(alert?.textContent).toContain("Allow localhost");
    expect(alert?.textContent).toContain("any site");

    const confirmBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Remove domain",
    );
    await act(async () => confirmBtn?.click());
    expect(updateProjectMock).toHaveBeenCalledWith("proj_1", { allowedOrigins: [] });
    expect(onChange).toHaveBeenCalledWith([]);
  });

  it("shows busy state while removing and keeps inline confirmation open on error for retry", async () => {
    const onChange = vi.fn();
    let rejectFirst: ((err: Error) => void) | null = null;
    updateProjectMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirst = reject;
        }),
    );

    const host = mount(
      <DomainsEditor
        projectId="proj_1"
        origins={["https://app.example.com", "https://beta.example.com"]}
        onChange={onChange}
      />,
    );

    const removeApp = host.querySelector<HTMLButtonElement>('button[aria-label="Remove app.example.com"]');
    await act(async () => removeApp?.click());

    const confirmBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Remove domain",
    );
    const cancelBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Cancel");

    await act(async () => {
      confirmBtn?.click();
    });

    // While in flight: busy label shown, both buttons disabled, Escape ignored
    expect(confirmBtn?.textContent?.trim()).toBe("Removing…");
    expect(confirmBtn?.getAttribute("aria-disabled")).toBe("true");
    expect(cancelBtn?.getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector('[role="alert"]')).not.toBeNull();

    // Reject -> error displayed inside confirmation, buttons re-enabled
    await act(async () => {
      rejectFirst?.(new Error("Server unavailable"));
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Server unavailable");
    expect(confirmBtn?.getAttribute("aria-disabled")).toBe("false");
    expect(cancelBtn?.getAttribute("aria-disabled")).toBe("false");

    // Retry succeeds
    updateProjectMock.mockResolvedValueOnce({
      allowedOrigins: ["https://beta.example.com"],
    } as Partial<Project>);
    confirmBtn?.focus();
    await act(async () => confirmBtn?.click());
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(onChange).toHaveBeenCalledWith(["https://beta.example.com"]);
    // The domain took its own button with it.
    expect(document.activeElement).toBe(host.querySelector('input[placeholder^="myapp.com"]'));
  });

  it("says nothing is being removed while another change saves, and names Allow localhost only when it is on", async () => {
    let finish: (() => void) | undefined;
    updateProjectMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ allowedOrigins: ["https://app.example.com"] } as Project);
        }),
    );
    const host = mount(<DomainsEditor projectId="proj_1" origins={["https://app.example.com"]} onChange={() => {}} />);
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Remove app.example.com"]')?.click());
    const strip = host.querySelector('[role="alert"]');
    expect(strip?.textContent).toContain("accepted from any site");
    expect(strip?.textContent).not.toContain("Allow localhost");

    act(() => host.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click());
    const confirmBtn = strip?.querySelector("button");
    expect(confirmBtn?.textContent).toBe("Remove domain");
    act(() => confirmBtn?.click());
    expect(updateProjectMock).toHaveBeenCalledTimes(1);
    await act(async () => finish?.());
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
