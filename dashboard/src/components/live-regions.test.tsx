import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, MemoryRouter, Route, Routes } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CapturedMetadata, ImportOutcome, Issue, SharedComment, SharedIssue } from "@tellfix/shared";

import { rememberShare } from "../lib/ai-handoff";
import { api } from "../lib/api";
import { SharedReport } from "../pages/SharedReport";
import { Tokens } from "../pages/Tokens";
import { AsanaDestination } from "./AsanaDestination";
import { AzureDevopsDestination } from "./AzureDevopsDestination";
import { BasecampDestination } from "./BasecampDestination";
import { BulkBar } from "./BulkBar";
import { TeamsDestination } from "./ChatDestination";
import { ClickupDestination } from "./ClickupDestination";
import { ConfirmDialog } from "./ConfirmDialog";
import { ConsentActions } from "./ConsentPage";
import { CsvImportWizard } from "./CsvImportWizard";
import { TestReportLink } from "./DestinationControls";
import { DomainsEditor } from "./DomainsEditor";
import { GithubDestination } from "./GithubDestination";
import { GitlabDestination } from "./GitlabDestination";
import { IntercomDestination } from "./IntercomDestination";
import { IssuePropertiesCard } from "./IssuePropertiesCard";
import { ReporterCard } from "./IssueReporter";
import { IssueTrail } from "./IssueTrail";
import { JiraDestination } from "./JiraDestination";
import { LinearDestination } from "./LinearDestination";
import { MondayDestination } from "./MondayDestination";
import { NotionDestination } from "./NotionDestination";
import { ProjectTagsSettings } from "./ProjectTagsSettings";
import { ShareLinkPopover } from "./ShareLinkPopover";
import { ShortcutDestination } from "./ShortcutDestination";
import { SlackDestination } from "./SlackDestination";
import { TeamworkDestination } from "./TeamworkDestination";
import { TrelloDestination } from "./TrelloDestination";
import { WebhookDestination } from "./WebhookDestination";
import { WrikeDestination } from "./WrikeDestination";
import { ZendeskDestination } from "./ZendeskDestination";
import { LiveAnnouncerProvider } from "./ui/live-announcer";
import { TooltipProvider } from "./ui/tooltip";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

/** Each round is its own act(): React holds renders back until an act() ends, so a loop inside one sees nothing. */
async function waitFor<T>(fn: () => T | null | undefined, timeoutMs = 2000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = fn();
    if (result) return result;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error("Timed out waiting for condition");
}

function setInputValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(textarea, value);
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

function makeCsvFile(name: string, content: string): File {
  const bytes = new TextEncoder().encode(content);
  const file = new File([bytes], name, { type: "text/csv" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer });
  return file;
}

function makeSharedIssue(overrides: Partial<SharedIssue> = {}): SharedIssue {
  return {
    id: "iss_shared_live",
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
    ...overrides,
  };
}

describe("dashboard live regions", () => {
  it("renders BulkBar errors as role=alert without stealing focus", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(
        <TooltipProvider>
          <BulkBar
            count={2}
            busy={false}
            error="Could not update reports"
            onApply={vi.fn()}
            onClear={vi.fn()}
            returnFocus={() => null}
          />
        </TooltipProvider>,
      );
    });

    const alert = host.querySelector('[role="alert"]');
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    expect(alert?.getAttribute("aria-atomic")).toBe("true");
    expect(alert?.textContent).toBe("Could not update reports");
  });

  it("renders DomainsEditor async save failures as role=alert", async () => {
    vi.spyOn(api, "updateProject").mockRejectedValue(new Error("Domain already in use"));

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(<DomainsEditor projectId="prj_1" origins={[]} onChange={vi.fn()} />);
    });

    const input = host.querySelector("input");
    const form = host.querySelector("form");
    expect(input).not.toBeNull();
    expect(form).not.toBeNull();

    if (input) {
      act(() => {
        input.focus();
        setInputValue(input, "myapp.com");
      });
    }
    await act(async () => {
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    const alert = host.querySelector('[role="alert"]');
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    expect(alert?.textContent).toBe("Domain already in use");
    expect(document.activeElement).toBe(input);
  });

  it("renders ConsentActions errors as role=alert", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(<ConsentActions busy={null} error="Approval expired" onAnswer={vi.fn()} />);
    });

    const alert = host.querySelector('[role="alert"]');
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    expect(alert?.textContent).toBe("Approval expired");
  });

  it("renders Tokens creation notice as polite role=status and creation failure as role=alert", async () => {
    vi.spyOn(api, "listTokens").mockResolvedValue([]);
    vi.spyOn(api, "createToken").mockRejectedValueOnce(new Error("Token limit reached")).mockResolvedValueOnce({
      id: "tok_1",
      name: "CI runner",
      token: "tfx_secret_token",
      kind: "personal",
      createdAt: "2026-07-01T00:00:00.000Z",
    });

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    await act(async () => {
      root.render(
        <MemoryRouter>
          <LiveAnnouncerProvider>
            <Tokens />
          </LiveAnnouncerProvider>
        </MemoryRouter>,
      );
      await Promise.resolve();
    });

    const input = host.querySelector<HTMLInputElement>('input[aria-label="Token name"]');
    const form = host.querySelector("form");
    expect(input).not.toBeNull();
    if (input) {
      act(() => setInputValue(input, "CI runner"));
    }

    // First submit fails -> assertive alert
    await act(async () => {
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    const alert = host.querySelector('p[role="alert"]');
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    expect(alert?.textContent).toBe("Token limit reached");

    // Second submit succeeds -> polite status confirmation
    await act(async () => {
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    const status = host.querySelector('p[role="status"]');
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(status?.getAttribute("aria-atomic")).toBe("true");
    expect(status?.textContent).toContain("Copy the token for CI runner now.");
  });

  it("renders ConfirmDialog async errors as role=alert without stealing focus", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(
        <ConfirmDialog
          open
          title="Delete report?"
          description="This cannot be undone."
          busy={false}
          error="Delete failed"
          onCancel={vi.fn()}
          onConfirm={vi.fn()}
        />,
      );
    });

    const alert = host.querySelector('p[role="alert"]');
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    expect(alert?.getAttribute("aria-atomic")).toBe("true");
    expect(alert?.textContent).toBe("Delete failed");
    expect(document.activeElement?.textContent).toBe("Cancel");
  });

  it("renders IssuePropertiesCard tag creation errors as role=alert without stealing focus", async () => {
    vi.spyOn(api, "createProjectTag").mockRejectedValue(new Error("Tag name already exists"));

    const issue: Issue = {
      id: "iss_1",
      projectId: "prj_1",
      kind: "bug",
      status: "new",
      priority: "none",
      text: "Broken checkout",
      tags: [],
      metadata: {
        url: "https://example.com",
        title: "Home",
        viewport: { width: 1280, height: 720 },
        devicePixelRatio: 1,
        userAgent: "test",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: [],
      },
      createdAt: "2026-07-01T00:00:00.000Z",
    };

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(
        <TooltipProvider>
          <MemoryRouter>
            <IssuePropertiesCard
              issue={issue}
              projectId="prj_1"
              members={[]}
              projectTags={[]}
              busy={false}
              collaborationOn
              canManageTags
              onTriage={vi.fn()}
              onProjectTagCreated={vi.fn()}
            />
          </MemoryRouter>
        </TooltipProvider>,
      );
    });

    const addBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Add tags"))!;
    await act(async () => {
      addBtn.click();
      await new Promise((r) => setTimeout(r, 0));
    });

    const input = host.querySelector<HTMLInputElement>('input[aria-label="Search or create project tag"]')!;
    act(() => {
      input.focus();
      setInputValue(input, "Checkout");
    });

    const createBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes('Create "Checkout"'))!;
    await act(async () => {
      createBtn.focus();
      createBtn.click();
      await Promise.resolve();
    });

    const alert = host.querySelector('p[role="alert"]');
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    expect(alert?.textContent).toBe("Tag name already exists");
    expect(document.activeElement).toBe(createBtn);
  });

  it("renders ProjectTagsSettings async mutation errors as role=alert without stealing focus", async () => {
    vi.spyOn(api, "listProjectTags").mockResolvedValue([]);
    vi.spyOn(api, "createProjectTag").mockRejectedValue(new Error("Duplicate tag"));

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    await act(async () => {
      root.render(<ProjectTagsSettings projectId="prj_1" canManage />);
      await Promise.resolve();
    });

    const input = host.querySelector<HTMLInputElement>('input[aria-label="New tag name"]')!;
    const form = host.querySelector("form")!;
    act(() => {
      input.focus();
      setInputValue(input, "Checkout");
    });

    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    const alert = host.querySelector('p[role="alert"]');
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    expect(alert?.textContent).toBe("Duplicate tag");
    expect(document.activeElement).toBe(input);
  });

  it("renders OAuthDestinationCard and integration cards with role=status for non-error notices and role=alert for errors", async () => {
    const originalSearch = window.location.search;
    try {
      window.history.replaceState({}, "", "?slack=connected");
      vi.spyOn(api, "getIntegrations").mockResolvedValue({
        connections: [
          {
            id: "conn_1",
            provider: "slack",
            label: "Acme Slack",
            externalId: "T1",
            status: "needs_reauth",
            usedByProjects: 1,
            createdAt: "2026-07-01T00:00:00.000Z",
          },
        ],
        slack: { available: true },
        trello: { available: true },
        zendesk: { available: true },
        wrike: { available: true },
        intercom: { available: true },
        azureDevops: { available: true },
      } as unknown as Awaited<ReturnType<typeof api.getIntegrations>>);
      vi.spyOn(api, "listDestinations").mockResolvedValue([]);

      const host = document.body.appendChild(document.createElement("div"));
      const root = createRoot(host);
      roots.push(root);

      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={["/projects/p1/settings?slack=connected"]}>
            <SlackDestination projectId="p1" projectName="Acme" teamId="t1" teamName="Acme" />
          </MemoryRouter>,
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      const notice = host.querySelector('p[role="status"]');
      expect(notice?.getAttribute("aria-live")).toBe("polite");
      expect(notice?.textContent).toContain("Slack");

      // A lasting state, not something that just happened: it doesn't interrupt.
      expect(host.textContent).toContain("Slack no longer accepts Tellfix");
      expect(host.querySelector('[role="alert"]')).toBeNull();

      // Connected, but the list its settings choose from can't be read.
      const failing = async () => {
        throw new Error("List unreachable");
      };
      vi.spyOn(api, "zendeskGroups").mockImplementation(failing);
      vi.spyOn(api, "wrikeSpaces").mockImplementation(failing);
      vi.spyOn(api, "intercomTeams").mockImplementation(failing);
      vi.spyOn(api, "trelloBoards").mockImplementation(failing);
      vi.spyOn(api, "adoProjects").mockImplementation(failing);
      for (const [provider, Card] of [
        ["zendesk", ZendeskDestination],
        ["wrike", WrikeDestination],
        ["intercom", IntercomDestination],
        ["trello", TrelloDestination],
        ["azure-devops", AzureDevopsDestination],
      ] as const) {
        vi.spyOn(api, "getIntegrations").mockResolvedValue({
          connections: [
            {
              id: `conn_${provider}`,
              provider,
              label: "Acme",
              externalId: "acme",
              status: "active",
              usedByProjects: 1,
              createdAt: "2026-07-01T00:00:00.000Z",
            },
          ],
          trello: { available: true },
          zendesk: { available: true },
          wrike: { available: true },
          intercom: { available: true },
          azureDevops: { available: true },
        } as unknown as Awaited<ReturnType<typeof api.getIntegrations>>);
        const cardHost = document.body.appendChild(document.createElement("div"));
        const cardRoot = createRoot(cardHost);
        roots.push(cardRoot);
        await act(async () => {
          cardRoot.render(
            <MemoryRouter>
              <Card projectId="p1" projectName="Acme" teamId="t1" teamName="Acme" />
            </MemoryRouter>,
          );
        });
        await act(async () => {
          await new Promise((done) => setTimeout(done, 0));
        });
        expect([provider, cardHost.querySelector('[role="alert"]')?.textContent]).toEqual([
          provider,
          "List unreachable",
        ]);
      }
    } finally {
      window.history.replaceState({}, "", originalSearch || "/");
    }
  });

  it("doesn't interrupt someone typing their Zendesk address", async () => {
    vi.spyOn(api, "getIntegrations").mockResolvedValue({
      connections: [],
      zendesk: { available: true },
    } as unknown as Awaited<ReturnType<typeof api.getIntegrations>>);
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ZendeskDestination projectId="p1" projectName="Acme" teamId="t1" teamName="Acme" />
        </MemoryRouter>,
      );
    });
    act(() => setInputValue(host.querySelector("input")!, "acme."));
    expect(host.textContent).toContain("That isn't a Zendesk address.");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("announces clipboard copies politely without changing focus for ShareLinkPopover, IssueTrail, and ReporterCard", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

    // 1. ShareLinkPopover Copy link
    const shareRecord = {
      id: "sh_1",
      issueId: "iss_share_live",
      includeReporter: false,
      allowGuestComments: false,
      createdAt: "2026-07-01T00:00:00.000Z",
    };
    rememberShare("iss_share_live", {
      ...shareRecord,
      token: "tok_1",
      url: "https://tellfix.app/share/tok_1",
    });
    vi.spyOn(api, "getIssueShare").mockResolvedValue({ share: shareRecord });
    const shareHost = document.body.appendChild(document.createElement("div"));
    const shareRoot = createRoot(shareHost);
    roots.push(shareRoot);
    act(() => {
      shareRoot.render(
        <LiveAnnouncerProvider>
          <ShareLinkPopover issueId="iss_share_live" />
        </LiveAnnouncerProvider>,
      );
    });
    const shareTrigger = shareHost.querySelector("button")!;
    await act(async () => {
      shareTrigger.click();
      await Promise.resolve();
    });
    // The popover is attached to the body.
    const copyLinkBtn = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Copy link"))!;
    await act(async () => {
      copyLinkBtn.focus();
      copyLinkBtn.click();
      await Promise.resolve();
    });
    expect(shareHost.querySelector('[data-live-announcer="polite"]')?.textContent?.trim()).toBe(
      "Link copied to clipboard",
    );
    expect(document.activeElement).toBe(copyLinkBtn);

    // 2. IssueTrail Copy as cURL
    const metadata: CapturedMetadata = {
      url: "https://app.example.com/checkout",
      title: "Checkout",
      viewport: { width: 1280, height: 720 },
      devicePixelRatio: 1,
      userAgent: "test",
      language: "en-US",
      timezone: "UTC",
      consoleErrors: [],
      requests: [
        {
          method: "POST",
          url: "https://api.example.com/pay",
          status: 500,
          ms: 120,
          at: 1_700_000_000_000,
        },
      ],
    };
    const trailHost = document.body.appendChild(document.createElement("div"));
    const trailRoot = createRoot(trailHost);
    roots.push(trailRoot);
    act(() => {
      trailRoot.render(
        <LiveAnnouncerProvider>
          <IssueTrail metadata={metadata} />
        </LiveAnnouncerProvider>,
      );
    });
    const reqRow = [...trailHost.querySelectorAll("button")].find((b) => b.textContent?.includes("POST"))!;
    act(() => reqRow.click());
    const curlBtn = [...trailHost.querySelectorAll("button")].find((b) => b.textContent?.includes("Copy as cURL"))!;
    await act(async () => {
      curlBtn.focus();
      curlBtn.click();
      await Promise.resolve();
    });
    expect(trailHost.querySelector('[data-live-announcer="polite"]')?.textContent?.trim()).toBe(
      "Copied as cURL to clipboard",
    );
    expect(document.activeElement).toBe(curlBtn);

    // 3. ReporterCard Copy all
    const reporterHost = document.body.appendChild(document.createElement("div"));
    const reporterRoot = createRoot(reporterHost);
    roots.push(reporterRoot);
    act(() => {
      reporterRoot.render(
        <LiveAnnouncerProvider>
          <ReporterCard identity={{ name: "Alex Rivera", email: "alex@acme.io" }} fields={[]} />
        </LiveAnnouncerProvider>,
      );
    });
    const copyAllBtn = reporterHost.querySelector<HTMLButtonElement>('button[title="Copy every detail"]')!;
    await act(async () => {
      copyAllBtn.focus();
      copyAllBtn.click();
      await Promise.resolve();
    });
    expect(reporterHost.querySelector('[data-live-announcer="polite"]')?.textContent?.trim()).toBe(
      "Reporter details copied to clipboard",
    );
    expect(document.activeElement).toBe(copyAllBtn);
  });

  it("announces CsvImportWizard start, throttled batch progress, and completion counts without duplicating status roles or moving focus", async () => {
    const resolvers: Array<() => void> = [];
    vi.spyOn(api, "importIssues").mockImplementation(
      (_id, body) =>
        new Promise((resolve) => {
          resolvers.push(() => {
            const results: ImportOutcome[] = body.items.map((item, index) => {
              if (item.originalId === "MK-2") {
                return { index, source: "markerio", originalId: item.originalId, status: "skipped", id: "id-skip" };
              }
              if (item.originalId === "MK-3") {
                return {
                  index,
                  source: "markerio",
                  originalId: item.originalId,
                  status: "failed",
                  error: "invalid row",
                };
              }
              return {
                index,
                source: "markerio",
                originalId: item.originalId,
                status: "created",
                id: `id-${item.originalId}`,
              };
            });
            resolve({
              created: results.filter((r) => r.status === "created").length,
              skipped: results.filter((r) => r.status === "skipped").length,
              failed: results.filter((r) => r.status === "failed").length,
              results,
            });
          });
        }),
    );

    // 800 valid rows -> 8 sequential batches of 100, plus 1 client-side invalid row (missing ID)
    const csv = [
      "Issue ID,Title",
      ...Array.from({ length: 800 }, (_, i) => `MK-${i + 1},Issue ${i + 1}`),
      ",Missing ID row",
    ].join("\n");

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    const router = createMemoryRouter([{ path: "/", element: <CsvImportWizard projectId="p1" admin /> }]);

    await act(async () => {
      root.render(
        <LiveAnnouncerProvider>
          <RouterProvider router={router} />
        </LiveAnnouncerProvider>,
      );
    });

    // Step 1: Upload
    const fileInput = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(fileInput, "files", { value: [makeCsvFile("marker.csv", csv)], configurable: true });
    await act(async () => {
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    // Step 2 -> Step 3 -> Step 4
    const buttonByText = (text: string) =>
      [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
    await act(async () => buttonByText("Map columns")?.click());
    await act(async () => buttonByText("Preview import")?.click());

    await act(async () => {
      buttonByText("Import 800 reports")?.click();
      await Promise.resolve();
    });

    const politeRegion = host.querySelector('[data-live-announcer="polite"]')!;
    expect(politeRegion.textContent?.trim()).toBe("Importing batch 1 of 8…");

    // Step 4 progress header must not add a second role="status" inside the wizard panel
    const wizardStatusRegions = [...host.querySelectorAll('[role="status"]')].filter((el) => el !== politeRegion);
    expect(wizardStatusRegions).toEqual([]);

    // Keep track of focus on the Step 4 panel while batches run and complete
    const activeBeforeCompletion = document.activeElement;
    expect(activeBeforeCompletion?.getAttribute("aria-label")).toBe("Step 4 of 4: Import");

    const observed: string[] = [politeRegion.textContent?.trim() ?? ""];
    for (let i = 0; i < 8; i++) {
      await act(async () => {
        resolvers[i]?.();
        await Promise.resolve();
        await Promise.resolve();
      });
      const current = politeRegion.textContent?.trim() ?? "";
      if (current !== observed[observed.length - 1]) {
        observed.push(current);
      }
    }

    // 8 rapid batches should be throttled to start + 25%/50%/75% milestones + final completion (5 total, not 9)
    expect(observed).toEqual([
      "Importing batch 1 of 8…",
      "Imported 2 of 8 batches (25%).",
      "Imported 4 of 8 batches (50%).",
      "Imported 6 of 8 batches (75%).",
      "Import complete: 798 created, 1 skipped, 2 failed.",
    ]);
    // Focus stays put on completion
    expect(document.activeElement).toBe(activeBeforeCompletion);
  });

  it("announces CsvImportWizard retry start and completion while keeping batch failure on StatusBanner role=alert", async () => {
    vi.spyOn(api, "importIssues")
      .mockResolvedValueOnce({
        created: 100,
        skipped: 0,
        failed: 0,
        results: Array.from({ length: 100 }, (_, i) => ({
          index: i,
          source: "markerio",
          originalId: `MK-${i + 1}`,
          status: "created" as const,
          id: `id-${i + 1}`,
        })),
      })
      .mockRejectedValueOnce(new Error("Connection reset"))
      .mockResolvedValueOnce({
        created: 25,
        skipped: 0,
        failed: 0,
        results: Array.from({ length: 25 }, (_, i) => ({
          index: i,
          source: "markerio",
          originalId: `MK-${101 + i}`,
          status: "created" as const,
          id: `id-${101 + i}`,
        })),
      });

    const csv = ["Issue ID,Title", ...Array.from({ length: 125 }, (_, i) => `MK-${i + 1},Issue ${i + 1}`)].join("\n");

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    const router = createMemoryRouter([{ path: "/", element: <CsvImportWizard projectId="p1" admin /> }]);

    await act(async () => {
      root.render(
        <LiveAnnouncerProvider>
          <RouterProvider router={router} />
        </LiveAnnouncerProvider>,
      );
    });

    const fileInput = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(fileInput, "files", { value: [makeCsvFile("retry.csv", csv)], configurable: true });
    await act(async () => {
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    const buttonByText = (text: string) =>
      [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
    await act(async () => buttonByText("Map columns")?.click());
    await act(async () => buttonByText("Preview import")?.click());

    await act(async () => {
      buttonByText("Import 125 reports")?.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const politeRegion = host.querySelector('[data-live-announcer="polite"]')!;
    const assertiveRegion = host.querySelector('[data-live-announcer="assertive"]')!;
    const banner = host.querySelector('p[role="alert"]');
    expect(banner?.getAttribute("aria-live")).toBe("assertive");
    expect(banner?.getAttribute("aria-atomic")).toBe("true");
    expect(banner?.textContent).toContain("Batch 2 of 2 failed: Connection reset");
    // Error is reported only by StatusBanner, not duplicated into the global assertive announcer
    expect(assertiveRegion.textContent?.trim()).toBe("");

    await act(async () => {
      buttonByText("Retry remaining")?.focus();
      buttonByText("Retry remaining")?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(politeRegion.textContent?.trim()).toBe("Import complete: 125 created, 0 skipped, 0 failed.");
    // The retry button is gone: focus is on the step, not lost to the page
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Step 4 of 4: Import");
  });

  it("renders SharedReport guest comments Loading role=status, StatusBanner errors, and polite post announcement without moving focus", async () => {
    vi.spyOn(api, "getSharedIssue").mockResolvedValue(makeSharedIssue());

    let resolveComments!: (rows: SharedComment[]) => void;
    let rejectComments!: (err: Error) => void;
    const getCommentsSpy = vi
      .spyOn(api, "getSharedComments")
      .mockImplementationOnce(
        () =>
          new Promise<SharedComment[]>((resolve) => {
            resolveComments = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<SharedComment[]>((_resolve, reject) => {
            rejectComments = reject;
          }),
      );

    const createCommentSpy = vi
      .spyOn(api, "createSharedComment")
      .mockRejectedValueOnce(new Error("Comment rate limited"))
      .mockResolvedValueOnce({
        id: "c_guest_1",
        body: "Reproduced on Firefox 130",
        authorName: "Pat",
        authorKind: "guest",
        createdAt: "2026-12-15T11:05:00Z",
        updatedAt: "2026-12-15T11:05:00Z",
      });

    // 1. Loading state -> Loading component with role="status"
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    await act(async () => {
      root.render(
        <LiveAnnouncerProvider>
          <MemoryRouter initialEntries={["/share/tfs_live_1"]}>
            <Routes>
              <Route path="/share/:token" element={<SharedReport />} />
            </Routes>
          </MemoryRouter>
        </LiveAnnouncerProvider>,
      );
      await Promise.resolve();
    });

    const section = host.querySelector('section[aria-label="Comments"]')!;
    const loading = section.querySelector('[data-slot="loading"][role="status"]');
    expect(loading).not.toBeNull();
    expect(loading?.textContent).toBe("Loading comments…");

    // Resolve comments load
    await act(async () => {
      resolveComments([]);
      await Promise.resolve();
    });
    expect(section.querySelector('[data-slot="loading"]')).toBeNull();

    const nameInput = section.querySelector<HTMLInputElement>("#guest-comment-name")!;
    const bodyInput = section.querySelector<HTMLTextAreaElement>("#guest-comment-body")!;
    const form = section.querySelector("form")!;

    act(() => {
      setInputValue(nameInput, "Pat");
      bodyInput.focus();
      setTextareaValue(bodyInput, "Reproduced on Firefox 130");
    });

    // 2. Submit failure -> StatusBanner role="alert" with aria-live="assertive" and aria-atomic="true"
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    const submitAlert = section.querySelector('[role="alert"]');
    expect(submitAlert?.getAttribute("aria-live")).toBe("assertive");
    expect(submitAlert?.getAttribute("aria-atomic")).toBe("true");
    expect(submitAlert?.textContent).toBe("Comment rate limited");
    expect(document.activeElement).toBe(bodyInput);

    // 3. Submit success -> polite live announcement without moving focus
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    expect(createCommentSpy).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[data-live-announcer="polite"]')?.textContent?.trim()).toBe("Comment posted.");
    expect(document.activeElement).toBe(bodyInput);

    // 4. Load error -> StatusBanner role="alert" with aria-live="assertive" and aria-atomic="true"
    const errHost = document.body.appendChild(document.createElement("div"));
    const errRoot = createRoot(errHost);
    roots.push(errRoot);

    await act(async () => {
      errRoot.render(
        <LiveAnnouncerProvider>
          <MemoryRouter initialEntries={["/share/tfs_live_2"]}>
            <Routes>
              <Route path="/share/:token" element={<SharedReport />} />
            </Routes>
          </MemoryRouter>
        </LiveAnnouncerProvider>,
      );
      await Promise.resolve();
    });

    await act(async () => {
      rejectComments(new Error("Could not fetch comments"));
      await Promise.resolve();
    });

    expect(getCommentsSpy).toHaveBeenCalledTimes(2);
    const loadAlert = errHost.querySelector('section[aria-label="Comments"] [role="alert"]');
    expect(loadAlert?.getAttribute("aria-live")).toBe("assertive");
    expect(loadAlert?.getAttribute("aria-atomic")).toBe("true");
    expect(loadAlert?.textContent).toBe("Could not fetch comments");
  });

  it("renders TestReportLink as polite role=status without moving focus", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(
        <div>
          <button type="button">Send a test report</button>
          <TestReportLink
            sent={null}
            draftKey="draft-1"
            prefix="Test report created:"
            linkText="issue #42"
            suffix=". It's safe to close."
          />
        </div>,
      );
    });

    const trigger = host.querySelector("button")!;
    act(() => trigger.focus());
    expect(host.querySelector('[role="status"]')).toBeNull();

    act(() => {
      root.render(
        <div>
          <button type="button">Send a test report</button>
          <TestReportLink
            sent={{ url: "https://github.com/acme/app/issues/42", draft: "draft-1" }}
            draftKey="draft-1"
            prefix="Test report created:"
            linkText="issue #42"
            suffix=". It's safe to close."
          />
        </div>,
      );
    });

    const status = host.querySelector('p[role="status"]');
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(status?.getAttribute("aria-atomic")).toBe("true");
    expect(status?.textContent).toContain("Test report created:");
    expect(status?.querySelector("a")?.getAttribute("href")).toBe("https://github.com/acme/app/issues/42");
    expect(document.activeElement).toBe(trigger);
  });

  it("renders TokenDestinationCard disconnect errors as role=alert without moving focus and keeps needs_reauth non-live", async () => {
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);
    vi.spyOn(api, "shortcutWorkflows").mockResolvedValue([]);
    vi.spyOn(api, "shortcutGroups").mockResolvedValue([]);
    vi.spyOn(api, "shortcutLabels").mockResolvedValue([]);
    vi.spyOn(api, "shortcutWebhook").mockResolvedValue({
      registered: true,
      url: "https://tellfix.app/webhooks/shortcut",
      secret: "whsec_1",
    });
    vi.spyOn(api, "deleteConnection").mockRejectedValue(new Error("Could not disconnect token"));
    vi.spyOn(api, "getIntegrations").mockResolvedValue({
      connections: [
        {
          id: "conn_sc",
          provider: "shortcut",
          label: "Acme Shortcut",
          externalId: "sc_1",
          status: "active",
          usedByProjects: [{ id: "p1", name: "Acme" }],
          createdAt: "2026-07-01T00:00:00.000Z",
        },
      ],
      shortcut: { available: true },
    } as unknown as Awaited<ReturnType<typeof api.getIntegrations>>);

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    await act(async () => {
      root.render(<ShortcutDestination projectId="p1" projectName="Acme" teamId="t1" teamName="Acme" />);
      await new Promise((done) => setTimeout(done, 0));
    });

    const disconnectBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Disconnect")!;
    act(() => disconnectBtn.click());

    const confirmBtn = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Disconnect from team"),
    )!;
    await act(async () => {
      confirmBtn.focus();
      confirmBtn.click();
      await Promise.resolve();
    });

    const alert = host.querySelector('p[role="alert"]');
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    expect(alert?.getAttribute("aria-atomic")).toBe("true");
    expect(alert?.textContent).toBe("Could not disconnect token");
    expect(document.activeElement).toBe(confirmBtn);

    // Persisted needs_reauth warning remains non-live
    vi.spyOn(api, "getIntegrations").mockResolvedValue({
      connections: [
        {
          id: "conn_sc_reauth",
          provider: "shortcut",
          label: "Acme Shortcut",
          externalId: "sc_1",
          status: "needs_reauth",
          usedByProjects: 1,
          createdAt: "2026-07-01T00:00:00.000Z",
        },
      ],
      shortcut: { available: true },
    } as unknown as Awaited<ReturnType<typeof api.getIntegrations>>);

    const reauthHost = document.body.appendChild(document.createElement("div"));
    const reauthRoot = createRoot(reauthHost);
    roots.push(reauthRoot);

    await act(async () => {
      reauthRoot.render(<ShortcutDestination projectId="p1" projectName="Acme" teamId="t1" teamName="Acme" />);
      await new Promise((done) => setTimeout(done, 0));
    });

    expect(reauthHost.textContent).toContain("Shortcut rejected the token for Acme Shortcut");
    expect(reauthHost.querySelector('[role="alert"]')).toBeNull();
  });

  it("renders ChatDestination async errors as role=alert, test confirmations as role=status, and keeps gone non-live", async () => {
    // 1. AddChat error
    vi.spyOn(api, "getIntegrations").mockResolvedValue({
      connections: [],
      teams: { available: true },
    } as unknown as Awaited<ReturnType<typeof api.getIntegrations>>);
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);
    vi.spyOn(api, "addChatWebhook").mockRejectedValue(new Error("Invalid Teams URL"));

    const addHost = document.body.appendChild(document.createElement("div"));
    const addRoot = createRoot(addHost);
    roots.push(addRoot);

    await act(async () => {
      addRoot.render(<TeamsDestination projectId="p1" teamId="t1" />);
      await Promise.resolve();
    });

    const openBtn = [...addHost.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Add Microsoft Teams"),
    )!;
    act(() => openBtn.click());

    const urlInput = addHost.querySelector<HTMLInputElement>('input[type="url"]')!;
    const form = addHost.querySelector("form")!;
    act(() => {
      urlInput.focus();
      setInputValue(urlInput, "https://example.com/hook");
    });
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    const addAlert = addHost.querySelector('p[role="alert"]');
    expect(addAlert?.getAttribute("aria-live")).toBe("assertive");
    expect(addAlert?.getAttribute("aria-atomic")).toBe("true");
    expect(addAlert?.textContent).toBe("Invalid Teams URL");
    expect(document.activeElement).toBe(urlInput);

    // 2. ChatSettings error + test confirmation
    vi.spyOn(api, "getIntegrations").mockResolvedValue({
      connections: [
        {
          id: "conn_teams",
          provider: "teams",
          label: "Engineering",
          externalId: "teams_1",
          status: "active",
          usedByProjects: 1,
          createdAt: "2026-07-01T00:00:00.000Z",
        },
      ],
      teams: { available: true },
    } as unknown as Awaited<ReturnType<typeof api.getIntegrations>>);
    vi.spyOn(api, "listDestinations").mockResolvedValue([
      {
        id: "dst_teams",
        projectId: "p1",
        provider: "teams",
        connectionId: "conn_teams",
        enabled: true,
        config: {},
        createdAt: "2026-07-01T00:00:00.000Z",
      },
    ] as unknown as Awaited<ReturnType<typeof api.listDestinations>>);
    vi.spyOn(api, "testDestination")
      .mockRejectedValueOnce(new Error("Channel unreachable"))
      .mockResolvedValueOnce({ externalId: "msg_1", url: "https://teams.microsoft.com/l/message/1" });

    const settingsHost = document.body.appendChild(document.createElement("div"));
    const settingsRoot = createRoot(settingsHost);
    roots.push(settingsRoot);

    await act(async () => {
      settingsRoot.render(<TeamsDestination projectId="p1" teamId="t1" />);
      await Promise.resolve();
    });

    const testBtn = [...settingsHost.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Send a test report"),
    )!;
    await act(async () => {
      testBtn.focus();
      testBtn.click();
      await Promise.resolve();
    });

    const testAlert = settingsHost.querySelector('p[role="alert"]');
    expect(testAlert?.getAttribute("aria-live")).toBe("assertive");
    expect(testAlert?.getAttribute("aria-atomic")).toBe("true");
    expect(testAlert?.textContent).toBe("Channel unreachable");
    expect(document.activeElement).toBe(testBtn);

    await act(async () => {
      testBtn.click();
      await Promise.resolve();
    });

    const testStatus = settingsHost.querySelector('p[role="status"]');
    expect(testStatus?.getAttribute("aria-live")).toBe("polite");
    expect(testStatus?.getAttribute("aria-atomic")).toBe("true");
    expect(testStatus?.textContent).toContain("Test report posted.");
    expect(document.activeElement).toBe(testBtn);

    // 3. Persisted gone state stays non-live
    vi.spyOn(api, "getIntegrations").mockResolvedValue({
      connections: [
        {
          id: "conn_teams",
          provider: "teams",
          label: "Engineering",
          externalId: "teams_1",
          status: "needs_reauth",
          usedByProjects: 1,
          createdAt: "2026-07-01T00:00:00.000Z",
        },
      ],
      teams: { available: true },
    } as unknown as Awaited<ReturnType<typeof api.getIntegrations>>);

    const goneHost = document.body.appendChild(document.createElement("div"));
    const goneRoot = createRoot(goneHost);
    roots.push(goneRoot);

    await act(async () => {
      goneRoot.render(<TeamsDestination projectId="p1" teamId="t1" />);
      await Promise.resolve();
    });

    expect(goneHost.textContent).toContain("Teams answered that the workflow is gone");
    expect(goneHost.querySelector('[role="alert"]')).toBeNull();
  });

  it("renders WebhookDestination async errors as role=alert, test confirmations as role=status, and keeps gone/autoPaused non-live", async () => {
    // 1. AddWebhook error
    vi.spyOn(api, "getIntegrations").mockResolvedValue({
      connections: [],
      webhook: { available: true },
    } as unknown as Awaited<ReturnType<typeof api.getIntegrations>>);
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);
    vi.spyOn(api, "addWebhook").mockRejectedValue(new Error("Webhook URL must be HTTPS"));

    const addHost = document.body.appendChild(document.createElement("div"));
    const addRoot = createRoot(addHost);
    roots.push(addRoot);

    await act(async () => {
      addRoot.render(<WebhookDestination projectId="p1" projectName="Acme" teamId="t1" />);
      await Promise.resolve();
    });

    const addBtn = [...addHost.querySelectorAll("button")].find((b) => b.textContent?.includes("Add webhook"))!;
    act(() => addBtn.click());

    const urlInput = addHost.querySelector<HTMLInputElement>('input[type="url"]')!;
    const form = addHost.querySelector("form")!;
    act(() => {
      urlInput.focus();
      setInputValue(urlInput, "https://hooks.example.com/1");
    });
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    const addAlert = addHost.querySelector('p[role="alert"]');
    expect(addAlert?.getAttribute("aria-live")).toBe("assertive");
    expect(addAlert?.getAttribute("aria-atomic")).toBe("true");
    expect(addAlert?.textContent).toBe("Webhook URL must be HTTPS");
    expect(document.activeElement).toBe(urlInput);

    // 2. EndpointSettings error + test confirmation
    vi.spyOn(api, "getIntegrations").mockResolvedValue({
      connections: [
        {
          id: "conn_wh",
          provider: "webhook",
          label: "hooks.example.com",
          externalId: "wh_1",
          status: "active",
          usedByProjects: 1,
          createdAt: "2026-07-01T00:00:00.000Z",
        },
      ],
      webhook: { available: true },
    } as unknown as Awaited<ReturnType<typeof api.getIntegrations>>);
    vi.spyOn(api, "listDestinations").mockResolvedValue([
      {
        id: "dst_wh",
        projectId: "p1",
        provider: "webhook",
        connectionId: "conn_wh",
        enabled: true,
        config: { events: ["report.created"] },
        createdAt: "2026-07-01T00:00:00.000Z",
      },
    ] as unknown as Awaited<ReturnType<typeof api.listDestinations>>);
    vi.spyOn(api, "testDestination")
      .mockRejectedValueOnce(new Error("Receiver timed out"))
      .mockResolvedValueOnce({ externalId: "wh_evt_1", url: "" });

    const epHost = document.body.appendChild(document.createElement("div"));
    const epRoot = createRoot(epHost);
    roots.push(epRoot);

    await act(async () => {
      epRoot.render(<WebhookDestination projectId="p1" projectName="Acme" teamId="t1" />);
      await Promise.resolve();
    });

    const testBtn = [...epHost.querySelectorAll("button")].find((b) => b.textContent?.includes("Send a test report"))!;
    await act(async () => {
      testBtn.focus();
      testBtn.click();
      await Promise.resolve();
    });

    const epAlert = epHost.querySelector('p[role="alert"]');
    expect(epAlert?.getAttribute("aria-live")).toBe("assertive");
    expect(epAlert?.getAttribute("aria-atomic")).toBe("true");
    expect(epAlert?.textContent).toBe("Receiver timed out");
    expect(document.activeElement).toBe(testBtn);

    await act(async () => {
      testBtn.click();
      await Promise.resolve();
    });

    const epStatus = epHost.querySelector('p[role="status"]');
    expect(epStatus?.getAttribute("aria-live")).toBe("polite");
    expect(epStatus?.getAttribute("aria-atomic")).toBe("true");
    expect(epStatus?.textContent).toContain("Test report sent as wh_evt_1");
    expect(document.activeElement).toBe(testBtn);

    // 3. Persisted gone and autoPaused warnings stay non-live
    vi.spyOn(api, "getIntegrations").mockResolvedValue({
      connections: [
        {
          id: "conn_wh_gone",
          provider: "webhook",
          label: "gone.example.com",
          externalId: "wh_gone",
          status: "needs_reauth",
          usedByProjects: 1,
          createdAt: "2026-07-01T00:00:00.000Z",
        },
        {
          id: "conn_wh_paused",
          provider: "webhook",
          label: "paused.example.com",
          externalId: "wh_paused",
          status: "active",
          usedByProjects: 1,
          createdAt: "2026-07-02T00:00:00.000Z",
        },
      ],
      webhook: { available: true },
    } as unknown as Awaited<ReturnType<typeof api.getIntegrations>>);
    vi.spyOn(api, "listDestinations").mockResolvedValue([
      {
        id: "dst_wh_gone",
        projectId: "p1",
        provider: "webhook",
        connectionId: "conn_wh_gone",
        enabled: true,
        config: { events: ["report.created"] },
        createdAt: "2026-07-01T00:00:00.000Z",
      },
      {
        id: "dst_wh_paused",
        projectId: "p1",
        provider: "webhook",
        connectionId: "conn_wh_paused",
        enabled: false,
        autoPaused: {
          at: "2026-07-03T12:00:00.000Z",
          failures: 5,
          lastError: "502 Bad Gateway",
        },
        config: {
          events: ["issue.created"],
        },
        createdAt: "2026-07-02T00:00:00.000Z",
      },
    ] as unknown as Awaited<ReturnType<typeof api.listDestinations>>);

    const persistedHost = document.body.appendChild(document.createElement("div"));
    const persistedRoot = createRoot(persistedHost);
    roots.push(persistedRoot);

    await act(async () => {
      persistedRoot.render(<WebhookDestination projectId="p1" projectName="Acme" teamId="t1" />);
      await Promise.resolve();
    });

    expect(persistedHost.textContent).toContain("HTTP 410");
    expect(persistedHost.textContent).toContain("502 Bad Gateway");
    expect(persistedHost.querySelector('[role="alert"]')).toBeNull();
  });

  it("renders GitlabDestination notices and async errors on StatusBanner while keeping needs_reauth non-live", async () => {
    const originalSearch = window.location.search;
    try {
      // 1. OAuth notice (status) + connectError + TokenForm error
      window.history.replaceState({}, "", "?gitlab=connected");
      vi.spyOn(api, "getIntegrations").mockResolvedValue({
        connections: [],
        gitlab: { available: true, oauth: true, url: "https://gitlab.com" },
      } as unknown as Awaited<ReturnType<typeof api.getIntegrations>>);
      vi.spyOn(api, "listDestinations").mockResolvedValue([]);
      vi.spyOn(api, "startGitlabInstall").mockRejectedValue(new Error("OAuth start failed"));
      vi.spyOn(api, "connectGitlab").mockRejectedValue(new Error("Token lacks api scope"));

      const host = document.body.appendChild(document.createElement("div"));
      const root = createRoot(host);
      roots.push(root);

      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={["/projects/p1/settings?gitlab=connected"]}>
            <GitlabDestination projectId="p1" projectName="Acme" teamId="t1" teamName="Acme" />
          </MemoryRouter>,
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      const notice = host.querySelector('p[role="status"]');
      expect(notice?.getAttribute("aria-live")).toBe("polite");
      expect(notice?.getAttribute("aria-atomic")).toBe("true");
      expect(notice?.textContent).toContain("GitLab");

      const connectBtn = [...host.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Connect gitlab.com"),
      )!;
      await act(async () => {
        connectBtn.click();
        await Promise.resolve();
      });
      expect(host.querySelector('p[role="alert"]')?.textContent).toBe("OAuth start failed");

      const ownServerBtn = [...host.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Use your own GitLab server"),
      )!;
      act(() => ownServerBtn.click());
      const [serverInput, tokenInput] = [...host.querySelectorAll<HTMLInputElement>("input")];
      const tokenForm = host.querySelector("form")!;
      act(() => {
        setInputValue(serverInput!, "https://gitlab.example.com");
        setInputValue(tokenInput!, "glpat-123");
      });
      await act(async () => {
        tokenForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        await Promise.resolve();
      });
      const alertsAfterToken = [...host.querySelectorAll('p[role="alert"]')].map((el) => el.textContent);
      expect(alertsAfterToken).toContain("Token lacks api scope");

      // 2. OAuth error notice
      window.history.replaceState({}, "", "?gitlab=error");
      const errNoticeHost = document.body.appendChild(document.createElement("div"));
      const errNoticeRoot = createRoot(errNoticeHost);
      roots.push(errNoticeRoot);
      await act(async () => {
        errNoticeRoot.render(
          <MemoryRouter initialEntries={["/projects/p1/settings?gitlab=error"]}>
            <GitlabDestination projectId="p1" projectName="Acme" teamId="t1" teamName="Acme" />
          </MemoryRouter>,
        );
        await Promise.resolve();
        await Promise.resolve();
      });
      const errNotice = errNoticeHost.querySelector('p[role="alert"]');
      expect(errNotice?.getAttribute("aria-live")).toBe("assertive");
      expect(errNotice?.textContent).toContain("GitLab");

      // 3. Connected: listError + DestinationForm action error
      window.history.replaceState({}, "", "/");
      vi.spyOn(api, "getIntegrations").mockResolvedValue({
        connections: [
          {
            id: "conn_gl",
            provider: "gitlab",
            label: "@ana on gitlab.com",
            externalId: "gl_1",
            status: "active",
            usedByProjects: [{ id: "p1", name: "Acme" }],
            createdAt: "2026-07-01T00:00:00.000Z",
          },
        ],
        gitlab: { available: true, oauth: true, url: "https://gitlab.com" },
      } as unknown as Awaited<ReturnType<typeof api.getIntegrations>>);
      vi.spyOn(api, "listGitlabProjects").mockRejectedValue(new Error("GitLab projects unreachable"));
      vi.spyOn(api, "deleteConnection").mockRejectedValue(new Error("GitLab disconnect failed"));

      const connHost = document.body.appendChild(document.createElement("div"));
      const connRoot = createRoot(connHost);
      roots.push(connRoot);
      await act(async () => {
        connRoot.render(
          <MemoryRouter>
            <GitlabDestination projectId="p1" projectName="Acme" teamId="t1" teamName="Acme" />
          </MemoryRouter>,
        );
      });
      // The connection loads, then its projects off a timer that act() doesn't wait for.
      const listAlert = await waitFor(() => connHost.querySelector('p[role="alert"]'));
      expect(listAlert.textContent).toBe("GitLab projects unreachable");

      const disconnectBtn = [...connHost.querySelectorAll("button")].find(
        (b) => b.textContent?.trim() === "Disconnect",
      )!;
      act(() => disconnectBtn.click());
      const confirmBtn = [...connHost.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Disconnect from team"),
      )!;
      await act(async () => {
        confirmBtn.click();
        await Promise.resolve();
      });
      const connAlerts = [...connHost.querySelectorAll('p[role="alert"]')].map((el) => el.textContent);
      expect(connAlerts).toContain("GitLab disconnect failed");

      // 4. Persisted needs_reauth stays non-live
      vi.spyOn(api, "getIntegrations").mockResolvedValue({
        connections: [
          {
            id: "conn_gl_reauth",
            provider: "gitlab",
            label: "@ana on gitlab.example.com",
            externalId: "gl_2",
            auth: "pat",
            status: "needs_reauth",
            usedByProjects: 1,
            createdAt: "2026-07-01T00:00:00.000Z",
          },
        ],
        gitlab: { available: true, oauth: true, url: "https://gitlab.com" },
      } as unknown as Awaited<ReturnType<typeof api.getIntegrations>>);

      const reauthHost = document.body.appendChild(document.createElement("div"));
      const reauthRoot = createRoot(reauthHost);
      roots.push(reauthRoot);
      await act(async () => {
        reauthRoot.render(
          <MemoryRouter>
            <GitlabDestination projectId="p1" projectName="Acme" teamId="t1" teamName="Acme" />
          </MemoryRouter>,
        );
        await Promise.resolve();
      });
      expect(reauthHost.textContent).toContain("GitLab rejected the token");
      expect(reauthHost.querySelector('[role="alert"]')).toBeNull();
    } finally {
      window.history.replaceState({}, "", originalSearch || "/");
    }
  });

  it("renders ShortcutDestination token, workflow-load, and webhook-setup errors as role=alert", async () => {
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);

    // 1. TokenForm error
    vi.spyOn(api, "getIntegrations").mockResolvedValue({
      connections: [],
      shortcut: { available: true },
    } as unknown as Awaited<ReturnType<typeof api.getIntegrations>>);
    vi.spyOn(api, "connectShortcut").mockRejectedValue(new Error("Invalid Shortcut token"));

    const tokenHost = document.body.appendChild(document.createElement("div"));
    const tokenRoot = createRoot(tokenHost);
    roots.push(tokenRoot);
    await act(async () => {
      tokenRoot.render(<ShortcutDestination projectId="p1" projectName="Acme" teamId="t1" teamName="Acme" />);
      await Promise.resolve();
    });

    const tokenInput = tokenHost.querySelector<HTMLInputElement>('input[type="password"]')!;
    const form = tokenHost.querySelector("form")!;
    act(() => {
      tokenInput.focus();
      setInputValue(tokenInput, "sc-secret");
    });
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    const tokenAlert = tokenHost.querySelector('p[role="alert"]');
    expect(tokenAlert?.getAttribute("aria-live")).toBe("assertive");
    expect(tokenAlert?.textContent).toBe("Invalid Shortcut token");
    expect(document.activeElement).toBe(tokenInput);

    // 2. Workflow load error
    vi.spyOn(api, "getIntegrations").mockResolvedValue({
      connections: [
        {
          id: "conn_sc",
          provider: "shortcut",
          label: "Acme Shortcut",
          externalId: "sc_1",
          status: "active",
          usedByProjects: 1,
          createdAt: "2026-07-01T00:00:00.000Z",
        },
      ],
      shortcut: { available: true },
    } as unknown as Awaited<ReturnType<typeof api.getIntegrations>>);
    vi.spyOn(api, "shortcutWorkflows").mockRejectedValueOnce(new Error("Workflows unreachable"));
    vi.spyOn(api, "shortcutGroups").mockResolvedValue([]);
    vi.spyOn(api, "shortcutLabels").mockResolvedValue([]);
    vi.spyOn(api, "shortcutWebhook").mockResolvedValue({
      registered: true,
      url: "https://tellfix.app/webhooks/shortcut",
      secret: "whsec_1",
    });

    const wfHost = document.body.appendChild(document.createElement("div"));
    const wfRoot = createRoot(wfHost);
    roots.push(wfRoot);
    await act(async () => {
      wfRoot.render(<ShortcutDestination projectId="p1" projectName="Acme" teamId="t1" teamName="Acme" />);
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(wfHost.querySelector('p[role="alert"]')?.textContent).toBe("Workflows unreachable");

    // 3. WebhookNote error
    vi.spyOn(api, "shortcutWorkflows").mockResolvedValueOnce([
      {
        id: 1,
        name: "Default",
        defaultStateId: 10,
        states: [
          { id: 10, name: "To Do", type: "unstarted" },
          { id: 20, name: "Done", type: "done" },
        ],
      },
    ]);
    vi.spyOn(api, "shortcutWebhook").mockRejectedValueOnce(new Error("Webhook lookup failed"));

    const whHost = document.body.appendChild(document.createElement("div"));
    const whRoot = createRoot(whHost);
    roots.push(whRoot);
    await act(async () => {
      whRoot.render(<ShortcutDestination projectId="p1" projectName="Acme" teamId="t1" teamName="Acme" />);
      await new Promise((done) => setTimeout(done, 0));
    });
    const whAlert = whHost.querySelector('p[role="alert"]');
    expect(whAlert?.getAttribute("aria-live")).toBe("assertive");
    expect(whAlert?.getAttribute("aria-atomic")).toBe("true");
    expect(whAlert?.textContent).toBe("Webhook lookup failed");
  });

  it("renders async resource-load failures as role=alert across all nine OAuth destination cards and keeps Asana webhookMissing non-live", async () => {
    const failing = async () => {
      throw new Error("List unreachable");
    };
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);
    vi.spyOn(api, "listRepos").mockImplementation(failing);
    vi.spyOn(api, "listLinearTeams").mockImplementation(failing);
    vi.spyOn(api, "jiraProjects").mockImplementation(failing);
    vi.spyOn(api, "asanaWorkspaces").mockImplementation(failing);
    vi.spyOn(api, "clickupWorkspaces").mockImplementation(failing);
    vi.spyOn(api, "notionDataSources").mockImplementation(failing);
    vi.spyOn(api, "basecampAccounts").mockImplementation(failing);
    vi.spyOn(api, "mondayBoards").mockImplementation(failing);
    vi.spyOn(api, "teamworkProjects").mockImplementation(failing);

    for (const [provider, Card] of [
      ["github", GithubDestination],
      ["linear", LinearDestination],
      ["jira", JiraDestination],
      ["asana", AsanaDestination],
      ["clickup", ClickupDestination],
      ["notion", NotionDestination],
      ["basecamp", BasecampDestination],
      ["monday", MondayDestination],
      ["teamwork", TeamworkDestination],
    ] as const) {
      vi.spyOn(api, "getIntegrations").mockResolvedValue({
        connections: [
          {
            id: `conn_${provider}`,
            provider,
            label: "Acme",
            externalId: "acme",
            status: "active",
            usedByProjects: 1,
            createdAt: "2026-07-01T00:00:00.000Z",
          },
        ],
        github: { available: true },
        linear: { available: true },
        jira: { available: true },
        asana: { available: true },
        clickup: { available: true },
        notion: { available: true },
        basecamp: { available: true },
        monday: { available: true },
        teamwork: { available: true },
      } as unknown as Awaited<ReturnType<typeof api.getIntegrations>>);

      const cardHost = document.body.appendChild(document.createElement("div"));
      const cardRoot = createRoot(cardHost);
      roots.push(cardRoot);
      await act(async () => {
        cardRoot.render(
          <MemoryRouter>
            <Card projectId="p1" projectName="Acme" teamId="t1" teamName="Acme" />
          </MemoryRouter>,
        );
      });
      await act(async () => {
        await new Promise((done) => setTimeout(done, 0));
      });

      const alert = cardHost.querySelector('[role="alert"]');
      expect([
        provider,
        alert?.getAttribute("aria-live"),
        alert?.getAttribute("aria-atomic"),
        alert?.textContent,
      ]).toEqual([provider, "assertive", "true", "List unreachable"]);
    }

    // Persisted webhookMissing warning in AsanaDestination remains non-live
    vi.spyOn(api, "getIntegrations").mockResolvedValue({
      connections: [
        {
          id: "conn_asana_wh",
          provider: "asana",
          label: "Acme Asana",
          externalId: "as_1",
          status: "active",
          usedByProjects: 1,
          createdAt: "2026-07-01T00:00:00.000Z",
        },
      ],
      asana: { available: true },
    } as unknown as Awaited<ReturnType<typeof api.getIntegrations>>);
    vi.spyOn(api, "listDestinations").mockResolvedValue([
      {
        id: "dst_asana",
        projectId: "p1",
        provider: "asana",
        connectionId: "conn_asana_wh",
        enabled: true,
        config: {
          workspace: { id: "ws_1", name: "Acme" },
          project: { id: "pr_1", name: "Bugs" },
          syncStatus: true,
        },
        createdAt: "2026-07-01T00:00:00.000Z",
      },
    ] as unknown as Awaited<ReturnType<typeof api.listDestinations>>);
    vi.spyOn(api, "asanaWorkspaces").mockResolvedValue([{ id: "ws_1", name: "Acme" }]);
    vi.spyOn(api, "asanaProjects").mockResolvedValue([{ id: "pr_1", name: "Bugs" }]);
    vi.spyOn(api, "asanaSections").mockResolvedValue([{ id: "sec_1", name: "Inbox" }]);

    const asanaHost = document.body.appendChild(document.createElement("div"));
    const asanaRoot = createRoot(asanaHost);
    roots.push(asanaRoot);
    await act(async () => {
      asanaRoot.render(
        <MemoryRouter>
          <AsanaDestination projectId="p1" projectName="Acme" teamId="t1" teamName="Acme" />
        </MemoryRouter>,
      );
      await new Promise((done) => setTimeout(done, 0));
    });

    expect(asanaHost.textContent).toContain("Asana didn't let Tellfix add the webhook");
    expect(asanaHost.querySelector('[role="alert"]')).toBeNull();
  });
});
