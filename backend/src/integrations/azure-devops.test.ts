import { describe, expect, it } from "vitest";

import { isValidAdoSegment, parseOrganization } from "./azure-devops.ts";

describe("isValidAdoSegment", () => {
  it("accepts normal Azure DevOps identifiers and display names", () => {
    expect(isValidAdoSegment("p-1")).toBe(true);
    expect(isValidAdoSegment("a1b2c3d4-e5f6-7890-abcd-ef1234567890")).toBe(true);
    expect(isValidAdoSegment("Web Team")).toBe(true);
    expect(isValidAdoSegment("User Story")).toBe(true);
    expect(isValidAdoSegment("Team (Core) v1.2")).toBe(true);
  });

  it("rejects empty values, path separators, query/fragment delimiters, and dot traversal", () => {
    expect(isValidAdoSegment("")).toBe(false);
    expect(isValidAdoSegment(".")).toBe(false);
    expect(isValidAdoSegment("..")).toBe(false);
    expect(isValidAdoSegment("foo..bar")).toBe(false);
    expect(isValidAdoSegment("a/b")).toBe(false);
    expect(isValidAdoSegment("a\\b")).toBe(false);
    expect(isValidAdoSegment("Bug?validateOnly=false")).toBe(false);
    expect(isValidAdoSegment("Bug#frag")).toBe(false);
    expect(isValidAdoSegment("_apis/../../../../other-org/_apis/projects?injected=1#")).toBe(false);
  });
});

describe("parseOrganization", () => {
  it("finds the organization in whatever someone pastes", () => {
    expect(parseOrganization("contoso")).toBe("contoso");
    expect(parseOrganization(" https://dev.azure.com/contoso ")).toBe("contoso");
    expect(parseOrganization("https://dev.azure.com/contoso/Web/_boards/board/t/Web%20Team")).toBe("contoso");
    expect(parseOrganization("dev.azure.com/acme/")).toBe("acme");
    expect(parseOrganization("https://acme.visualstudio.com/DefaultCollection")).toBe("acme");
  });

  it("refuses anything that isn't an Azure DevOps organization", () => {
    expect(parseOrganization("")).toBeNull();
    expect(parseOrganization("https://dev.azure.com/")).toBeNull();
    expect(parseOrganization("https://github.com/acme")).toBeNull();
    expect(parseOrganization("acme corp")).toBeNull();
    expect(parseOrganization("https://dev.azure.com/acme%2Fcorp")).toBeNull();
    expect(parseOrganization("https://dev.azure.com/%ZZ")).toBeNull();
  });
});
