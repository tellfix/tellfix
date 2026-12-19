import { useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import type { Project } from "@tellfix/shared";

import { AiKeyEditor } from "../components/AiKeyEditor";
import { CopyButton } from "../components/CopyButton";
import { AppsEditor } from "../components/AppsEditor";
import { DomainsEditor } from "../components/DomainsEditor";
import { SentryOrgEditor } from "../components/SentryOrgEditor";
import { AzureDevopsDestination } from "../components/AzureDevopsDestination";
import { ClickupDestination } from "../components/ClickupDestination";
import { TrelloDestination } from "../components/TrelloDestination";
import { AsanaDestination } from "../components/AsanaDestination";
import { NotionDestination } from "../components/NotionDestination";
import { MondayDestination } from "../components/MondayDestination";
import { BasecampDestination } from "../components/BasecampDestination";
import { WrikeDestination } from "../components/WrikeDestination";
import { TeamworkDestination } from "../components/TeamworkDestination";
import { GithubDestination } from "../components/GithubDestination";
import { GitlabDestination } from "../components/GitlabDestination";
import { JiraDestination } from "../components/JiraDestination";
import { LinearDestination } from "../components/LinearDestination";
import { ShortcutDestination } from "../components/ShortcutDestination";
import { SlackDestination } from "../components/SlackDestination";
import { WebhookDestination } from "../components/WebhookDestination";
import { DiscordDestination, TeamsDestination } from "../components/ChatDestination";
import { InstallSnippet } from "../components/InstallSnippet";
import { SettingsPage, SettingsSection } from "../components/SettingsLayout";
import { ReviewLinks } from "../components/ReviewLinks";
import { FEATURE_BUTTON_SNIPPET, nativeSdkShipped } from "../lib/snippet";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { api, isAuthRedirect } from "../lib/api";
import { canAdmin } from "../lib/team";
import { LAST_PROJECT_KEY, useProject } from "../lib/useProject";
import { useModules } from "../lib/modules";

function DangerZone({
  project,
  projects,
  onDeleted,
}: {
  project: Project;
  projects: Project[];
  onDeleted: (id: string) => void;
}) {
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function destroy(e: React.FormEvent) {
    e.preventDefault();
    if (name !== project.name) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteProject(project.id);
      localStorage.removeItem(LAST_PROJECT_KEY);
      const next = projects.find((p) => p.id !== project.id);
      onDeleted(project.id);
      navigate(next ? `/projects/${next.id}` : "/", { replace: true });
    } catch (err) {
      if (!isAuthRedirect(err)) setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      {confirming ? (
        <form onSubmit={destroy} className="space-y-3">
          <p className="text-sm text-default">
            Type <span className="text-emphasis">{project.name}</span> to confirm.
            All of its reports go with it.
          </p>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={project.name}
            autoFocus
            disabled={busy}
          />
          <div className="flex items-center gap-2">
            <Button
              type="submit"
              variant="outline"
              size="sm"
              disabled={busy || name !== project.name}
              className="text-error hover:text-error"
            >
              {busy ? "Deleting…" : "Delete this project"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                setConfirming(false);
                setName("");
                setError(null);
              }}
            >
              Cancel
            </Button>
          </div>
          {error && <p className="text-xs text-error">{error}</p>}
        </form>
      ) : (
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm text-default">Delete this project and all its reports.</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="text-error hover:text-error"
            onClick={() => setConfirming(true)}
          >
            Delete project
          </Button>
        </div>
      )}
    </div>
  );
}

/** Review links, for admins and members alike: only admins change them. */
function ReviewLinksSection({ project, admin }: { project: Project; admin: boolean }) {
  return (
    <SettingsSection
      variant="heading"
      label="Review links"
      hint={
        <>
          A link per person outside your team, such as a client. Opening your site through it names them on every
          report they send, with no account. Revoke it and it stops working at once.
          {!admin && " Team admins make and revoke links."}
        </>
      }
    >
      <ReviewLinks
        key={`review-links:${project.id}`}
        projectId={project.id}
        allowedOrigins={project.allowedOrigins}
        admin={admin}
      />
    </SettingsSection>
  );
}

export function Settings() {
  const { project, projects, setProject, removeProject } = useProject();
  const { has } = useModules();

  // Settings are per-project; there's nothing to configure in the all view.
  if (!project) return <Navigate to="/projects/all" replace />;
  const admin = canAdmin(project.team.role);

  return (
    <SettingsPage
      title="Settings"
      subtitle={`Install, key, domains, apps and integrations for ${project.name}.`}
    >
      <SettingsSection
        variant="heading"
        label="Install"
        hint="Paste before </body> on every page you want feedback from."
      >
        <InstallSnippet projectKey={project.key} />
      </SettingsSection>

      <SettingsSection
        variant="heading"
        label="Feature requests"
        hint={
          <>
            Put a button anywhere in your app. A click opens the widget's feature-request form. From
            script: <code>window.Tellfix.start("feature")</code>. In React:{" "}
            <code>useTellfix().start("feature")</code>. The widget's own chooser offers it too.
          </>
        }
      >
        <div className="overflow-hidden rounded-xl bg-elevated">
          <div className="flex items-center justify-between px-3 pt-2">
            <span className="text-xs text-muted">Your app</span>
            <CopyButton text={FEATURE_BUTTON_SNIPPET} label="Copy button" />
          </div>
          <code className="block overflow-x-auto whitespace-pre-wrap break-all p-3 text-xs leading-relaxed text-default">
            {FEATURE_BUTTON_SNIPPET}
          </code>
        </div>
      </SettingsSection>

      <SettingsSection variant="heading" label="Project key" hint="Identifies this project in the snippet.">
        <div className="flex items-center justify-between gap-3 rounded-xl bg-elevated px-4 py-3">
          <code className="truncate text-xs text-default sm:text-sm">
            {project.key}
          </code>
          <CopyButton text={project.key} />
        </div>
      </SettingsSection>

      {admin ? (
        <>
          <SettingsSection variant="heading" label="Domains" hint="Only these sites can send feedback.">
            <div className="rounded-xl bg-elevated px-4 py-3.5">
              <DomainsEditor
                key={`domains:${project.id}`}
                projectId={project.id}
                origins={project.allowedOrigins}
                onChange={(allowedOrigins) => setProject({ ...project, allowedOrigins })}
              />
            </div>
          </SettingsSection>

          {/* Hidden, like the install tabs, until an SDK can send an app
              report; shown anyway once a project has apps listed (set
              through the API), so a filter is never out of sight. */}
          {(nativeSdkShipped() || project.allowedApps.length > 0) && (
            <SettingsSection variant="heading" label="Apps" hint="Only these iOS and Android apps can send reports.">
              <div className="rounded-xl bg-elevated px-4 py-3.5">
                <AppsEditor
                  key={`apps:${project.id}`}
                  projectId={project.id}
                  apps={project.allowedApps}
                  onChange={(allowedApps) => setProject({ ...project, allowedApps })}
                />
              </div>
            </SettingsSection>
          )}

          <SettingsSection
            variant="heading"
            label="Sentry"
            hint="Your Sentry organization, so a report links to the Sentry error, replay and trace the page had."
          >
            <div className="rounded-xl bg-elevated px-4 py-3.5">
              <SentryOrgEditor
                key={`sentry:${project.id}`}
                projectId={project.id}
                sentryOrg={project.sentryOrg}
                onChange={(sentryOrg) => setProject({ ...project, sentryOrg })}
              />
            </div>
          </SettingsSection>

          {has("triage") && (
            <SettingsSection
              variant="heading"
              label="Duplicate detection"
              hint="Optional. Without a key, it still works on plain heuristics."
            >
              <div className="rounded-xl bg-elevated px-4 py-3.5">
                <AiKeyEditor
                  key={`ai:${project.id}`}
                  projectId={project.id}
                  hasKey={project.aiKey}
                  onChange={(aiKey) => setProject({ ...project, aiKey })}
                />
              </div>
            </SettingsSection>
          )}

          {has("reviewLinks") && <ReviewLinksSection project={project} admin />}

          {has("integrations") && (
            <SettingsSection variant="heading" label="Destinations" hint="Where every new report is filed, as soon as it arrives.">
              <div className="space-y-2.5">
                {/* keyed: one project's loaded state, notice or half-filled
                    form must not carry over to the next. Distinct per
                    sibling, or React sees duplicate keys. */}
                <GithubDestination
                  key={`github:${project.id}`}
                  projectId={project.id}
                  projectName={project.name}
                  teamId={project.team.id}
                  teamName={project.team.name}
                />
                <AzureDevopsDestination
                  key={`azure:${project.id}`}
                  projectId={project.id}
                  projectName={project.name}
                  teamId={project.team.id}
                  teamName={project.team.name}
                />
                <GitlabDestination
                  key={`gitlab:${project.id}`}
                  projectId={project.id}
                  projectName={project.name}
                  teamId={project.team.id}
                  teamName={project.team.name}
                />
                <JiraDestination
                  key={`jira:${project.id}`}
                  projectId={project.id}
                  projectName={project.name}
                  teamId={project.team.id}
                  teamName={project.team.name}
                />
                <LinearDestination
                  key={`linear:${project.id}`}
                  projectId={project.id}
                  projectName={project.name}
                  teamId={project.team.id}
                  teamName={project.team.name}
                />
                <ShortcutDestination
                  key={`shortcut:${project.id}`}
                  projectId={project.id}
                  projectName={project.name}
                  teamId={project.team.id}
                  teamName={project.team.name}
                />
                <ClickupDestination
                  key={`clickup:${project.id}`}
                  projectId={project.id}
                  projectName={project.name}
                  teamId={project.team.id}
                  teamName={project.team.name}
                />
                <TrelloDestination
                  key={`trello:${project.id}`}
                  projectId={project.id}
                  projectName={project.name}
                  teamId={project.team.id}
                  teamName={project.team.name}
                />
                <AsanaDestination
                  key={`asana:${project.id}`}
                  projectId={project.id}
                  projectName={project.name}
                  teamId={project.team.id}
                  teamName={project.team.name}
                />
                <NotionDestination
                  key={`notion:${project.id}`}
                  projectId={project.id}
                  projectName={project.name}
                  teamId={project.team.id}
                  teamName={project.team.name}
                />
                <MondayDestination
                  key={`monday:${project.id}`}
                  projectId={project.id}
                  projectName={project.name}
                  teamId={project.team.id}
                  teamName={project.team.name}
                />
                <BasecampDestination
                  key={`basecamp:${project.id}`}
                  projectId={project.id}
                  projectName={project.name}
                  teamId={project.team.id}
                  teamName={project.team.name}
                />
                <WrikeDestination
                  key={`wrike:${project.id}`}
                  projectId={project.id}
                  projectName={project.name}
                  teamId={project.team.id}
                  teamName={project.team.name}
                />
                <TeamworkDestination
                  key={`teamwork:${project.id}`}
                  projectId={project.id}
                  projectName={project.name}
                  teamId={project.team.id}
                  teamName={project.team.name}
                />
                <SlackDestination
                  key={`slack:${project.id}`}
                  projectId={project.id}
                  projectName={project.name}
                  teamId={project.team.id}
                  teamName={project.team.name}
                />
                <TeamsDestination
                  key={`teams:${project.id}`}
                  projectId={project.id}
                  teamId={project.team.id}
                />
                <DiscordDestination
                  key={`discord:${project.id}`}
                  projectId={project.id}
                  teamId={project.team.id}
                />
                <WebhookDestination
                  key={`webhook:${project.id}`}
                  projectId={project.id}
                  projectName={project.name}
                  teamId={project.team.id}
                />
              </div>
            </SettingsSection>
          )}

          <SettingsSection variant="heading" label="Danger zone" hint="This can't be undone.">
            <DangerZone
              key={`danger:${project.id}`}
              project={project}
              projects={projects}
              onDeleted={removeProject}
            />
          </SettingsSection>
        </>
      ) : (
        <SettingsSection
          variant="heading"
          label="Domains"
          hint="Only these sites can send feedback. Team admins change domains and integrations."
        >
          <div className="rounded-xl bg-elevated px-4 py-3.5 text-sm text-default">
            {project.allowedOrigins.length > 0 ? (
              <span className="text-xs">{project.allowedOrigins.join(", ")}</span>
            ) : (
              "Any site."
            )}
          </div>
        </SettingsSection>
      )}
      {!admin && has("reviewLinks") && <ReviewLinksSection project={project} admin={false} />}
    </SettingsPage>
  );
}
