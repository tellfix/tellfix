import { describe, expect, it, vi } from "vitest";
import type { Status } from "./messages.ts";
import { drawPopup, type PopupActions } from "./popup-view.ts";

const signedOut: Status = {
  account: null,
  login: null,
  loginError: null,
  projects: [],
  projectId: null,
  page: { ok: true, origin: "https://a.test" },
};
const signedIn: Status = {
  ...signedOut,
  account: { email: "ana@acme.test", name: "Ana" },
  projects: [
    { id: "p1", name: "Shop", key: "pk_1", allowedOrigins: [] },
    { id: "p2", name: "<b>Acme</b> staging", key: "pk_2", allowedOrigins: [] },
  ],
};

function draw(status: Status, error: string | null = null) {
  const root = document.createElement("main");
  const actions: PopupActions = {
    signIn: vi.fn(),
    cancelSignIn: vi.fn(),
    signOut: vi.fn(),
    refreshProjects: vi.fn(),
    chooseProject: vi.fn(),
    open: vi.fn(),
  };
  drawPopup(root, status, actions, error);
  const buttonNamed = (name: string) => [...root.querySelectorAll("button")].find((b) => b.textContent === name);
  return { root, actions, buttonNamed };
}

describe("the popup", () => {
  it("offers a sign-in, and says why the last one failed", () => {
    const { root, actions, buttonNamed } = draw({ ...signedOut, loginError: "The sign-in was denied in Tellfix." });
    expect(root.textContent).toContain("The sign-in was denied in Tellfix.");
    buttonNamed("Sign in to Tellfix")!.click();
    expect(actions.signIn).toHaveBeenCalled();
  });

  it("shows the code to check while a sign-in waits", () => {
    const { root, actions, buttonNamed } = draw({
      ...signedOut,
      login: { userCode: "BCDF-GHJK", verificationUrl: "x" },
    });
    expect(root.querySelector(".code")?.textContent).toBe("BCDF-GHJK");
    buttonNamed("Cancel")!.click();
    expect(actions.cancelSignIn).toHaveBeenCalled();
  });

  it("asks for a project before it opens the widget", () => {
    const { root, buttonNamed } = draw(signedIn);
    expect(root.querySelector("select")?.value).toBe("Choose a project");
    expect(buttonNamed("Report a bug on this page")!.disabled).toBe(true);
  });

  it("opens the widget for the project picked, and shows names as text", () => {
    const { root, actions, buttonNamed } = draw({ ...signedIn, projectId: "p2" });
    const select = root.querySelector("select")!;
    expect(select.value).toBe("p2");
    expect(select.querySelector("b")).toBeNull();
    expect(select.selectedOptions[0]?.textContent).toBe("<b>Acme</b> staging");
    select.value = "p1";
    select.dispatchEvent(new Event("change"));
    expect(actions.chooseProject).toHaveBeenCalledWith("p1");
    buttonNamed("Report a bug on this page")!.click();
    expect(actions.open).toHaveBeenCalled();
    buttonNamed("Sign out")!.click();
    expect(actions.signOut).toHaveBeenCalled();
  });

  it("says why a page can't be reported on", () => {
    const { root, buttonNamed } = draw({ ...signedIn, projectId: "p1", page: { ok: false, reason: "Not here." } });
    expect(root.textContent).toContain("Not here.");
    expect(buttonNamed("Report a bug on this page")!.disabled).toBe(true);
  });

  it("points to the dashboard when there are no projects yet", () => {
    const { root } = draw({ ...signedIn, projects: [] });
    expect(root.textContent).toContain("Create one in the Tellfix dashboard");
  });
});
