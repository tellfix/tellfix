import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { JiraApiError } from "./client.ts";
import { jira } from "./catalog.ts";

const base = "https://api.atlassian.com/ex/jira/cloud-1/rest/api/3";

describe("jira catalog", () => {
  it("lists the projects issues can be created in, every page, by name", async () => {
    const fetch = fakeFetch(
      { status: 200, body: { values: [{ id: "10001", key: "WEB", name: "Web" }], isLast: false } },
      { status: 200, body: { values: [{ id: 10000, key: "API", name: "api" }, { id: "x" }], isLast: true } },
    );
    const projects = await jira({ cloudId: "cloud-1", token: "t", fetch }).projects();
    expect(projects).toEqual([
      { id: "10000", key: "API", name: "api" },
      { id: "10001", key: "WEB", name: "Web" },
    ]);
    expect(fetch.calls[0]?.url).toBe(`${base}/project/search?action=create&orderBy=name&startAt=0&maxResults=50`);
    expect(fetch.calls[1]?.url).toContain("startAt=50");
    expect(fetch.calls[0]?.headers.authorization).toBe("Bearer t");
  });

  it("lists a project's issue types without sub-tasks, from the createmeta endpoint", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: {
        issueTypes: [
          { id: "10004", name: "Bug", subtask: false },
          { id: "10005", name: "Sub-task", subtask: true },
          { id: "10006", name: "Story" },
        ],
        total: 3,
      },
    });
    expect(await jira({ cloudId: "cloud-1", token: "t", fetch }).issueTypes("10001")).toEqual([
      { id: "10004", name: "Bug" },
      { id: "10006", name: "Story" },
    ]);
    expect(fetch.calls[0]?.url).toMatch(`${base}/issue/createmeta/10001/issuetypes?`);
  });

  it("tells what a type has, and which required fields it wants a value for", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: {
        fields: [
          { fieldId: "summary", name: "Summary", required: true, schema: { type: "string" } },
          { fieldId: "environment", name: "Environment", required: false, schema: { type: "string" } },
          { fieldId: "labels", name: "Labels", required: false, schema: { type: "array", items: "string" } },
          {
            fieldId: "priority",
            name: "Priority",
            required: false,
            schema: { type: "priority" },
            allowedValues: [
              { id: "1", name: "Highest" },
              { id: "3", name: "Medium" },
            ],
          },
          {
            fieldId: "customfield_1",
            name: "Product",
            required: true,
            schema: { type: "option" },
            allowedValues: [{ id: "100", value: "Store" }],
          },
          { fieldId: "customfield_2", name: "Team code", required: true, schema: { type: "string" } },
          { fieldId: "customfield_3", name: "Estimate", required: true, schema: { type: "number" } },
          {
            fieldId: "customfield_4",
            name: "Platforms",
            required: true,
            schema: { type: "array", items: "option" },
            allowedValues: [{ id: "200", value: "Web" }],
          },
          { fieldId: "customfield_5", name: "Owner", required: true, schema: { type: "user" } },
          {
            fieldId: "customfield_6",
            name: "Sprint",
            required: true,
            hasDefaultValue: true,
            schema: { type: "array" },
          },
          { fieldId: "reporter", name: "Reporter", required: true, schema: { type: "user" } },
        ],
        total: 11,
      },
    });
    const info = await jira({ cloudId: "cloud-1", token: "t", fetch }).issueType("WEB", "10004");
    expect(info).toEqual({
      environment: true,
      labels: true,
      priorities: [
        { id: "1", name: "Highest" },
        { id: "3", name: "Medium" },
      ],
      required: [
        { id: "customfield_1", name: "Product", kind: "option", allowedValues: [{ id: "100", name: "Store" }] },
        { id: "customfield_2", name: "Team code", kind: "text", allowedValues: [] },
        { id: "customfield_3", name: "Estimate", kind: "number", allowedValues: [] },
        { id: "customfield_4", name: "Platforms", kind: "options", allowedValues: [{ id: "200", name: "Web" }] },
      ],
      unsupported: [{ id: "customfield_5", name: "Owner" }],
    });
    expect(fetch.calls[0]?.url).toMatch(`${base}/issue/createmeta/WEB/issuetypes/10004?`);
  });

  it("leaves out priorities for a type without the field", async () => {
    const fetch = fakeFetch({ status: 200, body: { fields: [], total: 0 } });
    const info = await jira({ cloudId: "cloud-1", token: "t", fetch }).issueType("WEB", "1");
    expect(info).toEqual({ environment: false, labels: false, required: [], unsupported: [] });
  });

  it("throws Jira's own message", async () => {
    const fetch = fakeFetch({ status: 404, body: { errorMessages: ["No project could be found with key 'NOPE'."] } });
    const err = await jira({ cloudId: "cloud-1", token: "t", fetch })
      .issueTypes("NOPE")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JiraApiError);
    expect(err).toMatchObject({ status: 404, message: "No project could be found with key 'NOPE'." });
  });
});
