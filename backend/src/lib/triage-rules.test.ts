import type { CapturedMetadata } from "@tellfix/shared";
import { describe, expect, it } from "vitest";

import { evaluateTriageRules, hasRuleEffect, matchesCondition, type EvaluableTriageRule } from "./triage-rules.ts";

function makeMetadata(overrides: Partial<CapturedMetadata> = {}): CapturedMetadata {
  return {
    url: "https://app.acme.com/checkout/payment",
    title: "Checkout",
    viewport: { width: 1280, height: 800 },
    devicePixelRatio: 2,
    userAgent: "Chrome",
    language: "en-US",
    timezone: "UTC",
    consoleErrors: [],
    ...overrides,
  };
}

function makeRule(overrides: Partial<EvaluableTriageRule> = {}): EvaluableTriageRule {
  return {
    id: "rule-1",
    name: "Default rule",
    enabled: true,
    position: 0,
    conditions: [{ field: "kind", operator: "is", value: "bug" }],
    actions: { priority: "high" },
    delivery: { mode: "default" },
    stopOnMatch: false,
    ...overrides,
  };
}

describe("matchesCondition", () => {
  it("matches report kind with is and is_not", () => {
    const bug = { kind: "bug" as const, metadata: makeMetadata() };
    const feature = { kind: "feature" as const, metadata: makeMetadata() };
    expect(matchesCondition({ field: "kind", operator: "is", value: "bug" }, bug)).toBe(true);
    expect(matchesCondition({ field: "kind", operator: "is", value: "bug" }, feature)).toBe(false);
    expect(matchesCondition({ field: "kind", operator: "is_not", value: "bug" }, feature)).toBe(true);
  });

  it("matches URL with contains, starts_with (full URL or pathname), and equals case-insensitively", () => {
    const report = { kind: "bug" as const, metadata: makeMetadata({ url: "https://App.Acme.com/Checkout/Step-2" }) };
    expect(matchesCondition({ field: "url", operator: "contains", value: "/checkout" }, report)).toBe(true);
    expect(
      matchesCondition({ field: "url", operator: "starts_with", value: "https://app.acme.com/checkout" }, report),
    ).toBe(true);
    expect(matchesCondition({ field: "url", operator: "starts_with", value: "/checkout" }, report)).toBe(true);
    expect(matchesCondition({ field: "url", operator: "starts_with", value: "/billing" }, report)).toBe(false);
    expect(
      matchesCondition({ field: "url", operator: "equals", value: "https://app.acme.com/checkout/step-2" }, report),
    ).toBe(true);
  });

  it("matches platform and treats absent platform as web", () => {
    const webDefault = { kind: "bug" as const, metadata: makeMetadata({ platform: undefined }) };
    const ios = { kind: "bug" as const, metadata: makeMetadata({ platform: "ios" }) };
    expect(matchesCondition({ field: "platform", operator: "is", value: "web" }, webDefault)).toBe(true);
    expect(matchesCondition({ field: "platform", operator: "is", value: "ios" }, webDefault)).toBe(false);
    expect(matchesCondition({ field: "platform", operator: "is", value: "ios" }, ios)).toBe(true);
    expect(matchesCondition({ field: "platform", operator: "is_not", value: "android" }, ios)).toBe(true);
  });

  it("matches custom metadata.fields by label and value (equals and contains)", () => {
    const report = {
      kind: "bug" as const,
      metadata: makeMetadata({
        fields: [
          { label: "Plan", value: "Enterprise" },
          { label: "Workspace", value: "acme-prod" },
        ],
      }),
    };
    expect(
      matchesCondition({ field: "custom_field", label: "plan", operator: "equals", value: "enterprise" }, report),
    ).toBe(true);
    expect(
      matchesCondition({ field: "custom_field", label: "Workspace", operator: "contains", value: "prod" }, report),
    ).toBe(true);
    expect(
      matchesCondition({ field: "custom_field", label: "Plan", operator: "equals", value: "starter" }, report),
    ).toBe(false);
    expect(
      matchesCondition(
        { field: "custom_field", label: "Plan", operator: "equals", value: "Enterprise" },
        { kind: "bug", metadata: makeMetadata({ fields: undefined }) },
      ),
    ).toBe(false);
  });

  it("matches reporter_email by domain_is and contains", () => {
    const report = {
      kind: "bug" as const,
      metadata: makeMetadata({ identity: { email: "Maya@Acme.DEV" } }),
    };
    expect(matchesCondition({ field: "reporter_email", operator: "domain_is", value: "acme.dev" }, report)).toBe(true);
    expect(matchesCondition({ field: "reporter_email", operator: "domain_is", value: "@acme.dev" }, report)).toBe(true);
    expect(matchesCondition({ field: "reporter_email", operator: "domain_is", value: "other.dev" }, report)).toBe(
      false,
    );
    expect(matchesCondition({ field: "reporter_email", operator: "contains", value: "maya@" }, report)).toBe(true);
    expect(
      matchesCondition(
        { field: "reporter_email", operator: "domain_is", value: "acme.dev" },
        { kind: "bug", metadata: makeMetadata({ identity: undefined }) },
      ),
    ).toBe(false);
  });

  it("matches console_errors present and absent", () => {
    const withErr = { kind: "bug" as const, metadata: makeMetadata({ consoleErrors: ["TypeError: x"] }) };
    const noErr = { kind: "bug" as const, metadata: makeMetadata({ consoleErrors: [] }) };
    expect(matchesCondition({ field: "console_errors", operator: "present" }, withErr)).toBe(true);
    expect(matchesCondition({ field: "console_errors", operator: "absent" }, withErr)).toBe(false);
    expect(matchesCondition({ field: "console_errors", operator: "absent" }, noErr)).toBe(true);
    expect(matchesCondition({ field: "console_errors", operator: "present" }, noErr)).toBe(false);
  });
});

describe("evaluateTriageRules", () => {
  it("evaluates enabled rules in ascending position order and merges actions", () => {
    const rules: EvaluableTriageRule[] = [
      makeRule({
        id: "r2",
        name: "Checkout high",
        position: 1,
        conditions: [{ field: "url", operator: "contains", value: "/checkout" }],
        actions: { priority: "high", tagIds: ["tag-checkout", "tag-shared"], assigneeId: "user-2" },
        delivery: { mode: "only", destinationIds: ["dest-linear"] },
      }),
      makeRule({
        id: "r1",
        name: "All bugs medium",
        position: 0,
        conditions: [{ field: "kind", operator: "is", value: "bug" }],
        actions: { priority: "medium", tagIds: ["tag-bug", "tag-shared"], assigneeId: "user-1" },
        delivery: { mode: "default" },
      }),
      makeRule({
        id: "r3",
        name: "Disabled rule",
        enabled: false,
        position: 2,
        conditions: [{ field: "kind", operator: "is", value: "bug" }],
        actions: { priority: "urgent" },
        delivery: { mode: "suppress" },
      }),
    ];

    const result = evaluateTriageRules(rules, { kind: "bug", metadata: makeMetadata() });
    expect(result).toEqual({
      matchedRuleIds: ["r1", "r2"],
      matchedRuleNames: ["All bugs medium", "Checkout high"],
      assigneeId: "user-2",
      assigneeRuleName: "Checkout high",
      priority: "high",
      priorityRuleName: "Checkout high",
      tagIds: ["tag-bug", "tag-shared", "tag-checkout"],
      tagsRuleName: "All bugs medium, Checkout high",
      delivery: { mode: "only", destinationIds: ["dest-linear"] },
    });
  });

  it("stops evaluating subsequent rules when a matching rule has stopOnMatch", () => {
    const rules: EvaluableTriageRule[] = [
      makeRule({
        id: "r1",
        name: "Keep feature requests in Tellfix",
        position: 0,
        conditions: [{ field: "kind", operator: "is", value: "feature" }],
        actions: { tagIds: ["tag-feature"] },
        delivery: { mode: "suppress" },
        stopOnMatch: true,
      }),
      makeRule({
        id: "r2",
        name: "Fallback",
        position: 1,
        conditions: [{ field: "url", operator: "contains", value: "/checkout" }],
        actions: { priority: "urgent" },
        delivery: { mode: "only", destinationIds: ["dest-gh"] },
      }),
    ];

    const result = evaluateTriageRules(rules, { kind: "feature", metadata: makeMetadata() });
    expect(result.matchedRuleIds).toEqual(["r1"]);
    expect(result.priority).toBeUndefined();
    expect(result.tagIds).toEqual(["tag-feature"]);
    expect(result.tagsRuleName).toBe("Keep feature requests in Tellfix");
    expect(result.delivery).toEqual({ mode: "suppress" });
  });

  it("returns empty default outcome when no rules exist or none match", () => {
    expect(evaluateTriageRules([], { kind: "bug", metadata: makeMetadata() })).toEqual({
      matchedRuleIds: [],
      matchedRuleNames: [],
      tagIds: [],
      delivery: { mode: "default" },
    });
  });
});

describe("hasRuleEffect", () => {
  it("requires at least one action or non-default delivery", () => {
    expect(hasRuleEffect({}, { mode: "default" })).toBe(false);
    expect(hasRuleEffect({ tagIds: [] }, { mode: "default" })).toBe(false);
    expect(hasRuleEffect({ priority: "low" }, { mode: "default" })).toBe(true);
    expect(hasRuleEffect({ assigneeId: "u1" }, { mode: "default" })).toBe(true);
    expect(hasRuleEffect({ tagIds: ["t1"] }, { mode: "default" })).toBe(true);
    expect(hasRuleEffect({}, { mode: "suppress" })).toBe(true);
  });
});
