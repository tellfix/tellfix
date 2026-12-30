import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectDestination, ProjectTag, TeamMember, TriageRule } from "@tellfix/shared";

const listTriageRulesMock = vi.fn();
const createTriageRuleMock = vi.fn();
const updateTriageRuleMock = vi.fn();
const deleteTriageRuleMock = vi.fn();
const reorderTriageRulesMock = vi.fn();
const listMembersMock = vi.fn();
const listProjectTagsMock = vi.fn();
const listDestinationsMock = vi.fn();

vi.mock("../lib/api", () => ({
  api: {
    listTriageRules: (...args: unknown[]) => listTriageRulesMock(...args),
    createTriageRule: (...args: unknown[]) => createTriageRuleMock(...args),
    updateTriageRule: (...args: unknown[]) => updateTriageRuleMock(...args),
    deleteTriageRule: (...args: unknown[]) => deleteTriageRuleMock(...args),
    reorderTriageRules: (...args: unknown[]) => reorderTriageRulesMock(...args),
    listMembers: (...args: unknown[]) => listMembersMock(...args),
    listProjectTags: (...args: unknown[]) => listProjectTagsMock(...args),
    listDestinations: (...args: unknown[]) => listDestinationsMock(...args),
  },
  isAuthRedirect: () => false,
}));

import { ConfirmProvider } from "./ConfirmProvider";
import { TriageRulesSettings } from "./TriageRulesSettings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

const SAMPLE_MEMBERS: TeamMember[] = [
  {
    userId: "u1",
    email: "maya@acme.dev",
    name: "Maya Lin",
    image: null,
    role: "owner",
    joinedAt: "2026-01-01T00:00:00Z",
  },
  {
    userId: "u2",
    email: "sam@acme.dev",
    name: "Sam Patel",
    image: null,
    role: "member",
    joinedAt: "2026-01-01T00:00:00Z",
  },
];

const SAMPLE_TAGS: ProjectTag[] = [
  { id: "t1", projectId: "p1", name: "Feature", slug: "feature", createdAt: "2026-01-01T00:00:00Z" },
  {
    id: "t2",
    projectId: "p1",
    name: "Checkout",
    slug: "checkout",
    createdAt: "2026-01-01T00:00:00Z",
  },
];

const SAMPLE_DESTINATIONS: ProjectDestination[] = [
  {
    id: "d1",
    projectId: "p1",
    connectionId: "c1",
    provider: "github",
    config: { owner: "acme", repo: "web", labels: [] },
    enabled: true,
    label: "acme/web",
    createdAt: "2026-01-01T00:00:00Z",
  },
];

const SAMPLE_RULES: TriageRule[] = [
  {
    id: "r1",
    projectId: "p1",
    name: "Keep feature requests in Tellfix",
    enabled: true,
    position: 0,
    conditions: [{ field: "kind", operator: "is", value: "feature" }],
    actions: { tagIds: ["t1"] },
    delivery: { mode: "suppress" },
    stopOnMatch: false,
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
  },
  {
    id: "r2",
    projectId: "p1",
    name: "Mobile crashes urgent",
    enabled: true,
    position: 1,
    conditions: [
      { field: "platform", operator: "is", value: "ios" },
      { field: "console_errors", operator: "present" },
    ],
    actions: { priority: "urgent", assigneeId: "u2" },
    delivery: { mode: "only", destinationIds: ["d1"] },
    stopOnMatch: true,
    createdAt: "2026-04-02T00:00:00Z",
    updatedAt: "2026-04-02T00:00:00Z",
  },
];

function setupMocks(rules: TriageRule[] = SAMPLE_RULES) {
  listTriageRulesMock.mockResolvedValue(rules);
  listMembersMock.mockResolvedValue(SAMPLE_MEMBERS);
  listProjectTagsMock.mockResolvedValue(SAMPLE_TAGS);
  listDestinationsMock.mockResolvedValue(SAMPLE_DESTINATIONS);
}

async function mount(node: ReactElement) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  await act(async () => {
    root.render(<ConfirmProvider>{node}</ConfirmProvider>);
  });
  return host;
}

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("TriageRulesSettings", () => {
  it("renders ordered rules with human-readable summaries and lets admins toggle and reorder", async () => {
    setupMocks();
    updateTriageRuleMock.mockResolvedValue({ ...SAMPLE_RULES[0], enabled: false });
    reorderTriageRulesMock.mockResolvedValue([
      { ...SAMPLE_RULES[1], position: 0 },
      { ...SAMPLE_RULES[0], position: 1 },
    ]);

    const host = await mount(
      <TriageRulesSettings projectId="p1" teamId="team1" canManage integrationsEnabled collaborationEnabled />,
    );

    expect(host.textContent).toContain("Keep feature requests in Tellfix");
    expect(host.textContent).toContain('IF Kind is Feature -> Tag "Feature", Skip automatic delivery.');
    expect(host.textContent).toContain("Mobile crashes urgent");
    expect(host.textContent).toContain(
      "IF Platform is iOS and Console errors present -> Priority Urgent, Assign to Sam Patel, Send to GitHub (acme/web).",
    );

    // Toggle first rule off
    const toggleBtn = host.querySelector(
      'button[aria-label="Enable Keep feature requests in Tellfix"]',
    ) as HTMLButtonElement;
    expect(toggleBtn).not.toBeNull();
    await act(async () => {
      toggleBtn.click();
    });
    expect(updateTriageRuleMock).toHaveBeenCalledWith("p1", "r1", { enabled: false });

    // Move second rule up
    const moveUpBtn = host.querySelector('button[aria-label="Move Mobile crashes urgent up"]') as HTMLButtonElement;
    expect(moveUpBtn).not.toBeNull();
    await act(async () => {
      moveUpBtn.click();
    });
    expect(reorderTriageRulesMock).toHaveBeenCalledWith("p1", { ruleIds: ["r2", "r1"] });
  });

  it("opens the inline rule editor and validates empty effects before submitting", async () => {
    setupMocks([]);
    const host = await mount(
      <TriageRulesSettings projectId="p1" teamId="team1" canManage integrationsEnabled collaborationEnabled />,
    );

    const addBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Add rule"));
    expect(addBtn).toBeDefined();
    await act(async () => {
      addBtn!.click();
    });

    expect(host.textContent).toContain("New rule");
    const nameInput = host.querySelector('input[placeholder="Checkout bugs to Payments"]') as HTMLInputElement;
    expect(nameInput).not.toBeNull();

    // Submit with no name shows validation banner
    const saveBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save rule");
    await act(async () => {
      saveBtn!.click();
    });
    expect(host.textContent).toContain("Enter a name for this rule.");
    expect(createTriageRuleMock).not.toHaveBeenCalled();
  });

  it("shows read-only rules without mutation controls for non-admin members", async () => {
    setupMocks();
    const host = await mount(
      <TriageRulesSettings projectId="p1" teamId="team1" canManage={false} integrationsEnabled collaborationEnabled />,
    );

    expect(host.textContent).toContain("Team admins manage automations.");
    expect(host.textContent).toContain("Keep feature requests in Tellfix");
    expect([...host.querySelectorAll("button")].some((b) => b.textContent?.includes("Add rule"))).toBe(false);
    expect(host.querySelector('button[aria-label="Edit Keep feature requests in Tellfix"]')).toBeNull();
    expect(host.querySelector('button[aria-label="Delete Keep feature requests in Tellfix"]')).toBeNull();

    const toggleBtn = host.querySelector(
      'button[aria-label="Enable Keep feature requests in Tellfix"]',
    ) as HTMLButtonElement;
    expect(toggleBtn.disabled).toBe(true);
  });

  it("drops a deleted member, tag and destination when a rule is edited, so it can be saved", async () => {
    setupMocks([
      {
        ...SAMPLE_RULES[1]!,
        actions: { priority: "urgent", assigneeId: "gone", tagIds: ["t2", "gone"] },
        delivery: { mode: "only", destinationIds: ["gone", "d1"] },
      },
    ]);
    updateTriageRuleMock.mockImplementation((_p, _id, body) => Promise.resolve({ ...SAMPLE_RULES[1], ...body }));
    const host = await mount(
      <TriageRulesSettings projectId="p1" teamId="team1" canManage integrationsEnabled collaborationEnabled />,
    );
    expect(host.textContent).toContain("Send to deleted destination, GitHub (acme/web)");

    await act(async () => {
      (host.querySelector('button[aria-label="Edit Mobile crashes urgent"]') as HTMLButtonElement).click();
    });
    expect(document.activeElement).toBe(host.querySelector('input[placeholder="Checkout bugs to Payments"]'));
    await act(async () => {
      [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save rule")!.click();
    });
    expect(updateTriageRuleMock).toHaveBeenCalledWith(
      "p1",
      "r2",
      expect.objectContaining({
        actions: { assigneeId: null, priority: "urgent", tagIds: ["t2"] },
        delivery: { mode: "only", destinationIds: ["d1"] },
      }),
    );
  });

  it("offers a retry when the destinations fail to load, rather than calling them deleted", async () => {
    setupMocks();
    listDestinationsMock.mockRejectedValue(new Error("Server unavailable"));
    const host = await mount(
      <TriageRulesSettings projectId="p1" teamId="team1" canManage integrationsEnabled collaborationEnabled />,
    );
    expect(host.textContent).toContain("Server unavailable");
    expect(host.textContent).not.toContain("deleted destination");
  });

  it("saves quick moves one at a time, ending on the newest order", async () => {
    const third = { ...SAMPLE_RULES[0]!, id: "r3", name: "Third", position: 2 };
    setupMocks([...SAMPLE_RULES, third]);
    const finish: Array<() => void> = [];
    reorderTriageRulesMock.mockImplementation(() => new Promise<void>((resolve) => finish.push(resolve)));
    const host = await mount(
      <TriageRulesSettings projectId="p1" teamId="team1" canManage integrationsEnabled collaborationEnabled />,
    );
    const up = async () =>
      act(async () => {
        (host.querySelector('button[aria-label="Move Third up"]') as HTMLButtonElement).click();
      });
    await up();
    await up();
    expect(reorderTriageRulesMock.mock.calls).toEqual([["p1", { ruleIds: ["r1", "r3", "r2"] }]]);
    await act(async () => finish[0]!());
    expect(reorderTriageRulesMock.mock.calls[1]).toEqual(["p1", { ruleIds: ["r3", "r1", "r2"] }]);
    await act(async () => finish[1]!());
    expect(host.querySelector("ol")?.textContent?.indexOf("Third")).toBeLessThan(
      host.querySelector("ol")!.textContent!.indexOf("Keep feature requests"),
    );
  });

  it("goes back to the server's order when a move fails", async () => {
    setupMocks();
    reorderTriageRulesMock.mockRejectedValue(new Error("Could not reorder"));
    const host = await mount(
      <TriageRulesSettings projectId="p1" teamId="team1" canManage integrationsEnabled collaborationEnabled />,
    );
    await act(async () => {
      (host.querySelector('button[aria-label="Move Mobile crashes urgent up"]') as HTMLButtonElement).click();
    });
    expect(host.textContent).toContain("Could not reorder");
    expect(listTriageRulesMock).toHaveBeenCalledTimes(2);
    const list = host.querySelector("ol")!.textContent!;
    expect(list.indexOf("Keep feature requests")).toBeLessThan(list.indexOf("Mobile crashes urgent"));
  });
});
