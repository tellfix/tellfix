import { describe, expect, it } from "vitest";
import type { Delivery, ProjectDestination, ShortcutWorkflow } from "@tellfix/shared";

import {
  autoPauseNotice,
  bugVisibilityWarning,
  CLICKUP_INSTALL_NOTICE,
  TRELLO_INSTALL_NOTICE,
  ASANA_INSTALL_NOTICE,
  MONDAY_INSTALL_NOTICE,
  BASECAMP_INSTALL_NOTICE,
  WRIKE_INSTALL_NOTICE,
  TEAMWORK_INSTALL_NOTICE,
  teamworkFeatureTasklist,
  teamworkInstallResult,
  wrikeFeatureFolder,
  wrikeFolderLabel,
  wrikeInstallResult,
  basecampFeatureTodolist,
  basecampInstallResult,
  NOTION_INSTALL_NOTICE,
  notionInstallResult,
  notionSuggestedMapping,
  asanaFeatureSection,
  asanaInstallResult,
  mondayFeatureGroup,
  mondayInstallResult,
  mondaySuggestedStatus,
  INTERCOM_INSTALL_NOTICE,
  intercomInstallResult,
  ZENDESK_INSTALL_NOTICE,
  zendeskInstallResult,
  zendeskSubdomain,
  zendeskTags,
  trelloDoneList,
  trelloInstallResult,
  trelloLabelName,
  clickupDoneStatus,
  clickupInstallResult,
  clickupListLabel,
  defaultBugType,
  defaultFeatureType,
  deliveryLabel,
  gitlabCanSync,
  gitlabInstallResult,
  gitlabProjectLabel,
  disconnectConfirmationText,
  installResult,
  iterationInput,
  jiraFieldValues,
  jiraInstallResult,
  jiraLabelsHaveSpaces,
  defaultJiraBugType,
  defaultJiraFeatureType,
  missingJiraFields,
  parseJiraLabels,
  labelNamed,
  labelSummary,
  pickableLabels,
  linearIdentifier,
  linearInstallResult,
  linearOptions,
  parseLabels,
  isDeliveryInFlight,
  pickConnectionId,
  providerList,
  removeChatDestinationConfirmationText,
  removeWebhookConfirmationText,
  shortcutDoneState,
  shortcutStartState,
  shortcutTeamsFor,
  slackChannelOptions,
  slackInstallResult,
  stopSendingConfirmationText,
  syncsStatus,
  unsentDestinations,
  webhookEventsOf,
} from "./integrations";
import { ApiError } from "./api";

const base: Delivery = {
  id: "d1",
  issueId: "i1",
  provider: "github",
  status: "sent",
  attempts: 1,
  createdAt: "2026-10-11T00:00:00.000Z",
  updatedAt: "2026-10-11T00:00:00.000Z",
};

describe("unsentDestinations", () => {
  const dest = (id: string, provider: ProjectDestination["provider"], config: unknown = {}) =>
    ({
      id,
      projectId: "p1",
      connectionId: `c-${id}`,
      provider,
      config,
      enabled: true,
      createdAt: "",
    }) as ProjectDestination;
  const github = dest("gh", "github");
  const slack = dest("sl", "slack");
  const hookA = dest("wa", "webhook", { url: "https://a.example", events: ["issue.created"] });
  const hookB = dest("wb", "webhook", { url: "https://b.example" });
  const statusOnly = dest("ws", "webhook", { url: "https://s.example", events: ["issue.status_changed"] });

  it("offers every destination when the report went nowhere yet", () => {
    expect(unsentDestinations([github, slack], []).map((d) => d.id)).toEqual(["gh", "sl"]);
  });

  it("leaves out destinations with a sent, failed or pending delivery, matched by destination", () => {
    expect(
      unsentDestinations([github, slack, hookA, hookB], [{ destinationId: "sl" }, { destinationId: "wa" }]).map(
        (d) => d.id,
      ),
    ).toEqual(["gh", "wb"]);
  });

  it("still offers a destination when the delivery of its provider went to one since removed", () => {
    expect(unsentDestinations([github], [{ destinationId: undefined }]).map((d) => d.id)).toEqual(["gh"]);
  });

  it("never offers a webhook that only takes status changes", () => {
    expect(unsentDestinations([statusOnly, hookB], []).map((d) => d.id)).toEqual(["wb"]);
  });
});

describe("deliveryLabel", () => {
  it("links a sent delivery by issue number", () => {
    expect(deliveryLabel({ ...base, externalId: "42", url: "https://github.com/a/b/issues/42" })).toEqual({
      text: "GitHub #42",
      tone: "ok",
      href: "https://github.com/a/b/issues/42",
    });
  });

  it("shows only a GitLab issue's number from its key", () => {
    const url = "https://git.acme.com:8443/acme/web/-/issues/12";
    expect(deliveryLabel({ ...base, provider: "gitlab", externalId: "git.acme.com:8443:7:12", url })).toEqual({
      text: "GitLab #12",
      tone: "ok",
      href: url,
    });
  });

  it("shows the error for a failed delivery", () => {
    expect(deliveryLabel({ ...base, status: "failed", error: "Not Found" })).toEqual({
      text: "GitHub: Not Found",
      tone: "error",
    });
    expect(deliveryLabel({ ...base, status: "failed" }).text).toBe("GitHub: delivery failed");
  });

  it("says when a failed delivery will be tried again on its own", () => {
    const now = new Date("2026-10-11T00:00:00.000Z");
    const retrying = { ...base, status: "failed" as const, error: "HTTP 502" };
    expect(deliveryLabel({ ...retrying, nextAttemptAt: "2026-10-11T00:04:40.000Z" }, undefined, now)).toEqual({
      text: "GitHub: HTTP 502. Trying again in 5 min.",
      tone: "error",
    });
    expect(deliveryLabel({ ...retrying, nextAttemptAt: "2026-10-11T00:00:20.000Z" }, undefined, now).text).toBe(
      "GitHub: HTTP 502. Trying again in under a minute.",
    );
    expect(deliveryLabel({ ...retrying, nextAttemptAt: "2026-10-11T05:10:00.000Z" }, undefined, now).text).toBe(
      "GitHub: HTTP 502. Trying again in 5 h.",
    );
  });

  it("says how many tries a delivery that failed for good took", () => {
    expect(deliveryLabel({ ...base, status: "failed", error: "HTTP 502", attempts: 7 }).text).toBe(
      "GitHub failed after 7 tries: HTTP 502",
    );
  });

  it("links a Discord message, and says a Teams post was sent (Workflows keeps no link)", () => {
    expect(deliveryLabel({ ...base, provider: "teams", externalId: "teams_1" })).toEqual({
      text: "Sent to Microsoft Teams",
      tone: "ok",
    });
    expect(
      deliveryLabel({ ...base, provider: "discord", externalId: "1", url: "https://discord.com/channels/1/2/3" }),
    ).toEqual({
      text: "Discord message",
      tone: "ok",
      href: "https://discord.com/channels/1/2/3",
    });
  });

  it("says a webhook delivery was sent, with nothing to link to", () => {
    expect(deliveryLabel({ ...base, provider: "webhook", externalId: "msg_1" })).toEqual({
      text: "Sent to webhook",
      tone: "ok",
    });
    expect(
      deliveryLabel({ ...base, provider: "webhook", status: "failed", error: "The webhook answered HTTP 404" }).text,
    ).toBe("Webhook: The webhook answered HTTP 404");
  });

  it("names the webhook endpoint, of a project's several", () => {
    const hook = { ...base, provider: "webhook" as const, externalId: "msg_1" };
    expect(deliveryLabel(hook, "hooks.zapier.com/…cdef").text).toBe("Sent to webhook hooks.zapier.com/…cdef");
    expect(deliveryLabel({ ...hook, status: "failed", error: "HTTP 500" }, "n8n.example.com").text).toBe(
      "Webhook n8n.example.com: HTTP 500",
    );
  });

  it("names Azure DevOps work items by id", () => {
    expect(
      deliveryLabel({
        ...base,
        provider: "azure-devops",
        externalId: "4821",
        url: "https://dev.azure.com/a/p/_workitems/edit/4821",
      }),
    ).toEqual({ text: "Azure DevOps #4821", tone: "ok", href: "https://dev.azure.com/a/p/_workitems/edit/4821" });
  });

  it("links a Slack message without its id, which is a channel and a timestamp", () => {
    const url = "https://acme.slack.com/archives/C0BUGS/p1764547200000101";
    expect(deliveryLabel({ ...base, provider: "slack", externalId: "C0BUGS/1764547200.000101", url })).toEqual({
      text: "Slack message",
      tone: "ok",
      href: url,
    });
    expect(
      deliveryLabel({ ...base, provider: "slack", status: "failed", error: "That Slack channel is archived" }).text,
    ).toBe("Slack: That Slack channel is archived");
    expect(deliveryLabel({ ...base, provider: "slack", status: "pending" }).text).toBe("Sending to Slack…");
  });

  it("names Shortcut stories by id", () => {
    expect(
      deliveryLabel({
        ...base,
        provider: "shortcut",
        externalId: "128",
        url: "https://app.shortcut.com/acme/story/128",
      }),
    ).toEqual({ text: "Shortcut #128", tone: "ok", href: "https://app.shortcut.com/acme/story/128" });
  });

  it("says a report was sent to ClickUp, linking the task", () => {
    expect(
      deliveryLabel({ ...base, provider: "clickup", externalId: "86abc", url: "https://app.clickup.com/t/86abc" }),
    ).toEqual({ text: "Sent to ClickUp", tone: "ok", href: "https://app.clickup.com/t/86abc" });
  });

  it("marks a pending delivery as in progress", () => {
    expect(deliveryLabel({ ...base, status: "pending" })).toEqual({
      text: "Sending to GitHub…",
      tone: "muted",
    });
  });
});

describe("installResult", () => {
  it("reads only the two values the backend sends", () => {
    expect(installResult(new URLSearchParams("github=connected"))).toBe("connected");
    expect(installResult(new URLSearchParams("github=error"))).toBe("error");
    expect(installResult(new URLSearchParams("github=other"))).toBeNull();
    expect(installResult(new URLSearchParams(""))).toBeNull();
  });
});

describe("providerList", () => {
  it("reads as a sentence for one, two and three tools", () => {
    expect(providerList(["slack"])).toBe("Slack");
    expect(providerList(["github", "slack"])).toBe("GitHub and Slack");
    expect(providerList(["github", "azure-devops", "slack"])).toBe("GitHub, Azure DevOps and Slack");
    expect(providerList([])).toBe("");
  });
});

describe("slackInstallResult", () => {
  it("reads only the values the backend sends", () => {
    for (const v of ["connected", "cancelled", "org_install", "error"]) {
      expect(slackInstallResult(new URLSearchParams(`slack=${v}`))).toBe(v);
    }
    expect(slackInstallResult(new URLSearchParams("slack=other"))).toBeNull();
    expect(slackInstallResult(new URLSearchParams("github=connected"))).toBeNull();
  });
});

describe("slackChannelOptions", () => {
  const channels = [
    { id: "C0BUGS", name: "bugs", private: false, member: false },
    { id: "G0TRIAGE", name: "triage", private: true, member: true },
  ];

  it("names each channel, and says which are private", () => {
    expect(slackChannelOptions(channels, [])).toEqual([
      { value: "C0BUGS", label: "#bugs" },
      { value: "G0TRIAGE", label: "#triage (private)" },
    ]);
  });

  it("keeps a saved channel the listing left out, once", () => {
    const gone = { id: "C0GONE", name: "old-feedback" };
    expect(slackChannelOptions(channels, [{ id: "C0BUGS", name: "bugs-renamed" }, gone, gone, undefined])).toEqual([
      { value: "C0BUGS", label: "#bugs" },
      { value: "G0TRIAGE", label: "#triage (private)" },
      { value: "C0GONE", label: "#old-feedback" },
    ]);
  });
});

describe("Azure DevOps defaults", () => {
  const types = (...names: string[]) => names.map((name) => ({ name }));

  it("files bugs as Bug, else Issue, else the first type", () => {
    expect(defaultBugType(types("Epic", "Bug", "Issue"))).toBe("Bug");
    expect(defaultBugType(types("Epic", "Issue", "Task"))).toBe("Issue");
    expect(defaultBugType(types("Epic"))).toBe("Epic");
    expect(defaultBugType([])).toBe("");
  });

  it("files feature requests as the process's backlog item", () => {
    expect(defaultFeatureType(types("Bug", "User Story"))).toBe("User Story");
    expect(defaultFeatureType(types("Bug", "Product Backlog Item"))).toBe("Product Backlog Item");
    expect(defaultFeatureType(types("Bug", "Requirement"))).toBe("Requirement");
    expect(defaultFeatureType(types("Task", "Bug"))).toBe("Bug");
  });
});

describe("bugVisibilityWarning", () => {
  it("warns when a Bug would land on no board", () => {
    expect(bugVisibilityWarning("Bug", "asTasks", "backlog")).toMatch(/taskboard only/);
    expect(bugVisibilityWarning("Bug", "off", "current")).toMatch(/doesn't show Bugs/);
  });

  it("stays quiet when the Bug will show, or for other types", () => {
    expect(bugVisibilityWarning("Bug", "asTasks", "current")).toBeNull();
    expect(bugVisibilityWarning("Bug", "asRequirements", "backlog")).toBeNull();
    expect(bugVisibilityWarning("User Story", "off", "backlog")).toBeNull();
  });
});

describe("syncsStatus", () => {
  it("is on for a new destination and one saved before the setting, off only when turned off", () => {
    expect(syncsStatus(undefined)).toBe(true);
    expect(syncsStatus({})).toBe(true);
    expect(syncsStatus({ syncStatus: true })).toBe(true);
    expect(syncsStatus({ syncStatus: false })).toBe(false);
  });
});

describe("parseLabels", () => {
  it("splits, trims, drops empties and duplicates", () => {
    expect(parseLabels(" bug, feedback ,, bug ")).toEqual(["bug", "feedback"]);
    expect(parseLabels("")).toEqual([]);
  });
});

describe("iterationInput", () => {
  it("saves the picked iteration", () => {
    expect(iterationInput("backlog", "", "Web")).toEqual({ kind: "backlog", path: "Web" });
    expect(iterationInput("current", "Web\\Sprint 1", "Web")).toEqual({ kind: "current" });
    expect(iterationInput("fixed", "Web\\Sprint 1", "Web")).toEqual({ kind: "fixed", path: "Web\\Sprint 1" });
  });

  it("has nothing to save for Fixed until an iteration is chosen", () => {
    expect(iterationInput("fixed", "", "Web")).toBeNull();
  });
});

describe("pickConnectionId", () => {
  const two = [{ id: "a" }, { id: "b" }];

  it("keeps the account picked while it is connected", () => {
    expect(pickConnectionId("b", two, "a")).toBe("b");
  });

  it("moves off a disconnected account to the saved one, else the first", () => {
    expect(pickConnectionId("gone", two, "b")).toBe("b");
    expect(pickConnectionId("gone", two, "also-gone")).toBe("a");
    expect(pickConnectionId("gone", two, undefined)).toBe("a");
  });

  it("is empty with nothing connected", () => {
    expect(pickConnectionId("a", [], "a")).toBe("");
  });
});

describe("isDeliveryInFlight", () => {
  it("knows the backend's in-flight refusal", () => {
    const busy = new ApiError("This report is already being sent.", 409, { code: "delivery_in_flight" });
    expect(isDeliveryInFlight(busy)).toBe(true);
  });

  it("is false for other errors", () => {
    expect(isDeliveryInFlight(new ApiError("Conflict", 409, {}))).toBe(false);
    expect(isDeliveryInFlight(new ApiError("Nope", 400, { code: "delivery_in_flight" }))).toBe(false);
    expect(isDeliveryInFlight(new Error("offline"))).toBe(false);
  });
});

describe("Jira", () => {
  const types = [
    { id: "1", name: "Task" },
    { id: "2", name: "Bug" },
    { id: "3", name: "Story" },
  ];

  it("files bugs as Bug and feature requests as Story, else the first type", () => {
    expect(defaultJiraBugType(types)?.name).toBe("Bug");
    expect(defaultJiraFeatureType(types)?.name).toBe("Story");
    expect(defaultJiraBugType([{ id: "9", name: "Task" }])?.name).toBe("Task");
    expect(defaultJiraFeatureType([])).toBeUndefined();
  });

  it("reads only the values the backend sends back from Atlassian", () => {
    expect(jiraInstallResult(new URLSearchParams("jira=no_sites"))).toBe("no_sites");
    expect(jiraInstallResult(new URLSearchParams("jira=nope"))).toBeNull();
    expect(jiraInstallResult(new URLSearchParams("slack=connected"))).toBeNull();
  });

  it("turns spaces in labels into dashes, and says so", () => {
    expect(parseJiraLabels("bug, needs  triage ,,bug")).toEqual(["bug", "needs-triage"]);
    expect(jiraLabelsHaveSpaces("bug, needs triage")).toBe(true);
    expect(jiraLabelsHaveSpaces("bug, triage")).toBe(false);
  });

  it("sends the required fields filled in with a value Jira can take, and names the rest", () => {
    const required = [
      { id: "customfield_1", name: "Team", kind: "option" as const, allowedValues: [{ id: "10", name: "Web" }] },
      { id: "customfield_2", name: "Points", kind: "number" as const, allowedValues: [] },
      { id: "customfield_3", name: "Area", kind: "text" as const, allowedValues: [] },
    ];
    const values = { customfield_1: "10", customfield_2: "lots", customfield_3: "  " };
    expect(jiraFieldValues(required, values)).toEqual([
      { id: "customfield_1", name: "Team", kind: "option", value: "10" },
    ]);
    expect(missingJiraFields(required, values).map((f) => f.name)).toEqual(["Points", "Area"]);
    expect(jiraFieldValues(required, { customfield_1: "99", customfield_2: "3" }).map((f) => f.id)).toEqual([
      "customfield_2",
    ]);
  });

  it("names a delivered issue by its key", () => {
    expect(
      deliveryLabel({
        id: "d",
        issueId: "i",
        provider: "jira",
        status: "sent",
        externalId: "WEB-12",
        url: "https://acme.atlassian.net/browse/WEB-12",
        attempts: 1,
        createdAt: "",
        updatedAt: "",
      }),
    ).toEqual({ text: "Jira WEB-12", tone: "ok", href: "https://acme.atlassian.net/browse/WEB-12" });
  });
});

describe("Linear", () => {
  const url = "https://linear.app/acme/issue/WEB-12/totals-are-wrong";

  it("offers the team's labels, and marks a saved one Linear no longer has", () => {
    const team = [
      { id: "l1", name: "Bug", teamId: "t1" },
      { id: "l2", name: "Feature" },
    ];
    expect(pickableLabels(team, [{ id: "l1", name: "Bug" }])).toEqual(team);
    expect(pickableLabels(team, [{ id: "gone", name: "Regression" }])).toEqual([
      ...team,
      { id: "gone", name: "Regression (removed in Linear)" },
    ]);
  });

  it("labels a sent issue by its identifier, read from its link", () => {
    const sent = { ...base, provider: "linear" as const, externalId: "5f6c8e2a-uuid", url };
    expect(deliveryLabel(sent)).toEqual({ text: "Linear WEB-12", tone: "ok", href: url });
    expect(deliveryLabel({ ...sent, url: "https://example.com/x" })).toEqual({
      text: "Linear issue",
      tone: "ok",
      href: "https://example.com/x",
    });
    expect(deliveryLabel({ ...sent, status: "failed", error: "Label was deleted" })).toEqual({
      text: "Linear: Label was deleted",
      tone: "error",
    });
  });

  it("reads the identifier from a link with or without its title", () => {
    expect(linearIdentifier(url)).toBe("WEB-12");
    expect(linearIdentifier("https://linear.app/acme/issue/WEB-12")).toBe("WEB-12");
    expect(linearIdentifier("https://linear.app/acme/project/launch")).toBeNull();
    expect(linearIdentifier("https://evil.example/acme/issue/WEB-12")).toBeNull();
  });

  it("reads the install outcome Linear came back with", () => {
    expect(linearInstallResult(new URLSearchParams("linear=connected"))).toBe("connected");
    expect(linearInstallResult(new URLSearchParams("linear=cancelled"))).toBe("cancelled");
    expect(linearInstallResult(new URLSearchParams("linear=whatever"))).toBeNull();
    expect(linearInstallResult(new URLSearchParams("slack=connected"))).toBeNull();
  });

  it("keeps a saved choice the team no longer lists", () => {
    expect(linearOptions([{ id: "p1", name: "Launch" }], [{ id: "p0", name: "Old launch" }, undefined])).toEqual([
      { value: "p1", label: "Launch" },
      { value: "p0", label: "Old launch" },
    ]);
    expect(linearOptions([{ id: "p1", name: "Launch" }], [{ id: "p1", name: "Launch (renamed since)" }])).toEqual([
      { value: "p1", label: "Launch" },
    ]);
  });

  it("sums up the labels picked, and finds a team's Bug and Feature labels", () => {
    const labels = [
      { id: "l1", name: "Bug", teamId: "t" },
      { id: "l2", name: "feature" },
    ];
    expect(labelSummary(labels, [])).toBe("No labels");
    expect(labelSummary(labels, ["l1", "l2"])).toBe("Bug, feature");
    expect(labelNamed({ labels }, ["Bug"])).toEqual(["l1"]);
    expect(labelNamed({ labels }, ["Feature request", "Feature"])).toEqual(["l2"]);
    expect(labelNamed({ labels }, ["Improvement"])).toEqual([]);
  });
});

describe("GitLab", () => {
  it("reads the sign-in's outcome from ?gitlab=", () => {
    expect(gitlabInstallResult(new URLSearchParams("gitlab=connected"))).toBe("connected");
    expect(gitlabInstallResult(new URLSearchParams("gitlab=cancelled"))).toBe("cancelled");
    expect(gitlabInstallResult(new URLSearchParams("gitlab=whatever"))).toBeNull();
    expect(gitlabInstallResult(new URLSearchParams(""))).toBeNull();
  });

  it("offers sync on a project the user maintains, or whose role GitLab didn't say", () => {
    expect(gitlabCanSync({ accessLevel: 40 })).toBe(true);
    expect(gitlabCanSync({ accessLevel: 50 })).toBe(true);
    expect(gitlabCanSync({ accessLevel: 0 })).toBe(true);
    expect(gitlabCanSync({ accessLevel: 30 })).toBe(false);
    expect(gitlabProjectLabel({ pathWithNamespace: "acme/web", accessLevel: 30 })).toBe(
      "acme/web (no sync: not a Maintainer)",
    );
    expect(gitlabProjectLabel({ pathWithNamespace: "acme/web", accessLevel: 40 })).toBe("acme/web");
  });

  it("names a delivered issue by its number", () => {
    expect(
      deliveryLabel({
        id: "d",
        issueId: "i",
        provider: "gitlab",
        status: "sent",
        externalId: "12",
        url: "https://gitlab.com/acme/web/-/issues/12",
        attempts: 1,
        createdAt: "",
        updatedAt: "",
      }),
    ).toEqual({ text: "GitLab #12", tone: "ok", href: "https://gitlab.com/acme/web/-/issues/12" });
  });
});

describe("Shortcut defaults", () => {
  const workflow: ShortcutWorkflow = {
    id: 1,
    name: "Engineering",
    defaultStateId: 11,
    states: [
      { id: 10, name: "Backlog", type: "unstarted" },
      { id: 11, name: "Ready for Dev", type: "unstarted" },
      { id: 12, name: "In Progress", type: "started" },
      { id: 13, name: "Done", type: "done" },
      { id: 14, name: "Deployed", type: "done" },
    ],
  };

  it("starts stories where Shortcut would, and finishes them in the first done state", () => {
    expect(shortcutStartState(workflow)?.name).toBe("Ready for Dev");
    expect(shortcutDoneState(workflow)?.name).toBe("Done");
  });

  it("never starts a story in a done state", () => {
    expect(shortcutStartState({ ...workflow, defaultStateId: 13 })?.name).toBe("Backlog");
    expect(shortcutStartState({ ...workflow, states: [{ id: 13, name: "Done", type: "done" }] })).toBeUndefined();
    expect(shortcutDoneState({ ...workflow, states: [] })).toBeUndefined();
  });

  it("offers the teams that use the workflow, and those that name none", () => {
    const groups = [
      { id: "a", name: "Web", workflowIds: [1] },
      { id: "b", name: "Mobile", workflowIds: [2] },
      { id: "c", name: "Ops", workflowIds: [] },
    ];
    expect(shortcutTeamsFor(groups, 1).map((g) => g.name)).toEqual(["Web", "Ops"]);
  });
});

describe("ClickUp setup", () => {
  it("reads how the sign-in ended, and has something to say for each", () => {
    expect(clickupInstallResult(new URLSearchParams("clickup=connected"))).toBe("connected");
    expect(clickupInstallResult(new URLSearchParams("clickup=no_workspace"))).toBe("no_workspace");
    expect(clickupInstallResult(new URLSearchParams("clickup=other"))).toBeNull();
    expect(clickupInstallResult(new URLSearchParams("slack=connected"))).toBeNull();
    expect(CLICKUP_INSTALL_NOTICE.no_workspace.error).toBe(true);
    expect(CLICKUP_INSTALL_NOTICE.cancelled.error).toBe(false);
  });

  it("finishes tasks in the list's closed status, else its first done one", () => {
    const open = { name: "to do", type: "open" as const };
    const review = { name: "review", type: "custom" as const };
    expect(
      clickupDoneStatus([open, review, { name: "shipped", type: "done" }, { name: "complete", type: "closed" }])?.name,
    ).toBe("complete");
    expect(clickupDoneStatus([open, { name: "shipped", type: "done" }])?.name).toBe("shipped");
    expect(clickupDoneStatus([open, review])).toBeUndefined();
  });

  it("shows a list under its folder", () => {
    expect(clickupListLabel({ id: "1", name: "Bugs", folder: { id: "f", name: "Engineering" } })).toBe(
      "Engineering / Bugs",
    );
    expect(clickupListLabel({ id: "2", name: "Inbox" })).toBe("Inbox");
  });
});

describe("Trello setup", () => {
  it("says a report was sent to Trello, linking the card", () => {
    expect(
      deliveryLabel({ ...base, provider: "trello", externalId: "5f1c0ffee", url: "https://trello.com/c/AbC123" }),
    ).toEqual({ text: "Sent to Trello", tone: "ok", href: "https://trello.com/c/AbC123" });
  });

  it("reads how the sign-in ended, and has something to say for each", () => {
    expect(trelloInstallResult(new URLSearchParams("trello=connected"))).toBe("connected");
    expect(trelloInstallResult(new URLSearchParams("trello=cancelled"))).toBe("cancelled");
    expect(trelloInstallResult(new URLSearchParams("trello=other"))).toBeNull();
    expect(trelloInstallResult(new URLSearchParams("clickup=connected"))).toBeNull();
    expect(TRELLO_INSTALL_NOTICE.error.error).toBe(true);
    expect(TRELLO_INSTALL_NOTICE.cancelled.error).toBe(false);
  });

  it("suggests a list called Done for resolved reports, never the one new cards go to", () => {
    const lists = [
      { id: "a", name: "To do" },
      { id: "b", name: "Doing" },
      { id: "c", name: " done " },
    ];
    expect(trelloDoneList(lists, "a")?.id).toBe("c");
    expect(trelloDoneList(lists, "c")).toBeUndefined();
    expect(trelloDoneList([{ id: "x", name: "Shipped" }], "a")?.id).toBe("x");
    expect(trelloDoneList([{ id: "x", name: "Not done yet" }], "a")).toBeUndefined();
  });

  it("names a label by its name, or its colour when it has none", () => {
    expect(trelloLabelName({ name: "bug", color: "red" })).toBe("bug");
    expect(trelloLabelName({ name: "", color: "green" })).toBe("green (no name)");
    expect(trelloLabelName({ name: "" })).toBe("(no name)");
  });
});

describe("confirmation copy helpers", () => {
  it("lists affected project count and names when disconnecting a shared connection", () => {
    expect(
      disconnectConfirmationText({
        label: "acme",
        teamName: "Acme Team",
        provider: "azure-devops",
        usedByProjects: [
          { id: "p1", name: "Web App" },
          { id: "p2", name: "Mobile" },
          { id: "p3", name: "Docs" },
        ],
      }),
    ).toBe(
      "Disconnect acme from Acme Team? This stops delivery for 3 projects (Web App, Mobile, Docs) and permanently deletes the saved personal access token and work item mappings.",
    );

    expect(
      disconnectConfirmationText({
        label: "acme",
        teamName: "Acme Team",
        provider: "github",
        usedByProjects: [{ id: "p1", name: "Web App" }],
      }),
    ).toBe("Disconnect acme from Acme Team? This stops delivery for 1 project (Web App).");
  });

  it("handles zero affected projects and falls back when usedByProjects is absent", () => {
    expect(
      disconnectConfirmationText({
        label: "Acme Workspace",
        teamName: "Acme Team",
        provider: "slack",
        usedByProjects: [],
      }),
    ).toBe("Disconnect Acme Workspace from Acme Team? No projects currently send reports through it.");

    expect(
      disconnectConfirmationText({
        label: "acme",
        teamName: "Acme Team",
        provider: "azure-devops",
        usedByProjects: undefined,
      }),
    ).toBe(
      "Disconnect acme from Acme Team? This stops delivery for every project in Acme Team that uses it and permanently deletes the saved personal access token and work item mappings.",
    );
  });

  it("describes project-scoped stop sending and permanent webhook removal", () => {
    expect(
      stopSendingConfirmationText({
        projectName: "Web App",
        teamName: "Acme Team",
        provider: "slack",
      }),
    ).toBe(
      "Stop sending reports from Web App to Slack? Only Web App stops sending; the Acme Team connection stays active for other projects.",
    );

    expect(
      removeWebhookConfirmationText({
        label: "hooks.zapier.com",
        projectName: "Web App",
      }),
    ).toBe(
      "Remove webhook hooks.zapier.com from Web App? Reports will stop being sent, and the endpoint URL and signing secret are permanently deleted and cannot be recovered.",
    );

    expect(
      removeChatDestinationConfirmationText({
        provider: "teams",
        label: "Teams workflow",
        projectName: "Web App",
      }),
    ).toBe(
      "Remove Microsoft Teams Teams workflow from Web App? Reports will stop being sent, and the encrypted webhook URL is permanently deleted and cannot be recovered.",
    );

    expect(
      removeChatDestinationConfirmationText({
        provider: "discord",
        label: "Discord webhook",
      }),
    ).toBe(
      "Remove Discord Discord webhook? Reports will stop being sent, and the encrypted webhook URL is permanently deleted and cannot be recovered.",
    );
  });
});

describe("webhookEventsOf", () => {
  it("sends a webhook saved before there was a choice new reports only", () => {
    expect(webhookEventsOf({})).toEqual(["issue.created"]);
    expect(webhookEventsOf(undefined)).toEqual(["issue.created"]);
    expect(webhookEventsOf({ events: ["feature.status_changed"] })).toEqual(["feature.status_changed"]);
  });
});

describe("autoPauseNotice", () => {
  const autoPaused = { at: "2026-12-16T10:00:00.000Z", failures: 20, lastError: "HTTP 500: down" };

  it("says how many deliveries failed when Tellfix paused it", () => {
    expect(autoPauseNotice({ enabled: false, autoPaused })).toEqual({
      title: "Paused automatically after 20 failed deliveries",
      lastError: "HTTP 500: down",
      at: "2026-12-16T10:00:00.000Z",
    });
    expect(autoPauseNotice({ enabled: false, autoPaused: { ...autoPaused, failures: 1 } })?.title).toBe(
      "Paused automatically after 1 failed delivery",
    );
  });

  it("says nothing when a person paused it, or once it is sending again", () => {
    expect(autoPauseNotice({ enabled: false })).toBeNull();
    expect(autoPauseNotice({ enabled: true, autoPaused })).toBeNull();
    expect(autoPauseNotice({ enabled: true })).toBeNull();
  });
});

describe("Asana setup", () => {
  it("says a report was sent to Asana, linking the task", () => {
    expect(
      deliveryLabel({ ...base, provider: "asana", externalId: "1201", url: "https://app.asana.com/1/1001/task/1201" }),
    ).toEqual({ text: "Sent to Asana", tone: "ok", href: "https://app.asana.com/1/1001/task/1201" });
  });

  it("reads how the sign-in ended, and has something to say for each", () => {
    expect(asanaInstallResult(new URLSearchParams("asana=connected"))).toBe("connected");
    expect(asanaInstallResult(new URLSearchParams("asana=cancelled"))).toBe("cancelled");
    expect(asanaInstallResult(new URLSearchParams("asana=other"))).toBeNull();
    expect(asanaInstallResult(new URLSearchParams("trello=connected"))).toBeNull();
    expect(ASANA_INSTALL_NOTICE.error.error).toBe(true);
    expect(ASANA_INSTALL_NOTICE.cancelled.error).toBe(false);
  });

  it("suggests a section for feature requests by its name", () => {
    const sections = [
      { id: "a", name: "Bugs" },
      { id: "b", name: "Feature requests" },
    ];
    expect(asanaFeatureSection(sections)?.id).toBe("b");
    expect(asanaFeatureSection([{ id: "x", name: "Ideas" }])?.id).toBe("x");
    expect(asanaFeatureSection([{ id: "x", name: "Untitled section" }])).toBeUndefined();
    expect(asanaFeatureSection([{ id: "x", name: "Bug requests" }])).toBeUndefined();
  });
});

describe("Monday.com setup", () => {
  it("says a report was sent to Monday.com, linking the item", () => {
    expect(
      deliveryLabel({
        ...base,
        provider: "monday",
        externalId: "5001",
        url: "https://fabrikam.monday.com/boards/4001/pulses/5001",
      }),
    ).toEqual({ text: "Sent to Monday.com", tone: "ok", href: "https://fabrikam.monday.com/boards/4001/pulses/5001" });
  });

  it("reads how the sign-in ended, and has something to say for each", () => {
    expect(mondayInstallResult(new URLSearchParams("monday=connected"))).toBe("connected");
    expect(mondayInstallResult(new URLSearchParams("monday=cancelled"))).toBe("cancelled");
    expect(mondayInstallResult(new URLSearchParams("monday=other"))).toBeNull();
    expect(mondayInstallResult(new URLSearchParams("asana=connected"))).toBeNull();
    expect(MONDAY_INSTALL_NOTICE.error.error).toBe(true);
    expect(MONDAY_INSTALL_NOTICE.cancelled.error).toBe(false);
  });

  it("suggests a group for feature requests by its name", () => {
    expect(
      mondayFeatureGroup([
        { id: "topics", name: "New" },
        { id: "group_ideas", name: "Ideas" },
      ])?.id,
    ).toBe("group_ideas");
    expect(mondayFeatureGroup([{ id: "topics", name: "New" }])).toBeUndefined();
  });

  it("suggests the label monday marks done, else one named like it, and another label for new items", () => {
    const column = (labels: Array<{ id: number; name: string; isDone?: boolean }>) => ({
      id: "status",
      name: "Status",
      labels,
    });
    expect(
      mondaySuggestedStatus(
        column([
          { id: 0, name: "Working on it" },
          { id: 1, name: "Shipped", isDone: true },
          { id: 2, name: "Stuck" },
        ]),
      ),
    ).toEqual({ doneId: 1, openId: 0 });
    expect(
      mondaySuggestedStatus(
        column([
          { id: 1, name: "Done" },
          { id: 4, name: "To do" },
        ]),
      ),
    ).toEqual({ doneId: 1, openId: 4 });
    expect(mondaySuggestedStatus(column([{ id: 3, name: "Waiting" }]))).toEqual({ doneId: null, openId: 3 });
    expect(mondaySuggestedStatus(undefined)).toEqual({ doneId: null, openId: null });
  });
});

describe("Zendesk and Intercom setup", () => {
  it("cites a Zendesk ticket by its number, and says a report was sent to Intercom", () => {
    expect(
      deliveryLabel({
        ...base,
        provider: "zendesk",
        externalId: "101",
        url: "https://acme.zendesk.com/agent/tickets/101",
      }),
    ).toEqual({ text: "Zendesk #101", tone: "ok", href: "https://acme.zendesk.com/agent/tickets/101" });
    const url = "https://app.intercom.com/a/inbox/ws1/inbox/conversation/7001";
    expect(deliveryLabel({ ...base, provider: "intercom", externalId: "7001", url })).toEqual({
      text: "Sent to Intercom",
      tone: "ok",
      href: url,
    });
  });

  it("reads how each sign-in ended", () => {
    expect(zendeskInstallResult(new URLSearchParams("zendesk=connected"))).toBe("connected");
    expect(zendeskInstallResult(new URLSearchParams("zendesk=other"))).toBeNull();
    expect(intercomInstallResult(new URLSearchParams("intercom=cancelled"))).toBe("cancelled");
    expect(intercomInstallResult(new URLSearchParams("zendesk=cancelled"))).toBeNull();
    expect(ZENDESK_INSTALL_NOTICE.error.error).toBe(true);
    expect(INTERCOM_INSTALL_NOTICE.cancelled.error).toBe(false);
  });

  it("takes a Zendesk address however it is typed, and nothing that names another host", () => {
    for (const typed of ["acme", " Acme ", "acme.zendesk.com", "https://acme.zendesk.com/agent/tickets/1"]) {
      expect(zendeskSubdomain(typed)).toBe("acme");
    }
    for (const typed of ["", "acme.example.com", "a b", "-acme", "acme.zendesk.com.evil.test", "user@evil.test"]) {
      expect(zendeskSubdomain(typed)).toBeNull();
    }
  });

  it("splits Zendesk tags into words, once each", () => {
    expect(zendeskTags(" Feedback, web  feedback ")).toEqual(["feedback", "web"]);
    expect(zendeskTags("")).toEqual([]);
  });
});

describe("Basecamp setup", () => {
  it("says a report was sent to Basecamp, linking the to-do", () => {
    expect(
      deliveryLabel({
        ...base,
        provider: "basecamp",
        externalId: "3001",
        url: "https://3.basecamp.com/999/buckets/20/todos/3001",
      }),
    ).toEqual({ text: "Sent to Basecamp", tone: "ok", href: "https://3.basecamp.com/999/buckets/20/todos/3001" });
  });

  it("reads how the sign-in ended, and has something to say for each", () => {
    expect(basecampInstallResult(new URLSearchParams("basecamp=connected"))).toBe("connected");
    expect(basecampInstallResult(new URLSearchParams("basecamp=no_account"))).toBe("no_account");
    expect(basecampInstallResult(new URLSearchParams("basecamp=other"))).toBeNull();
    expect(basecampInstallResult(new URLSearchParams("monday=connected"))).toBeNull();
    expect(BASECAMP_INSTALL_NOTICE.no_account.text).toContain("Basecamp 4");
    expect(BASECAMP_INSTALL_NOTICE.error.error).toBe(true);
    expect(BASECAMP_INSTALL_NOTICE.cancelled.error).toBe(false);
  });

  it("suggests a to-do list for feature requests by its name", () => {
    expect(
      basecampFeatureTodolist([
        { id: "1", name: "Bugs" },
        { id: "2", name: "Feature ideas" },
      ])?.id,
    ).toBe("2");
    expect(basecampFeatureTodolist([{ id: "1", name: "Bugs" }])).toBeUndefined();
  });
});

describe("Notion setup", () => {
  it("says a report was sent to Notion, linking the page", () => {
    expect(
      deliveryLabel({
        ...base,
        provider: "notion",
        externalId: "p1",
        url: "https://www.notion.so/1429989fe8ac4effbc8f57f56486db54",
      }),
    ).toEqual({ text: "Sent to Notion", tone: "ok", href: "https://www.notion.so/1429989fe8ac4effbc8f57f56486db54" });
  });

  it("reads how the sign-in ended, and has something to say for each", () => {
    expect(notionInstallResult(new URLSearchParams("notion=connected"))).toBe("connected");
    expect(notionInstallResult(new URLSearchParams("notion=cancelled"))).toBe("cancelled");
    expect(notionInstallResult(new URLSearchParams("notion=other"))).toBeNull();
    expect(notionInstallResult(new URLSearchParams("asana=connected"))).toBeNull();
    expect(NOTION_INSTALL_NOTICE.error.error).toBe(true);
    expect(NOTION_INSTALL_NOTICE.cancelled.error).toBe(false);
  });

  it("suggests a mapping: the title, the status with its Complete and To-do options, and selects named like a kind and an importance", () => {
    const schema = {
      id: "ds",
      name: "Bugs",
      properties: [
        { id: "t", name: "Name", type: "title" as const },
        {
          id: "s",
          name: "Status",
          type: "status" as const,
          options: [
            { id: "a", name: "Not started", group: "To-do" },
            { id: "b", name: "In progress", group: "In progress" },
            { id: "c", name: "Shipped", group: "Complete" },
          ],
        },
        { id: "k", name: "Type", type: "select" as const, options: [] },
        { id: "p", name: "Priority", type: "multi_select" as const, options: [] },
        { id: "x", name: "Tags", type: "multi_select" as const, options: [] },
      ],
    };
    expect(notionSuggestedMapping(schema)).toEqual({
      titleId: "t",
      statusId: "s",
      doneId: "c",
      openId: "a",
      kindId: "k",
      importanceId: "p",
    });
    // Without groups, by name; nothing to suggest leaves picks empty.
    const plain = { id: "ds", name: "Ideas", properties: [{ id: "t", name: "Name", type: "title" as const }] };
    expect(notionSuggestedMapping(plain)).toEqual({
      titleId: "t",
      statusId: "",
      doneId: "",
      openId: "",
      kindId: "",
      importanceId: "",
    });
  });
});

describe("Wrike setup", () => {
  it("says a report was sent to Wrike, linking the task's permalink", () => {
    expect(
      deliveryLabel({
        ...base,
        provider: "wrike",
        externalId: "IEAAAFABKQTK0001",
        url: "https://www.wrike.com/open.htm?id=1001",
      }),
    ).toEqual({
      text: "Sent to Wrike",
      tone: "ok",
      href: "https://www.wrike.com/open.htm?id=1001",
    });
  });

  it("reads how the sign-in ended, and has something to say for each", () => {
    expect(wrikeInstallResult(new URLSearchParams("wrike=connected"))).toBe("connected");
    expect(wrikeInstallResult(new URLSearchParams("wrike=cancelled"))).toBe("cancelled");
    expect(wrikeInstallResult(new URLSearchParams("wrike=other"))).toBeNull();
    expect(wrikeInstallResult(new URLSearchParams("basecamp=connected"))).toBeNull();
    expect(WRIKE_INSTALL_NOTICE.error.error).toBe(true);
    expect(WRIKE_INSTALL_NOTICE.cancelled.error).toBe(false);
  });

  it("suggests a folder for feature requests by its name, and labels projects", () => {
    expect(
      wrikeFeatureFolder([
        { id: "1", name: "Bugs", project: false },
        { id: "2", name: "Web / Ideas", project: false },
      ])?.id,
    ).toBe("2");
    expect(wrikeFeatureFolder([{ id: "1", name: "Bugs", project: false }])).toBeUndefined();
    expect(wrikeFolderLabel({ name: "Roadmap", project: true })).toBe("Roadmap (project)");
    expect(wrikeFolderLabel({ name: "Web / Bugs", project: false })).toBe("Web / Bugs");
  });
});

describe("Teamwork setup", () => {
  it("says a report was sent to Teamwork, linking the task's page", () => {
    expect(
      deliveryLabel({
        ...base,
        provider: "teamwork",
        externalId: "501",
        url: "https://acme.teamwork.com/app/tasks/501",
      }),
    ).toEqual({
      text: "Sent to Teamwork",
      tone: "ok",
      href: "https://acme.teamwork.com/app/tasks/501",
    });
  });

  it("reads how the sign-in ended, and has something to say for each", () => {
    expect(teamworkInstallResult(new URLSearchParams("teamwork=connected"))).toBe("connected");
    expect(teamworkInstallResult(new URLSearchParams("teamwork=cancelled"))).toBe("cancelled");
    expect(teamworkInstallResult(new URLSearchParams("teamwork=other"))).toBeNull();
    expect(teamworkInstallResult(new URLSearchParams("wrike=connected"))).toBeNull();
    expect(TEAMWORK_INSTALL_NOTICE.error.error).toBe(true);
    expect(TEAMWORK_INSTALL_NOTICE.cancelled.error).toBe(false);
  });

  it("suggests a task list for feature requests by its name", () => {
    expect(
      teamworkFeatureTasklist([
        { id: "1", name: "Bugs" },
        { id: "2", name: "Feature requests" },
      ])?.id,
    ).toBe("2");
    expect(teamworkFeatureTasklist([{ id: "1", name: "Bugs" }])).toBeUndefined();
  });
});
