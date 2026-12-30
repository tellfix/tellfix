import type { WidgetTargeting, WidgetTargetingDevice } from "@tellfix/shared";
import { z } from "zod";

export const MAX_TARGETING_INCLUDE_PATHS = 50;
export const MAX_TARGETING_EXCLUDE_PATHS = 50;
export const MAX_TARGETING_SEGMENTS = 20;
export const MAX_TARGETING_PATH_LENGTH = 200;
export const MAX_TARGETING_FIELD_LENGTH = 100;
export const MAX_TARGETING_VALUE_LENGTH = 200;

const DEVICES: readonly WidgetTargetingDevice[] = ["desktop", "tablet", "mobile"];

/** True for a safe URL pathname glob starting with `/` (supports `*` and `**`,
 *  no whitespace, query string, hash, triple-star, or control chars). */
export function isValidTargetingPathPattern(raw: string): boolean {
  const pattern = raw.trim();
  if (pattern.length === 0 || pattern.length > MAX_TARGETING_PATH_LENGTH) return false;
  if (!pattern.startsWith("/")) return false;
  if (/\s/.test(pattern)) return false;
  if (pattern.includes("?") || pattern.includes("#")) return false;
  if (pattern.includes("***")) return false;
  for (let i = 0; i < pattern.length; i += 1) {
    const code = pattern.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

const pathPattern = z
  .string()
  .trim()
  .refine(
    isValidTargetingPathPattern,
    "must be a URL path starting with / using * or ** wildcards (no spaces, ?, or #)",
  );

const deviceEnum = z.enum(["desktop", "tablet", "mobile"]);

const segmentRule = z.object({
  field: z.string().trim().min(1, "field is required").max(MAX_TARGETING_FIELD_LENGTH),
  operator: z.enum(["equals", "not_equals", "contains"]),
  value: z.string().trim().min(1, "value is required").max(MAX_TARGETING_VALUE_LENGTH),
});

/** Normalize a validated targeting object: deduplicate arrays, drop `devices`
 *  when all three are selected, and return `null` when nothing restricts visibility. */
export function normalizeTargeting(policy: WidgetTargeting | null | undefined): WidgetTargeting | null {
  if (!policy) return null;
  const includePaths = [...new Set((policy.includePaths ?? []).map((p) => p.trim()).filter(Boolean))];
  const excludePaths = [...new Set((policy.excludePaths ?? []).map((p) => p.trim()).filter(Boolean))];
  const rawDevices = [...new Set(policy.devices ?? [])].filter((d): d is WidgetTargetingDevice => DEVICES.includes(d));
  const devices = rawDevices.length > 0 && rawDevices.length < DEVICES.length ? rawDevices : [];
  const segments = (policy.segments ?? [])
    .map((rule) => ({
      field: rule.field.trim(),
      operator: rule.operator,
      value: rule.value.trim(),
    }))
    .filter((rule) => rule.field.length > 0 && rule.value.length > 0);

  if (includePaths.length === 0 && excludePaths.length === 0 && devices.length === 0 && segments.length === 0) {
    return null;
  }

  return {
    ...(includePaths.length > 0 && { includePaths }),
    ...(excludePaths.length > 0 && { excludePaths }),
    ...(devices.length > 0 && { devices }),
    ...(segments.length > 0 && { segments }),
  };
}

/** Zod schema for `PATCH /api/projects/:id` `widgetTargeting`. */
export const widgetTargetingSchema = z
  .object({
    includePaths: z.array(pathPattern).max(MAX_TARGETING_INCLUDE_PATHS).optional(),
    excludePaths: z.array(pathPattern).max(MAX_TARGETING_EXCLUDE_PATHS).optional(),
    devices: z.array(deviceEnum).max(DEVICES.length).optional(),
    segments: z.array(segmentRule).max(MAX_TARGETING_SEGMENTS).optional(),
  })
  .nullable()
  .transform((value) => normalizeTargeting(value));
