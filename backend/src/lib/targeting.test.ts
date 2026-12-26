import { describe, expect, it } from "vitest";
import {
  MAX_TARGETING_EXCLUDE_PATHS,
  MAX_TARGETING_INCLUDE_PATHS,
  MAX_TARGETING_SEGMENTS,
  widgetTargetingSchema,
} from "./targeting.ts";

describe("widgetTargetingSchema", () => {
  it("normalizes empty policies and all-device policies to null", () => {
    expect(widgetTargetingSchema.parse(null)).toBeNull();
    expect(widgetTargetingSchema.parse({})).toBeNull();
    expect(widgetTargetingSchema.parse({ includePaths: [], excludePaths: [], segments: [] })).toBeNull();
    expect(widgetTargetingSchema.parse({ devices: ["desktop", "tablet", "mobile"] })).toBeNull();
  });

  it("accepts valid include/exclude paths, devices, and segments", () => {
    const parsed = widgetTargetingSchema.parse({
      includePaths: [" /app/* ", "/app/*"],
      excludePaths: ["/checkout/*", "/auth/**"],
      devices: ["desktop", "tablet"],
      segments: [{ field: " Plan ", operator: "equals", value: " Beta " }],
    });
    expect(parsed).toEqual({
      includePaths: ["/app/*"],
      excludePaths: ["/checkout/*", "/auth/**"],
      devices: ["desktop", "tablet"],
      segments: [{ field: "Plan", operator: "equals", value: "Beta" }],
    });
  });

  it("rejects invalid path patterns", () => {
    expect(widgetTargetingSchema.safeParse({ includePaths: ["checkout/*"] }).success).toBe(false);
    expect(widgetTargetingSchema.safeParse({ excludePaths: ["/checkout?a=1"] }).success).toBe(false);
    expect(widgetTargetingSchema.safeParse({ excludePaths: ["/checkout#top"] }).success).toBe(false);
    expect(widgetTargetingSchema.safeParse({ includePaths: ["/bad pattern"] }).success).toBe(false);
    expect(widgetTargetingSchema.safeParse({ includePaths: ["/checkout/***"] }).success).toBe(false);
  });

  it("enforces rule count caps", () => {
    expect(
      widgetTargetingSchema.safeParse({
        includePaths: Array.from({ length: MAX_TARGETING_INCLUDE_PATHS + 1 }, (_, i) => `/p${i}`),
      }).success,
    ).toBe(false);
    expect(
      widgetTargetingSchema.safeParse({
        excludePaths: Array.from({ length: MAX_TARGETING_EXCLUDE_PATHS + 1 }, (_, i) => `/e${i}`),
      }).success,
    ).toBe(false);
    expect(
      widgetTargetingSchema.safeParse({
        segments: Array.from({ length: MAX_TARGETING_SEGMENTS + 1 }, (_, i) => ({
          field: `F${i}`,
          operator: "equals",
          value: "1",
        })),
      }).success,
    ).toBe(false);
  });
});
