import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, type RouteObject } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, describe, expect, it } from "vitest";

import { appRoutes } from "../App";
import { RootLayout } from "../components/PageTitleLayout";
import { formatPageTitle, type RouteHandle, usePageTitle } from "./page-title";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  document.body.innerHTML = "";
  document.title = "";
});

function leafRoutes(routes: RouteObject[], prefix = ""): Array<{ path: string; route: RouteObject }> {
  return routes.flatMap((route) => {
    const path = !route.path
      ? prefix
      : route.path.startsWith("/")
        ? route.path
        : `${prefix.replace(/\/$/, "")}/${route.path}`;
    if (route.children?.length) return leafRoutes(route.children, path);
    return [{ path: route.index ? `${path} (index)` : path, route }];
  });
}

function AsyncDetailPage() {
  const [loaded, setLoaded] = useState<string | null>(null);
  usePageTitle(loaded);
  return (
    <button type="button" onClick={() => setLoaded("Checkout crash · Acme Web")}>
      Load title
    </button>
  );
}

function StaticPage() {
  return <p>Static view</p>;
}

describe("page titles", () => {
  it("formats route titles ending with Tellfix", () => {
    expect(formatPageTitle("Reports")).toBe("Reports · Tellfix");
    expect(formatPageTitle("  Settings · Acme  ")).toBe("Settings · Acme · Tellfix");
    expect(formatPageTitle(null)).toBe("Tellfix · Dashboard");
  });

  it("assigns a route handle title to every lazy page route in appRoutes", () => {
    const lazyLeaves = leafRoutes(appRoutes).filter((l) => typeof l.route.lazy === "function");
    expect(lazyLeaves.length).toBeGreaterThanOrEqual(17);
    for (const { path, route } of lazyLeaves) {
      const handle = route.handle as RouteHandle | undefined;
      expect(typeof handle?.title, `missing handle.title on ${path}`).toBe("string");
      expect(handle?.title?.trim().length, `empty handle.title on ${path}`).toBeGreaterThan(0);
      expect(formatPageTitle(handle?.title)).toMatch(/Tellfix$/);
    }
  });

  it("updates document.title from route handles and preserves async usePageTitle overrides", async () => {
    const router = createMemoryRouter(
      [
        {
          element: <RootLayout />,
          children: [
            { path: "/reports", handle: { title: "Reports" }, element: <StaticPage /> },
            { path: "/reports/:id", handle: { title: "Report" }, element: <AsyncDetailPage /> },
          ],
        },
      ],
      { initialEntries: ["/reports"] },
    );

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    await act(async () => {
      root.render(<RouterProvider router={router} />);
    });
    expect(document.title).toBe("Reports · Tellfix");

    await act(async () => {
      await router.navigate("/reports/r1");
    });
    expect(document.title).toBe("Report · Tellfix");

    await act(async () => {
      host.querySelector("button")?.click();
    });
    expect(document.title).toBe("Checkout crash · Acme Web · Tellfix");

    // Re-navigating to the same pathname with search params does not clobber the async title.
    await act(async () => {
      await router.navigate("/reports/r1?tab=open");
    });
    expect(document.title).toBe("Checkout crash · Acme Web · Tellfix");

    // Navigating away clears the override and applies the destination route handle title.
    await act(async () => {
      await router.navigate("/reports");
    });
    expect(document.title).toBe("Reports · Tellfix");
  });
});
