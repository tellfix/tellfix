import { describe, expect, it } from "vitest";

import { closeReasonForResolution, jiraFieldValue, jiraRedirectUri, jiraWebhookUrl } from "./jira.ts";
import { jiraSide } from "./jira-sync.ts";

describe("Jira's status as a report's", () => {
  it("reads done by category and a few resolutions as reasons to close", () => {
    const closed = (closeReason: string) => ({ done: true, patch: { status: "closed", closeReason } });
    expect(jiraSide({ category: "done", resolution: "Done" })).toEqual({ done: true });
    expect(jiraSide({ category: "done", resolution: "Won’t Do" })).toEqual(closed("wont_fix"));
    expect(jiraSide({ category: "done", resolution: "won't fix" })).toEqual(closed("wont_fix"));
    expect(jiraSide({ category: "done", resolution: "Duplicate" })).toEqual(closed("duplicate"));
    expect(jiraSide({ category: "done", resolution: "Cannot Reproduce" })).toEqual(closed("not_reproducible"));
    expect(jiraSide({ category: "indeterminate", resolution: "Duplicate" })).toEqual({ done: false });
    expect(closeReasonForResolution(undefined)).toBeUndefined();
  });
});

describe("jira settings", () => {
  it("names the callback and webhook addresses under the public URL", () => {
    expect(jiraRedirectUri("https://app.tellfix.app")).toBe("https://app.tellfix.app/api/integrations/jira/callback");
    expect(jiraWebhookUrl("https://app.tellfix.app")).toBe("https://app.tellfix.app/webhooks/jira");
  });

  it("sends each kind of required field the way Jira takes it", () => {
    const f = { id: "customfield_1", name: "X" };
    expect(jiraFieldValue({ ...f, kind: "text", value: "abc" })).toBe("abc");
    expect(jiraFieldValue({ ...f, kind: "number", value: "3.5" })).toBe(3.5);
    expect(jiraFieldValue({ ...f, kind: "option", value: "100" })).toEqual({ id: "100" });
    expect(jiraFieldValue({ ...f, kind: "options", value: "100" })).toEqual([{ id: "100" }]);
  });
});
