import type { FeatureStatus } from "@tellfix/shared";

import { statusLabel } from "../lib/feature";
import { Badge } from "./ui/badge";

// No status colours: what is moving reads brighter than what is waiting or done.
const VARIANT: Record<FeatureStatus, "default" | "strong"> = {
  under_review: "default",
  planned: "strong",
  in_progress: "strong",
  shipped: "strong",
  declined: "default",
};

/** Where a feature stands, as a small plain label. */
export function FeatureStatusBadge({ status }: { status: FeatureStatus }) {
  return (
    <Badge variant={VARIANT[status]} className={status === "declined" ? "line-through" : undefined}>
      {statusLabel(status)}
    </Badge>
  );
}
