import type { StartMode } from "@tellfix/widget/extension-bridge";
import type { OpenTarget, Status } from "./messages.ts";

// The popup, drawn from the background's `Status`: sign in, choose whether to
// report to a page's embedded widget or your own Tellfix project, and open the
// widget. Plain DOM, built with textContent only, so no name from the API is
// ever read as markup. Updates patch existing nodes in place so keyboard focus
// and live-region announcements stay stable across polls and project changes.

export type PendingAction =
  | "sign-in"
  | "reopen-login"
  | "cancel-sign-in"
  | "sign-out"
  | "refresh-projects"
  | "choose-project"
  | "toggle-auto-capture"
  | "open"
  | "open-screenshot"
  | "open-record"
  | "open-dashboard";

export interface PopupActions {
  signIn(): void;
  reopenLogin?(): void;
  cancelSignIn(): void;
  signOut(): void;
  refreshProjects(): void;
  chooseProject(projectId: string): void;
  open(target: OpenTarget, mode?: StartMode): void;
  chooseDestination?(target: OpenTarget): void;
  toggleAutoCapture?(enabled: boolean): void;
  openDashboard?(): void;
  dismissCommandError?(): void;
}

export interface PopupViewState {
  error?: string | null;
  commandError?: string | null;
  pending?: PendingAction | null;
  notice?: string | null;
  destination?: OpenTarget;
  /** Monotonic sequence number for action/retry errors so repeated identical
   *  errors clear and re-populate the alert region on the next microtask. */
  errorSeq?: number;
}

type ViewMode = "loading" | "pending-login" | "signed-out" | "projects-error" | "no-projects" | "ready";
type Child = Node | string | null | false | undefined;

interface LoadingRefs {
  mode: "loading";
  label: HTMLParagraphElement;
}

interface RadioRefs {
  label: HTMLLabelElement;
  input: HTMLInputElement;
}

interface PendingLoginRefs {
  mode: "pending-login";
  code: HTMLParagraphElement;
  reopenBtn: HTMLButtonElement;
  cancelBtn: HTMLButtonElement;
}

interface SignedOutRefs {
  mode: "signed-out";
  notice: HTMLParagraphElement;
  openSiteBtn: HTMLButtonElement;
  signInBtn: HTMLButtonElement;
}

interface ProjectsErrorRefs {
  mode: "projects-error";
  retryBtn: HTMLButtonElement;
  openSiteBtn: HTMLButtonElement;
  signOutBtn: HTMLButtonElement;
}

interface NoProjectsRefs {
  mode: "no-projects";
  dashboardBtn: HTMLButtonElement;
  openSiteBtn: HTMLButtonElement;
  checkAgainBtn: HTMLButtonElement;
  signOutBtn: HTMLButtonElement;
}

interface ReadyRefs {
  mode: "ready";
  destNotice: HTMLParagraphElement;
  destGroup: HTMLDivElement;
  pageRadio: RadioRefs;
  extRadio: RadioRefs;
  field: HTMLDivElement;
  select: HTMLSelectElement;
  reason: HTMLParagraphElement;
  captureActions: HTMLDivElement;
  screenshotBtn: HTMLButtonElement;
  recordBtn: HTMLButtonElement;
  reportBtn: HTMLButtonElement;
  autoCaptureRow: HTMLLabelElement;
  autoCaptureInput: HTMLInputElement;
  autoCaptureCaption: HTMLSpanElement;
  refreshBtn: HTMLButtonElement;
  signOutBtn: HTMLButtonElement;
}

type ModeRefs = LoadingRefs | PendingLoginRefs | SignedOutRefs | ProjectsErrorRefs | NoProjectsRefs | ReadyRefs;

interface PopupInstance {
  root: HTMLElement;
  heading: HTMLHeadingElement;
  email: HTMLSpanElement;
  content: HTMLDivElement;
  commandErrorBanner: HTMLDivElement;
  commandErrorMessage: HTMLParagraphElement;
  commandErrorDismiss: HTMLButtonElement;
  view: HTMLDivElement;
  alert: HTMLParagraphElement;
  footer: HTMLElement;
  footerActions: HTMLDivElement;
  statusNote: HTMLSpanElement;
  actions: PopupActions;
  destination: OpenTarget;
  refs: ModeRefs | null;
  focusBeforeBusy: HTMLElement | null;
  alertTicket: number;
  lastErrorSeq: number | undefined;
}

const instances = new WeakMap<HTMLElement, PopupInstance>();

const noopActions: PopupActions = {
  signIn: () => {},
  cancelSignIn: () => {},
  signOut: () => {},
  refreshProjects: () => {},
  chooseProject: () => {},
  open: () => {},
};

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  props: Partial<Record<"className" | "id" | "type" | "htmlFor" | "name" | "value", string>> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  Object.assign(node, props);
  for (const child of children) if (child) node.append(child);
  return node;
}

function button(
  doc: Document,
  label: string,
  kind: "primary" | "secondary" | "link",
  onClick: () => void,
  disabled = false,
): HTMLButtonElement {
  const b = el(doc, "button", { className: kind, type: "button" }, label);
  b.disabled = disabled;
  b.addEventListener("click", onClick);
  return b;
}

function pendingStatusText(pending: PendingAction | null | undefined): string | null {
  switch (pending) {
    case "sign-in":
      return "Opening sign-in...";
    case "reopen-login":
      return "Opening approval tab...";
    case "cancel-sign-in":
      return "Cancelling...";
    case "sign-out":
      return "Signing out...";
    case "refresh-projects":
      return "Refreshing...";
    case "choose-project":
    case "toggle-auto-capture":
      return "Saving...";
    case "open":
      return "Opening...";
    case "open-screenshot":
      return "Starting screenshot...";
    case "open-record":
      return "Starting recording...";
    case "open-dashboard":
      return "Opening dashboard...";
    default:
      return null;
  }
}

function defaultDestination(status: Status): OpenTarget {
  if (!status.hasPageWidget || !status.page.ok) return "extension";
  // Where the person chose to report on this site, else the widget that is
  // open on it, else the site's own, as before there was a choice.
  return status.destination ?? status.openTarget ?? "page";
}

function viewModeFor(status: Status | null): ViewMode {
  if (!status) return "loading";
  if (!status.account && status.login) return "pending-login";
  if (!status.account) return "signed-out";
  if (!status.projectsLoaded) return "projects-error";
  if (status.projects.length === 0) return "no-projects";
  return "ready";
}

function createRadioOption(
  doc: Document,
  value: OpenTarget,
  title: string,
  caption: string,
  onSelect: (target: OpenTarget) => void,
): RadioRefs {
  const input = el(doc, "input", { className: "sr-only", type: "radio", name: "destination", value });
  input.addEventListener("change", () => {
    if (input.checked) onSelect(value);
  });

  const dot = el(doc, "span", { className: "radio-dot" });
  const circle = el(doc, "span", { className: "radio-circle" }, dot);
  circle.setAttribute("aria-hidden", "true");

  const copy = el(
    doc,
    "span",
    { className: "radio-copy" },
    el(doc, "span", { className: "radio-title" }, title),
    el(doc, "span", { className: "radio-caption" }, caption),
  );

  const label = el(doc, "label", { className: "radio-option" }, input, circle, copy);
  label.dataset.destination = value;
  return { label, input };
}

function patchRadioOption(refs: RadioRefs, selected: boolean, disabled: boolean): void {
  if (refs.input.checked !== selected) refs.input.checked = selected;
  if (refs.input.disabled !== disabled) refs.input.disabled = disabled;
  const nextClass = `radio-option${selected ? " is-selected" : ""}${disabled ? " is-disabled" : ""}`;
  if (refs.label.className !== nextClass) refs.label.className = nextClass;
}

function setText(node: Node, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

function hostLabel(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

function getInstance(root: HTMLElement): PopupInstance {
  const existing = instances.get(root);
  if (existing) return existing;

  const doc = root.ownerDocument;
  const existingHeader = root.querySelector<HTMLElement>(":scope > header");
  const existingHeading = existingHeader?.querySelector<HTMLHeadingElement>("h1") ?? null;
  const existingEmail = existingHeader?.querySelector<HTMLSpanElement>(".email") ?? null;
  const existingContent = root.querySelector<HTMLDivElement>(":scope > .content");
  const existingView = existingContent?.querySelector<HTMLDivElement>(":scope > .view") ?? null;
  const existingAlert = existingContent?.querySelector<HTMLParagraphElement>(':scope > .error[role="alert"]') ?? null;
  const existingFooter = root.querySelector<HTMLElement>(":scope > footer");
  const existingFooterActions = existingFooter?.querySelector<HTMLDivElement>(":scope > .footer-actions") ?? null;
  const existingStatusNote = existingFooter?.querySelector<HTMLSpanElement>(":scope > .status-note") ?? null;

  let heading: HTMLHeadingElement;
  let email: HTMLSpanElement;
  let content: HTMLDivElement;
  let view: HTMLDivElement;
  let alert: HTMLParagraphElement;
  let footer: HTMLElement;
  let footerActions: HTMLDivElement;
  let statusNote: HTMLSpanElement;

  if (
    existingHeader &&
    existingHeading &&
    existingEmail &&
    existingContent &&
    existingView &&
    existingAlert &&
    existingFooter &&
    existingFooterActions &&
    existingStatusNote
  ) {
    heading = existingHeading;
    email = existingEmail;
    content = existingContent;
    view = existingView;
    alert = existingAlert;
    footer = existingFooter;
    footerActions = existingFooterActions;
    statusNote = existingStatusNote;
  } else {
    heading = el(doc, "h1", {}, "Tellfix");
    email = el(doc, "span", { className: "muted email" });
    email.hidden = true;
    const header = el(doc, "header", {}, heading, email);

    view = el(doc, "div", { className: "view" });
    alert = el(doc, "p", { className: "error" });
    content = el(doc, "div", { className: "content" }, view, alert);

    footerActions = el(doc, "div", { className: "footer-actions" });
    statusNote = el(doc, "span", { className: "status-note" });
    footer = el(doc, "footer", { className: "is-empty" }, footerActions, statusNote);

    root.replaceChildren(header, content, footer);
  }

  heading.tabIndex = -1;
  alert.setAttribute("role", "alert");
  statusNote.setAttribute("role", "status");
  statusNote.setAttribute("aria-live", "polite");

  const commandErrorTitle = el(doc, "span", { className: "command-error-title" }, "Shortcut failed");
  const commandErrorDismiss = el(doc, "button", { className: "link command-error-dismiss", type: "button" }, "Dismiss");
  const commandErrorHeader = el(
    doc,
    "div",
    { className: "command-error-header" },
    commandErrorTitle,
    commandErrorDismiss,
  );
  const commandErrorMessage = el(doc, "p", { className: "command-error-message" });
  const commandErrorBanner = el(doc, "div", { className: "command-error" }, commandErrorHeader, commandErrorMessage);
  commandErrorBanner.setAttribute("role", "alert");

  const inst: PopupInstance = {
    root,
    heading,
    email,
    content,
    commandErrorBanner,
    commandErrorMessage,
    commandErrorDismiss,
    view,
    alert,
    footer,
    footerActions,
    statusNote,
    actions: noopActions,
    destination: "extension",
    refs: null,
    focusBeforeBusy: null,
    alertTicket: 0,
    lastErrorSeq: undefined,
  };
  commandErrorDismiss.addEventListener("click", () => inst.actions.dismissCommandError?.());
  instances.set(root, inst);
  return inst;
}

function setAlert(inst: PopupInstance, text: string, forceReannounce: boolean): void {
  const ticket = ++inst.alertTicket;
  if (!text) {
    setText(inst.alert, "");
    return;
  }
  if (forceReannounce && inst.alert.textContent === text) {
    inst.alert.textContent = "";
    queueMicrotask(() => {
      if (inst.alertTicket === ticket) inst.alert.textContent = text;
    });
    return;
  }
  setText(inst.alert, text);
}

function mountLoading(inst: PopupInstance): LoadingRefs {
  const doc = inst.root.ownerDocument;
  const label = el(doc, "p", { className: "muted" }, "Loading...");
  inst.view.replaceChildren(label);
  inst.footerActions.replaceChildren();
  return { mode: "loading", label };
}

function mountPendingLogin(inst: PopupInstance): PendingLoginRefs {
  const doc = inst.root.ownerDocument;
  const notice = el(
    doc,
    "p",
    { className: "notice" },
    "Approve the sign-in in the Tellfix tab that just opened. It should show this code:",
  );
  const code = el(doc, "p", { className: "code" });
  const muted = el(doc, "p", { className: "muted" }, "Never approve a code you didn't ask for.");
  const reopenBtn = button(doc, "Reopen approval tab", "link", () => inst.actions.reopenLogin?.());
  const cancelBtn = button(doc, "Cancel", "link", () => inst.actions.cancelSignIn());

  inst.view.replaceChildren(notice, code, muted);
  inst.footerActions.replaceChildren(reopenBtn, cancelBtn);
  return { mode: "pending-login", code, reopenBtn, cancelBtn };
}

function mountSignedOut(inst: PopupInstance): SignedOutRefs {
  const doc = inst.root.ownerDocument;
  const notice = el(doc, "p", { className: "notice" });
  const openSiteBtn = button(doc, "Open this site's widget", "primary", () => inst.actions.open("page"));
  const signInBtn = button(doc, "Sign in to Tellfix", "primary", () => inst.actions.signIn());

  inst.view.replaceChildren(notice, signInBtn);
  inst.footerActions.replaceChildren();
  return { mode: "signed-out", notice, openSiteBtn, signInBtn };
}

function mountProjectsError(inst: PopupInstance): ProjectsErrorRefs {
  const doc = inst.root.ownerDocument;
  const notice = el(
    doc,
    "p",
    { className: "notice" },
    "We couldn't load your Tellfix projects. You're still signed in.",
  );
  const retryBtn = button(doc, "Try again", "primary", () => inst.actions.refreshProjects());
  const openSiteBtn = button(doc, "Open this site's widget", "secondary", () => inst.actions.open("page"));
  const signOutBtn = button(doc, "Sign out", "link", () => inst.actions.signOut());

  inst.view.replaceChildren(notice, retryBtn);
  inst.footerActions.replaceChildren(signOutBtn);
  return { mode: "projects-error", retryBtn, openSiteBtn, signOutBtn };
}

function mountNoProjects(inst: PopupInstance): NoProjectsRefs {
  const doc = inst.root.ownerDocument;
  const notice = el(
    doc,
    "p",
    { className: "notice" },
    "You don't have a project yet. Create one in the Tellfix dashboard, then come back.",
  );
  const dashboardBtn = button(doc, "Open Tellfix dashboard", "primary", () => inst.actions.openDashboard?.());
  const openSiteBtn = button(doc, "Open this site's widget", "secondary", () => inst.actions.open("page"));
  const checkAgainBtn = button(doc, "Check again", "link", () => inst.actions.refreshProjects());
  const signOutBtn = button(doc, "Sign out", "link", () => inst.actions.signOut());

  inst.view.replaceChildren(notice, dashboardBtn);
  inst.footerActions.replaceChildren(checkAgainBtn, signOutBtn);
  return { mode: "no-projects", dashboardBtn, openSiteBtn, checkAgainBtn, signOutBtn };
}

function mountReady(inst: PopupInstance): ReadyRefs {
  const doc = inst.root.ownerDocument;
  const destNotice = el(
    doc,
    "p",
    { className: "notice" },
    "This page already has a Tellfix widget. Choose where reports go.",
  );
  const destGroup = el(doc, "div", { className: "destination-group" });
  destGroup.setAttribute("role", "radiogroup");
  destGroup.setAttribute("aria-label", "Report destination");
  const pick = (next: OpenTarget) => inst.actions.chooseDestination?.(next);
  const pageRadio = createRadioOption(doc, "page", "This site's widget", "Send to this page's Tellfix project", pick);
  const extRadio = createRadioOption(doc, "extension", "My Tellfix project", "Use your own Tellfix project", pick);
  destGroup.append(pageRadio.label, extRadio.label);

  const select = el(doc, "select", { id: "project" });
  select.addEventListener("change", () => {
    if (select.value) inst.actions.chooseProject(select.value);
  });
  const chevron = el(doc, "span", { className: "select-chevron" });
  chevron.setAttribute("aria-hidden", "true");
  const field = el(
    doc,
    "div",
    { className: "field" },
    el(doc, "label", { htmlFor: "project" }, "Reports go to"),
    el(doc, "div", { className: "select-wrap" }, select, chevron),
  );

  const reason = el(doc, "p", { className: "muted", id: "action-reason" });
  const screenshotBtn = button(doc, "Screenshot", "primary", () => inst.actions.open(inst.destination, "screenshot"));
  const recordBtn = button(doc, "Record", "primary", () => inst.actions.open(inst.destination, "record"));
  const captureActions = el(doc, "div", { className: "capture-actions" }, screenshotBtn, recordBtn);
  const reportBtn = button(doc, "Report a bug on this page", "secondary", () => inst.actions.open(inst.destination));

  const autoCaptureInput = el(doc, "input", { type: "checkbox" });
  autoCaptureInput.addEventListener("change", () => inst.actions.toggleAutoCapture?.(autoCaptureInput.checked));
  const autoCaptureCaption = el(doc, "span", { className: "check-caption" });
  const autoCaptureRow = el(
    doc,
    "label",
    { className: "check-row" },
    autoCaptureInput,
    el(doc, "span", {}, "Auto-capture logs on this site", autoCaptureCaption),
  );

  const refreshBtn = button(doc, "Refresh projects", "link", () => inst.actions.refreshProjects());
  const signOutBtn = button(doc, "Sign out", "link", () => inst.actions.signOut());

  inst.view.replaceChildren(field, captureActions, reportBtn, autoCaptureRow);
  inst.footerActions.replaceChildren(refreshBtn, signOutBtn);
  return {
    mode: "ready",
    destNotice,
    destGroup,
    pageRadio,
    extRadio,
    field,
    select,
    reason,
    captureActions,
    screenshotBtn,
    recordBtn,
    reportBtn,
    autoCaptureRow,
    autoCaptureInput,
    autoCaptureCaption,
    refreshBtn,
    signOutBtn,
  };
}

function patchSelectOptions(
  select: HTMLSelectElement,
  projects: Status["projects"],
  activeProjectId: string | null,
): void {
  const doc = select.ownerDocument;
  const desired: { value: string; label: string; disabled: boolean }[] = [];
  if (!activeProjectId) {
    desired.push({ value: "", label: "Choose a project", disabled: true });
  }
  for (const project of projects) {
    desired.push({ value: project.id, label: project.name, disabled: false });
  }

  for (let i = 0; i < desired.length; i++) {
    const item = desired[i]!;
    let option = select.options[i];
    if (!option) {
      option = el(doc, "option");
      select.append(option);
    }
    if (option.getAttribute("value") !== item.value) option.value = item.value;
    setText(option, item.label);
    if (option.disabled !== item.disabled) option.disabled = item.disabled;
  }
  while (select.options.length > desired.length) {
    select.options[select.options.length - 1]!.remove();
  }
  const targetValue = activeProjectId ?? "";
  if (select.value !== targetValue) select.value = targetValue;
}

function focusPrimaryControl(inst: PopupInstance): void {
  const candidate =
    inst.view.querySelector<HTMLElement>('input[type="radio"]:checked:not(:disabled)') ??
    inst.view.querySelector<HTMLElement>(
      'select:not(:disabled), button:not(:disabled), input[type="radio"]:not(:disabled)',
    ) ??
    inst.footerActions.querySelector<HTMLElement>("button:not(:disabled)") ??
    inst.heading;
  candidate.focus();
}

/** Display a fallback error in the popup's alert region without overwriting
 *  the persistent header or live-region containers. */
export function showPopupError(root: HTMLElement, message: string, retry?: () => void): void {
  const inst = getInstance(root);
  const doc = root.ownerDocument;
  const restoreFocus =
    root.contains(doc.activeElement) || (doc.activeElement === doc.body && inst.focusBeforeBusy !== null);
  inst.focusBeforeBusy = null;
  inst.refs = null;
  inst.actions = noopActions;
  inst.email.hidden = true;
  setText(inst.email, "");
  inst.email.title = "";
  inst.commandErrorBanner.remove();
  inst.view.replaceChildren();
  inst.footerActions.replaceChildren();
  setText(inst.statusNote, "");
  inst.statusNote.title = "";
  inst.footer.classList.add("is-empty");
  if (retry) inst.view.append(button(doc, "Try again", "primary", retry));
  setAlert(inst, message, true);
  if (restoreFocus) focusPrimaryControl(inst);
}

/** Update `root`'s contents for `status`, patching existing DOM nodes in place
 *  whenever the view mode stays the same so keyboard focus is preserved. */
export function drawPopup(
  root: HTMLElement,
  status: Status | null,
  actions: PopupActions = noopActions,
  state: string | null | PopupViewState = null,
): void {
  const view: PopupViewState = typeof state === "string" || state === null ? { error: state } : state;
  const error = view.error ?? null;
  const commandError = view.commandError !== undefined ? view.commandError : (status?.commandError ?? null);
  const pending = view.pending ?? null;
  const busy = pending !== null;
  const mode = viewModeFor(status);
  const statusText = mode === "loading" ? "Loading..." : (pendingStatusText(pending) ?? view.notice ?? null);
  const canUsePageWidget = Boolean(status && status.hasPageWidget && status.page.ok);
  const destination: OpenTarget =
    status && canUsePageWidget ? (view.destination ?? defaultDestination(status)) : "extension";

  const inst = getInstance(root);
  const doc = root.ownerDocument;
  const active = doc.activeElement;
  const hadFocusInPopup = active instanceof HTMLElement && root.contains(active);
  const wasLoading = inst.refs?.mode === "loading";

  if (busy && hadFocusInPopup) inst.focusBeforeBusy = active;
  inst.actions = actions;
  inst.destination = destination;

  // Header email
  if (status?.account?.email) {
    setText(inst.email, status.account.email);
    inst.email.title = status.account.email;
    inst.email.hidden = false;
  } else {
    setText(inst.email, "");
    inst.email.title = "";
    inst.email.hidden = true;
  }

  if (inst.refs?.mode !== mode) {
    switch (mode) {
      case "loading":
        inst.refs = mountLoading(inst);
        break;
      case "pending-login":
        inst.refs = mountPendingLogin(inst);
        break;
      case "signed-out":
        inst.refs = mountSignedOut(inst);
        break;
      case "projects-error":
        inst.refs = mountProjectsError(inst);
        break;
      case "no-projects":
        inst.refs = mountNoProjects(inst);
        break;
      case "ready":
        inst.refs = mountReady(inst);
        break;
    }
  }

  const refs = inst.refs;
  if (refs.mode === "loading") {
    setText(refs.label, "Loading...");
  } else if (refs.mode === "pending-login") {
    setText(refs.code, status?.login?.userCode ?? "");
    setText(refs.reopenBtn, pending === "reopen-login" ? "Opening..." : "Reopen approval tab");
    refs.reopenBtn.disabled = busy || !status?.login?.verificationUrl;
    setText(refs.cancelBtn, pending === "cancel-sign-in" ? "Cancelling..." : "Cancel");
    refs.cancelBtn.disabled = busy;
  } else if (refs.mode === "signed-out") {
    if (canUsePageWidget) {
      setText(
        refs.notice,
        "This page already has a Tellfix widget. Open it to report a bug directly, or sign in to use your own Tellfix projects.",
      );
      if (!refs.openSiteBtn.isConnected) inst.view.insertBefore(refs.openSiteBtn, refs.signInBtn);
      setText(refs.openSiteBtn, pending === "open" ? "Opening..." : "Open this site's widget");
      refs.openSiteBtn.disabled = busy;
      if (refs.signInBtn.className !== "secondary") refs.signInBtn.className = "secondary";
    } else {
      setText(
        refs.notice,
        "Report bugs on any page, with a screenshot of what you see, to a project in your Tellfix account.",
      );
      if (refs.openSiteBtn.isConnected) refs.openSiteBtn.remove();
      if (refs.signInBtn.className !== "primary") refs.signInBtn.className = "primary";
    }
    setText(refs.signInBtn, pending === "sign-in" ? "Signing in..." : "Sign in to Tellfix");
    refs.signInBtn.disabled = busy;
  } else if (refs.mode === "projects-error") {
    setText(refs.retryBtn, pending === "refresh-projects" ? "Trying again..." : "Try again");
    refs.retryBtn.disabled = busy;
    if (canUsePageWidget) {
      if (!refs.openSiteBtn.isConnected) inst.view.append(refs.openSiteBtn);
      setText(refs.openSiteBtn, pending === "open" ? "Opening..." : "Open this site's widget");
      refs.openSiteBtn.disabled = busy;
    } else if (refs.openSiteBtn.isConnected) {
      refs.openSiteBtn.remove();
    }
    setText(refs.signOutBtn, pending === "sign-out" ? "Signing out..." : "Sign out");
    refs.signOutBtn.disabled = busy;
  } else if (refs.mode === "no-projects") {
    setText(refs.dashboardBtn, pending === "open-dashboard" ? "Opening dashboard..." : "Open Tellfix dashboard");
    refs.dashboardBtn.disabled = busy;
    if (canUsePageWidget) {
      if (!refs.openSiteBtn.isConnected) inst.view.append(refs.openSiteBtn);
      setText(refs.openSiteBtn, pending === "open" ? "Opening..." : "Open this site's widget");
      refs.openSiteBtn.disabled = busy;
    } else if (refs.openSiteBtn.isConnected) {
      refs.openSiteBtn.remove();
    }
    setText(refs.checkAgainBtn, pending === "refresh-projects" ? "Checking..." : "Check again");
    refs.checkAgainBtn.disabled = busy;
    setText(refs.signOutBtn, pending === "sign-out" ? "Signing out..." : "Sign out");
    refs.signOutBtn.disabled = busy;
  } else if (status) {
    if (canUsePageWidget) {
      if (!refs.destNotice.isConnected) inst.view.insertBefore(refs.destNotice, refs.field);
      if (!refs.destGroup.isConnected) inst.view.insertBefore(refs.destGroup, refs.field);
      patchRadioOption(refs.pageRadio, destination === "page", busy);
      patchRadioOption(refs.extRadio, destination === "extension", busy);
    } else {
      if (refs.destNotice.isConnected) refs.destNotice.remove();
      if (refs.destGroup.isConnected) refs.destGroup.remove();
    }

    const selectedProject = status.projects.find((p) => p.id === status.projectId) ?? null;
    const activeProjectId = selectedProject?.id ?? null;
    patchSelectOptions(refs.select, status.projects, activeProjectId);
    refs.select.disabled = busy || destination === "page";
    const fieldClass = `field${destination === "page" ? " is-dimmed" : ""}`;
    if (refs.field.className !== fieldClass) refs.field.className = fieldClass;

    const canDirectCapture = !canUsePageWidget || destination === "extension";
    const captureDisabled = busy || !status.page.ok || (destination === "extension" && !activeProjectId);

    setText(refs.screenshotBtn, pending === "open-screenshot" ? "Starting..." : "Screenshot");
    setText(refs.recordBtn, pending === "open-record" ? "Starting..." : "Record");
    refs.screenshotBtn.disabled = captureDisabled;
    refs.recordBtn.disabled = captureDisabled;
    if (canDirectCapture) {
      if (refs.captureActions.parentNode !== inst.view) inst.view.insertBefore(refs.captureActions, refs.reportBtn);
      if (refs.reportBtn.className !== "secondary") refs.reportBtn.className = "secondary";
    } else {
      if (refs.captureActions.parentNode) refs.captureActions.remove();
      if (refs.reportBtn.className !== "primary") refs.reportBtn.className = "primary";
    }

    const needsProject = status.page.ok && destination === "extension" && !activeProjectId;
    const reasonText = !status.page.ok
      ? status.page.reason
      : needsProject
        ? "Choose a project above to capture or report on this page."
        : null;

    if (reasonText) {
      setText(refs.reason, reasonText);
      const anchor = refs.captureActions.parentNode === inst.view ? refs.captureActions : refs.reportBtn;
      if (refs.reason.parentNode !== inst.view) inst.view.insertBefore(refs.reason, anchor);
    } else if (refs.reason.parentNode) {
      refs.reason.remove();
    }

    if (needsProject) {
      if (refs.select.getAttribute("aria-describedby") !== refs.reason.id) {
        refs.select.setAttribute("aria-describedby", refs.reason.id);
      }
    } else if (refs.select.hasAttribute("aria-describedby")) {
      refs.select.removeAttribute("aria-describedby");
    }

    let reportLabel = "Report a bug on this page";
    if (pending === "open") {
      reportLabel = "Opening...";
    } else if (canUsePageWidget) {
      reportLabel =
        destination === "page"
          ? "Report to this site's widget"
          : selectedProject
            ? `Report to ${selectedProject.name}`
            : "Report a bug on this page";
    }
    setText(refs.reportBtn, reportLabel);
    refs.reportBtn.disabled = captureDisabled;

    const { autoCapture, page } = status;
    if (autoCapture !== null && page.ok && page.origin) {
      if (refs.autoCaptureRow.parentNode !== inst.view) inst.view.append(refs.autoCaptureRow);
      // Left as the person set it while the browser asks them for access.
      if (pending !== "toggle-auto-capture") refs.autoCaptureInput.checked = autoCapture;
      refs.autoCaptureInput.disabled = busy;
      setText(
        refs.autoCaptureCaption,
        `Adds the errors, warnings and requests from before you click, on ${hostLabel(page.origin)}`,
      );
    } else if (refs.autoCaptureRow.parentNode) {
      refs.autoCaptureRow.remove();
    }

    setText(refs.refreshBtn, pending === "refresh-projects" ? "Refreshing..." : "Refresh projects");
    refs.refreshBtn.disabled = busy;
    setText(refs.signOutBtn, pending === "sign-out" ? "Signing out..." : "Sign out");
    refs.signOutBtn.disabled = busy;
  }

  // Dismissible banner for the last failed shortcut on this tab, deduplicated
  // against errors already surfaced elsewhere in the popup.
  const pageReason = status && !status.page.ok ? status.page.reason : null;
  const visibleCommandError =
    status &&
    commandError &&
    commandError !== status.loginError &&
    commandError !== status.projectsError &&
    commandError !== pageReason &&
    commandError !== error
      ? commandError
      : null;
  if (visibleCommandError) {
    setText(inst.commandErrorMessage, visibleCommandError);
    inst.commandErrorDismiss.disabled = busy;
    if (inst.commandErrorBanner.parentNode !== inst.content) {
      inst.content.insertBefore(inst.commandErrorBanner, inst.view);
    }
  } else if (inst.commandErrorBanner.parentNode) {
    inst.commandErrorBanner.remove();
  }

  // Persistent alert region for loginError, projectsError, and action errors
  const alertMessages: string[] = [];
  for (const msg of [status?.loginError ?? null, status?.projectsError ?? null, error]) {
    if (msg && !alertMessages.includes(msg)) alertMessages.push(msg);
  }
  const alertText = alertMessages.join(" ");
  const isNewErrorSeq = view.errorSeq !== undefined && view.errorSeq !== inst.lastErrorSeq;
  inst.lastErrorSeq = view.errorSeq;
  setAlert(inst, alertText, isNewErrorSeq);

  // Persistent status region in footer
  const note = statusText ?? "";
  setText(inst.statusNote, note);
  inst.statusNote.title = note;
  const hasFooterContent = mode !== "loading" && (inst.footerActions.childElementCount > 0 || Boolean(statusText));
  inst.footer.classList.toggle("is-empty", !hasFooterContent);

  // Disabling a focused control can move focus to body after the draw.
  // Restore it on completion only if the user hasn't focused something else.
  if (busy) return;
  const previous = inst.focusBeforeBusy;
  inst.focusBeforeBusy = null;
  if (previous && doc.activeElement === doc.body) {
    if (root.contains(previous) && !previous.matches(":disabled")) previous.focus();
    else focusPrimaryControl(inst);
  } else if (
    hadFocusInPopup &&
    (!root.contains(active) ||
      active.matches(":disabled") ||
      (wasLoading && mode !== "loading" && active === inst.heading))
  ) {
    focusPrimaryControl(inst);
  }
}
