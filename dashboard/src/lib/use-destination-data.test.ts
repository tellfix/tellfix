import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { IntegrationsState, ProjectDestination } from "@tellfix/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { api, AuthRedirectError } from "./api";
import { DestinationDataProvider, useDestinationData } from "./use-destination-data";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeState(label = "acme"): IntegrationsState {
  return {
    github: { available: true },
    azureDevops: { available: true },
    slack: { available: true },
    webhook: { available: true },
    connections: [
      {
        id: "c1",
        provider: "github",
        externalId: "ext-1",
        label,
        auth: "app",
        status: "active",
        createdAt: "2026-07-01T00:00:00Z",
      },
    ],
  };
}

function DataHarness({
  teamId,
  projectId,
  onValue,
}: {
  teamId: string;
  projectId: string;
  onValue: (v: ReturnType<typeof useDestinationData>) => void;
}) {
  const value = useDestinationData(teamId, projectId);
  useEffect(() => {
    onValue(value);
  });
  return null;
}

function mount(teamId: string, projectId: string) {
  let latest!: ReturnType<typeof useDestinationData>;
  const onValue = (v: ReturnType<typeof useDestinationData>) => {
    latest = v;
  };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(createElement(DataHarness, { teamId, projectId, onValue })));
  return {
    current: () => latest,
    rerender: (nextTeamId: string, nextProjectId: string) =>
      act(() => root.render(createElement(DataHarness, { teamId: nextTeamId, projectId: nextProjectId, onValue }))),
    unmount: () => act(() => root.unmount()),
  };
}

describe("useDestinationData", () => {
  it("loads integrations and destinations together and supports reload", async () => {
    const firstState = makeState("first");
    const secondState = makeState("second");
    const destinations: ProjectDestination[] = [];
    const getIntegrations = vi
      .spyOn(api, "getIntegrations")
      .mockResolvedValueOnce(firstState)
      .mockResolvedValueOnce(secondState);
    const listDestinations = vi.spyOn(api, "listDestinations").mockResolvedValue(destinations);

    const hook = mount("team-1", "proj-1");
    expect(hook.current().data).toBeNull();
    expect(hook.current().error).toBeNull();

    await act(async () => {
      await Promise.resolve();
    });

    expect(getIntegrations).toHaveBeenCalledTimes(1);
    expect(getIntegrations).toHaveBeenCalledWith("team-1");
    expect(listDestinations).toHaveBeenCalledTimes(1);
    expect(listDestinations).toHaveBeenCalledWith("proj-1");
    expect(hook.current().data).toEqual({ state: firstState, destinations });
    expect(hook.current().error).toBeNull();

    await act(async () => {
      hook.current().reload();
      await Promise.resolve();
    });

    expect(getIntegrations).toHaveBeenCalledTimes(2);
    expect(listDestinations).toHaveBeenCalledTimes(2);
    expect(hook.current().data).toEqual({ state: secondState, destinations });
  });

  it("ignores stale responses after unmount or reload cancellation", async () => {
    const first = deferred<IntegrationsState>();
    const second = deferred<IntegrationsState>();
    vi.spyOn(api, "getIntegrations").mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);

    const hook = mount("team-1", "proj-1");
    act(() => hook.current().reload());

    const secondState = makeState("newer");
    await act(async () => {
      second.resolve(secondState);
      await second.promise;
    });
    expect(hook.current().data?.state).toEqual(secondState);

    // Late resolution from the cancelled first request must not overwrite newer data
    await act(async () => {
      first.resolve(makeState("stale"));
      await first.promise;
    });
    expect(hook.current().data?.state).toEqual(secondState);

    // Unmount cancellation ignores rejections too
    const third = deferred<IntegrationsState>();
    vi.spyOn(api, "getIntegrations").mockReturnValueOnce(third.promise);
    act(() => hook.current().reload());
    hook.unmount();

    await act(async () => {
      third.reject(new Error("late failure"));
      await Promise.resolve();
    });
    expect(hook.current().error).toBeNull();
  });

  it("surfaces regular errors and clears them on successful reload", async () => {
    vi.spyOn(api, "getIntegrations")
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(makeState("recovered"));
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);

    const hook = mount("team-1", "proj-1");
    await act(async () => {
      await Promise.resolve();
    });
    expect(hook.current().error).toBe("boom");
    expect(hook.current().data).toBeNull();

    await act(async () => {
      hook.current().reload();
      await Promise.resolve();
    });
    expect(hook.current().error).toBeNull();
    expect(hook.current().data?.state.connections[0]?.label).toBe("recovered");
  });

  it("ignores auth redirect errors without setting error", async () => {
    vi.spyOn(api, "getIntegrations").mockRejectedValueOnce(new AuthRedirectError("session expired"));
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);

    const hook = mount("team-1", "proj-1");
    await act(async () => {
      await Promise.resolve();
    });
    expect(hook.current().error).toBeNull();
    expect(hook.current().data).toBeNull();
  });

  it("shares fetched data and reload across nested consumers via DestinationDataProvider with zero duplicate requests", async () => {
    const firstState = makeState("shared-first");
    const secondState = makeState("shared-second");
    const getIntegrations = vi
      .spyOn(api, "getIntegrations")
      .mockResolvedValueOnce(firstState)
      .mockResolvedValueOnce(secondState);
    const listDestinations = vi.spyOn(api, "listDestinations").mockResolvedValue([]);

    let childA!: ReturnType<typeof useDestinationData>;
    let childB!: ReturnType<typeof useDestinationData>;
    const onChildA = (v: ReturnType<typeof useDestinationData>) => {
      childA = v;
    };
    const onChildB = (v: ReturnType<typeof useDestinationData>) => {
      childB = v;
    };

    function SharedTree({
      onA,
      onB,
    }: {
      onA: (v: ReturnType<typeof useDestinationData>) => void;
      onB: (v: ReturnType<typeof useDestinationData>) => void;
    }) {
      const shared = useDestinationData("team-1", "proj-1");
      return createElement(
        DestinationDataProvider,
        { teamId: "team-1", projectId: "proj-1", value: shared },
        createElement(DataHarness, { teamId: "team-1", projectId: "proj-1", onValue: onA }),
        createElement(DataHarness, { teamId: "team-1", projectId: "proj-1", onValue: onB }),
      );
    }

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => root.render(createElement(SharedTree, { onA: onChildA, onB: onChildB })));

    await act(async () => {
      await Promise.resolve();
    });

    expect(getIntegrations).toHaveBeenCalledTimes(1);
    expect(listDestinations).toHaveBeenCalledTimes(1);
    expect(childA.data?.state).toEqual(firstState);
    expect(childB.data?.state).toEqual(firstState);

    await act(async () => {
      childA.reload();
      await Promise.resolve();
    });

    expect(getIntegrations).toHaveBeenCalledTimes(2);
    expect(listDestinations).toHaveBeenCalledTimes(2);
    expect(childA.data?.state).toEqual(secondState);
    expect(childB.data?.state).toEqual(secondState);
  });
});
