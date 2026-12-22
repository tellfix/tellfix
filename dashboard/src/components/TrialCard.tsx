import type { Trial } from "@tellfix/shared";
import { Link } from "react-router";

import { preloadPage } from "../lib/route-preload";
import { Button } from "./ui/button";

/** Compact monochrome trial countdown card anchored above the sidebar account menu. */
export function TrialCard({ trial }: { trial: Trial }) {
  const days = trial.daysRemaining;
  const label = days === 1 ? "1 day left" : `${days} days left`;
  const pct = trial.totalDays > 0 ? Math.min(100, Math.max(0, Math.round((days / trial.totalDays) * 100))) : 0;

  return (
    <div className="rounded-xl bg-elevated p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted">Free trial</span>
        <span className="text-xs font-bold text-emphasis">{label}</span>
      </div>
      <div
        role="progressbar"
        aria-label="Free trial days remaining"
        aria-valuemin={0}
        aria-valuemax={trial.totalDays}
        aria-valuenow={days}
        className="mt-2 h-1 w-full overflow-hidden rounded-full bg-interactive-hover"
      >
        <div className="h-full rounded-full bg-brand" style={{ width: `${pct}%` }} />
      </div>
      <Button asChild size="sm" className="mt-3 w-full">
        <Link
          to="/billing"
          onPointerEnter={() => void preloadPage("Billing")}
          onFocus={() => void preloadPage("Billing")}
        >
          Choose a plan
        </Link>
      </Button>
    </div>
  );
}
