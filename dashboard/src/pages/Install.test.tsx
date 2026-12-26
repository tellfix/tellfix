import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InstallAndroid, InstallExpo, InstallFlutter, InstallIOS, InstallReactNative } from "./Install";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

async function renderGuide(element: ReactElement, scrollWidth: number) {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(320);
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(scrollWidth);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  await act(async () => {
    root.render(<MemoryRouter>{element}</MemoryRouter>);
  });
  return [...host.querySelectorAll("pre")].map((el) => ({
    tabindex: el.getAttribute("tabindex"),
    role: el.getAttribute("role"),
    label: el.getAttribute("aria-label"),
  }));
}

describe("Install guides ScrollRegion", () => {
  const cases: Array<{ name: string; element: ReactElement; labels: string[] }> = [
    { name: "iOS", element: <InstallIOS />, labels: ["iOS setup snippet"] },
    { name: "Android", element: <InstallAndroid />, labels: ["Android setup snippet"] },
    {
      name: "Expo",
      element: <InstallExpo />,
      labels: ["Expo voice notes plugin config", "Expo setup snippet"],
    },
    { name: "React Native", element: <InstallReactNative />, labels: ["React Native setup snippet"] },
    { name: "Flutter", element: <InstallFlutter />, labels: ["Flutter setup snippet"] },
  ];

  it.each(cases)("exposes named keyboard tab stops when $name snippet blocks overflow", async ({ element, labels }) => {
    const blocks = await renderGuide(element, 640);
    expect(blocks).toEqual(labels.map((label) => ({ tabindex: "0", role: "group", label })));
  });

  it.each(cases)(
    "omits keyboard tab stops when $name snippet blocks fit without scrolling",
    async ({ element, labels }) => {
      const blocks = await renderGuide(element, 320);
      expect(blocks).toEqual(labels.map(() => ({ tabindex: null, role: null, label: null })));
    },
  );
});
