import { Suspense, useState, type ComponentProps } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router";
import type { Project } from "@tellfix/shared";

import { AiKeyEditor } from "../components/AiKeyEditor";
import { AppsEditor } from "../components/AppsEditor";
import { CopyButton } from "../components/CopyButton";
import { DomainsEditor } from "../components/DomainsEditor";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { InstallSnippet } from "../components/InstallSnippet";
import { LazyCsvImportWizard } from "../components/LazyCsvImportWizard";
import { WidgetBrandingEditor } from "../components/WidgetBrandingEditor";
import { WidgetLocaleEditor } from "../components/WidgetLocaleEditor";
import { WidgetTargetingEditor } from "../components/WidgetTargetingEditor";
import { NotificationsEditor } from "../components/NotificationsEditor";
import { PortalSettingsEditor } from "../components/PortalSettingsEditor";
import { WidgetFormFieldsEditor } from "../components/WidgetFormFieldsEditor";
import { ProjectTagsSettings } from "../components/ProjectTagsSettings";
import { ReviewLinks } from "../components/ReviewLinks";
import { SentryOrgEditor } from "../components/SentryOrgEditor";
import { SettingsPage, SettingsSection } from "../components/SettingsLayout";
import { TriageRulesSettings } from "../components/TriageRulesSettings";
import { VerifyInstallPanel } from "../components/VerifyInstallPanel";
import { Button } from "../components/ui/button";
import { FormField } from "../components/ui/form-field";
import { Input } from "../components/ui/input";
import { Loading } from "../components/ui/loading";
import { api, isAuthRedirect } from "../lib/api";
import { forgetIssueLists } from "../lib/boot-cache";
import { oauthCallbackProvider, withoutOauthParams } from "../lib/destinations";
import { destinationsTab } from "../lib/destinations-tab-loader";
import { useModules } from "../lib/modules";
import { FEATURE_BUTTON_SNIPPET, nativeSdkShipped } from "../lib/snippet";
import { canAdmin } from "../lib/team";
import { DestinationDataProvider } from "../lib/use-destination-data";
import { LAST_PROJECT_KEY, savedFields, useProject, withImported, type ProjectChange } from "../lib/useProject";
import { saveLabel, useSaveFeedback } from "../lib/use-save-feedback";
import { usePageTitle } from "../lib/page-title";
import { cn } from "../lib/utils";

type SettingsTab = "general" | "install" | "automations" | "destinations" | "tools";

function ProjectName({
  project,
  editable,
  onRenamed,
}: {
  project: Project;
  editable: boolean;
  onRenamed: (changed: ProjectChange) => void;
}) {
  const [value, setValue] = useState(project.name);
  const [prevName, setPrevName] = useState(project.name);
  if (prevName !== project.name) {
    setPrevName(project.name);
    setValue(project.name);
  }
  const feedback = useSaveFeedback();

  if (!editable) {
    return <div className="rounded-xl bg-elevated px-4 py-3 text-sm text-emphasis">{project.name}</div>;
  }

  async function save(e: React.SubmitEvent) {
    e.preventDefault();
    const trimmed = value.trim();
    if (feedback.pending || !trimmed || trimmed === project.name) return;
    await feedback.run(async () => {
      const updated = await api.updateProject(project.id, { name: trimmed });
      onRenamed(savedFields(updated, { name: trimmed }));
    }, "Saved");
  }

  return (
    <form onSubmit={save}>
      <FormField label="Project name" labelClassName="mb-1.5 text-xs text-muted" error={feedback.error}>
        {(control) => (
          <div className="flex items-center gap-2">
            <Input
              {...control}
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                feedback.clear();
              }}
              maxLength={100}
              readOnly={feedback.pending}
              aria-label="Project name"
            />
            <Button
              type="submit"
              variant="secondary"
              aria-disabled={feedback.pending || !value.trim() || value.trim() === project.name}
            >
              {saveLabel(feedback)}
            </Button>
          </div>
        )}
      </FormField>
    </form>
  );
}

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

  async function destroy(e: React.SubmitEvent) {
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
        <form onSubmit={destroy}>
          <FormField
            label={
              <>
                Type <span className="text-emphasis">{project.name}</span> to confirm. All of its reports go with it.
              </>
            }
            className="space-y-3"
            labelClassName="block text-sm text-default"
            error={error}
            errorClassName="mt-0 text-xs text-error"
          >
            {(control) => (
              <div className="space-y-3">
                <Input
                  {...control}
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
              </div>
            )}
          </FormField>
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
      label="Review links"
      hint={
        <>
          A link per person outside your team, such as a client. Opening your site through it names them on every report
          they send, with no account. Revoke it and it stops working at once.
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

function LazyDestinationsList(props: ComponentProps<typeof destinationsTab.Component>) {
  const Component = destinationsTab.Component;
  return <Component {...props} />;
}

export function Settings() {
  const { project, projects, setProject, removeProject } = useProject();
  usePageTitle(project ? `Settings · ${project.name}` : null);
  const { has } = useModules();
  const [searchParams, setSearchParams] = useSearchParams();
  const integrationsOn = has("integrations");
  const triageOn = has("triage");
  const featuresOn = has("features");
  // Back from a tool's OAuth screen (`?github=connected`): read once, when
  // the list mounts, to open that tool's form. The card clears the param.
  const oauthFromUrl = integrationsOn ? oauthCallbackProvider(searchParams) : null;

  // Settings are per-project; there's nothing to configure in the all view.
  if (!project) return <Navigate to="/projects/all" replace />;
  const admin = canAdmin(project.team.role);

  const tabs: Array<{ key: SettingsTab; label: string }> = [
    { key: "general", label: "General" },
    { key: "install", label: "Install" },
    ...(triageOn ? [{ key: "automations" as const, label: "Automations" }] : []),
    ...(integrationsOn ? [{ key: "destinations" as const, label: "Destinations" }] : []),
    { key: "tools", label: "Tools" },
  ];

  const paramTab = searchParams.get("tab");
  // The OAuth return carries no tab: put Destinations in the address before
  // the card mounts and clears its param, so the tab outlives that cleanup
  // and back/forward come back to it.
  if (oauthFromUrl && paramTab === null) {
    const next = new URLSearchParams(searchParams);
    next.set("tab", "destinations");
    return <Navigate to={{ search: `?${next.toString()}` }} replace />;
  }
  const activeTab: SettingsTab = tabs.find((t) => t.key === paramTab)?.key ?? "general";

  function selectTab(next: SettingsTab) {
    if (next === activeTab) return;
    // An OAuth outcome belongs to the Destinations visit it came back to.
    const updated = withoutOauthParams(searchParams);
    if (next === "general") updated.delete("tab");
    else updated.set("tab", next);
    // A history entry per tab, so back and forward move between them.
    setSearchParams(updated);
  }

  return (
    <SettingsPage
      title="Settings"
      subtitle={
        integrationsOn
          ? triageOn
            ? `Project basics, install code, automations, and report destinations for ${project.name}.`
            : `Project basics, install code, and report destinations for ${project.name}.`
          : triageOn
            ? `Project basics, install code, automations, and tools for ${project.name}.`
            : `Project basics, install code, and tools for ${project.name}.`
      }
    >
      <nav aria-label="Settings sections" className="mb-8 flex flex-wrap items-center gap-1">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => selectTab(t.key)}
            aria-current={activeTab === t.key ? "page" : undefined}
            className={cn(
              "border-b-2 px-3 py-2 text-sm focus-ring",
              activeTab === t.key
                ? "border-current text-emphasis"
                : "border-transparent text-muted hover:text-emphasis",
            )}
          >
            {t.label}
          </button>
        ))}
      </nav>

      {activeTab === "general" && (
        <div>
          <SettingsSection
            label="Name"
            hint={
              admin
                ? "Shown in the sidebar and across reports."
                : "Shown in the sidebar and across reports. Team admins change settings."
            }
          >
            <ProjectName key={project.id} project={project} editable={admin} onRenamed={setProject} />
          </SettingsSection>

          <SettingsSection label="Project key" hint="Identifies this project in the snippet.">
            <div className="flex items-center justify-between gap-3 rounded-xl bg-elevated px-4 py-3">
              <code className="truncate text-xs text-default sm:text-sm" title={project.key}>
                {project.key}
              </code>
              <CopyButton text={project.key} />
            </div>
          </SettingsSection>

          {has("collaboration") && (
            <SettingsSection
              label="Tags"
              hint="Governed labels shared across this project's reports. Renaming or deleting a tag updates every report immediately."
            >
              <ProjectTagsSettings key={`tags:${project.id}`} projectId={project.id} canManage={admin} />
            </SettingsSection>
          )}

          {admin ? (
            <SettingsSection label="Domains" hint="Only these sites can send feedback.">
              <div className="rounded-xl bg-elevated px-4 py-3.5">
                <DomainsEditor
                  key={`domains:${project.id}`}
                  projectId={project.id}
                  origins={project.allowedOrigins}
                  onChange={(allowedOrigins) => setProject({ id: project.id, allowedOrigins })}
                />
              </div>
            </SettingsSection>
          ) : (
            <SettingsSection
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

          <SettingsSection
            label="Widget targeting"
            hint={
              admin
                ? "Control which URL paths, devices, and user segments see the floating widget."
                : "Control which URL paths, devices, and user segments see the floating widget. Team admins change settings."
            }
          >
            <WidgetTargetingEditor
              key={`targeting:${project.id}`}
              project={project}
              admin={admin}
              onChange={setProject}
            />
          </SettingsSection>

          {/* Hidden, like the install tabs, until an SDK can send an app
              report; shown anyway once a project has apps listed (set
              through the API), so a filter is never out of sight. */}
          {(nativeSdkShipped() || project.allowedApps.length > 0) && (
            <SettingsSection
              label="Apps"
              hint={
                admin
                  ? "Only these iOS and Android apps can send reports."
                  : "Only these iOS and Android apps can send reports. Team admins change settings."
              }
            >
              {admin ? (
                <div className="rounded-xl bg-elevated px-4 py-3.5">
                  <AppsEditor
                    key={`apps:${project.id}`}
                    projectId={project.id}
                    apps={project.allowedApps}
                    onChange={(allowedApps) => setProject({ id: project.id, allowedApps })}
                  />
                </div>
              ) : (
                <div className="rounded-xl bg-elevated px-4 py-3.5 text-sm text-default">
                  {project.allowedApps.length > 0 ? (
                    <span className="text-xs">{project.allowedApps.join(", ")}</span>
                  ) : (
                    "Any app."
                  )}
                </div>
              )}
            </SettingsSection>
          )}

          {project.widgetBranding && (
            <SettingsSection
              label="Widget branding"
              hint="Match the embedded widget to your brand colors, button text, and logo."
            >
              <WidgetBrandingEditor key={project.id} project={project} admin={admin} onChange={setProject} />
            </SettingsSection>
          )}

          <SettingsSection
            label="Widget form fields"
            hint={
              admin
                ? "Ask reporters for structured details in the widget's bug and feature forms. Answers appear on the report, webhook, and ticket. Comments, the browser extension, and mobile apps don't ask for them, so a report can still arrive without a required answer."
                : "Ask reporters for structured details in the widget's bug and feature forms. Answers appear on the report, webhook, and ticket. Comments, the browser extension, and mobile apps don't ask for them, so a report can still arrive without a required answer. Team admins change settings."
            }
          >
            <WidgetFormFieldsEditor
              key={`form-fields:${project.id}`}
              project={project}
              admin={admin}
              onChange={setProject}
            />
          </SettingsSection>

          <SettingsSection
            label="Widget language & copy"
            hint={
              admin
                ? "Choose the widget's language and customize key visitor-facing text."
                : "Choose the widget's language and customize key visitor-facing text. Team admins change settings."
            }
          >
            <WidgetLocaleEditor key={`locale:${project.id}`} project={project} admin={admin} onChange={setProject} />
          </SettingsSection>

          <SettingsSection
            label="Notifications"
            hint={
              admin
                ? "Capture visitor emails in the widget and send automated updates."
                : "Capture visitor emails in the widget and send automated updates. Team admins change settings."
            }
          >
            <NotificationsEditor
              key={`notifications:${project.id}`}
              project={project}
              admin={admin}
              onChange={setProject}
            />
          </SettingsSection>

          {has("features") && (
            <SettingsSection
              label="Public portal"
              hint={
                admin
                  ? "Share a public roadmap and voting board for features you choose to publish. Private reports and customer identities never leave your dashboard."
                  : "Share a public roadmap and voting board for features you choose to publish. Team admins change settings."
              }
            >
              <PortalSettingsEditor
                key={`portal:${project.id}`}
                project={project}
                admin={admin}
                onChange={setProject}
              />
            </SettingsSection>
          )}

          {admin && (
            <SettingsSection label="Danger zone" hint="This can't be undone.">
              <DangerZone
                key={`danger:${project.id}`}
                project={project}
                projects={projects}
                onDeleted={removeProject}
              />
            </SettingsSection>
          )}
        </div>
      )}

      {activeTab === "install" && (
        <div>
          <SettingsSection
            label="Install"
            hint="Pick where your app runs, add Tellfix there, then check the connection below."
          >
            <div className="space-y-4">
              <InstallSnippet
                projectKey={project.key}
                projectId={project.id}
                projectName={project.name}
                allowedOrigins={project.allowedOrigins}
                manageDomainsAction={
                  <button
                    type="button"
                    onClick={() => selectTab("general")}
                    className="shrink-0 font-bold text-emphasis underline underline-offset-4 focus-ring"
                  >
                    Manage domains
                  </button>
                }
              />
              <VerifyInstallPanel project={project} onProjectChange={setProject} />
            </div>
          </SettingsSection>

          {has("features") && (
            <SettingsSection
              label="Feature requests"
              hint={
                <>
                  Put a button anywhere in your app. A click opens the widget's feature-request form. From script:{" "}
                  <code>window.Tellfix.start("feature")</code>. In React: <code>useTellfix().start("feature")</code>.
                  The widget's own chooser offers it too.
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
          )}

          {has("reviewLinks") && <ReviewLinksSection project={project} admin={admin} />}
        </div>
      )}

      {activeTab === "automations" && triageOn && (
        <div>
          <TriageRulesSettings
            key={`triage-rules:${project.id}`}
            projectId={project.id}
            teamId={project.team.id}
            canManage={admin}
            integrationsEnabled={integrationsOn}
            collaborationEnabled={has("collaboration")}
          />
        </div>
      )}

      {activeTab === "destinations" && integrationsOn && (
        <div>
          <SettingsSection
            label="Destinations"
            hint={
              admin
                ? "Where every new report is filed, as soon as it arrives."
                : "Where every new report is filed, as soon as it arrives. Team admins change settings."
            }
          >
            <DestinationDataProvider key={`destinations:${project.id}`} teamId={project.team.id} projectId={project.id}>
              <ErrorBoundary variant="inline" resetKey={`destinations:${project.id}`}>
                <Suspense
                  fallback={
                    <div className="rounded-xl bg-elevated px-4 py-3.5">
                      <Loading />
                    </div>
                  }
                >
                  <LazyDestinationsList
                    key={`destinations:${project.id}`}
                    project={project}
                    admin={admin}
                    initialExpanded={oauthFromUrl}
                  />
                </Suspense>
              </ErrorBoundary>
            </DestinationDataProvider>
          </SettingsSection>
        </div>
      )}

      {activeTab === "tools" && (
        <div>
          <SettingsSection
            label="Sentry"
            hint={
              admin
                ? "Your Sentry organization, so a report links to the Sentry error, replay and trace the page had."
                : "Your Sentry organization, so a report links to the Sentry error, replay and trace the page had. Team admins change settings."
            }
          >
            {admin ? (
              <div className="rounded-xl bg-elevated px-4 py-3.5">
                <SentryOrgEditor
                  key={`sentry:${project.id}`}
                  projectId={project.id}
                  sentryOrg={project.sentryOrg}
                  onChange={(sentryOrg) => setProject({ id: project.id, sentryOrg })}
                />
              </div>
            ) : (
              <div className="rounded-xl bg-elevated px-4 py-3.5 text-sm text-default">
                {project.sentryOrg ? `${project.sentryOrg}.sentry.io` : "Not configured."}
              </div>
            )}
          </SettingsSection>

          {has("triage") && (
            <SettingsSection
              label="Duplicate detection"
              hint={
                admin
                  ? "Optional. Without a key, it still works on plain heuristics."
                  : "Optional. Without a key, it still works on plain heuristics. Team admins change settings."
              }
            >
              {admin ? (
                <div className="rounded-xl bg-elevated px-4 py-3.5">
                  <AiKeyEditor
                    key={`ai:${project.id}`}
                    projectId={project.id}
                    hasKey={project.aiKey}
                    onChange={(aiKey) => setProject({ id: project.id, aiKey })}
                  />
                </div>
              ) : (
                <div className="rounded-xl bg-elevated px-4 py-3.5 text-sm text-default">
                  {project.aiKey
                    ? "Using an OpenAI key along with heuristics."
                    : "Using heuristics (no OpenAI key configured)."}
                </div>
              )}
            </SettingsSection>
          )}

          <SettingsSection
            label="Import from CSV"
            hint={
              admin
                ? "Bring existing reports from BugHerd, Marker.io, or another issue tracker into this project. Re-uploading the same file skips reports already imported."
                : "Bring existing reports from BugHerd, Marker.io, or another issue tracker into this project. Team admins run bulk imports."
            }
          >
            <LazyCsvImportWizard
              key={`import:${project.id}`}
              projectId={project.id}
              admin={admin}
              featuresEnabled={featuresOn}
              onImported={(added) => {
                forgetIssueLists();
                setProject(withImported(project, added));
              }}
            />
          </SettingsSection>
        </div>
      )}
    </SettingsPage>
  );
}
