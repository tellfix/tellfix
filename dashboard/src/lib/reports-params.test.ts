import { describe, expect, it } from "vitest";

import { parseHide, parseReportsParams, priorityFilterLabel, updateReportsParams } from "./reports-params";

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
});
