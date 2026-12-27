import { describe, expect, it, vi } from "vitest";
import type { PopupMessage, Status } from "./messages.ts";
import { createPopupController } from "./popup-controller.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const baseStatus: Status = {
  account: { email: "ana@acme.test", name: "Ana" },
  login: null,
  loginError: null,
  projects: [
    { id: "p1", name: "Acme Staging", key: "pk_1", allowedOrigins: [] },
    { id: "p2", name: "Acme Production", key: "pk_2", allowedOrigins: [] },
  ],
  projectsLoaded: true,
  projectsError: null,
  commandError: null,
  projectId: "p1",
  page: { ok: true, origin: "https://acme.test" },
  hasPageWidget: true,
  destination: null,
  autoCapture: false,
  dashboardUrl: "https://app.tellfix.test",
};

describe("popup controller", () => {
  it("disables controls while refresh-projects is pending and shows completion text", async () => {
    const root = document.createElement("main");
    const refreshDeferred = deferred<unknown>();
    let statusCalls = 0;
    const send = vi.fn(async (message: PopupMessage) => {
      if (message.type === "status") {
        statusCalls += 1;
        return baseStatus;
      }
      if (message.type === "refresh-projects") return refreshDeferred.promise;
      return null;
    });
    const controller = createPopupController({
      root,
      tabId: 1,
      send: send as <T>(m: PopupMessage) => Promise<T>,
      openTab: vi.fn(async () => undefined),
      close: vi.fn(),
      closeDelayMs: 0,
    });

    await controller.refresh();
    const refreshBtn = [...root.querySelectorAll("button")].find((b) => b.textContent === "Refresh projects")!;
    refreshBtn.click();
    // Duplicate click while pending is ignored
    refreshBtn.click();

    expect(send.mock.calls.filter(([m]) => m.type === "refresh-projects")).toHaveLength(1);
    expect([...root.querySelectorAll("button")].every((b) => b.disabled)).toBe(true);
    expect(root.querySelector("select")!.disabled).toBe(true);
    expect(root.querySelector(".status-note")?.textContent).toBe("Refreshing...");

    refreshDeferred.resolve(baseStatus.projects);
    await vi.waitFor(() => {
      expect(statusCalls).toBe(2);
      expect(root.querySelector(".status-note")?.textContent).toBe("Projects updated");
    });
    expect([...root.querySelectorAll("button")].some((b) => !b.disabled)).toBe(true);
    controller.dispose();
  });

  it("asks for access to the server in the sign-in click, and only signs in when it is given", async () => {
    const root = document.createElement("main");
    const send = vi.fn(async (message: PopupMessage) =>
      message.type === "status" ? { ...baseStatus, account: null, hasPageWidget: false } : null,
    );
    const requestAccess = vi.fn(async () => false);
    const controller = createPopupController({
      root,
      tabId: 1,
      send: send as <T>(m: PopupMessage) => Promise<T>,
      openTab: vi.fn(async () => undefined),
      close: vi.fn(),
      requestAccess,
    });
    await controller.refresh();
    const signIn = () => [...root.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Sign in"))!;
    signIn().click();
    // Before the click returns, or Safari refuses to ask.
    expect(requestAccess).toHaveBeenCalledTimes(1);
    await vi.waitFor(() =>
      expect(root.textContent).toContain("Allow Tellfix to reach app.tellfix.test, then sign in again."),
    );
    expect(send).not.toHaveBeenCalledWith({ type: "sign-in" });

    requestAccess.mockResolvedValue(true);
    signIn().click();
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: "sign-in" }));
    controller.dispose();
  });

  it("sends the selected destination target when opening a widget", async () => {
    const root = document.createElement("main");
    const close = vi.fn();
    const send = vi.fn(async (message: PopupMessage) => {
      if (message.type === "status") return baseStatus;
      if (message.type === "open") return { opened: message.target ?? "extension" };
      return null;
    });
    const controller = createPopupController({
      root,
      tabId: 7,
      send: send as <T>(m: PopupMessage) => Promise<T>,
      openTab: vi.fn(async () => undefined),
      close,
      closeDelayMs: 0,
    });

    await controller.refresh();
    const siteRadio = root.querySelector<HTMLInputElement>('input[type="radio"][value="page"]')!;
    siteRadio.checked = true;
    siteRadio.dispatchEvent(new Event("change"));

    const reportBtn = [...root.querySelectorAll("button")].find(
      (b) => b.textContent === "Report to this site's widget",
    )!;
    reportBtn.click();

    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith({ type: "open", tabId: 7, target: "page" });
      expect(root.querySelector(".status-note")?.textContent).toBe("Opened site widget");
      expect(close).toHaveBeenCalledTimes(1);
    });
    controller.dispose();
  });

  it("opens the configured dashboardUrl when clicking Open Tellfix dashboard in the zero-project state", async () => {
    const root = document.createElement("main");
    const openTab = vi.fn(async () => undefined);
    const send = vi.fn(async (message: PopupMessage) => {
      if (message.type === "status") return { ...baseStatus, projects: [], projectId: null, hasPageWidget: false };
      return null;
    });
    const controller = createPopupController({
      root,
      tabId: 1,
      send: send as <T>(m: PopupMessage) => Promise<T>,
      openTab,
      close: vi.fn(),
      closeDelayMs: 0,
    });

    await controller.refresh();
    const dashBtn = [...root.querySelectorAll("button")].find((b) => b.textContent === "Open Tellfix dashboard")!;
    dashBtn.click();

    await vi.waitFor(() => {
      expect(openTab).toHaveBeenCalledWith("https://app.tellfix.test");
      expect(root.querySelector(".status-note")?.textContent).toBe("Dashboard opened");
    });
    controller.dispose();
  });

  it("recovers from errors, re-enables controls, and shows the error message", async () => {
    const root = document.createElement("main");
    const send = vi.fn(async (message: PopupMessage) => {
      if (message.type === "status") return { ...baseStatus, destination: "extension" };
      if (message.type === "choose-project") throw new Error("Network unavailable");
      return null;
    });
    const controller = createPopupController({
      root,
      tabId: 1,
      send: send as <T>(m: PopupMessage) => Promise<T>,
      openTab: vi.fn(async () => undefined),
      close: vi.fn(),
      closeDelayMs: 0,
    });

    await controller.refresh();
    const select = root.querySelector("select")!;
    select.value = "p2";
    select.dispatchEvent(new Event("change"));

    await vi.waitFor(() => {
      expect(root.querySelector(".error")?.textContent).toBe("Network unavailable");
      expect(root.querySelector("select")!.disabled).toBe(false);
    });
    controller.dispose();
  });

  it("starts on the site's widget, saves a new choice for the site and keeps focus on it", async () => {
    const root = document.createElement("main");
    document.body.append(root);
    const send = vi.fn(async (message: PopupMessage) => (message.type === "status" ? baseStatus : null));
    const controller = createPopupController({
      root,
      tabId: 3,
      send: send as <T>(m: PopupMessage) => Promise<T>,
      openTab: vi.fn(async () => undefined),
      close: vi.fn(),
    });

    await controller.refresh();
    // a project is picked, but the page's own widget stays the default
    expect(root.querySelector<HTMLInputElement>('input[value="page"]')!.checked).toBe(true);

    const mine = root.querySelector<HTMLInputElement>('input[value="extension"]')!;
    mine.checked = true;
    mine.dispatchEvent(new Event("change"));
    expect(send).toHaveBeenCalledWith({ type: "choose-destination", tabId: 3, target: "extension" });
    const chosen = root.querySelector<HTMLInputElement>('input[value="extension"]')!;
    expect(chosen.checked).toBe(true);
    expect(document.activeElement).toBe(chosen);
    controller.dispose();
    root.remove();
  });

  it("starts on the destination remembered for the site", async () => {
    const root = document.createElement("main");
    const send = vi.fn(async (message: PopupMessage) =>
      message.type === "status" ? { ...baseStatus, destination: "extension" } : null,
    );
    const controller = createPopupController({
      root,
      tabId: 1,
      send: send as <T>(m: PopupMessage) => Promise<T>,
      openTab: vi.fn(async () => undefined),
      close: vi.fn(),
    });
    await controller.refresh();
    expect(root.querySelector<HTMLInputElement>('input[value="extension"]')!.checked).toBe(true);
    expect([...root.querySelectorAll("button")].some((b) => b.textContent === "Report to Acme Staging")).toBe(true);
    expect(root.querySelector("button.primary")?.textContent).toBe("Screenshot");
    controller.dispose();
  });

  it("drops a status answer that arrives after a newer one", async () => {
    const root = document.createElement("main");
    const answers = [deferred<Status>(), deferred<Status>()];
    let calls = 0;
    const send = vi.fn(async (message: PopupMessage) => {
      if (message.type === "status") return answers[calls++]!.promise;
      return null;
    });
    const controller = createPopupController({
      root,
      tabId: 1,
      send: send as <T>(m: PopupMessage) => Promise<T>,
      openTab: vi.fn(async () => undefined),
      close: vi.fn(),
    });
    const older = controller.refresh();
    const newer = controller.refresh();
    answers[1]!.resolve({ ...baseStatus, account: null });
    await newer;
    answers[0]!.resolve(baseStatus);
    await older;
    // still the newer, signed-out answer
    expect(root.textContent).toContain("Sign in to Tellfix");
    expect(root.textContent).not.toContain("ana@acme.test");
    controller.dispose();
  });

  it("clears an action's notice at the next sign-in check", async () => {
    const root = document.createElement("main");
    const waiting: Status = {
      ...baseStatus,
      account: null,
      hasPageWidget: false,
      login: { userCode: "BCDF-GHJK", verificationUrl: "https://app.tellfix.test/cli?code=BCDF-GHJK" },
    };
    let signedIn = false;
    const send = vi.fn(async (message: PopupMessage) => {
      if (message.type === "status") return signedIn ? baseStatus : waiting;
      return null;
    });
    const controller = createPopupController({
      root,
      tabId: 1,
      send: send as <T>(m: PopupMessage) => Promise<T>,
      openTab: vi.fn(async () => undefined),
      close: vi.fn(),
      pollIntervalMs: 400,
    });
    await controller.refresh();
    [...root.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!.click();
    await vi.waitFor(() => expect(root.querySelector(".status-note")?.textContent).toBe("Sign-in cancelled"));
    signedIn = true;
    await vi.waitFor(() => {
      expect(root.textContent).toContain("ana@acme.test");
      expect(root.querySelector(".status-note")?.textContent ?? "").toBe("");
    });
    controller.dispose();
  });

  it("keeps focus and DOM identity on Cancel across unchanged login polls", async () => {
    const root = document.createElement("main");
    document.body.append(root);
    const waiting: Status = {
      ...baseStatus,
      account: null,
      hasPageWidget: false,
      login: { userCode: "BCDF-GHJK", verificationUrl: "https://app.tellfix.test/cli?code=BCDF-GHJK" },
    };
    let statusCalls = 0;
    const send = vi.fn(async (message: PopupMessage) => {
      if (message.type === "status") {
        statusCalls += 1;
        return waiting;
      }
      return null;
    });
    const controller = createPopupController({
      root,
      tabId: 1,
      send: send as <T>(m: PopupMessage) => Promise<T>,
      openTab: vi.fn(async () => undefined),
      close: vi.fn(),
      pollIntervalMs: 30,
    });

    await controller.refresh();
    const cancelBtn = [...root.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!;
    cancelBtn.focus();
    expect(document.activeElement).toBe(cancelBtn);

    await vi.waitFor(() => expect(statusCalls).toBeGreaterThanOrEqual(3));
    expect([...root.querySelectorAll("button")].find((b) => b.textContent === "Cancel")).toBe(cancelBtn);
    expect(document.activeElement).toBe(cancelBtn);

    controller.dispose();
    root.remove();
  });

  it("offers a status retry instead of stale busy controls after refreshing projects fails to reload", async () => {
    const root = document.body.appendChild(document.createElement("main"));
    let offline = false;
    const send = vi.fn(async (message: PopupMessage) => {
      if (message.type === "status" && offline) throw new Error("Offline");
      return baseStatus;
    });
    const controller = createPopupController({
      root,
      tabId: 1,
      send: send as <T>(m: PopupMessage) => Promise<T>,
      openTab: vi.fn(),
      close: vi.fn(),
    });
    try {
      await controller.refresh();
      offline = true;
      const refresh = [...root.querySelectorAll("button")].find((b) => b.textContent === "Refresh projects")!;
      refresh.focus();
      refresh.click();
      await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toBe("Offline"));
      expect(root.querySelector('[role="status"]')?.textContent).toBe("");
      expect(root.textContent).not.toContain("ana@acme.test");
      const retry = root.querySelector("button")!;
      expect(retry.textContent).toBe("Try again");
      expect(document.activeElement).toBe(retry);
      offline = false;
      retry.click();
      await vi.waitFor(() => expect(root.textContent).toContain("Refresh projects"));
      expect(root.querySelector('[role="alert"]')?.textContent).toBe("");
      expect(root.textContent).not.toContain("Projects updated");
      expect(send.mock.calls.filter(([m]) => m.type === "refresh-projects")).toHaveLength(1);
    } finally {
      controller.dispose();
      root.remove();
    }
  });

  it("renders refresh failures in role=alert without removing the heading and recovers on retry", async () => {
    const root = document.createElement("main");
    let fail = true;
    const send = vi.fn(async (message: PopupMessage) => {
      if (message.type === "status") {
        if (fail) throw new Error("Background offline");
        return baseStatus;
      }
      return null;
    });
    const controller = createPopupController({
      root,
      tabId: 1,
      send: send as <T>(m: PopupMessage) => Promise<T>,
      openTab: vi.fn(async () => undefined),
      close: vi.fn(),
    });

    await controller.refresh();
    expect(root.querySelector("h1")?.textContent).toBe("Tellfix");
    expect(root.querySelector('[role="alert"]')?.textContent).toBe("Background offline");

    fail = false;
    await controller.refresh();
    expect(root.querySelector('[role="alert"]')?.textContent).toBe("");
    expect(root.textContent).toContain("ana@acme.test");
    controller.dispose();
  });

  it("renders a loading state while initial status is pending and transitions to ready", async () => {
    const root = document.createElement("main");
    const statusDeferred = deferred<Status>();
    const send = vi.fn(async (message: PopupMessage) => {
      if (message.type === "status") return statusDeferred.promise;
      return null;
    });
    const controller = createPopupController({
      root,
      tabId: 1,
      send: send as <T>(m: PopupMessage) => Promise<T>,
      openTab: vi.fn(async () => undefined),
      close: vi.fn(),
    });

    const pending = controller.refresh();
    expect(root.querySelector(".view")?.textContent).toBe("Loading...");
    expect(root.querySelector('[role="status"]')?.textContent).toBe("Loading...");

    statusDeferred.resolve(baseStatus);
    await pending;
    expect(root.querySelector(".view")?.textContent).not.toContain("Loading...");
    expect(root.textContent).toContain("ana@acme.test");
    expect(root.querySelector("select")).not.toBeNull();
    controller.dispose();
  });

  it("keeps Try again on screen when a destination save fails after the status did", async () => {
    const root = document.createElement("main");
    const save = deferred<unknown>();
    let broken = false;
    const send = vi.fn(async (message: PopupMessage) => {
      if (message.type === "choose-destination") return save.promise;
      if (broken) throw new Error("No answer");
      return baseStatus;
    });
    const controller = createPopupController({
      root,
      tabId: 1,
      send: send as <T>(m: PopupMessage) => Promise<T>,
      openTab: vi.fn(async () => undefined),
      close: vi.fn(),
    });
    await controller.refresh();
    const mine = root.querySelector<HTMLInputElement>('input[value="extension"]')!;
    mine.checked = true;
    mine.dispatchEvent(new Event("change"));
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "choose-destination" }));

    broken = true;
    await controller.refresh();
    expect(root.querySelector(".view")?.textContent).toContain("Try again");

    save.reject(new Error("Couldn't save"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(root.querySelector(".view")?.textContent).toContain("Try again");
    expect(root.querySelector('[role="alert"]')?.textContent).toBe("No answer");
    controller.dispose();
  });

  it("handles Try again in projects-error mode with pending state, double-submit protection, and recovery", async () => {
    const root = document.createElement("main");
    const retryDeferred = deferred<unknown>();
    let recovered = false;
    const errorStatus: Status = {
      ...baseStatus,
      account: { email: "", name: null },
      projects: [],
      projectsLoaded: false,
      projectsError: "Failed to fetch",
      projectId: null,
      hasPageWidget: false,
    };
    const send = vi.fn(async (message: PopupMessage) => {
      if (message.type === "status") return recovered ? baseStatus : errorStatus;
      if (message.type === "refresh-projects") return retryDeferred.promise;
      return null;
    });
    const controller = createPopupController({
      root,
      tabId: 1,
      send: send as <T>(m: PopupMessage) => Promise<T>,
      openTab: vi.fn(async () => undefined),
      close: vi.fn(),
    });

    await controller.refresh();
    expect(root.textContent).not.toContain("You don't have a project yet");
    expect(root.querySelector('[role="alert"]')?.textContent).toBe("Failed to fetch");

    const retryBtn = [...root.querySelectorAll("button")].find((b) => b.textContent === "Try again")!;
    expect(retryBtn.className).toBe("primary");
    retryBtn.click();
    // Duplicate click while pending is ignored
    retryBtn.click();

    expect(send.mock.calls.filter(([m]) => m.type === "refresh-projects")).toHaveLength(1);
    expect(retryBtn.disabled).toBe(true);
    expect(retryBtn.textContent).toBe("Trying again...");
    expect(root.querySelector('[role="status"]')?.textContent).toBe("Refreshing...");

    recovered = true;
    retryDeferred.resolve(baseStatus.projects);
    await vi.waitFor(() => {
      expect(root.querySelector("select")).not.toBeNull();
      expect(root.querySelector('[role="alert"]')?.textContent).toBe("");
      expect(root.querySelector('[role="status"]')?.textContent).toBe("Projects updated");
    });
    controller.dispose();
  });

  it("starts screenshot and recording modes directly from popup buttons", async () => {
    const root = document.createElement("main");
    const close = vi.fn();
    const send = vi.fn(async (message: PopupMessage) => {
      if (message.type === "status") return { ...baseStatus, hasPageWidget: false };
      if (message.type === "open") return { opened: "extension" };
      return null;
    });
    const controller = createPopupController({
      root,
      tabId: 4,
      send: send as <T>(m: PopupMessage) => Promise<T>,
      openTab: vi.fn(async () => undefined),
      close,
      closeDelayMs: 0,
    });

    await controller.refresh();
    const screenshotBtn = [...root.querySelectorAll("button")].find((b) => b.textContent === "Screenshot")!;
    screenshotBtn.click();
    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith({ type: "open", tabId: 4, target: "extension", mode: "screenshot" });
      expect(root.querySelector(".status-note")?.textContent).toBe("Screenshot started");
      expect(close).toHaveBeenCalledTimes(1);
    });

    const recordBtn = [...root.querySelectorAll("button")].find((b) => b.textContent === "Record")!;
    recordBtn.click();
    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith({ type: "open", tabId: 4, target: "extension", mode: "record" });
      expect(root.querySelector(".status-note")?.textContent).toBe("Recording started");
    });
    controller.dispose();
  });

  it("updates only the clicked capture button label and footer status while open is pending, and restores on failure", async () => {
    const root = document.body.appendChild(document.createElement("main"));
    let openDeferred = deferred<{ opened: "extension" }>();
    const send = vi.fn(async (message: PopupMessage) => {
      if (message.type === "status") return { ...baseStatus, hasPageWidget: false };
      if (message.type === "open") return openDeferred.promise;
      return null;
    });
    const controller = createPopupController({
      root,
      tabId: 4,
      send: send as <T>(m: PopupMessage) => Promise<T>,
      openTab: vi.fn(async () => undefined),
      close: vi.fn(),
      closeDelayMs: 0,
    });

    try {
      await controller.refresh();
      const screenshotBtn = [...root.querySelectorAll("button")].find((b) => b.textContent === "Screenshot")!;
      const recordBtn = [...root.querySelectorAll("button")].find((b) => b.textContent === "Record")!;
      const reportBtn = [...root.querySelectorAll("button")].find(
        (b) => b.textContent === "Report a bug on this page",
      )!;

      // Screenshot pending
      screenshotBtn.focus();
      screenshotBtn.click();
      recordBtn.click(); // ignored while busy
      expect(send.mock.calls.filter(([m]) => m.type === "open")).toHaveLength(1);
      expect(screenshotBtn.textContent).toBe("Starting...");
      expect(recordBtn.textContent).toBe("Record");
      expect(reportBtn.textContent).toBe("Report a bug on this page");
      expect(screenshotBtn.disabled).toBe(true);
      expect(recordBtn.disabled).toBe(true);
      expect(reportBtn.disabled).toBe(true);
      expect(root.querySelector(".status-note")?.textContent).toBe("Starting screenshot...");

      // Error restores default labels and re-enables controls
      openDeferred.reject(new Error("Could not inject widget"));
      await vi.waitFor(() => {
        expect(root.querySelector('[role="alert"]')?.textContent).toBe("Could not inject widget");
        expect(screenshotBtn.disabled).toBe(false);
      });
      expect(screenshotBtn.textContent).toBe("Screenshot");
      expect(recordBtn.textContent).toBe("Record");
      expect(reportBtn.textContent).toBe("Report a bug on this page");

      // Record pending
      openDeferred = deferred<{ opened: "extension" }>();
      recordBtn.click();
      expect(screenshotBtn.textContent).toBe("Screenshot");
      expect(recordBtn.textContent).toBe("Starting...");
      expect(reportBtn.textContent).toBe("Report a bug on this page");
      expect(screenshotBtn.disabled).toBe(true);
      expect(recordBtn.disabled).toBe(true);
      expect(reportBtn.disabled).toBe(true);
      expect(root.querySelector(".status-note")?.textContent).toBe("Starting recording...");
      openDeferred.resolve({ opened: "extension" });
      await vi.waitFor(() => expect(root.querySelector(".status-note")?.textContent).toBe("Recording started"));

      // Report pending
      openDeferred = deferred<{ opened: "extension" }>();
      reportBtn.click();
      expect(screenshotBtn.textContent).toBe("Screenshot");
      expect(recordBtn.textContent).toBe("Record");
      expect(reportBtn.textContent).toBe("Opening...");
      expect(screenshotBtn.disabled).toBe(true);
      expect(recordBtn.disabled).toBe(true);
      expect(reportBtn.disabled).toBe(true);
      expect(root.querySelector(".status-note")?.textContent).toBe("Opening...");
      openDeferred.resolve({ opened: "extension" });
      await vi.waitFor(() => expect(root.querySelector(".status-note")?.textContent).toBe("Widget opened"));
    } finally {
      controller.dispose();
      root.remove();
    }
  });

  it("requests origin permission before enabling auto-capture and handles denial", async () => {
    const root = document.createElement("main");
    let autoCapture = false;
    const requestPermission = vi.fn(async () => true);
    const send = vi.fn(async (message: PopupMessage) => {
      if (message.type === "status") return { ...baseStatus, hasPageWidget: false, autoCapture };
      if (message.type === "set-log-capture") {
        autoCapture = message.enabled;
        return { enabled: message.enabled };
      }
      return null;
    });
    const controller = createPopupController({
      root,
      tabId: 9,
      send: send as <T>(m: PopupMessage) => Promise<T>,
      openTab: vi.fn(async () => undefined),
      requestPermission,
      close: vi.fn(),
    });

    await controller.refresh();
    const toggle = root.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    toggle.checked = true;
    toggle.dispatchEvent(new Event("change"));

    await vi.waitFor(() => {
      expect(requestPermission).toHaveBeenCalledWith("https://acme.test");
      expect(send).toHaveBeenCalledWith({ type: "set-log-capture", tabId: 9, enabled: true });
      expect(root.querySelector(".status-note")?.textContent).toBe("Log capture on");
    });

    // Disabling does not call requestPermission again
    toggle.checked = false;
    toggle.dispatchEvent(new Event("change"));
    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith({ type: "set-log-capture", tabId: 9, enabled: false });
      expect(root.querySelector(".status-note")?.textContent).toBe("Log capture off");
    });
    expect(requestPermission).toHaveBeenCalledTimes(1);

    // Denying permission shows error and skips set-log-capture
    requestPermission.mockResolvedValueOnce(false);
    toggle.checked = true;
    toggle.dispatchEvent(new Event("change"));
    await vi.waitFor(() => {
      expect(root.querySelector('[role="alert"]')?.textContent).toContain("not granted");
    });
    controller.dispose();
  });

  it("deduplicates persistent projectsError on Retry and transitions to ready once retry succeeds", async () => {
    const root = document.createElement("main");
    let failing = true;
    const failedStatus: Status = {
      ...baseStatus,
      projects: [],
      projectsLoaded: false,
      projectsError: "Could not reach Tellfix.",
      projectId: null,
      hasPageWidget: false,
    };
    const send = vi.fn(async (message: PopupMessage) => {
      if (message.type === "status") return failing ? failedStatus : baseStatus;
      if (message.type === "refresh-projects") {
        if (failing) throw new Error("Could not reach Tellfix.");
        return baseStatus.projects;
      }
      return null;
    });
    const controller = createPopupController({
      root,
      tabId: 1,
      send: send as <T>(m: PopupMessage) => Promise<T>,
      openTab: vi.fn(async () => undefined),
      close: vi.fn(),
    });

    await controller.refresh();
    const retryBtn = [...root.querySelectorAll("button")].find((b) => b.textContent === "Try again")!;
    expect(retryBtn.className).toBe("primary");
    expect(root.querySelector('[role="alert"]')?.textContent).toBe("Could not reach Tellfix.");

    // First Retry still fails -> error text appears once, not duplicated
    retryBtn.click();
    await vi.waitFor(() => {
      expect(send.mock.calls.filter(([m]) => m.type === "refresh-projects")).toHaveLength(1);
      expect(retryBtn.disabled).toBe(false);
    });
    await Promise.resolve();
    expect(root.querySelector('[role="alert"]')?.textContent).toBe("Could not reach Tellfix.");
    // and the status read after it doesn't ask Tellfix a second time
    expect(send.mock.calls.at(-1)![0]).toEqual({ type: "status", tabId: 1, load: false });

    // Second Retry succeeds -> moves to ready view and clears alert
    failing = false;
    retryBtn.click();
    await vi.waitFor(() => {
      expect(root.querySelector("select")).not.toBeNull();
      expect(root.querySelector('[role="alert"]')?.textContent).toBe("");
    });
    controller.dispose();
  });

  it("opens status.login.verificationUrl when clicking Reopen approval tab in pending-login", async () => {
    const root = document.createElement("main");
    const openTab = vi.fn(async () => undefined);
    const waiting: Status = {
      ...baseStatus,
      account: null,
      projects: [],
      projectsLoaded: false,
      hasPageWidget: false,
      login: { userCode: "BCDF-GHJK", verificationUrl: "https://app.tellfix.test/cli?code=BCDF-GHJK" },
    };
    const send = vi.fn(async (message: PopupMessage) => (message.type === "status" ? waiting : null));
    const controller = createPopupController({
      root,
      tabId: 1,
      send: send as <T>(m: PopupMessage) => Promise<T>,
      openTab,
      close: vi.fn(),
      pollIntervalMs: 5000,
    });

    await controller.refresh();
    const reopenBtn = [...root.querySelectorAll("button")].find((b) => b.textContent === "Reopen approval tab")!;
    reopenBtn.click();

    await vi.waitFor(() => {
      expect(openTab).toHaveBeenCalledWith("https://app.tellfix.test/cli?code=BCDF-GHJK");
      expect(root.querySelector(".status-note")?.textContent).toBe("Approval tab opened");
    });
    controller.dispose();
  });

  it("latches commandError across pending-login polls until dismissed", async () => {
    const root = document.createElement("main");
    const waiting: Status = {
      ...baseStatus,
      account: null,
      projects: [],
      projectsLoaded: false,
      hasPageWidget: false,
      login: { userCode: "BCDF-GHJK", verificationUrl: "https://app.tellfix.test/cli?code=BCDF-GHJK" },
    };
    let statusCalls = 0;
    const send = vi.fn(async (message: PopupMessage) => {
      if (message.type === "status") {
        statusCalls += 1;
        // Background consumes commandError on the first read and returns null on polls.
        return { ...waiting, commandError: statusCalls === 1 ? "You're signed out of Tellfix." : null };
      }
      return null;
    });
    const controller = createPopupController({
      root,
      tabId: 1,
      send: send as <T>(m: PopupMessage) => Promise<T>,
      openTab: vi.fn(async () => undefined),
      close: vi.fn(),
      pollIntervalMs: 25,
    });

    await controller.refresh();
    expect(root.querySelector(".command-error-message")?.textContent).toBe("You're signed out of Tellfix.");

    await vi.waitFor(() => expect(statusCalls).toBeGreaterThanOrEqual(3));
    expect(root.querySelector(".command-error-message")?.textContent).toBe("You're signed out of Tellfix.");

    const dismissBtn = root.querySelector<HTMLButtonElement>(".command-error-dismiss")!;
    dismissBtn.click();
    expect(root.querySelector(".command-error")).toBeNull();
    controller.dispose();
  });

  it("clears latched commandError when starting a new action or changing destination", async () => {
    const root = document.createElement("main");
    let first = true;
    const send = vi.fn(async (message: PopupMessage) => {
      if (message.type === "status") {
        const commandError = first ? "A report is already in progress on this page." : null;
        first = false;
        return { ...baseStatus, commandError };
      }
      return null;
    });
    const controller = createPopupController({
      root,
      tabId: 1,
      send: send as <T>(m: PopupMessage) => Promise<T>,
      openTab: vi.fn(async () => undefined),
      close: vi.fn(),
    });

    await controller.refresh();
    expect(root.querySelector(".command-error-message")?.textContent).toBe(
      "A report is already in progress on this page.",
    );

    // Changing destination clears the banner immediately.
    const mine = root.querySelector<HTMLInputElement>('input[value="extension"]')!;
    mine.checked = true;
    mine.dispatchEvent(new Event("change"));
    expect(root.querySelector(".command-error")).toBeNull();

    // Starting a new run() action also clears a latched commandError.
    first = true;
    await controller.refresh();
    expect(root.querySelector(".command-error")).not.toBeNull();
    const refreshBtn = [...root.querySelectorAll("button")].find((b) => b.textContent === "Refresh projects")!;
    refreshBtn.click();
    expect(root.querySelector(".command-error")).toBeNull();
    await vi.waitFor(() => expect(root.querySelector(".status-note")?.textContent).toBe("Projects updated"));
    controller.dispose();
  });
});
