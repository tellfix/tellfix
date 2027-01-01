import type {
  ReportField,
  WidgetTargeting,
  WidgetTargetingDevice,
  WidgetTargetingSegmentOperator,
  WidgetTargetingSegmentRule,
} from "@tellfix/shared";

/** Maximum URL path include patterns stored per project. */
export const MAX_TARGETING_INCLUDE_PATHS = 50;
/** Maximum URL path exclude patterns stored per project. */
export const MAX_TARGETING_EXCLUDE_PATHS = 50;
/** Maximum user-segment conditions stored per project. */
export const MAX_TARGETING_SEGMENTS = 20;
/** Maximum length of a single URL path pattern. */
export const MAX_TARGETING_PATH_LENGTH = 200;
/** Maximum length of a segment field label. */
export const MAX_TARGETING_FIELD_LENGTH = 100;
/** Maximum length of a segment comparison value. */
export const MAX_TARGETING_VALUE_LENGTH = 200;

export const WIDGET_TARGETING_DEVICES: readonly WidgetTargetingDevice[] = ["desktop", "tablet", "mobile"];
export const WIDGET_TARGETING_OPERATORS: readonly WidgetTargetingSegmentOperator[] = [
  "equals",
  "not_equals",
  "contains",
];

/** Viewport width breakpoints (in CSS pixels) matching standard responsive tiers. */
export const TABLET_MIN_WIDTH = 768;
export const DESKTOP_MIN_WIDTH = 1024;

export type PathPatternValidation = { ok: true; pattern: string } | { ok: false; error: string };

/** Validate and trim a URL path glob pattern (`/` prefix, `*` and `**` wildcards, no query/hash/whitespace). */
export function validateTargetingPathPattern(raw: string): PathPatternValidation {
  const pattern = raw.trim();
  if (!pattern) return { ok: false, error: "Enter a path pattern starting with / (for example, /checkout/*)." };
  if (pattern.length > MAX_TARGETING_PATH_LENGTH) {
    return { ok: false, error: `Path pattern must be ${MAX_TARGETING_PATH_LENGTH} characters or fewer.` };
  }
  if (!pattern.startsWith("/")) {
    return { ok: false, error: "Path pattern must start with / (for example, /checkout/*)." };
  }
  if (/\s/.test(pattern)) {
    return { ok: false, error: "Path pattern cannot contain spaces." };
  }
  if (pattern.includes("?") || pattern.includes("#")) {
    return { ok: false, error: "Path pattern must be a pathname without query parameters or #hash." };
  }
  if (pattern.includes("***")) {
    return { ok: false, error: "Use * for one path segment or ** for multiple segments." };
  }
  // Reject ASCII control characters.
  for (let i = 0; i < pattern.length; i += 1) {
    const code = pattern.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return { ok: false, error: "Path pattern contains invalid control characters." };
    }
  }
  return { ok: true, pattern };
}

/** Normalize a URL pathname for matching: strip query/hash, decode it (the
 *  browser's `/caf%C3%A9` is the `/café` someone types), ensure leading `/`,
 *  collapse duplicate slashes, and strip a trailing `/` (except for root `/`). */
export function normalizePathname(raw: string): string {
  const trimmed = raw.trim();
  const cut = trimmed.search(/[?#]/);
  const withoutSuffix = decodePath(cut >= 0 ? trimmed.slice(0, cut) : trimmed);
  if (!withoutSuffix) return "/";
  const withSlash = withoutSuffix.startsWith("/") ? withoutSuffix : `/${withoutSuffix}`;
  const collapsed = withSlash.replace(/\/{2,}/g, "/");
  return collapsed.length > 1 && collapsed.endsWith("/") ? collapsed.slice(0, -1) : collapsed;
}

/** `decodeURI`, which leaves an escaped `/`, `?` or `#` escaped. A malformed
 *  escape is matched as written. */
function decodePath(path: string): string {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

/** Linear-time single-segment glob match where `*` matches zero or more chars
 *  within one path segment. Uses the classic two-pointer algorithm (O(n + m),
 *  no backtracking regex). */
function matchSegment(patternSeg: string, pathSeg: string): boolean {
  let p = 0;
  let s = 0;
  let star = -1;
  let match = 0;
  while (s < pathSeg.length) {
    // The wildcard first: a `*` in the address itself is only a character.
    if (p < patternSeg.length && patternSeg[p] === "*") {
      star = p;
      match = s;
      p += 1;
    } else if (p < patternSeg.length && patternSeg[p] === pathSeg[s]) {
      p += 1;
      s += 1;
    } else if (star !== -1) {
      p = star + 1;
      match += 1;
      s = match;
    } else {
      return false;
    }
  }
  while (p < patternSeg.length && patternSeg[p] === "*") p += 1;
  return p === patternSeg.length;
}

function splitSegments(normalizedPath: string): string[] {
  if (normalizedPath === "/") return [];
  return normalizedPath.slice(1).split("/");
}

/** Safe, non-backtracking glob matcher for URL pathnames.
 *  - `*` matches any characters within a single path segment (no `/`).
 *  - `**` matches zero or more path segments (including `/`).
 *  - Exact paths match ignoring a trailing slash (e.g. `/pricing` matches `/pricing/`). */
export function matchPathPattern(pattern: string, pathname: string): boolean {
  const normPattern = normalizePathname(pattern);
  const normPath = normalizePathname(pathname);
  if (normPattern === "/**") return true;
  if (normPattern === normPath) return true;

  const pSegs = splitSegments(normPattern);
  const sSegs = splitSegments(normPath);

  // Two-pointer matching over path segments where `**` is the multi-segment wildcard.
  let p = 0;
  let s = 0;
  let doubleStar = -1;
  let match = 0;
  while (s < sSegs.length) {
    const pSeg = pSegs[p];
    const sSeg = sSegs[s];
    if (pSeg === "**") {
      doubleStar = p;
      match = s;
      p += 1;
    } else if (pSeg !== undefined && sSeg !== undefined && matchSegment(pSeg, sSeg)) {
      p += 1;
      s += 1;
    } else if (doubleStar !== -1) {
      p = doubleStar + 1;
      match += 1;
      s = match;
    } else {
      return false;
    }
  }
  while (p < pSegs.length && pSegs[p] === "**") p += 1;
  return p === pSegs.length;
}

/** Classify a viewport width into `mobile`, `tablet`, or `desktop`. */
export function detectDeviceType(width?: number): WidgetTargetingDevice {
  const w = width ?? (typeof window !== "undefined" ? window.innerWidth : DESKTOP_MIN_WIDTH);
  if (w < TABLET_MIN_WIDTH) return "mobile";
  if (w < DESKTOP_MIN_WIDTH) return "tablet";
  return "desktop";
}

function normalizeKey(s: string): string {
  return s.trim().toLowerCase();
}

/** Evaluate whether a single segment rule matches the current `setFields()` list. */
export function matchesSegmentRule(rule: WidgetTargetingSegmentRule, fields: readonly ReportField[]): boolean {
  const targetField = normalizeKey(rule.field);
  const targetValue = normalizeKey(rule.value);
  const matching = fields.filter((f) => normalizeKey(f.label) === targetField);
  switch (rule.operator) {
    case "equals":
      return matching.some((f) => normalizeKey(f.value) === targetValue);
    case "not_equals":
      return matching.every((f) => normalizeKey(f.value) !== targetValue);
    case "contains":
      return matching.some((f) => normalizeKey(f.value).includes(targetValue));
  }
}

export type TargetingEvaluationReason =
  | "unrestricted"
  | "included_path"
  | "excluded_path"
  | "not_included_path"
  | "device_mismatch"
  | "segment_mismatch";

export interface TargetingEvaluation {
  matched: boolean;
  reason: TargetingEvaluationReason;
  /** The include or exclude pattern that decided the path check, when applicable. */
  matchedPattern?: string;
}

export interface TargetingContext {
  pathname: string;
  device: WidgetTargetingDevice;
  fields?: readonly ReportField[];
}

/** Evaluate a project's targeting policy with deterministic precedence:
 *  1. Exclude URL patterns (deny wins)
 *  2. Include URL patterns (empty means all paths)
 *  3. Device types (empty or all three means all devices)
 *  4. User-segment conditions (AND-ed against `setFields()`) */
export function evaluateWidgetTargeting(
  policy: WidgetTargeting | null | undefined,
  context: TargetingContext,
): TargetingEvaluation {
  if (!policy) return { matched: true, reason: "unrestricted" };

  const excludePaths = policy.excludePaths ?? [];
  for (const pattern of excludePaths) {
    if (matchPathPattern(pattern, context.pathname)) {
      return { matched: false, reason: "excluded_path", matchedPattern: pattern };
    }
  }

  const includePaths = policy.includePaths ?? [];
  let matchedInclude: string | undefined;
  if (includePaths.length > 0) {
    matchedInclude = includePaths.find((pattern) => matchPathPattern(pattern, context.pathname));
    if (!matchedInclude) {
      return { matched: false, reason: "not_included_path" };
    }
  }

  const devices = policy.devices ?? [];
  if (devices.length > 0 && !devices.includes(context.device)) {
    return { matched: false, reason: "device_mismatch" };
  }

  const segments = policy.segments ?? [];
  if (segments.length > 0) {
    const fields = context.fields ?? [];
    for (const rule of segments) {
      if (!matchesSegmentRule(rule, fields)) {
        return { matched: false, reason: "segment_mismatch" };
      }
    }
  }

  return matchedInclude
    ? { matched: true, reason: "included_path", matchedPattern: matchedInclude }
    : { matched: true, reason: "unrestricted" };
}

/** Normalize a targeting policy, dropping empty arrays and returning `null`
 *  when no restrictions remain. */
export function normalizeWidgetTargeting(policy: WidgetTargeting | null | undefined): WidgetTargeting | null {
  if (!policy) return null;
  const includePaths = [...new Set((policy.includePaths ?? []).map((p) => p.trim()).filter(Boolean))];
  const excludePaths = [...new Set((policy.excludePaths ?? []).map((p) => p.trim()).filter(Boolean))];
  const rawDevices = [...new Set(policy.devices ?? [])].filter((d): d is WidgetTargetingDevice =>
    WIDGET_TARGETING_DEVICES.includes(d),
  );
  const devices = rawDevices.length > 0 && rawDevices.length < WIDGET_TARGETING_DEVICES.length ? rawDevices : [];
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

/** Parse untrusted JSON from `/ingest/access` into a sanitized `WidgetTargeting` or undefined. */
export function parseWidgetTargeting(raw: unknown): WidgetTargeting | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const includePaths = Array.isArray(obj.includePaths)
    ? obj.includePaths.filter((p): p is string => typeof p === "string").slice(0, MAX_TARGETING_INCLUDE_PATHS)
    : undefined;
  const excludePaths = Array.isArray(obj.excludePaths)
    ? obj.excludePaths.filter((p): p is string => typeof p === "string").slice(0, MAX_TARGETING_EXCLUDE_PATHS)
    : undefined;
  const devices = Array.isArray(obj.devices)
    ? obj.devices.filter(
        (d): d is WidgetTargetingDevice =>
          typeof d === "string" && (WIDGET_TARGETING_DEVICES as readonly string[]).includes(d),
      )
    : undefined;
  const segments = Array.isArray(obj.segments)
    ? obj.segments
        .filter((s): s is WidgetTargetingSegmentRule => {
          if (!s || typeof s !== "object") return false;
          const r = s as Record<string, unknown>;
          return (
            typeof r.field === "string" &&
            typeof r.value === "string" &&
            typeof r.operator === "string" &&
            (WIDGET_TARGETING_OPERATORS as readonly string[]).includes(r.operator)
          );
        })
        .slice(0, MAX_TARGETING_SEGMENTS)
    : undefined;

  return normalizeWidgetTargeting({ includePaths, excludePaths, devices, segments }) ?? undefined;
}
