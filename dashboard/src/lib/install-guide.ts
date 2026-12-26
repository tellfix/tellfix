export interface InstallGuideState {
  projectId?: string;
  projectKey?: string;
  projectName?: string;
  returnTo?: string;
  returnLabel?: string;
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Extracts validated install-guide navigation state from React Router `location.state`. */
export function parseInstallGuideState(raw: unknown): InstallGuideState {
  if (!raw || typeof raw !== "object") return {};
  const record = raw as Record<string, unknown>;
  return {
    projectId: asNonEmptyString(record.projectId),
    projectKey: asNonEmptyString(record.projectKey),
    projectName: asNonEmptyString(record.projectName),
    returnTo: asNonEmptyString(record.returnTo),
    returnLabel: asNonEmptyString(record.returnLabel),
  };
}

/** Builds an `/install/*` link target carrying only `projectId` in the query string
 *  (never `projectKey`). */
export function installGuideTarget(path: string, projectId?: string | null): string {
  if (!projectId) return path;
  const params = new URLSearchParams({ project: projectId });
  return `${path}?${params.toString()}`;
}
