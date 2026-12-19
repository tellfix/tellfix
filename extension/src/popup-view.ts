import type { Status } from "./messages.ts";

// The popup, drawn from the background's `Status`: sign in, then pick the
// project this site's reports go to and open the widget. Plain DOM, built
// with textContent only, so no name from the API is ever read as markup.

export interface PopupActions {
  signIn(): void;
  cancelSignIn(): void;
  signOut(): void;
  refreshProjects(): void;
  chooseProject(projectId: string): void;
  open(): void;
}

type Child = Node | string | null | false | undefined;

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  props: Partial<Record<"className" | "id" | "type" | "htmlFor", string>> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  Object.assign(node, props);
  for (const child of children) if (child) node.append(child);
  return node;
}

function button(doc: Document, label: string, kind: "primary" | "link", onClick: () => void): HTMLButtonElement {
  const b = el(doc, "button", { className: kind, type: "button" }, label);
  b.addEventListener("click", onClick);
  return b;
}

/** Replace `root`'s contents with the popup for `status`. `error` is the
 *  last action's failure, shown under it. */
export function drawPopup(root: HTMLElement, status: Status, actions: PopupActions, error: string | null = null): void {
  const doc = root.ownerDocument;
  const header = el(
    doc,
    "header",
    {},
    el(doc, "h1", {}, "Tellfix"),
    status.account && el(doc, "span", { className: "muted" }, status.account.email),
  );
  const body: Child[] = [];

  if (!status.account && status.login) {
    body.push(
      el(doc, "p", {}, "Approve the sign-in in the Tellfix tab that just opened. It should show this code:"),
      el(doc, "p", { className: "code" }, status.login.userCode),
      el(doc, "p", { className: "muted" }, "Never approve a code you didn't ask for."),
      el(doc, "div", { className: "row" }, button(doc, "Cancel", "link", actions.cancelSignIn)),
    );
  } else if (!status.account) {
    body.push(
      el(
        doc,
        "p",
        {},
        "Report bugs on any page, with a screenshot of what you see, to a project in your Tellfix account.",
      ),
      status.loginError && el(doc, "p", { className: "error" }, status.loginError),
      button(doc, "Sign in to Tellfix", "primary", actions.signIn),
    );
  } else if (status.projects.length === 0) {
    body.push(
      status.loginError && el(doc, "p", { className: "error" }, status.loginError),
      el(doc, "p", {}, "You don't have a project yet. Create one in the Tellfix dashboard, then come back."),
      el(doc, "div", { className: "row" }, button(doc, "Check again", "link", actions.refreshProjects)),
    );
  } else {
    const select = el(doc, "select", { id: "project" });
    if (!status.projectId) select.append(el(doc, "option", {}, "Choose a project"));
    for (const project of status.projects) {
      const option = el(doc, "option", {}, project.name);
      option.value = project.id;
      option.selected = project.id === status.projectId;
      select.append(option);
    }
    select.addEventListener("change", () => actions.chooseProject(select.value));
    const report = button(doc, "Report a bug on this page", "primary", actions.open);
    report.disabled = !status.projectId || !status.page.ok;
    body.push(
      status.loginError && el(doc, "p", { className: "error" }, status.loginError),
      el(doc, "label", { htmlFor: "project" }, "Reports go to"),
      select,
      !status.page.ok && el(doc, "p", { className: "muted" }, status.page.reason),
      report,
      el(doc, "div", { className: "row" }, button(doc, "Refresh projects", "link", actions.refreshProjects)),
    );
  }

  if (error) body.push(el(doc, "p", { className: "error" }, error));
  if (status.account) body.push(el(doc, "div", { className: "row" }, button(doc, "Sign out", "link", actions.signOut)));
  root.replaceChildren(header, ...body.filter((c): c is Node | string => Boolean(c)));
}
