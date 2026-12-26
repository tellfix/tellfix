import { act, createElement, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectDestination } from "@tellfix/shared";

import { api } from "./api";
import type { DestinationAction } from "./use-destination-action";
import { useDestinationSettings, type UseDestinationSettingsOptions } from "./use-destination-settings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function Harness({
  options,
  onValue,
}: {
  options: Omit<UseDestinationSettingsOptions<"asana">, "pending" | "setPending">;
  onValue: (v: ReturnType<typeof useDestinationSettings<"asana">>) => void;
}) {
  const [pending, setPending] = useState<DestinationAction | null>(null);
  const value = useDestinationSettings({ ...options, pending, setPending });
  useEffect(() => {
    onValue(value);
  });
  return null;
}

function mountSettings(
  overrides: Partial<Omit<UseDestinationSettingsOptions<"asana">, "pending" | "setPending">> = {},
) {
  let latest!: ReturnType<typeof useDestinationSettings<"asana">>;
  const onChanged = vi.fn();
  const onRequestStop = vi.fn();
  const onCancelStop = vi.fn();
  const options: Omit<UseDestinationSettingsOptions<"asana">, "pending" | "setPending"> = {
    provider: "asana",
    projectId: "p1",
    projectName: "Web App",
    teamName: "Acme Team",
    connectionId: "conn-1",
    destination: null,
    confirmingStop: false,
    onRequestStop,
    onCancelStop,
    onChanged,
    ready: true,
    draftKey: "draft-1",
    createLabel: "Send reports to Asana",
    testLinkText: "see the task in Asana",
    ...overrides,
  };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() =>
    root.render(
      createElement(Harness, {
        options,
        onValue: (v) => {
          latest = v;
        },
      }),
    ),
  );
  return { get: () => latest, onChanged, onRequestStop, onCancelStop };
}

describe("useDestinationSettings", () => {
  it("runs save, test, and stop actions and wires DestinationSettingsFooter props", async () => {
    const savedDest = {
      id: "d1",
      projectId: "p1",
      connectionId: "conn-1",
      provider: "asana",
      config: { workspace: { id: "w1", name: "W" }, project: { id: "pr1", name: "P" }, syncStatus: true },
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    } as Extract<ProjectDestination, { provider: "asana" }>;
    const saveSpy = vi.spyOn(api, "saveDestination").mockResolvedValue(savedDest);
    const testSpy = vi
      .spyOn(api, "testDestination")
      .mockResolvedValue({ externalId: "task-9", url: "https://app.asana.com/task-9" });
    const deleteSpy = vi.spyOn(api, "deleteDestination").mockResolvedValue({ ok: true });

    const { get, onChanged, onCancelStop } = mountSettings({
      destination: savedDest,
      testLinkText: (id) => `task #${id}`,
      testLinkPrefix: "Test report filed:",
      testLinkSuffix: ". It's safe to delete.",
    });

    await act(async () => {
      get().footerProps.onTest();
    });
    expect(testSpy).toHaveBeenCalledWith("p1", "asana");
    expect(get().footerProps.sent).toEqual({
      externalId: "task-9",
      url: "https://app.asana.com/task-9",
      draft: "draft-1",
    });
    expect(get().footerProps.testLinkText).toBe("task #task-9");
    expect(get().footerProps.testLinkPrefix).toBe("Test report filed:");
    expect(get().footerProps.testLinkSuffix).toBe(". It's safe to delete.");

    await act(async () => {
      get().save({ workspaceId: "w1", projectId: "pr1", syncStatus: true });
    });
    expect(saveSpy).toHaveBeenCalledWith("p1", "asana", {
      connectionId: "conn-1",
      config: { workspaceId: "w1", projectId: "pr1", syncStatus: true },
      enabled: true,
    });
    expect(get().footerProps.sent).toBeNull();
    expect(onChanged).toHaveBeenCalledTimes(1);

    await act(async () => {
      get().footerProps.onConfirmStop();
    });
    expect(deleteSpy).toHaveBeenCalledWith("p1", "asana");
    expect(onCancelStop).toHaveBeenCalledTimes(1);
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  it("delegates save, test, and stop to an external card runner without duplicating footer errors", async () => {
    const externalRun = vi.fn(async (_kind: DestinationAction, fn: () => Promise<unknown>) => {
      await fn();
    });
    const saveSpy = vi.spyOn(api, "saveDestination").mockResolvedValue({} as ProjectDestination);
    const deleteSpy = vi.spyOn(api, "deleteDestination").mockResolvedValue({ ok: true });

    const { get, onChanged, onCancelStop } = mountSettings({
      run: externalRun,
      enabled: false,
      loadError: null,
    });

    await act(async () => {
      get().save({ workspaceId: "w1", projectId: "pr1", syncStatus: false });
    });
    expect(externalRun).toHaveBeenCalledWith("save", expect.any(Function));
    expect(saveSpy).toHaveBeenCalledWith("p1", "asana", {
      connectionId: "conn-1",
      config: { workspaceId: "w1", projectId: "pr1", syncStatus: false },
      enabled: false,
    });
    expect(onChanged).not.toHaveBeenCalled();

    await act(async () => {
      get().footerProps.onConfirmStop();
    });
    expect(externalRun).toHaveBeenCalledWith("stop", expect.any(Function));
    expect(deleteSpy).toHaveBeenCalledWith("p1", "asana");
    expect(onCancelStop).not.toHaveBeenCalled();
    expect(get().footerProps.error).toBeNull();
  });

  it("surfaces action errors before loadError", async () => {
    vi.spyOn(api, "testDestination").mockRejectedValue(new Error("test failed"));
    const { get } = mountSettings({ loadError: "load failed" });
    expect(get().footerProps.error).toBe("load failed");

    await act(async () => {
      get().footerProps.onTest();
    });
    expect(get().footerProps.error).toBe("test failed");
  });
});
