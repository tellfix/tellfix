import type { OpenTarget, Status } from "./messages.ts";

// The popup, drawn from the background's `Status`: sign in, choose whether to
// report to a page's embedded widget or your own Tellfix project, and open the
// widget. Plain DOM, built with textContent only, so no name from the API is
// ever read as markup.

export type PendingAction =
  | "sign-in"
  | "cancel-sign-in"
  | "sign-out"
  | "refresh-projects"
  | "choose-project"
  | "open"
  | "open-dashboard";

export interface PopupActions {
  signIn(): void;
  cancelSignIn(): void;
  signOut(): void;
  refreshProjects(): void;
  chooseProject(projectId: string): void;
  open(target: OpenTarget): void;
  chooseDestination?(target: OpenTarget): void;
  openDashboard?(): void;
}

export interface PopupViewState {
  error?: string | null;
  pending?: PendingAction | null;
  notice?: string | null;
  destination?: OpenTarget;
}

type Child = Node | string | null | false | undefined;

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
    case "cancel-sign-in":
      return "Cancelling...";
    case "sign-out":
      return "Signing out...";
    case "refresh-projects":
      return "Refreshing...";
    case "choose-project":
      return "Saving...";
    case "open":
      return "Opening...";
    case "open-dashboard":
      return "Opening dashboard...";
    default:
      return null;
  }
}

function defaultDestination(status: Status): OpenTarget {
  if (!status.hasPageWidget || !status.page.ok) return "extension";
  // The site's own widget, as before there was a choice, unless the person
  // chose their own project for this site.
  return status.destination ?? "page";
}

function destinationOption(
  doc: Document,
  value: OpenTarget,
  title: string,
  caption: string,
  selected: boolean,
  disabled: boolean,
  onSelect: (target: OpenTarget) => void,
): HTMLLabelElement {
  const input = el(doc, "input", { className: "sr-only", type: "radio", name: "destination", value });
  input.checked = selected;
  input.disabled = disabled;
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

  const label = el(
    doc,
    "label",
    { className: `radio-option${selected ? " is-selected" : ""}${disabled ? " is-disabled" : ""}` },
    input,
    circle,
    copy,
  );
  label.dataset.destination = value;
  return label;
}

/** Replace `root`'s contents with the popup for `status`. `state` holds the
 *  last action's error, pending action, inline notice, or selected destination. */
export function drawPopup(
  root: HTMLElement,
  status: Status,
  actions: PopupActions,
  state: string | null | PopupViewState = null,
): void {
  const view: PopupViewState = typeof state === "string" || state === null ? { error: state } : state;
  const error = view.error ?? null;
  const pending = view.pending ?? null;
  const busy = pending !== null;
  const statusText = pendingStatusText(pending) ?? view.notice ?? null;
  const canUsePageWidget = status.hasPageWidget && status.page.ok;
  const destination: OpenTarget = canUsePageWidget ? (view.destination ?? defaultDestination(status)) : "extension";

  const doc = root.ownerDocument;
  const header = el(
    doc,
    "header",
    {},
    el(doc, "h1", {}, "Tellfix"),
    status.account && el(doc, "span", { className: "muted email" }, status.account.email),
  );

  const body: Child[] = [];
  const footerActions: Child[] = [];

  if (!status.account && status.login) {
    body.push(
      el(
        doc,
        "p",
        { className: "notice" },
        "Approve the sign-in in the Tellfix tab that just opened. It should show this code:",
      ),
      el(doc, "p", { className: "code" }, status.login.userCode),
      el(doc, "p", { className: "muted" }, "Never approve a code you didn't ask for."),
    );
    footerActions.push(
      button(doc, pending === "cancel-sign-in" ? "Cancelling..." : "Cancel", "link", actions.cancelSignIn, busy),
    );
  } else if (!status.account) {
    if (canUsePageWidget) {
      body.push(
        el(
          doc,
          "p",
          { className: "notice" },
          "This page already has a Tellfix widget. Open it to report a bug directly, or sign in to use your own Tellfix projects.",
        ),
        status.loginError && el(doc, "p", { className: "error" }, status.loginError),
        button(
          doc,
          pending === "open" ? "Opening..." : "Open this site's widget",
          "primary",
          () => actions.open("page"),
          busy,
        ),
        button(doc, pending === "sign-in" ? "Signing in..." : "Sign in to Tellfix", "secondary", actions.signIn, busy),
      );
    } else {
      body.push(
        el(
          doc,
          "p",
          { className: "notice" },
          "Report bugs on any page, with a screenshot of what you see, to a project in your Tellfix account.",
        ),
        status.loginError && el(doc, "p", { className: "error" }, status.loginError),
        button(doc, pending === "sign-in" ? "Signing in..." : "Sign in to Tellfix", "primary", actions.signIn, busy),
      );
    }
  } else if (status.projects.length === 0) {
    body.push(
      status.loginError && el(doc, "p", { className: "error" }, status.loginError),
      el(
        doc,
        "p",
        { className: "notice" },
        "You don't have a project yet. Create one in the Tellfix dashboard, then come back.",
      ),
      button(
        doc,
        pending === "open-dashboard" ? "Opening dashboard..." : "Open Tellfix dashboard",
        "primary",
        () => actions.openDashboard?.(),
        busy,
      ),
      canUsePageWidget &&
        button(
          doc,
          pending === "open" ? "Opening..." : "Open this site's widget",
          "secondary",
          () => actions.open("page"),
          busy,
        ),
    );
    footerActions.push(
      button(
        doc,
        pending === "refresh-projects" ? "Checking..." : "Check again",
        "link",
        actions.refreshProjects,
        busy,
      ),
      button(doc, pending === "sign-out" ? "Signing out..." : "Sign out", "link", actions.signOut, busy),
    );
  } else {
    if (status.loginError) body.push(el(doc, "p", { className: "error" }, status.loginError));

    if (canUsePageWidget) {
      const group = el(doc, "div", { className: "destination-group" });
      group.setAttribute("role", "radiogroup");
      group.setAttribute("aria-label", "Report destination");
      const pick = (next: OpenTarget) => actions.chooseDestination?.(next);
      group.append(
        destinationOption(
          doc,
          "page",
          "This site's widget",
          "Send to this page's Tellfix project",
          destination === "page",
          busy,
          pick,
        ),
        destinationOption(
          doc,
          "extension",
          "My Tellfix project",
          "Use your own Tellfix project",
          destination === "extension",
          busy,
          pick,
        ),
      );
      body.push(
        el(doc, "p", { className: "notice" }, "This page already has a Tellfix widget. Choose where reports go."),
        group,
      );
    }

    const select = el(doc, "select", { id: "project" });
    if (!status.projectId) {
      const placeholder = el(doc, "option", { value: "" }, "Choose a project");
      placeholder.disabled = true;
      placeholder.selected = true;
      select.append(placeholder);
    }
    for (const project of status.projects) {
      const option = el(doc, "option", {}, project.name);
      option.value = project.id;
      option.selected = project.id === status.projectId;
      select.append(option);
    }
    select.disabled = busy || destination === "page";
    select.addEventListener("change", () => {
      if (select.value) actions.chooseProject(select.value);
    });

    const chevron = el(doc, "span", { className: "select-chevron" });
    chevron.setAttribute("aria-hidden", "true");
    const field = el(
      doc,
      "div",
      { className: `field${destination === "page" ? " is-dimmed" : ""}` },
      el(doc, "label", { htmlFor: "project" }, "Reports go to"),
      el(doc, "div", { className: "select-wrap" }, select, chevron),
    );

    const selectedProject = status.projects.find((p) => p.id === status.projectId) ?? null;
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

    const reportDisabled = busy || !status.page.ok || (destination === "extension" && !status.projectId);
    const report = button(doc, reportLabel, "primary", () => actions.open(destination), reportDisabled);

    body.push(field, !status.page.ok && el(doc, "p", { className: "muted" }, status.page.reason), report);

    footerActions.push(
      button(
        doc,
        pending === "refresh-projects" ? "Refreshing..." : "Refresh projects",
        "link",
        actions.refreshProjects,
        busy,
      ),
      button(doc, pending === "sign-out" ? "Signing out..." : "Sign out", "link", actions.signOut, busy),
    );
  }

  if (error) body.push(el(doc, "p", { className: "error" }, error));

  const content = el(doc, "div", { className: "content" }, ...body);

  let footer: HTMLElement | null = null;
  if (footerActions.length > 0 || statusText) {
    const statusNote = el(doc, "span", { className: "status-note" }, statusText ?? "");
    statusNote.setAttribute("role", "status");
    footer = el(doc, "footer", {}, el(doc, "div", { className: "footer-actions" }, ...footerActions), statusNote);
  }

  root.replaceChildren(...[header, content, footer].filter((c): c is HTMLElement => Boolean(c)));
}
