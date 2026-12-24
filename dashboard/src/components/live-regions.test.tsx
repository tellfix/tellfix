import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CapturedMetadata, Issue } from "@tellfix/shared";

import { rememberShare } from "../lib/ai-handoff";
import { api } from "../lib/api";
import { Tokens } from "../pages/Tokens";
import { AzureDevopsDestination } from "./AzureDevopsDestination";
import { BulkBar } from "./BulkBar";
import { ConfirmDialog } from "./ConfirmDialog";
import { ConsentActions } from "./ConsentPage";
import { DomainsEditor } from "./DomainsEditor";
import { IntercomDestination } from "./IntercomDestination";
import { IssuePropertiesCard } from "./IssuePropertiesCard";
import { ReporterCard } from "./IssueReporter";
import { IssueTrail } from "./IssueTrail";
import { ProjectTagsSettings } from "./ProjectTagsSettings";
import { ShareLinkPopover } from "./ShareLinkPopover";
import { SlackDestination } from "./SlackDestination";
import { TrelloDestination } from "./TrelloDestination";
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

function setInputValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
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
});
