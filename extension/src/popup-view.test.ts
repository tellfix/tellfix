import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Status } from "./messages.ts";
import { drawPopup, showPopupError, type PopupActions, type PopupViewState } from "./popup-view.ts";

const signedOut: Status = {
  account: null,
  login: null,
  loginError: null,
  projects: [],
  projectsLoaded: false,
  projectsError: null,
  commandError: null,
  projectId: null,
  page: { ok: true, origin: "https://a.test" },
  hasPageWidget: false,
  destination: null,
  autoCapture: false,
  dashboardUrl: "https://app.tellfix.test",
};

const signedIn: Status = {
  ...signedOut,
  account: { email: "ana@acme.test", name: "Ana" },
  projectsLoaded: true,
  projects: [
    { id: "p1", name: "Shop", key: "pk_1", allowedOrigins: [] },
    { id: "p2", name: "<b>Acme</b> staging", key: "pk_2", allowedOrigins: [] },
  ],
};

function draw(status: Status | null, state: string | null | PopupViewState = null) {
  const root = document.createElement("main");
  const actions: PopupActions = {
    signIn: vi.fn(),
    reopenLogin: vi.fn(),
    cancelSignIn: vi.fn(),
    signOut: vi.fn(),
    refreshProjects: vi.fn(),
    chooseProject: vi.fn(),
    open: vi.fn(),
    chooseDestination: vi.fn(),
    toggleAutoCapture: vi.fn(),
    openDashboard: vi.fn(),
    dismissCommandError: vi.fn(),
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

  it("shows the code to check while a sign-in waits and lets the user reopen the approval tab", () => {
    const { root, actions, buttonNamed } = draw({
      ...signedOut,
      login: { userCode: "BCDF-GHJK", verificationUrl: "https://app.tellfix.test/cli?code=BCDF-GHJK" },
    });
    expect(root.querySelector(".code")?.textContent).toBe("BCDF-GHJK");
    const reopen = buttonNamed("Reopen approval tab")!;
    expect(reopen.disabled).toBe(false);
    reopen.click();
    expect(actions.reopenLogin).toHaveBeenCalledTimes(1);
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

  it("starts on the widget that is open, when nothing is remembered for the site", () => {
    const embedded: Status = { ...signedIn, projectId: "p1", hasPageWidget: true, openTarget: "extension" };
    const checked = (status: Status) =>
      draw(status).root.querySelector<HTMLInputElement>('input[name="destination"]:checked')?.value;
    expect(checked(embedded)).toBe("extension");
    expect(checked({ ...embedded, openTarget: "page" })).toBe("page");
    expect(checked({ ...embedded, destination: "page" })).toBe("page");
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

  it("renders the projects-error recovery view instead of zero-project onboarding when projectsLoaded is false", () => {
    const failedStatus: Status = {
      ...signedIn,
      projects: [],
      projectsLoaded: false,
      projectsError: "Could not reach Tellfix. Check your connection and try again.",
    };
    const { root, actions, buttonNamed } = draw(failedStatus);
    expect(root.textContent).toContain("We couldn't load your Tellfix projects.");
    expect(root.textContent).not.toContain("Create one in the Tellfix dashboard");
    expect(buttonNamed("Open Tellfix dashboard")).toBeUndefined();
    expect(buttonNamed("Open this site's widget")).toBeUndefined();

    const retry = buttonNamed("Try again")!;
    expect(retry.className).toBe("primary");
    retry.click();
    expect(actions.refreshProjects).toHaveBeenCalledTimes(1);

    const signOut = buttonNamed("Sign out")!;
    expect(signOut.className).toBe("link");
    signOut.click();
    expect(actions.signOut).toHaveBeenCalledTimes(1);

    expect(root.querySelector('[role="alert"]')?.textContent).toBe(
      "Could not reach Tellfix. Check your connection and try again.",
    );

    // Optional secondary button appears when the page has an embedded widget
    const withWidget = draw({ ...failedStatus, hasPageWidget: true });
    const openSite = withWidget.buttonNamed("Open this site's widget")!;
    expect(openSite.className).toBe("secondary");
    openSite.click();
    expect(withWidget.actions.open).toHaveBeenCalledWith("page");
  });

  it("deduplicates identical error messages across loginError, projectsError, and action error", async () => {
    const root = document.createElement("main");
    const actions: PopupActions = {
      signIn: vi.fn(),
      cancelSignIn: vi.fn(),
      signOut: vi.fn(),
      refreshProjects: vi.fn(),
      chooseProject: vi.fn(),
      open: vi.fn(),
    };
    const failedStatus: Status = {
      ...signedIn,
      projects: [],
      projectsLoaded: false,
      loginError: "Could not reach Tellfix.",
      projectsError: "Could not reach Tellfix.",
    };
    drawPopup(root, failedStatus, actions, { error: "Could not reach Tellfix.", errorSeq: 1 });
    const alert = root.querySelector('[role="alert"]')!;
    expect(alert.textContent).toBe("Could not reach Tellfix.");

    // Repeated identical retry error clears and re-populates on the next microtask
    drawPopup(root, failedStatus, actions, { error: "Could not reach Tellfix.", errorSeq: 2 });
    expect(alert.textContent).toBe("");
    await Promise.resolve();
    expect(alert.textContent).toBe("Could not reach Tellfix.");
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

  it("mounts live regions outside main without aria-live on main in popup.html", () => {
    const html = readFileSync(join(import.meta.dirname, "popup.html"), "utf8");
    const parsed = new DOMParser().parseFromString(html, "text/html");
    const main = parsed.getElementById("popup")!;
    expect(main).not.toBeNull();
    expect(main.hasAttribute("aria-live")).toBe(false);

    const heading = main.querySelector("h1")!;
    const alert = main.querySelector('[role="alert"]')!;
    const status = main.querySelector('[role="status"]')!;
    expect(heading.textContent).toBe("Tellfix");
    expect(alert).not.toBeNull();
    expect(status.getAttribute("aria-live")).toBe("polite");

    const actions: PopupActions = {
      signIn: vi.fn(),
      cancelSignIn: vi.fn(),
      signOut: vi.fn(),
      refreshProjects: vi.fn(),
      chooseProject: vi.fn(),
      open: vi.fn(),
    };
    drawPopup(main, signedOut, actions);
    expect(main.querySelector("h1")).toBe(heading);
    expect(main.querySelector('[role="alert"]')).toBe(alert);
    expect(main.querySelector('[role="status"]')).toBe(status);
  });

  it("preserves DOM identity and focus on Cancel across repeated login-poll draws", () => {
    const root = document.createElement("main");
    document.body.append(root);
    const waiting: Status = {
      ...signedOut,
      login: { userCode: "BCDF-GHJK", verificationUrl: "https://app.tellfix.test/cli?code=BCDF-GHJK" },
    };
    const firstActions: PopupActions = {
      signIn: vi.fn(),
      cancelSignIn: vi.fn(),
      signOut: vi.fn(),
      refreshProjects: vi.fn(),
      chooseProject: vi.fn(),
      open: vi.fn(),
    };
    drawPopup(root, waiting, firstActions);
    const cancelBtn = [...root.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!;
    cancelBtn.focus();
    expect(document.activeElement).toBe(cancelBtn);

    const secondActions: PopupActions = {
      ...firstActions,
      cancelSignIn: vi.fn(),
    };
    drawPopup(root, { ...waiting }, secondActions);
    expect([...root.querySelectorAll("button")].find((b) => b.textContent === "Cancel")).toBe(cancelBtn);
    expect(document.activeElement).toBe(cancelBtn);

    cancelBtn.click();
    expect(firstActions.cancelSignIn).not.toHaveBeenCalled();
    expect(secondActions.cancelSignIn).toHaveBeenCalledTimes(1);
    root.remove();
  });

  it("preserves select identity and focus across project updates, and resets when selected project disappears", () => {
    const root = document.createElement("main");
    document.body.append(root);
    const actions: PopupActions = {
      signIn: vi.fn(),
      cancelSignIn: vi.fn(),
      signOut: vi.fn(),
      refreshProjects: vi.fn(),
      chooseProject: vi.fn(),
      open: vi.fn(),
    };

    drawPopup(root, { ...signedIn, projectId: "p2" }, actions);
    const select = root.querySelector<HTMLSelectElement>("#project")!;
    const reportBtn = root.querySelector<HTMLButtonElement>("button.primary")!;
    select.focus();
    expect(document.activeElement).toBe(select);

    // Refresh updates projects and removes the previously selected projectId "p2"
    drawPopup(
      root,
      {
        ...signedIn,
        projects: [{ id: "p1", name: "Shop (renamed)", key: "pk_1", allowedOrigins: [] }],
        projectId: "p2",
      },
      actions,
    );
    expect(root.querySelector("#project")).toBe(select);
    expect(root.querySelector("button.primary")).toBe(reportBtn);
    expect(document.activeElement).toBe(select);
    expect(select.value).toBe("");
    expect(select.options[0]?.textContent).toBe("Choose a project");
    expect(select.options[0]?.disabled).toBe(true);
    expect(select.options[1]?.textContent).toBe("Shop (renamed)");
    expect(reportBtn.disabled).toBe(true);
    root.remove();
  });

  it("renders errors in role=alert, preserves h1 on fallback errors, and re-announces repeated errors", async () => {
    const root = document.createElement("main");
    const actions: PopupActions = {
      signIn: vi.fn(),
      cancelSignIn: vi.fn(),
      signOut: vi.fn(),
      refreshProjects: vi.fn(),
      chooseProject: vi.fn(),
      open: vi.fn(),
    };

    drawPopup(root, { ...signedOut, loginError: "Denied in Tellfix." }, actions);
    const alert = root.querySelector('[role="alert"]')!;
    expect(alert.textContent).toBe("Denied in Tellfix.");
    expect(root.querySelector("h1")?.textContent).toBe("Tellfix");

    drawPopup(root, signedOut, actions, { error: "Network failed", errorSeq: 1 });
    expect(alert.textContent).toBe("Network failed");

    // Same error message on a retry increments errorSeq -> clears and re-populates on microtask
    drawPopup(root, signedOut, actions, { error: "Network failed", errorSeq: 2 });
    expect(alert.textContent).toBe("");
    await Promise.resolve();
    expect(alert.textContent).toBe("Network failed");

    // Fallback error keeps h1 and routes into the same role=alert container
    showPopupError(root, "Open a page to report on, then click the Tellfix button.");
    expect(root.querySelector("h1")?.textContent).toBe("Tellfix");
    expect(root.querySelector('[role="alert"]')).toBe(alert);
    expect(alert.textContent).toBe("Open a page to report on, then click the Tellfix button.");
  });

  it("restores a project selection after the browser blurs the disabled control unless focus moved", () => {
    const { root, actions } = draw(signedIn);
    const outside = document.createElement("button");
    document.body.append(root, outside);
    try {
      const select = root.querySelector("select")!;
      select.focus();
      drawPopup(root, signedIn, actions, { pending: "choose-project" });
      expect(select.disabled).toBe(true);
      // jsdom keeps focus on a disabled select. Simulate the browser returning it to body.
      outside.focus();
      outside.blur();
      expect(document.activeElement).toBe(document.body);
      drawPopup(root, { ...signedIn, projectId: "p2" }, actions);
      expect(document.activeElement).toBe(select);
      drawPopup(root, signedIn, actions, { pending: "choose-project" });
      outside.focus();
      drawPopup(root, signedIn, actions);
      expect(document.activeElement).toBe(outside);
    } finally {
      root.remove();
      outside.remove();
    }
  });

  it("focuses the remembered destination after sign-in", () => {
    const { root, actions, buttonNamed } = draw({
      ...signedOut,
      login: { userCode: "1234", verificationUrl: "https://app.tellfix.test/cli" },
    });
    document.body.append(root);
    try {
      buttonNamed("Cancel")!.focus();
      drawPopup(root, { ...signedIn, hasPageWidget: true, destination: "extension" }, actions);
      expect(document.activeElement).toBe(root.querySelector('input[value="extension"]'));
    } finally {
      root.remove();
    }
  });

  it("moves focus to the next primary control when a view-mode transition removes the focused control", () => {
    const root = document.createElement("main");
    document.body.append(root);
    const actions: PopupActions = {
      signIn: vi.fn(),
      cancelSignIn: vi.fn(),
      signOut: vi.fn(),
      refreshProjects: vi.fn(),
      chooseProject: vi.fn(),
      open: vi.fn(),
    };

    // Start in pending-login with focus on Cancel
    drawPopup(
      root,
      { ...signedOut, login: { userCode: "BCDF-GHJK", verificationUrl: "https://app.tellfix.test/cli" } },
      actions,
    );
    const cancelBtn = [...root.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!;
    cancelBtn.focus();
    expect(document.activeElement).toBe(cancelBtn);

    // Transition to ready -> Cancel is removed, focus moves to #project instead of document.body
    drawPopup(root, { ...signedIn, projectId: "p1" }, actions);
    expect(document.activeElement).toBe(root.querySelector("#project"));
    expect(document.activeElement).not.toBe(document.body);
    root.remove();
  });

  it("sets and clears title attributes on truncated email and footer status note", () => {
    const { root, actions } = draw(
      {
        ...signedIn,
        account: { email: "very.long.account.address@subdomain.example.com", name: "Ada" },
      },
      { notice: "Opening Tellfix widget on this page..." },
    );
    const email = root.querySelector<HTMLElement>(".email");
    const statusNote = root.querySelector<HTMLElement>(".status-note");
    expect(email?.title).toBe("very.long.account.address@subdomain.example.com");
    expect(statusNote?.title).toBe("Opening Tellfix widget on this page...");

    drawPopup(root, signedOut, actions, { notice: null });
    expect(email?.title).toBe("");
    expect(statusNote?.title).toBe("");
  });

  it("gives footer links a 24px target for a mouse and keeps 44px for touch", () => {
    const css = readFileSync(join(import.meta.dirname, "popup.css"), "utf8");
    const [forMouse = "", forTouch = ""] = css.split("@media (pointer: coarse)");
    const linkRule = (part: string) => part.match(/button\.link\s*\{[^}]*\}/)?.[0] ?? "";

    expect(linkRule(forMouse)).toMatch(/min-height:\s*24px;/);
    expect(linkRule(forMouse)).toMatch(/min-width:\s*24px;/);
    // button.link outranks the plain button rule there, so it needs its own 44px.
    expect(linkRule(forTouch)).toMatch(/min-height:\s*44px;/);
  });

  it("keeps disabled footer links at full opacity with no underline for contrast", () => {
    const css = readFileSync(join(import.meta.dirname, "popup.css"), "utf8");
    const disabledRules = [...css.matchAll(/([^{}]*button\.link:disabled[^{}]*)\{([^}]*)\}/g)];
    expect(disabledRules.length).toBeGreaterThan(0);
    for (const [, , body = ""] of disabledRules) {
      expect(body).not.toMatch(/opacity\s*:/);
    }
    const dedicatedRule = css.match(/button\.link:disabled\s*\{[^}]*\}/)?.[0] ?? "";
    expect(dedicatedRule).toMatch(/text-decoration:\s*none;/);
    expect(dedicatedRule).toMatch(/cursor:\s*default;/);
  });

  it("keeps every focus-visible outline in the Highlight colour under forced colors", () => {
    const css = readFileSync(join(import.meta.dirname, "popup.css"), "utf8");
    const [normal = "", forced = ""] = css.split("@media (forced-colors: active)");
    const selectors = [
      "h1:focus-visible",
      ".radio-option:has(input:focus-visible)",
      "select:focus-visible",
      "button.primary:focus-visible",
      "button.secondary:focus-visible",
      "button.link:focus-visible",
      ".check-row input:focus-visible",
    ];
    for (const selector of selectors) {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const rule = `${escaped}[^{}]*\\{[^}]*`;
      expect(normal, selector).toMatch(new RegExp(`${rule}outline:\\s*2px solid`));
      expect(forced, selector).toMatch(new RegExp(`${rule}outline-color:\\s*Highlight`));
    }
  });

  it("gates every hover rule behind @media (hover: hover)", () => {
    const css = readFileSync(join(import.meta.dirname, "popup.css"), "utf8");
    const hoverMediaBlocks = [...css.matchAll(/@media\s*\(hover:\s*hover\)\s*\{(?:[^{}]*\{[^}]*\})*[^{}]*\}/g)].map(
      (m) => m[0],
    );
    const gatedCss = hoverMediaBlocks.join("\n");
    const ungatedCss = hoverMediaBlocks.reduce((rest, block) => rest.replace(block, ""), css);

    expect(ungatedCss).not.toMatch(/:hover\b/);
    for (const selector of [
      ".radio-option:hover:not(.is-selected):not(.is-disabled)",
      "button.primary:hover:not(:disabled)",
      "button.secondary:hover:not(:disabled)",
      "button.link:hover:not(:disabled)",
    ]) {
      expect(gatedCss).toContain(selector);
    }
  });

  it("renders initial loading markup in popup.html and loading view mode when status is null", () => {
    const html = readFileSync(join(import.meta.dirname, "popup.html"), "utf8");
    const parsed = new DOMParser().parseFromString(html, "text/html");
    const main = parsed.getElementById("popup")!;
    expect(main.querySelector(".view")?.textContent).toBe("Loading...");
    // Left for the script: a live region announces what changes in it.
    expect(main.querySelector('[role="status"]')?.textContent).toBe("");

    const { root } = draw(null);
    expect(root.querySelector(".view")?.textContent).toBe("Loading...");
    expect(root.querySelector('[role="status"]')?.textContent).toBe("Loading...");
    expect(root.querySelector("footer")?.classList.contains("is-empty")).toBe(true);
  });

  it("keeps projects-error copy plain text, hides empty email, and shows pending state while retrying", () => {
    const failed: Status = {
      ...signedIn,
      account: { email: "", name: null },
      projects: [],
      projectsLoaded: false,
      projectsError: "<img src=x>API unreachable",
    };
    const { root, actions, buttonNamed } = draw(failed);
    expect(root.querySelector("img")).toBeNull();
    expect(root.querySelector('[role="alert"]')?.textContent).toBe("<img src=x>API unreachable");
    expect(root.querySelector<HTMLElement>(".email")?.hidden).toBe(true);

    const retryBtn = buttonNamed("Try again")!;
    const signOutBtn = buttonNamed("Sign out")!;
    expect(signOutBtn.closest("footer")).not.toBeNull();

    // Pending refresh-projects state disables controls and updates button and status text
    drawPopup(root, failed, actions, { pending: "refresh-projects" });
    expect(retryBtn.textContent).toBe("Trying again...");
    expect(retryBtn.disabled).toBe(true);
    expect(signOutBtn.disabled).toBe(true);
    expect(root.querySelector('[role="status"]')?.textContent).toBe("Refreshing...");
  });

  it("moves focus from loading to the primary control when transitioning to projects-error or ready", () => {
    const root = document.createElement("main");
    document.body.append(root);
    const actions: PopupActions = {
      signIn: vi.fn(),
      cancelSignIn: vi.fn(),
      signOut: vi.fn(),
      refreshProjects: vi.fn(),
      chooseProject: vi.fn(),
      open: vi.fn(),
    };
    try {
      drawPopup(root, null, actions);
      const heading = root.querySelector<HTMLElement>("h1")!;
      heading.focus();
      expect(document.activeElement).toBe(heading);

      drawPopup(root, { ...signedIn, projects: [], projectsLoaded: false, projectsError: "Offline" }, actions);
      const retryBtn = [...root.querySelectorAll("button")].find((b) => b.textContent === "Try again")!;
      expect(document.activeElement).toBe(retryBtn);

      drawPopup(root, { ...signedIn, projectId: "p1" }, actions);
      expect(document.activeElement).toBe(root.querySelector("#project"));
    } finally {
      root.remove();
    }
  });

  it("renders direct Screenshot and Record buttons alongside the secondary chooser button", () => {
    const { actions, buttonNamed } = draw({ ...signedIn, projectId: "p1" });
    const screenshotBtn = buttonNamed("Screenshot")!;
    const recordBtn = buttonNamed("Record")!;
    const chooserBtn = buttonNamed("Report a bug on this page")!;
    expect(screenshotBtn.className).toBe("primary");
    expect(recordBtn.className).toBe("primary");
    expect(chooserBtn.className).toBe("secondary");

    screenshotBtn.click();
    expect(actions.open).toHaveBeenCalledWith("extension", "screenshot");
    recordBtn.click();
    expect(actions.open).toHaveBeenCalledWith("extension", "record");
    chooserBtn.click();
    expect(actions.open).toHaveBeenCalledWith("extension");
  });

  it("shows pending label and status text only on the clicked capture button while disabling all capture controls", () => {
    const readyStatus: Status = { ...signedIn, projectId: "p1" };
    const { root, actions, buttonNamed } = draw(readyStatus);
    const screenshotBtn = buttonNamed("Screenshot")!;
    const recordBtn = buttonNamed("Record")!;
    const reportBtn = buttonNamed("Report a bug on this page")!;
    const statusNote = root.querySelector(".status-note")!;

    drawPopup(root, readyStatus, actions, { pending: "open-screenshot" });
    expect(screenshotBtn.textContent).toBe("Starting...");
    expect(recordBtn.textContent).toBe("Record");
    expect(reportBtn.textContent).toBe("Report a bug on this page");
    expect(screenshotBtn.disabled).toBe(true);
    expect(recordBtn.disabled).toBe(true);
    expect(reportBtn.disabled).toBe(true);
    expect(statusNote.textContent).toBe("Starting screenshot...");

    drawPopup(root, readyStatus, actions, { pending: "open-record" });
    expect(screenshotBtn.textContent).toBe("Screenshot");
    expect(recordBtn.textContent).toBe("Starting...");
    expect(reportBtn.textContent).toBe("Report a bug on this page");
    expect(screenshotBtn.disabled).toBe(true);
    expect(recordBtn.disabled).toBe(true);
    expect(reportBtn.disabled).toBe(true);
    expect(statusNote.textContent).toBe("Starting recording...");

    drawPopup(root, readyStatus, actions, { pending: "open" });
    expect(screenshotBtn.textContent).toBe("Screenshot");
    expect(recordBtn.textContent).toBe("Record");
    expect(reportBtn.textContent).toBe("Opening...");
    expect(screenshotBtn.disabled).toBe(true);
    expect(recordBtn.disabled).toBe(true);
    expect(reportBtn.disabled).toBe(true);
    expect(statusNote.textContent).toBe("Opening...");

    drawPopup(root, readyStatus, actions, { pending: null });
    expect(screenshotBtn.textContent).toBe("Screenshot");
    expect(recordBtn.textContent).toBe("Record");
    expect(reportBtn.textContent).toBe("Report a bug on this page");
    expect(screenshotBtn.disabled).toBe(false);
    expect(recordBtn.disabled).toBe(false);
    expect(reportBtn.disabled).toBe(false);
  });

  it("offers the site's logs from before the click as a checkbox, where they can be kept", () => {
    const checkbox = (root: HTMLElement) => root.querySelector<HTMLInputElement>('input[type="checkbox"]');
    const off = draw({ ...signedIn, projectId: "p1", autoCapture: false });
    expect(checkbox(off.root)!.checked).toBe(false);
    expect(checkbox(off.root)!.labels![0]!.textContent).toContain("before you click, on a.test");
    checkbox(off.root)!.checked = true;
    checkbox(off.root)!.dispatchEvent(new Event("change"));
    expect(off.actions.toggleAutoCapture).toHaveBeenCalledWith(true);
    // stays as clicked while the browser asks the person for access
    drawPopup(off.root, { ...signedIn, projectId: "p1" }, off.actions, { pending: "toggle-auto-capture" });
    expect(checkbox(off.root)!.checked).toBe(true);

    expect(checkbox(draw({ ...signedIn, projectId: "p1", autoCapture: true }).root)!.checked).toBe(true);
    expect(checkbox(draw({ ...signedIn, projectId: "p1", autoCapture: null }).root)).toBeNull();
  });

  it("renders a dismissible shortcut error banner above the view and restores focus on dismiss", () => {
    const message = "<script>alert(1)</script> A report is already in progress on this page.";
    const { root, actions } = draw({ ...signedIn, projectId: "p1", commandError: message });
    document.body.append(root);
    try {
      const banner = root.querySelector<HTMLElement>(".command-error")!;
      const view = root.querySelector<HTMLElement>(".view")!;
      expect(banner).not.toBeNull();
      expect(banner.getAttribute("role")).toBe("alert");
      expect(banner.nextElementSibling).toBe(view);
      expect(banner.querySelector(".command-error-title")?.textContent).toBe("Shortcut failed");
      expect(banner.querySelector(".command-error-message")?.textContent).toBe(message);
      expect(banner.querySelector("script")).toBeNull();

      const dismiss = banner.querySelector<HTMLButtonElement>(".command-error-dismiss")!;
      expect(dismiss.textContent).toBe("Dismiss");
      dismiss.focus();
      dismiss.click();
      expect(actions.dismissCommandError).toHaveBeenCalledTimes(1);

      // Re-drawing with commandError: null removes the banner and moves focus to #project.
      drawPopup(root, { ...signedIn, projectId: "p1", commandError: message }, actions, { commandError: null });
      expect(root.querySelector(".command-error")).toBeNull();
      expect(document.activeElement).toBe(root.querySelector("#project"));
    } finally {
      root.remove();
    }
  });

  it("deduplicates commandError against loginError, projectsError, page.reason, and local action error", () => {
    const sameAsLogin = draw({ ...signedOut, loginError: "Signed out.", commandError: "Signed out." });
    expect(sameAsLogin.root.querySelector(".command-error")).toBeNull();
    expect(sameAsLogin.root.querySelector(".error")?.textContent).toBe("Signed out.");

    const sameAsProjects = draw({
      ...signedIn,
      projects: [],
      projectsLoaded: false,
      projectsError: "Offline",
      commandError: "Offline",
    });
    expect(sameAsProjects.root.querySelector(".command-error")).toBeNull();
    expect(sameAsProjects.root.querySelector(".error")?.textContent).toBe("Offline");

    const sameAsPageReason = draw({
      ...signedIn,
      projectId: "p1",
      page: { ok: false, reason: "Browsers don't let extensions run on their own pages." },
      commandError: "Browsers don't let extensions run on their own pages.",
    });
    expect(sameAsPageReason.root.querySelector(".command-error")).toBeNull();

    const sameAsActionError = draw(
      { ...signedIn, projectId: "p1", commandError: "Busy" },
      { error: "Busy", commandError: "Busy" },
    );
    expect(sameAsActionError.root.querySelector(".command-error")).toBeNull();
    expect(sameAsActionError.root.querySelector(".error")?.textContent).toBe("Busy");
  });

  it("styles the shortcut error banner with zero CSS transitions and font weights 400 and 700", () => {
    const css = readFileSync(join(import.meta.dirname, "popup.css"), "utf8");
    const bannerRules = css.match(/\.command-error[^{]*\{[^}]*\}/g) ?? [];
    expect(bannerRules.length).toBeGreaterThanOrEqual(4);
    for (const rule of bannerRules) {
      expect(rule).not.toMatch(/transition\s*:/);
      const weights = [...rule.matchAll(/font-weight:\s*(\d+)/g)].map((m) => m[1]);
      for (const weight of weights) expect(["400", "700"]).toContain(weight);
    }
  });

  it("shows inline project selection guidance linked via aria-describedby when no project is selected, and clears it once resolved", () => {
    const { root, actions, buttonNamed } = draw(signedIn);
    const select = root.querySelector<HTMLSelectElement>("#project")!;
    const reason = root.querySelector<HTMLParagraphElement>("#action-reason")!;

    expect(reason).not.toBeNull();
    expect(reason.textContent).toBe("Choose a project above to capture or report on this page.");
    expect(select.getAttribute("aria-describedby")).toBe(reason.id);
    expect(buttonNamed("Screenshot")!.disabled).toBe(true);
    expect(buttonNamed("Record")!.disabled).toBe(true);
    expect(buttonNamed("Report a bug on this page")!.disabled).toBe(true);

    // Selecting a project clears the guidance and removes aria-describedby.
    drawPopup(root, { ...signedIn, projectId: "p1" }, actions);
    expect(root.querySelector("#action-reason")).toBeNull();
    expect(select.hasAttribute("aria-describedby")).toBe(false);
    expect(buttonNamed("Screenshot")!.disabled).toBe(false);
    expect(buttonNamed("Record")!.disabled).toBe(false);
    expect(buttonNamed("Report a bug on this page")!.disabled).toBe(false);

    // On an embedded-widget page with no project selected, guidance is hidden for the site's widget
    // and shown only when switching to the extension destination.
    const embedded: Status = { ...signedIn, hasPageWidget: true };
    drawPopup(root, embedded, actions);
    expect(root.querySelector("#action-reason")).toBeNull();
    expect(select.hasAttribute("aria-describedby")).toBe(false);

    drawPopup(root, embedded, actions, { destination: "extension" });
    const extReason = root.querySelector<HTMLParagraphElement>("#action-reason")!;
    expect(extReason).not.toBeNull();
    expect(extReason.textContent).toBe("Choose a project above to capture or report on this page.");
    expect(select.getAttribute("aria-describedby")).toBe(extReason.id);
    expect(buttonNamed("Screenshot")!.disabled).toBe(true);
    expect(buttonNamed("Record")!.disabled).toBe(true);
    expect(buttonNamed("Report a bug on this page")!.disabled).toBe(true);

    drawPopup(root, embedded, actions, { destination: "page" });
    expect(root.querySelector("#action-reason")).toBeNull();
    expect(select.hasAttribute("aria-describedby")).toBe(false);
  });

  it("prefers page.reason over missing-project guidance on non-reportable pages", () => {
    const { root, buttonNamed } = draw({
      ...signedIn,
      projectId: null,
      page: { ok: false, reason: "Not here." },
    });
    const select = root.querySelector<HTMLSelectElement>("#project")!;
    const reason = root.querySelector<HTMLParagraphElement>("#action-reason")!;

    expect(reason).not.toBeNull();
    expect(reason.textContent).toBe("Not here.");
    expect(root.textContent).not.toContain("Choose a project above");
    expect(select.hasAttribute("aria-describedby")).toBe(false);
    expect(buttonNamed("Screenshot")!.disabled).toBe(true);
    expect(buttonNamed("Record")!.disabled).toBe(true);
    expect(buttonNamed("Report a bug on this page")!.disabled).toBe(true);
  });
});
