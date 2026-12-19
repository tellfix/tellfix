import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeviceGrant } from "@tellfix/shared";

import { api } from "../lib/api";
import { CliLogin } from "./CliLogin";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@hono/auth-js/react", () => ({
  authConfigManager: { setConfig: () => {} },
  signOut: vi.fn(),
  useSession: () => ({
    data: { user: { name: "Alex Rivera", email: "alex@acme.io" } },
    status: "authenticated",
  }),
}));

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>;
}

const GRANT: DeviceGrant = {
  userCode: "WDJB-MJHT",
  clientName: "tellfix-cli",
  status: "pending",
  createdAt: "2026-07-01T00:00:00.000Z",
  expiresAt: "2026-07-01T00:10:00.000Z",
};

describe("CliLogin", () => {
  it("retries api.getCliLogin with the same code without clearing ?code= and clears it on Type another code", async () => {
    const getCliLogin = vi
      .spyOn(api, "getCliLogin")
      .mockRejectedValueOnce(new Error("Temporary network error"))
      .mockResolvedValueOnce(GRANT);

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/cli?code=WDJB-MJHT"]}>
          <CliLogin />
          <LocationProbe />
        </MemoryRouter>,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(getCliLogin).toHaveBeenCalledTimes(1);
    expect(getCliLogin).toHaveBeenCalledWith("WDJB-MJHT");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Temporary network error");
    expect(host.querySelector('[data-testid="loc"]')?.textContent).toBe("/cli?code=WDJB-MJHT");

    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Try again");
    expect(retry).toBeDefined();

    await act(async () => {
      retry?.click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(getCliLogin).toHaveBeenCalledTimes(2);
    expect(getCliLogin).toHaveBeenLastCalledWith("WDJB-MJHT");
    expect(host.querySelector('[data-testid="loc"]')?.textContent).toBe("/cli?code=WDJB-MJHT");
    expect(host.textContent).toContain("Log in to the Tellfix CLI?");
  });

  it("clears ?code= when Type another code is clicked after a lookup error", async () => {
    vi.spyOn(api, "getCliLogin").mockRejectedValue(new Error("Gateway timeout"));

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/cli?code=WDJB-MJHT"]}>
          <CliLogin />
          <LocationProbe />
        </MemoryRouter>,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    const retype = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Type another code");
    expect(retype).toBeDefined();

    await act(async () => {
      retype?.click();
    });

    expect(host.querySelector('[data-testid="loc"]')?.textContent).toBe("/cli");
    expect(host.querySelector('input[aria-label="Code from your terminal"]')).not.toBeNull();
  });
});
