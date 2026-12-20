import { describe, expect, it } from "vitest";

import { DESTINATION_PROVIDERS } from "./destinations";
import { OVERAGE_CENTS_PER_TICKET, PLAN_OPTIONS, annualSavingsPercent, displayPriceCents, formatUsd } from "./plans";

const pro = PLAN_OPTIONS.find((p) => p.id === "pro")!;

describe("plan catalogue", () => {
  // These must not drift from the pricing page on tellfix.app or the Dodo
  // products. A visitor who sees $19 on the site and $29 at checkout is a
  // refund, so pin them here too.
  it("prices Pro at $19/mo and $190/yr", () => {
    expect(pro.monthlyCents).toBe(1_900);
    expect(pro.annualCents).toBe(19_000);
  });

  it("offers one plan for launch, as the marketing page does", () => {
    expect(PLAN_OPTIONS.map((p) => p.id)).toEqual(["pro"]);
  });

  it("carries the ticket allowance the backend enforces", () => {
    expect(pro.ticketsPerMonth).toBe(1_000);
  });

  it("features exactly one plan", () => {
    expect(PLAN_OPTIONS.filter((p) => p.featured)).toHaveLength(1);
  });

  it("names every tool a report can be sent to, and claims two-way sync only for the trackers that have it", () => {
    const synced = pro.features.find((f) => f.endsWith("(two-way status sync)"))!;
    const others = pro.features[pro.features.indexOf(synced) + 1]!;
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
      expect(synced, tracker).toContain(tracker);
    }
    for (const tool of ["Slack", "Microsoft Teams", "Discord", "Webhooks"]) {
      expect(synced, tool).not.toContain(tool);
      expect(others, tool).toContain(tool);
    }
    // A tool added to the destination picker shows up in the plan without a copy edit.
    for (const { name } of DESTINATION_PROVIDERS) {
      expect(`${synced}\n${others}`, name).toContain(name);
    }
  });
});

describe("displayPriceCents", () => {
  it("quotes annual per month", () => {
    expect(displayPriceCents(pro, "annual")).toBe(1_583);
  });

  it("quotes monthly as-is", () => {
    expect(displayPriceCents(pro, "monthly")).toBe(1_900);
  });
});

describe("annualSavingsPercent", () => {
  it("is 17% on Pro ($190 against 12 x $19)", () => {
    expect(annualSavingsPercent(pro)).toBe(17);
  });
});

describe("formatUsd", () => {
  it("drops cents on whole dollars", () => {
    expect(formatUsd(1_900)).toBe("$19");
  });

  it("keeps them on part dollars and below a dollar", () => {
    expect(formatUsd(1_583)).toBe("$15.83");
    expect(formatUsd(OVERAGE_CENTS_PER_TICKET)).toBe("$0.05");
  });
});
