import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, MemoryRouter, Outlet, Route, RouterProvider, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackendModule, FeatureDetail, Issue, Project } from "@tellfix/shared";

const signInMock = vi.fn();

vi.mock("@hono/auth-js/react", () => ({
  authConfigManager: { setConfig: vi.fn() },
  useSession: () => ({
    status: "authenticated",
    data: { user: { id: "u1", name: "Ada", email: "ada@example.com" } },
  }),
  signIn: (...args: unknown[]) => signInMock(...args),
}));

import { AiKeyEditor } from "../AiKeyEditor";
import { ConfirmProvider } from "../ConfirmProvider";
import { DomainsEditor } from "../DomainsEditor";
import { PortalSettingsEditor } from "../PortalSettingsEditor";
import { ProjectSwitcher } from "../ProjectSwitcher";
import { ProjectTagsSettings } from "../ProjectTagsSettings";
import { ReviewLinks } from "../ReviewLinks";
import { SentryOrgEditor } from "../SentryOrgEditor";
import { WidgetBrandingEditor } from "../WidgetBrandingEditor";
import { api, ApiError } from "../../lib/api";
import { EVERY_MODULE, ModulesContext } from "../../lib/modules";
import type { ProjectOutletContext } from "../../lib/useProject";
import { Billing } from "../../pages/Billing";
import { FeaturePage } from "../../pages/Feature";
import { Features } from "../../pages/Features";
import { Home } from "../../pages/Home";
import { Login } from "../../pages/Login";
import { PublicPortal } from "../../pages/PublicPortal";
import { Settings } from "../../pages/Settings";
import { SharedReport } from "../../pages/SharedReport";
import { Team } from "../../pages/Team";
import { Tokens } from "../../pages/Tokens";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no matchMedia, which the public portal asks how wide the window is.
window.matchMedia = () =>
  ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList;

const roots: Root[] = [];
const FULL_MODULES: ReadonlySet<BackendModule> = new Set(EVERY_MODULE);
const EMPTY_MODULES: ReadonlySet<BackendModule> = new Set();

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  signInMock.mockReset();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: "p1",
    name: "Acme Web",
    key: "pk_acme_123",
    allowedOrigins: [],
    allowedApps: [],
    sentryOrg: undefined,
    aiKey: false,
    emailCapture: "off",
    nameCapture: false,
    replyToEmail: null,
    sendReceiptEmail: false,
    sendResolutionEmail: false,
    showFixedNotice: false,
    resolutionMessage: null,
    teamAlertEmails: [],
    portalEnabled: false,
    portalSlug: null,
    portalShowDeclined: false,
    portalAllowSubmissions: false,
    portalAllowComments: false,
    team: { id: "t1", name: "Acme Team", role: "owner" },
    createdAt: "2026-07-01T00:00:00.000Z",
    ...overrides,
  };
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function mountHost() {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  return { host, root };
}

function labelForControl(host: HTMLElement, control: HTMLElement): HTMLLabelElement | null {
  if (!control.id) return null;
  return [...host.querySelectorAll("label")].find((label) => label.htmlFor === control.id) ?? null;
}

function describedElement(control: HTMLElement): HTMLElement | null {
  const id = control.getAttribute("aria-describedby");
  return id ? document.getElementById(id) : null;
}

function describedElements(control: HTMLElement): HTMLElement[] {
  const ids = (control.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
  return ids.map((id) => document.getElementById(id)).filter((el): el is HTMLElement => el !== null);
}

function assertVisibleLabel(host: HTMLElement, control: HTMLElement, expected: string) {
  const label = labelForControl(host, control);
  expect(label).not.toBeNull();
  expect(label?.className).not.toContain("sr-only");
  expect(label?.textContent).toBe(expected);
  return label!;
}

describe("dashboard form accessibility", () => {
  it("labels TeamName and InviteForm inputs and links validation errors in Team.tsx", async () => {
    vi.spyOn(api, "listMembers").mockResolvedValue([]);
    vi.spyOn(api, "listInvites").mockResolvedValue([]);
    vi.spyOn(api, "listTeamInviteLinks").mockResolvedValue([]);
    vi.spyOn(api, "renameTeam").mockRejectedValue(new Error("Team name already taken"));
    vi.spyOn(api, "createInvitesBatch").mockRejectedValue(new Error("Invite failed"));

    const project = makeProject();
    const context: ProjectOutletContext = {
      project,
      projects: [project],
      setProject: vi.fn(),
      removeProject: vi.fn(),
      setTeamName: vi.fn(),
    };

    const { host, root } = mountHost();
    act(() => {
      root.render(
        <MemoryRouter initialEntries={["/projects/p1/team"]}>
          <Routes>
            <Route path="/projects/:projectId" element={<Outlet context={context} />}>
              <Route path="team" element={<Team />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );
    });
    await flush();

    const teamNameInput = host.querySelector<HTMLInputElement>('input[maxlength="100"]');
    expect(teamNameInput).not.toBeNull();
    expect(labelForControl(host, teamNameInput!)?.textContent).toBe("Team name");
    expect(teamNameInput?.hasAttribute("aria-invalid")).toBe(false);

    await act(async () => {
      setInputValue(teamNameInput!, "Renamed Team");
    });
    await act(async () => {
      teamNameInput!.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(teamNameInput?.getAttribute("aria-invalid")).toBe("true");
    const teamAlert = describedElement(teamNameInput!);
    expect(teamAlert?.getAttribute("role")).toBe("alert");
    expect(teamAlert?.textContent).toBe("Team name already taken");

    const inviteInput = host.querySelector<HTMLTextAreaElement>("textarea");
    expect(inviteInput).not.toBeNull();
    expect(labelForControl(host, inviteInput!)?.textContent).toBe("Email addresses");

    await act(async () => {
      setInputValue(inviteInput!, "new@company.com");
    });
    await act(async () => {
      inviteInput!.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(inviteInput?.getAttribute("aria-invalid")).toBe("true");
    const inviteAlert = describedElement(inviteInput!);
    expect(inviteAlert?.getAttribute("role")).toBe("alert");
    expect(inviteAlert?.textContent).toBe("Invite failed");
  });

  it("labels Onboarding inputs and links domain validation errors in Home.tsx", async () => {
    vi.spyOn(api, "listProjects").mockResolvedValue([]);

    const { host, root } = mountHost();
    act(() => {
      root.render(
        <ModulesContext value={EMPTY_MODULES}>
          <MemoryRouter initialEntries={["/"]}>
            <Home />
          </MemoryRouter>
        </ModulesContext>,
      );
    });
    await flush();
    await flush();

    const inputs = [...host.querySelectorAll<HTMLInputElement>("form input:not([type='checkbox'])")];
    expect(inputs).toHaveLength(2);
    const [nameInput, domainInput] = inputs;
    expect(labelForControl(host, nameInput!)?.textContent).toBe("Project name");
    expect(labelForControl(host, domainInput!)?.textContent).toBe("App domain (optional)");
    expect(domainInput?.hasAttribute("aria-invalid")).toBe(false);

    await act(async () => {
      setInputValue(nameInput!, "My App");
      setInputValue(domainInput!, "not a valid domain!!");
    });
    await act(async () => {
      domainInput!.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(domainInput?.getAttribute("aria-invalid")).toBe("true");
    const alert = describedElement(domainInput!);
    expect(alert?.getAttribute("role")).toBe("alert");
    expect(alert?.textContent).toContain("Enter a domain");
    vi.spyOn(api, "createProject").mockRejectedValue(new Error("Project limit reached"));
    await act(async () => setInputValue(domainInput!, ""));
    await act(async () => {
      domainInput!.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(domainInput?.hasAttribute("aria-invalid")).toBe(false);
    expect(domainInput?.closest("form")?.querySelector('[role="alert"]')?.textContent).toBe("Project limit reached");
  });

  it("labels DangerZone confirmation input and links deletion errors in Settings.tsx", async () => {
    vi.spyOn(api, "listProjectTags").mockResolvedValue([]);
    vi.spyOn(api, "getInstallStatus").mockResolvedValue({ allowedOrigins: [], lastOk: null, lastBlocked: null });
    vi.spyOn(api, "deleteProject").mockRejectedValue(new Error("Delete failed"));

    const project = makeProject();
    const context: ProjectOutletContext = {
      project,
      projects: [project],
      setProject: vi.fn(),
      removeProject: vi.fn(),
      setTeamName: vi.fn(),
    };

    const { host, root } = mountHost();
    act(() => {
      root.render(
        <ModulesContext value={FULL_MODULES}>
          <MemoryRouter initialEntries={["/projects/p1/settings"]}>
            <Routes>
              <Route path="/projects/:projectId" element={<Outlet context={context} />}>
                <Route path="settings" element={<Settings />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </ModulesContext>,
      );
    });
    await flush();

    const deleteBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Delete project");
    expect(deleteBtn).toBeDefined();
    await act(async () => {
      deleteBtn?.click();
    });

    const confirmInput = host.querySelector<HTMLInputElement>(`input[placeholder="${project.name}"]`);
    expect(confirmInput).not.toBeNull();
    const label = labelForControl(host, confirmInput!);
    expect(label?.textContent).toContain(`Type ${project.name} to confirm.`);

    await act(async () => {
      setInputValue(confirmInput!, project.name);
    });
    await act(async () => {
      confirmInput!.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(confirmInput?.getAttribute("aria-invalid")).toBe("true");
    const alert = describedElement(confirmInput!);
    expect(alert?.getAttribute("role")).toBe("alert");
    expect(alert?.textContent).toBe("Delete failed");
  });

  it("labels new feature input and links creation errors in Features.tsx", async () => {
    vi.spyOn(api, "listFeatures").mockResolvedValue([]);
    vi.spyOn(api, "listIssuesPage").mockResolvedValue({
      issues: [
        { id: "r1", kind: "feature", text: "Dark mode", metadata: {}, createdAt: "2026-07-01T00:00:00.000Z" } as Issue,
      ],
      next: null,
      total: 1,
    });
    vi.spyOn(api, "createFeature").mockRejectedValue(new Error("Could not create feature"));

    const project = makeProject();
    const context: ProjectOutletContext = {
      project,
      projects: [project],
      setProject: vi.fn(),
      removeProject: vi.fn(),
      setTeamName: vi.fn(),
    };

    const { host, root } = mountHost();
    act(() => {
      root.render(
        <MemoryRouter initialEntries={["/projects/p1/features"]}>
          <Routes>
            <Route path="/projects/:projectId" element={<Outlet context={context} />}>
              <Route path="features" element={<Features />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );
    });
    await flush();

    const newFeatureBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("New feature"));
    await act(async () => {
      newFeatureBtn?.click();
    });

    const titleInput = host.querySelector<HTMLInputElement>('input[maxlength="200"]');
    expect(titleInput).not.toBeNull();
    expect(labelForControl(host, titleInput!)?.textContent).toBe("New feature title");

    await act(async () => {
      setInputValue(titleInput!, "Export CSV");
    });
    await act(async () => {
      titleInput!.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(titleInput?.getAttribute("aria-invalid")).toBe("true");
    const alert = describedElement(titleInput!);
    expect(alert?.getAttribute("role")).toBe("alert");
    expect(alert?.textContent).toBe("Could not create feature");
    await act(async () => newFeatureBtn?.click());
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await act(async () => newFeatureBtn?.click());
    await act(async () => host.querySelector<HTMLButtonElement>("li button")!.click());
    await flush();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Could not create feature");
    expect(host.querySelector('input[maxlength="200"]')?.hasAttribute("aria-invalid")).toBe(false);
  });

  it("associates Description label with textarea in Feature.tsx", async () => {
    const detail: FeatureDetail = {
      id: "f1",
      projectId: "p1",
      title: "Dark mode",
      description: "Add dark theme",
      status: "planned",
      isPublic: false,
      requestCount: 1,
      voteCount: 0,
      createdAt: "2026-07-01T00:00:00.000Z",
      updatedAt: "2026-07-01T00:00:00.000Z",
      requests: [],
    };
    vi.spyOn(api, "getFeature").mockResolvedValue(detail);
    vi.spyOn(api, "listFeatures").mockResolvedValue([]);

    const project = makeProject();
    const context: ProjectOutletContext = {
      project,
      projects: [project],
      setProject: vi.fn(),
      removeProject: vi.fn(),
      setTeamName: vi.fn(),
    };

    const { host, root } = mountHost();
    const router = createMemoryRouter(
      [
        {
          path: "/projects/:projectId",
          element: <Outlet context={context} />,
          children: [{ path: "features/:featureId", element: <FeaturePage /> }],
        },
      ],
      { initialEntries: ["/projects/p1/features/f1"] },
    );
    act(() => {
      root.render(<RouterProvider router={router} />);
    });
    await flush();

    const textarea = host.querySelector<HTMLTextAreaElement>("textarea");
    expect(textarea).not.toBeNull();
    expect(labelForControl(host, textarea!)?.textContent).toBe("Description");
  });

  it("labels and links errors in DomainsEditor, SentryOrgEditor, and ProjectSwitcher", async () => {
    const { host, root } = mountHost();
    const project = makeProject();

    act(() => {
      root.render(
        <div>
          <DomainsEditor projectId="p1" origins={["https://example.com"]} onChange={vi.fn()} />
          <SentryOrgEditor projectId="p1" sentryOrg={undefined} onChange={vi.fn()} />
          <MemoryRouter>
            <ProjectSwitcher current={project} projects={[project]} onCreated={vi.fn()} />
          </MemoryRouter>
        </div>,
      );
    });

    // DomainsEditor
    const domainInput = host.querySelector<HTMLInputElement>('input[placeholder="myapp.com or *.myapp.com"]');
    expect(domainInput).not.toBeNull();
    expect(labelForControl(host, domainInput!)?.textContent).toBe("Allowed domain");
    await act(async () => {
      setInputValue(domainInput!, "bad domain!!");
    });
    await act(async () => {
      domainInput!.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(domainInput?.getAttribute("aria-invalid")).toBe("true");
    const domainAlert = describedElement(domainInput!);
    expect(domainAlert?.getAttribute("role")).toBe("alert");

    await act(async () => setInputValue(domainInput!, ""));
    vi.spyOn(api, "updateProject").mockRejectedValue(new Error("Update failed"));
    await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(domainInput?.hasAttribute("aria-invalid")).toBe(false);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Update failed");

    // SentryOrgEditor
    const sentryInput = host.querySelector<HTMLInputElement>('input[placeholder="acme"]');
    expect(sentryInput).not.toBeNull();
    expect(labelForControl(host, sentryInput!)?.textContent).toBe("Sentry organization");
    await act(async () => {
      setInputValue(sentryInput!, "bad org!!");
    });
    await act(async () => {
      sentryInput!.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(sentryInput?.getAttribute("aria-invalid")).toBe("true");
    const sentryAlert = describedElement(sentryInput!);
    expect(sentryAlert?.getAttribute("role")).toBe("alert");

    // ProjectSwitcher
    const switcherTrigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]');
    await act(async () => {
      switcherTrigger?.click();
    });
    const newProjectBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("New project"));
    await act(async () => {
      newProjectBtn?.click();
    });
    const psNameInput = host.querySelector<HTMLInputElement>('input[placeholder="Project name"]');
    const psDomainInputs = host.querySelectorAll<HTMLInputElement>('input[placeholder="myapp.com or *.myapp.com"]');
    const psDomainInput = psDomainInputs[1];
    expect(psNameInput).not.toBeNull();
    expect(psDomainInput).toBeDefined();
    expect(labelForControl(host, psNameInput!)?.textContent).toBe("Project name");
    expect(labelForControl(host, psDomainInput!)?.textContent).toContain("Domain (optional)");

    await act(async () => {
      setInputValue(psNameInput!, "New App");
      setInputValue(psDomainInput!, "invalid domain!!");
    });
    await act(async () => {
      psDomainInput!.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(psDomainInput?.getAttribute("aria-invalid")).toBe("true");
    const psAlert = describedElement(psDomainInput!);
    expect(psAlert?.getAttribute("role")).toBe("alert");
    vi.spyOn(api, "createProject").mockRejectedValue(new Error("Project limit reached"));
    await act(async () => setInputValue(psDomainInput!, ""));
    await act(async () => {
      psDomainInput!.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(psDomainInput?.hasAttribute("aria-invalid")).toBe(false);
    expect(psDomainInput?.closest("form")?.querySelector('[role="alert"]')?.textContent).toBe("Project limit reached");
  });

  it("links email sign-in errors via aria-invalid and aria-describedby in Login.tsx", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ email: "code", google: false }), { status: 200 })),
    );
    signInMock.mockResolvedValue({ error: "AccessDenied" });

    const { host, root } = mountHost();
    act(() => {
      root.render(
        <MemoryRouter initialEntries={["/login"]}>
          <Login />
        </MemoryRouter>,
      );
    });
    await flush();

    const emailInput = host.querySelector<HTMLInputElement>('input[type="email"]');
    expect(emailInput).not.toBeNull();
    expect(labelForControl(host, emailInput!)?.textContent).toBe("Email");
    expect(emailInput?.hasAttribute("aria-invalid")).toBe(false);

    await act(async () => {
      setInputValue(emailInput!, "blocked@company.com");
    });
    await act(async () => {
      emailInput!.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(emailInput?.getAttribute("aria-invalid")).toBe("true");
    const alert = describedElement(emailInput!);
    expect(alert?.getAttribute("role")).toBe("alert");
    expect(alert?.textContent).toContain("Ask a team admin to invite you");
  });

  it("wires autoComplete, hint, and invalid email error linking on PublicPortal.tsx without conflating API vote errors", async () => {
    localStorage.clear();
    vi.spyOn(api, "getPublicPortal").mockResolvedValue({
      projectName: "Acme Web",
      slug: "acme-web",
      showDeclined: false,
      allowSubmissions: false,
      allowComments: false,
      notifies: true,
      whiteLabel: false,
      features: [
        {
          id: "f1",
          title: "Dark mode",
          description: "System-aware dark theme",
          status: "planned",
          requestCount: 3,
          voteCount: 5,
          demandCount: 8,
          commentCount: 0,
          voted: false,
          createdAt: "2026-06-01T00:00:00.000Z",
          updatedAt: "2026-07-02T00:00:00.000Z",
        },
      ],
    });
    const voteSpy = vi
      .spyOn(api, "votePublicFeature")
      .mockRejectedValue(new ApiError("Too many requests", 429, { error: "Too many requests" }));

    const { host, root } = mountHost();
    act(() => {
      root.render(
        <MemoryRouter initialEntries={["/p/acme-web/features"]}>
          <Routes>
            <Route path="/p/:slug/features" element={<PublicPortal />} />
          </Routes>
        </MemoryRouter>,
      );
    });
    await flush();

    const emailInput = host.querySelector<HTMLInputElement>("#portal-voter-email");
    expect(emailInput).not.toBeNull();
    if (!emailInput) return;

    expect(emailInput.getAttribute("autocomplete")).toBe("email");
    expect(labelForControl(host, emailInput)?.textContent).toBe("Get notified when features ship");
    expect(emailInput.hasAttribute("aria-invalid")).toBe(false);

    const restDescribedBy = (emailInput.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
    expect(restDescribedBy).toHaveLength(1);
    const hintEl = document.getElementById(restDescribedBy[0] ?? "");
    expect(hintEl?.textContent).toContain("Optional. Add your email before upvoting");

    // Enter invalid email and click upvote: should mark field invalid and link both hint + error
    await act(async () => {
      setInputValue(emailInput, "not-an-email");
    });
    const upvoteBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Upvote Dark mode"]');
    expect(upvoteBtn).not.toBeNull();
    await act(async () => {
      upvoteBtn?.click();
    });
    await flush();

    expect(voteSpy).not.toHaveBeenCalled();
    expect(emailInput.getAttribute("aria-invalid")).toBe("true");
    const invalidDescribedBy = (emailInput.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
    expect(invalidDescribedBy).toHaveLength(2);
    expect(invalidDescribedBy[0]).toBe(hintEl?.id);
    const errorEl = document.getElementById(invalidDescribedBy[1] ?? "");
    expect(errorEl?.getAttribute("role")).toBe("alert");
    expect(errorEl?.getAttribute("aria-live")).toBe("assertive");
    expect(errorEl?.textContent).toContain("Enter a valid email address");

    // Editing the input clears the field error and persists valid email to localStorage on blur
    await act(async () => {
      setInputValue(emailInput, "visitor@example.com");
      emailInput.focus();
      emailInput.blur();
    });
    expect(emailInput.hasAttribute("aria-invalid")).toBe(false);
    expect(emailInput.getAttribute("aria-describedby")).toBe(hintEl?.id);
    expect(localStorage.getItem("tellfix:portal-email")).toBe("visitor@example.com");

    // API rate-limit error renders in page-level StatusBanner without marking #portal-voter-email invalid
    await act(async () => {
      upvoteBtn?.click();
    });
    await flush();

    expect(voteSpy).toHaveBeenCalledTimes(1);
    expect(emailInput.hasAttribute("aria-invalid")).toBe(false);
    expect(emailInput.getAttribute("aria-describedby")).toBe(hintEl?.id);
    const pageAlert = host.querySelector('[role="alert"]');
    expect(pageAlert).not.toBeNull();
    expect(pageAlert?.textContent).toContain("voting too quickly");
  });

  it("uses FormField, Input with autoComplete, and StatusBanner for guest comments in SharedReport.tsx", async () => {
    vi.spyOn(api, "getSharedIssue").mockResolvedValue({
      id: "iss_guest_a11y",
      projectName: "Acme Web",
      createdAt: "2026-12-15T10:42:00Z",
      status: "open",
      priority: "high",
      kind: "bug",
      allowGuestComments: true,
      whiteLabel: false,
      text: "Checkout button freezes",
      metadata: {
        url: "https://app.acme.com/checkout",
        title: "Checkout",
        viewport: { width: 1440, height: 900 },
        devicePixelRatio: 2,
        userAgent: "Mozilla/5.0",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: [],
      },
    });
    vi.spyOn(api, "getSharedComments").mockResolvedValue([]);
    vi.spyOn(api, "createSharedComment").mockRejectedValue(new Error("Could not post comment"));

    const { host, root } = mountHost();
    act(() => {
      root.render(
        <MemoryRouter initialEntries={["/share/tfs_guest_a11y"]}>
          <Routes>
            <Route path="/share/:token" element={<SharedReport />} />
          </Routes>
        </MemoryRouter>,
      );
    });
    await flush();
    await flush();

    const nameInput = host.querySelector<HTMLInputElement>("#guest-comment-name");
    const emailInput = host.querySelector<HTMLInputElement>("#guest-comment-email");
    const bodyInput = host.querySelector<HTMLTextAreaElement>("#guest-comment-body");
    expect(nameInput).not.toBeNull();
    expect(emailInput).not.toBeNull();
    expect(bodyInput).not.toBeNull();
    if (!nameInput || !emailInput || !bodyInput) return;

    expect(nameInput.getAttribute("data-slot")).toBe("input");
    expect(nameInput.getAttribute("autocomplete")).toBe("name");
    expect(labelForControl(host, nameInput)?.textContent).toBe("Your name");

    expect(emailInput.getAttribute("data-slot")).toBe("input");
    expect(emailInput.getAttribute("autocomplete")).toBe("email");
    expect(labelForControl(host, emailInput)?.textContent).toBe("Email (optional)");

    await act(async () => {
      setInputValue(nameInput, "Jane Doe");
      setInputValue(bodyInput, "Reproduced on Safari");
    });
    await act(async () => {
      nameInput.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    const alert = host.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    expect(alert?.getAttribute("aria-atomic")).toBe("true");
    expect(alert?.textContent).toBe("Could not post comment");
  });

  it("labels SpendCapSection and links validation and API errors via FormField in Billing.tsx", async () => {
    vi.spyOn(api, "getBillingState").mockResolvedValue({
      trial: null,
      exempt: false,
      coveredByTeam: false,
      hasAccess: true,
      subscription: {
        plan: "team",
        period: "monthly",
        status: "active",
        ticketsPerPeriod: 5_000,
        ticketsUsed: 10,
        projectsUsed: 2,
        projectLimit: 15,
        overageCentsPerTicket: 4,
        spendCapCents: null,
        currentPeriodStart: "2026-12-15T00:00:00.000Z",
        currentPeriodEnd: "2027-01-15T00:00:00.000Z",
        hasAccess: true,
      },
    });
    vi.spyOn(api, "setSpendCap").mockRejectedValue(new Error("Could not reach billing service"));

    const { host, root } = mountHost();
    act(() => {
      root.render(
        <MemoryRouter initialEntries={["/billing"]}>
          <Billing />
        </MemoryRouter>,
      );
    });
    await flush();

    const capInput = host.querySelector<HTMLInputElement>('input[inputmode="decimal"]');
    expect(capInput).not.toBeNull();
    assertVisibleLabel(host, capInput!, "Cap on extra reports, in USD a month.");
    expect(capInput?.hasAttribute("aria-invalid")).toBe(false);

    // Invalid amount sets aria-invalid and links StatusBanner
    await act(async () => setInputValue(capInput!, "-5"));
    await act(async () => {
      capInput!.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(capInput?.getAttribute("aria-invalid")).toBe("true");
    const validationAlert = describedElement(capInput!);
    expect(validationAlert?.getAttribute("role")).toBe("alert");
    expect(validationAlert?.getAttribute("aria-live")).toBe("assertive");
    expect(validationAlert?.textContent).toContain("Enter an amount in dollars");

    // Editing clears error; API error sets aria-invalid and links StatusBanner
    await act(async () => setInputValue(capInput!, "50"));
    expect(capInput?.hasAttribute("aria-invalid")).toBe(false);
    await act(async () => {
      capInput!.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(capInput?.getAttribute("aria-invalid")).toBe("true");
    const apiAlert = describedElement(capInput!);
    expect(apiAlert?.getAttribute("role")).toBe("alert");
    expect(apiAlert?.textContent).toBe("Could not reach billing service");
  });

  it("labels ShareableInviteLinks fields and links errors to a single StatusBanner in Team.tsx", async () => {
    vi.spyOn(api, "listMembers").mockResolvedValue([]);
    vi.spyOn(api, "listInvites").mockResolvedValue([]);
    vi.spyOn(api, "listTeamInviteLinks").mockResolvedValue([]);

    const project = makeProject();
    const context: ProjectOutletContext = {
      project,
      projects: [project],
      setProject: vi.fn(),
      removeProject: vi.fn(),
      setTeamName: vi.fn(),
    };

    const { host, root } = mountHost();
    act(() => {
      root.render(
        <MemoryRouter initialEntries={["/projects/p1/team"]}>
          <Routes>
            <Route path="/projects/:projectId" element={<Outlet context={context} />}>
              <Route path="team" element={<Team />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );
    });
    await flush();

    const maxUsesInput = host.querySelector<HTMLInputElement>('input[type="number"]');
    expect(maxUsesInput).not.toBeNull();
    assertVisibleLabel(host, maxUsesInput!, "Max uses");
    const linkForm = maxUsesInput!.closest("form")!;
    const expiryTrigger = linkForm.querySelector<HTMLButtonElement>('button[role="combobox"]');
    expect(expiryTrigger).not.toBeNull();
    assertVisibleLabel(host, expiryTrigger!, "Link expiry");
    // Full width when the form stacks on a phone, like the fields around it
    expect(expiryTrigger!.className.split(" ")).toContain("w-full");

    await act(async () => setInputValue(maxUsesInput!, "1001"));
    await act(async () => {
      linkForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(maxUsesInput?.getAttribute("aria-invalid")).toBe("true");
    const alerts = linkForm.parentElement?.querySelectorAll('[role="alert"]') ?? [];
    expect(alerts).toHaveLength(1);
    const alert = describedElement(maxUsesInput!);
    expect(alert?.getAttribute("role")).toBe("alert");
    expect(alert?.textContent).toContain("whole number between 1 and 1000");
    expect(describedElement(expiryTrigger!)).toBe(alert);
  });

  it("links slug hintAbove and separates slug errors from toggle errors in PortalSettingsEditor.tsx", async () => {
    vi.spyOn(api, "listFeatures").mockResolvedValue([]);
    vi.spyOn(api, "updateProject").mockRejectedValue(new Error("Toggle save failed"));
    const project = makeProject({ portalEnabled: false, portalSlug: "acme-web", portalShowDeclined: false });

    const { host, root } = mountHost();
    act(() => {
      root.render(
        <MemoryRouter>
          <PortalSettingsEditor project={project} admin onChange={vi.fn()} />
        </MemoryRouter>,
      );
    });

    const slugInput = host.querySelector<HTMLInputElement>("#portal-slug-p1");
    expect(slugInput).not.toBeNull();
    const label = assertVisibleLabel(host, slugInput!, "Portal URL slug");
    const restDescribed = describedElements(slugInput!);
    expect(restDescribed).toHaveLength(1);
    expect(restDescribed[0]?.textContent).toContain("Guests visit /p/acme-web/features");
    expect(label.contains(restDescribed[0]!)).toBe(false);

    // Invalid slug sets aria-invalid and links both hint and error
    await act(async () => setInputValue(slugInput!, "-bad-"));
    await act(async () => {
      slugInput!.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(slugInput?.getAttribute("aria-invalid")).toBe("true");
    const invalidDescribed = describedElements(slugInput!);
    expect(invalidDescribed).toHaveLength(2);
    expect(invalidDescribed[0]?.textContent).toContain("Guests visit");
    expect(invalidDescribed[1]?.getAttribute("role")).toBe("alert");
    expect(invalidDescribed[1]?.textContent).toContain("2 to 50");

    // Toggle failure renders StatusBanner without marking slug input invalid
    const declinedSwitch = [...host.querySelectorAll<HTMLButtonElement>('button[role="switch"]')].find((el) => {
      const labelId = el.getAttribute("aria-labelledby");
      return labelId ? document.getElementById(labelId)?.textContent === "Show declined features on portal" : false;
    });
    expect(declinedSwitch).toBeDefined();
    await act(async () => declinedSwitch?.click());
    await flush();
    expect(slugInput?.hasAttribute("aria-invalid")).toBe(false);
    expect(describedElements(slugInput!)).toHaveLength(1);
    const toggleAlert = host.querySelector('[role="alert"]');
    expect(toggleAlert?.textContent).toBe("Toggle save failed");
  });

  it("links Brand name hint outside label and API errors via FormField in WidgetBrandingEditor.tsx", async () => {
    vi.spyOn(api, "updateProject").mockRejectedValue(new Error("Branding update failed"));
    const project = makeProject({ widgetBranding: "white-label", widgetBrand: "Acme" });

    const { host, root } = mountHost();
    act(() => {
      root.render(<WidgetBrandingEditor project={project} admin onChange={vi.fn()} />);
    });

    const brandInput = host.querySelector<HTMLInputElement>('input[maxlength="60"]');
    expect(brandInput).not.toBeNull();
    const label = assertVisibleLabel(host, brandInput!, "Brand name");
    const restDescribed = describedElements(brandInput!);
    expect(restDescribed).toHaveLength(1);
    expect(restDescribed[0]?.textContent).toBe("Leave blank to hide the footer.");
    expect(label.contains(restDescribed[0]!)).toBe(false);

    await act(async () => setInputValue(brandInput!, "Acme Corp"));
    await act(async () => {
      brandInput!.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(brandInput?.getAttribute("aria-invalid")).toBe("true");
    const invalidDescribed = describedElements(brandInput!);
    expect(invalidDescribed).toHaveLength(2);
    expect(invalidDescribed[0]?.textContent).toBe("Leave blank to hide the footer.");
    expect(invalidDescribed[1]?.getAttribute("role")).toBe("alert");
    expect(invalidDescribed[1]?.textContent).toBe("Branding update failed");
  });

  it("renders persistent visible label and links save errors for ProjectName in Settings.tsx", async () => {
    vi.spyOn(api, "listProjectTags").mockResolvedValue([]);
    vi.spyOn(api, "getInstallStatus").mockResolvedValue({ allowedOrigins: [], lastOk: null, lastBlocked: null });
    vi.spyOn(api, "updateProject").mockRejectedValue(new Error("Could not rename project"));

    const project = makeProject();
    const context: ProjectOutletContext = {
      project,
      projects: [project],
      setProject: vi.fn(),
      removeProject: vi.fn(),
      setTeamName: vi.fn(),
    };

    const { host, root } = mountHost();
    act(() => {
      root.render(
        <ModulesContext value={FULL_MODULES}>
          <MemoryRouter initialEntries={["/projects/p1/settings"]}>
            <Routes>
              <Route path="/projects/:projectId" element={<Outlet context={context} />}>
                <Route path="settings" element={<Settings />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </ModulesContext>,
      );
    });
    await flush();

    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="Project name"]');
    expect(nameInput).not.toBeNull();
    assertVisibleLabel(host, nameInput!, "Project name");

    await act(async () => setInputValue(nameInput!, "Acme Renamed"));
    await act(async () => {
      nameInput!.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(nameInput?.getAttribute("aria-invalid")).toBe("true");
    const alert = describedElement(nameInput!);
    expect(alert?.getAttribute("role")).toBe("alert");
    expect(alert?.textContent).toBe("Could not rename project");
  });

  it("renders persistent visible labels and links shared error banner in Tokens.tsx", async () => {
    vi.spyOn(api, "listTokens").mockResolvedValue([]);
    vi.spyOn(api, "createToken").mockRejectedValue(new Error("Token limit reached"));

    const { host, root } = mountHost();
    act(() => {
      root.render(
        <MemoryRouter initialEntries={["/account/tokens"]}>
          <Tokens />
        </MemoryRouter>,
      );
    });
    await flush();

    const tokenInput = host.querySelector<HTMLInputElement>('input[aria-label="Token name"]');
    expect(tokenInput).not.toBeNull();
    assertVisibleLabel(host, tokenInput!, "Token name");
    const form = tokenInput!.closest("form")!;
    const expiryTrigger = form.querySelector<HTMLButtonElement>('button[role="combobox"]');
    expect(expiryTrigger).not.toBeNull();
    assertVisibleLabel(host, expiryTrigger!, "Expires");
    // Full width when the form stacks on a phone, like the fields around it
    expect(expiryTrigger!.className.split(" ")).toContain("w-full");

    await act(async () => setInputValue(tokenInput!, "CI runner"));
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(tokenInput?.getAttribute("aria-invalid")).toBe("true");
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
    const alert = describedElement(tokenInput!);
    expect(alert?.getAttribute("role")).toBe("alert");
    expect(alert?.textContent).toBe("Token limit reached");
    expect(describedElement(expiryTrigger!)).toBe(alert);
  });

  it("renders persistent visible labels and isolates create vs inline-edit errors in ProjectTagsSettings.tsx", async () => {
    vi.spyOn(api, "listProjectTags").mockResolvedValue([
      {
        id: "tag1",
        projectId: "p1",
        name: "Checkout",
        slug: "checkout",
        description: "Payment flow",
        createdAt: "2026-07-01T00:00:00.000Z",
      },
    ]);
    vi.spyOn(api, "createProjectTag").mockRejectedValue(new Error("Duplicate tag name"));
    vi.spyOn(api, "updateProjectTag").mockRejectedValue(new Error("Could not update tag"));

    const { host, root } = mountHost();
    act(() => {
      root.render(
        <ConfirmProvider>
          <ProjectTagsSettings projectId="p1" canManage />
        </ConfirmProvider>,
      );
    });
    await flush();

    const newName = host.querySelector<HTMLInputElement>('input[aria-label="New tag name"]')!;
    const newDesc = host.querySelector<HTMLInputElement>('input[aria-label="New tag description"]')!;
    assertVisibleLabel(host, newName, "Tag name");
    assertVisibleLabel(host, newDesc, "Description (optional)");

    // Open inline edit on existing tag simultaneously
    const renameBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Rename tag Checkout"]')!;
    await act(async () => renameBtn.click());
    const editName = host.querySelector<HTMLInputElement>('input[aria-label="Edit tag name"]')!;
    const editDesc = host.querySelector<HTMLInputElement>('input[aria-label="Edit tag description"]')!;
    assertVisibleLabel(host, editName, "Tag name");
    assertVisibleLabel(host, editDesc, "Description (optional)");

    // Create failure marks only create inputs invalid
    await act(async () => setInputValue(newName, "Checkout"));
    await act(async () => {
      newName.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(newName.getAttribute("aria-invalid")).toBe("true");
    expect(newDesc.getAttribute("aria-invalid")).toBe("true");
    expect(editName.hasAttribute("aria-invalid")).toBe(false);
    expect(editDesc.hasAttribute("aria-invalid")).toBe(false);
    const createAlert = describedElement(newName);
    expect(createAlert?.getAttribute("role")).toBe("alert");
    expect(createAlert?.textContent).toBe("Duplicate tag name");
    expect(describedElement(newDesc)).toBe(createAlert);

    // Inline-edit failure marks edit inputs invalid and links its own StatusBanner
    const saveEditBtn = [...host.querySelectorAll<HTMLButtonElement>("li button")].find(
      (b) => b.textContent?.trim() === "Save",
    )!;
    await act(async () => saveEditBtn.click());
    await flush();

    expect(editName.getAttribute("aria-invalid")).toBe("true");
    expect(editDesc.getAttribute("aria-invalid")).toBe("true");
    const editAlert = describedElement(editName);
    expect(editAlert?.getAttribute("role")).toBe("alert");
    expect(editAlert?.textContent).toBe("Could not update tag");
    expect(editAlert).not.toBe(createAlert);
  });

  it("labels NewLink and NewLinkShown inputs and links shared errors and wildcard hint in ReviewLinks.tsx", async () => {
    vi.spyOn(api, "listReviewLinks").mockResolvedValue({ required: false, links: [] });
    vi.spyOn(api, "createReviewLink")
      .mockRejectedValueOnce(new Error("Could not create review link"))
      .mockResolvedValueOnce({
        id: "rl_1",
        name: "Dana",
        createdAt: "2026-07-01T00:00:00.000Z",
        token: "tfr_secret",
      });

    const { host, root } = mountHost();
    act(() => {
      root.render(
        <ConfirmProvider>
          <ReviewLinks projectId="p1" allowedOrigins={["https://*.myapp.com"]} admin />
        </ConfirmProvider>,
      );
    });
    await flush();

    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="Reviewer name"]')!;
    const emailInput = host.querySelector<HTMLInputElement>('input[aria-label="Reviewer email"]')!;
    const form = nameInput.closest("form")!;
    const expiryTrigger = form.querySelector<HTMLButtonElement>('button[role="combobox"]')!;
    assertVisibleLabel(host, nameInput, "Reviewer name");
    assertVisibleLabel(host, emailInput, "Reviewer email (optional)");
    assertVisibleLabel(host, expiryTrigger, "Expires");
    // Full width when the form stacks on a phone, like the fields around it
    expect(expiryTrigger.className.split(" ")).toContain("w-full");

    // Failed submit sets aria-invalid and links single StatusBanner
    await act(async () => setInputValue(nameInput, "Dana"));
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(nameInput.getAttribute("aria-invalid")).toBe("true");
    expect(emailInput.getAttribute("aria-invalid")).toBe("true");
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
    const alert = describedElement(nameInput);
    expect(alert?.getAttribute("role")).toBe("alert");
    expect(alert?.textContent).toBe("Could not create review link");
    expect(describedElement(emailInput)).toBe(alert);
    expect(describedElement(expiryTrigger)).toBe(alert);

    // Succeeding submit reveals NewLinkShown with visible label and aria-describedby wildcard hint
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    const pageInput = host.querySelector<HTMLInputElement>('input[aria-label="Page the link opens"]')!;
    const pageLabel = assertVisibleLabel(host, pageInput, "Page the link opens");
    const pageHint = describedElement(pageInput);
    expect(pageHint?.textContent).toBe("Wildcard origins like *.myapp.com cannot be used directly.");
    expect(pageLabel.contains(pageHint!)).toBe(false);
  });

  it("uses shared Input and FormField with visible label and linked errors in AiKeyEditor.tsx", async () => {
    vi.spyOn(api, "updateProject").mockRejectedValue(new Error("Invalid OpenAI key"));

    const { host, root } = mountHost();
    act(() => {
      root.render(<AiKeyEditor projectId="p1" hasKey={false} onChange={vi.fn()} />);
    });

    const keyInput = host.querySelector<HTMLInputElement>('input[type="password"]');
    expect(keyInput).not.toBeNull();
    expect(keyInput?.getAttribute("data-slot")).toBe("input");
    assertVisibleLabel(host, keyInput!, "OpenAI API key");

    await act(async () => setInputValue(keyInput!, "sk-invalid"));
    await act(async () => {
      keyInput!.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(keyInput?.getAttribute("aria-invalid")).toBe("true");
    const alert = describedElement(keyInput!);
    expect(alert?.getAttribute("role")).toBe("alert");
    expect(alert?.textContent).toBe("Invalid OpenAI key");
  });
});
