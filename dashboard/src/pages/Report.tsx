import { Navigate, useParams } from "react-router-dom";

import { IssueDetailPane } from "../components/IssueDetailPane";
import { useProject } from "../lib/useProject";

/** On a phone the page scrolls, not the box: a report opens at its top, not
 *  wherever the list or the last report was scrolled to. */
const toTop = (box: HTMLDivElement | null) => {
  if (box && getComputedStyle(box).overflowY === "visible") window.scrollTo(0, 0);
};

export function Report() {
  const { project } = useProject();
  const { issueId } = useParams<{ issueId: string }>();
  if (!issueId) return null;
  // All-view rows link to the issue's real project, so this only happens on a
  // hand-typed /projects/all/issues/:id URL.
  if (!project) return <Navigate to="/projects/all" replace />;
  return (
    // Keyed, so each report starts from its own state and, on a wide screen,
    // at the top of its own scroll box; on a phone the window scrolls instead.
    <div key={issueId} ref={toTop} className="min-h-0 flex-1 lg:overflow-y-auto">
      <IssueDetailPane
        issueId={issueId}
        projectId={project.id}
        teamId={project.team?.id}
        teamRole={project.team?.role}
      />
    </div>
  );
}
