import { describe, expect, it, vi } from "vitest";
import type { Status } from "./messages.ts";
import { drawPopup, type PopupActions, type PopupViewState } from "./popup-view.ts";

const signedOut: Status = {
  account: null,
  login: null,
  loginError: null,
  projects: [],
  projectId: null,
  page: { ok: true, origin: "https://a.test" },
  hasPageWidget: false,
  destination: null,
  dashboardUrl: "https://app.tellfix.test",
};

const signedIn: Status = {
  ...signedOut,
  account: { email: "ana@acme.test", name: "Ana" },
  projects: [
    { id: "p1", name: "Shop", key: "pk_1", allowedOrigins: [] },
    { id: "p2", name: "<b>Acme</b> staging", key: "pk_2", allowedOrigins: [] },
  ],
};

function draw(status: Status, state: string | null | PopupViewState = null) {
  const root = document.createElement("main");
  const actions: PopupActions = {
    signIn: vi.fn(),
    cancelSignIn: vi.fn(),
    signOut: vi.fn(),
    refreshProjects: vi.fn(),
    chooseProject: vi.fn(),
    open: vi.fn(),
    chooseDestination: vi.fn(),
    openDashboard: vi.fn(),
  };
  drawPopup(root, status, actions, state);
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

  it("offers to open the site widget first when signed out on an embedded-widget page", () => {
    const { root, actions, buttonNamed } = draw({ ...signedOut, hasPageWidget: true });
    const openSite = buttonNamed("Open this site's widget")!;
    const signIn = buttonNamed("Sign in to Tellfix")!;
    expect(openSite.className).toBe("primary");
    expect(signIn.className).toBe("secondary");
    expect(root.textContent).toContain("already has a Tellfix widget");
    openSite.click();
    expect(actions.open).toHaveBeenCalledWith("page");
    signIn.click();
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

  it("uses a disabled empty-value placeholder before a project is picked", () => {
    const { root, actions, buttonNamed } = draw(signedIn);
    const select = root.querySelector("select")!;
    const placeholder = select.options[0]!;
    expect(placeholder.textContent).toBe("Choose a project");
    expect(placeholder.value).toBe("");
    expect(placeholder.disabled).toBe(true);
    expect(select.value).toBe("");
    expect(buttonNamed("Report a bug on this page")!.disabled).toBe(true);
    select.dispatchEvent(new Event("change"));
    expect(actions.chooseProject).not.toHaveBeenCalled();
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
    expect(actions.open).toHaveBeenCalledWith("extension");
    buttonNamed("Sign out")!.click();
    expect(actions.signOut).toHaveBeenCalled();
  });

  it("shows a destination selector on embedded-widget pages and routes to the chosen target", () => {
    const embedded: Status = { ...signedIn, projectId: "p2", hasPageWidget: true };
    const ownView = draw(embedded, { destination: "extension" });
    expect(ownView.root.querySelector('[role="radiogroup"]')).not.toBeNull();
    expect(ownView.root.querySelector("b")).toBeNull();
    const ownBtn = ownView.buttonNamed("Report to <b>Acme</b> staging")!;
    expect(ownBtn.disabled).toBe(false);
    ownBtn.click();
    expect(ownView.actions.open).toHaveBeenCalledWith("extension");

    const siteRadio = ownView.root.querySelector<HTMLInputElement>('input[type="radio"][value="page"]')!;
    siteRadio.checked = true;
    siteRadio.dispatchEvent(new Event("change"));
    expect(ownView.actions.chooseDestination).toHaveBeenCalledWith("page");

    const siteView = draw(embedded, { destination: "page" });
    expect(siteView.root.querySelector("select")!.disabled).toBe(true);
    const siteBtn = siteView.buttonNamed("Report to this site's widget")!;
    expect(siteBtn.disabled).toBe(false);
    siteBtn.click();
    expect(siteView.actions.open).toHaveBeenCalledWith("page");
  });

  it("starts on the site's own widget unless a choice is remembered for the site", () => {
    const embedded: Status = { ...signedIn, projectId: "p1", hasPageWidget: true };
    const fresh = draw(embedded);
    expect(fresh.root.querySelector<HTMLInputElement>('input[value="page"]')!.checked).toBe(true);
    expect(fresh.buttonNamed("Report to this site's widget")).toBeDefined();

    const remembered = draw({ ...embedded, destination: "extension" });
    expect(remembered.root.querySelector<HTMLInputElement>('input[value="extension"]')!.checked).toBe(true);
    expect(remembered.buttonNamed("Report to Shop")!.disabled).toBe(false);

    // a remembered "page" means nothing on a page whose widget is gone
    const gone = draw({ ...signedIn, projectId: "p1", destination: "page" });
    expect(gone.root.querySelector('[role="radiogroup"]')).toBeNull();
    expect(gone.buttonNamed("Report a bug on this page")!.disabled).toBe(false);
  });

  it("says why a page can't be reported on", () => {
    const { root, buttonNamed } = draw({ ...signedIn, projectId: "p1", page: { ok: false, reason: "Not here." } });
    expect(root.textContent).toContain("Not here.");
    expect(buttonNamed("Report a bug on this page")!.disabled).toBe(true);
  });

  it("shows a primary dashboard button next to check again when there are no projects yet", () => {
    const { root, actions, buttonNamed } = draw({ ...signedIn, projects: [] });
    expect(root.textContent).toContain("Create one in the Tellfix dashboard");
    const openDashboard = buttonNamed("Open Tellfix dashboard")!;
    expect(openDashboard.className).toBe("primary");
    openDashboard.click();
    expect(actions.openDashboard).toHaveBeenCalled();
    buttonNamed("Check again")!.click();
    expect(actions.refreshProjects).toHaveBeenCalled();
  });

  it("disables interactive controls while an action is pending and shows inline status text", () => {
    const pending = draw({ ...signedIn, projectId: "p1", hasPageWidget: true }, { pending: "refresh-projects" });
    for (const button of pending.root.querySelectorAll("button")) expect(button.disabled).toBe(true);
    expect(pending.root.querySelector("select")!.disabled).toBe(true);
    for (const radio of pending.root.querySelectorAll<HTMLInputElement>('input[type="radio"]'))
      expect(radio.disabled).toBe(true);
    expect(pending.root.querySelector(".status-note")?.textContent).toBe("Refreshing...");

    const done = draw({ ...signedIn, projectId: "p1" }, { notice: "Projects updated" });
    expect(done.root.querySelector(".status-note")?.textContent).toBe("Projects updated");
  });
});
