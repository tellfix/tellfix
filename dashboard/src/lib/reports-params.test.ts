import { describe, expect, it } from "vitest";

import {
  parseHide,
  parseReportsParams,
  parseSavedViewFilters,
  priorityFilterLabel,
  reportsStateMatchesFilters,
  savedViewFiltersFromState,
  savedViewFiltersToSearchParams,
  updateReportsParams,
} from "./reports-params";

describe("reports-params", () => {
  it("parses valid URL params and ignores unknown tokens", () => {
    const parsed = parseReportsParams(
      new URLSearchParams(
        "tab=open&filter=errors&priority=high,urgent,bogus&sort=priority&q=checkout&hide=p2,p3&assignee=u1&tag=tag_checkout&unresolved=1",
      ),
    );
    expect(parsed.tab).toBe("open");
    expect(parsed.filter).toBe("errors");
    expect([...parsed.priorities]).toEqual(["high", "urgent"]);
    expect(parsed.sort).toBe("priority");
    expect(parsed.q).toBe("checkout");
    expect([...parsed.hide]).toEqual(["p2", "p3"]);
    expect(parsed.assignee).toBe("u1");
    expect(parsed.tag).toBe("tag_checkout");
    expect(parsed.unresolved).toBe(true);

    const invalid = parseReportsParams(
      new URLSearchParams("tab=bad&filter=bad&priority=bad&sort=bad&assignee=all&tag=%20&unresolved=0"),
    );
    expect(invalid.tab).toBeNull();
    expect(invalid.filter).toBe("all");
    expect(invalid.priorities.size).toBe(0);
    expect(invalid.sort).toBe("newest");
    expect(invalid.q).toBe("");
    expect(invalid.hide.size).toBe(0);
    expect(invalid.assignee).toBe("all");
    expect(invalid.tag).toBe("all");
    expect(invalid.unresolved).toBe(false);
  });

  it("accepts unresolved=true as well as unresolved=1 and defaults to false", () => {
    expect(parseReportsParams(new URLSearchParams("unresolved=true")).unresolved).toBe(true);
    expect(parseReportsParams(new URLSearchParams("unresolved=1")).unresolved).toBe(true);
    expect(parseReportsParams(new URLSearchParams("unresolved=false")).unresolved).toBe(false);
    expect(parseReportsParams(new URLSearchParams("")).unresolved).toBe(false);
  });

  it("keeps the Failed delivery filter in the URL", () => {
    expect(parseReportsParams(new URLSearchParams("filter=failed_delivery")).filter).toBe("failed_delivery");
    expect(updateReportsParams(new URLSearchParams(), { filter: "failed_delivery" }).toString()).toBe(
      "filter=failed_delivery",
    );
  });

  it("serializes active filters in canonical order and omits default values", () => {
    let params = new URLSearchParams();
    params = updateReportsParams(params, {
      tab: "open",
      filter: "errors",
      priorities: new Set(["low", "urgent"]),
      sort: "priority",
      q: "checkout",
      hide: new Set(["p2"]),
      assignee: "u1",
      tag: "tag_checkout",
      unresolved: true,
    });
    expect(params.toString()).toBe(
      "tab=open&filter=errors&priority=urgent%2Clow&sort=priority&q=checkout&hide=p2&assignee=u1&tag=tag_checkout&unresolved=1",
    );

    params = updateReportsParams(params, {
      tab: null,
      filter: "all",
      priorities: new Set(),
      sort: "newest",
      q: "",
      hide: new Set(),
      assignee: "all",
      tag: "all",
      unresolved: false,
    });
    expect(params.toString()).toBe("");
  });

  it("formats compact priority trigger labels", () => {
    expect(priorityFilterLabel(new Set())).toBe("Priority");
    expect(priorityFilterLabel(new Set(["urgent"]))).toBe("Priority: Urgent");
    expect(priorityFilterLabel(new Set(["high", "urgent"]))).toBe("Priority: Urgent, High");
    expect(priorityFilterLabel(new Set(["urgent", "high", "low"]))).toBe("Priority: 3 selected");
  });

  it("drops stale or unknown project IDs when parseHide receives validIds", () => {
    const valid = new Set(["p1", "p2"]);
    expect([...parseHide("p1,stale,p2, ", valid)]).toEqual(["p1", "p2"]);
    expect([...parseHide("stale_only", valid)]).toEqual([]);
  });

  it("round-trips all 9 ReportsQueryState fields through SavedViewFilters and URLSearchParams", () => {
    const state = {
      tab: "open" as const,
      filter: "errors" as const,
      priorities: new Set(["low", "urgent"] as const),
      sort: "priority" as const,
      q: "checkout",
      hide: new Set(["p3", "p1"]),
      assignee: "u1",
      tag: "tag_checkout",
      unresolved: true,
    };
    const filters = savedViewFiltersFromState(state);
    expect(filters).toEqual({
      tab: "open",
      filter: "errors",
      priorities: ["urgent", "low"],
      sort: "priority",
      q: "checkout",
      hide: ["p1", "p3"],
      assignee: "u1",
      tag: "tag_checkout",
      unresolved: true,
    });

    const params = savedViewFiltersToSearchParams(filters, "view_123");
    expect(params.get("view")).toBe("view_123");
    const parsed = parseReportsParams(params);
    expect(reportsStateMatchesFilters(parsed, filters)).toBe(true);
    expect(reportsStateMatchesFilters({ ...parsed, sort: "newest" }, filters)).toBe(false);
  });

  it("omits default values in savedViewFiltersFromState and falls back cleanly on unknown tokens", () => {
    const defaults = parseReportsParams(new URLSearchParams(""));
    expect(savedViewFiltersFromState(defaults)).toEqual({});

    const parsed = parseSavedViewFilters({
      tab: "inbox",
      filter: "errors",
      priorities: ["urgent"],
      sort: "priority",
      q: "crash",
      hide: ["p1", "p_deleted"],
      assignee: "u_removed",
      tag: "tag_deleted",
      unresolved: true,
    });
    expect(parsed.tab).toBe("inbox");
    expect(parsed.filter).toBe("errors");
    expect([...parsed.priorities]).toEqual(["urgent"]);
    expect(parsed.sort).toBe("priority");
    expect(parsed.q).toBe("crash");
    expect([...parsed.hide]).toEqual(["p1", "p_deleted"]);
    expect(parsed.assignee).toBe("u_removed");
    expect(parsed.tag).toBe("tag_deleted");
    expect(parsed.unresolved).toBe(true);

    // Filtering out deleted projects during comparison prevents false Modified indicators
    const liveState = { ...parsed, hide: new Set(["p1"]) };
    expect(
      reportsStateMatchesFilters(liveState, savedViewFiltersFromState(parsed), {
        isAllProjects: true,
        validProjectIds: new Set(["p1", "p2"]),
      }),
    ).toBe(true);
  });
});
