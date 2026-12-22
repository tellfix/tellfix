import { describe, expect, it } from "vitest";

import { DESTINATION_PROVIDERS } from "./destinations";
import { PLAN_OPTIONS, annualSavingsPercent, displayPriceCents, formatUsd, planOption } from "./plans";

const byId = (id: string) => PLAN_OPTIONS.find((p) => p.id === id)!;

describe("plan catalogue", () => {
  // From @tellfix/pricing, the catalogue the marketing page and the backend
  // read too. Pinned here as well: $19 on the site and $29 at checkout would
  // be a complaint.
  it("sells Starter, Team and Agency at $19, $49 and $99 a month", () => {
    expect(PLAN_OPTIONS.map((p) => [p.id, p.monthlyCents, p.annualCents])).toEqual([
      ["starter", 1_900, 19_000],
      ["team", 4_900, 49_000],
      ["agency", 9_900, 99_000],
    ]);
  });

  it("never sells the Founding plan again, but still names it", () => {
    expect(PLAN_OPTIONS.map((p) => p.id)).not.toContain("pro");
    expect(planOption("pro")?.name).toBe("Founding");
    expect(planOption("pro")?.projectLimit).toBeNull();
  });

  it("features exactly one plan: Team", () => {
    expect(PLAN_OPTIONS.filter((p) => p.featured).map((p) => p.id)).toEqual(["team"]);
  });

  it("offers removable and custom widget branding", () => {
    expect(byId("team").branding).toBe("removable");
    expect(byId("agency").branding).toBe("white-label");
  });

  it("names every tool a report can be sent to, and claims two-way sync only for the trackers that have it", () => {
    for (const plan of PLAN_OPTIONS) {
      const synced = plan.features.find((f) => f.endsWith("(two-way status sync)"));
      expect(synced, plan.id).toBeDefined();
      const syncedIndex = synced ? plan.features.indexOf(synced) : -1;
      const others = plan.features[syncedIndex + 1];
      expect(others, plan.id).toBeDefined();
      for (const tracker of [
        "GitHub Issues",
        "Azure DevOps",
        "GitLab",
        "Jira",
        "Linear",
        "Shortcut",
        "ClickUp",
        "Trello",
        "Asana",
        "Zendesk",
        "Intercom",
        "Notion",
        "Monday.com",
        "Basecamp",
        "Wrike",
        "Teamwork",
      ]) {
        expect(synced, `${plan.id}: ${tracker}`).toContain(tracker);
      }
      for (const tool of ["Slack", "Microsoft Teams", "Discord", "Webhooks"]) {
        expect(synced, `${plan.id}: ${tool}`).not.toContain(tool);
        expect(others, `${plan.id}: ${tool}`).toContain(tool);
      }
      // A tool added to the destination picker shows up in the plan without a copy edit.
      for (const { name } of DESTINATION_PROVIDERS) {
        expect(`${synced}\n${others}`, `${plan.id}: ${name}`).toContain(name);
      }
    }
  });
});

describe("displayPriceCents", () => {
  it("quotes annual per month", () => {
    expect(displayPriceCents(byId("starter"), "annual")).toBe(1_583);
  });

  it("quotes monthly as-is", () => {
    expect(displayPriceCents(byId("team"), "monthly")).toBe(4_900);
  });
});

describe("annualSavingsPercent", () => {
  it("is 17% on every tier (two months free)", () => {
    for (const plan of PLAN_OPTIONS) expect(annualSavingsPercent(plan)).toBe(17);
  });
});

describe("formatUsd", () => {
  it("drops cents on whole dollars", () => {
    expect(formatUsd(1_900)).toBe("$19");
  });

  it("keeps them on part dollars and below a dollar", () => {
    expect(formatUsd(1_583)).toBe("$15.83");
    expect(formatUsd(byId("agency").overageCentsPerReport ?? 0)).toBe("$0.03");
  });
});
