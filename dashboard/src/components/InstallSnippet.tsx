import { ChevronRight } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";

import { track } from "../lib/analytics";
import { API_URL } from "../lib/authConfig";
import { installGuideTarget, type InstallGuideState } from "../lib/install-guide";
import {
  cmsProviders,
  DEFAULT_WIDGET_OPTIONS,
  EARLY_SNIPPET_HASH,
  EARLY_TAG,
  installTabs,
  NATIVE_PLATFORMS,
  type CmsProvider,
  type InstallPlatform,
  type WidgetConsoleCapture,
  type WidgetPosition,
  type WidgetSnippetOptions,
  type WidgetThemeOption,
  type WidgetTriggerMode,
} from "../lib/snippet";
import { CodePane } from "./CodePane";
import { CopyButton } from "./CopyButton";
import { RadioGroup, RadioGroupItem } from "./ui/radio-group";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import { Select } from "./ui/select";

const POSITION_OPTIONS: ReadonlyArray<{ value: WidgetPosition; label: string }> = [
  { value: "bottom-right", label: "Bottom right" },
  { value: "bottom-left", label: "Bottom left" },
  { value: "top-right", label: "Top right" },
  { value: "top-left", label: "Top left" },
];

const THEME_OPTIONS: ReadonlyArray<{ value: WidgetThemeOption; label: string }> = [
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
  { value: "system", label: "System" },
];

const TRIGGER_OPTIONS: ReadonlyArray<{ value: WidgetTriggerMode; label: string }> = [
  { value: "floating", label: "Floating button" },
  { value: "manual", label: "Manual trigger" },
];

const CONSOLE_OPTIONS: ReadonlyArray<{ value: WidgetConsoleCapture; label: string }> = [
  { value: "warn", label: "Warnings & errors" },
  { value: "all", label: "All console logs" },
];

export interface InstallSnippetProps {
  projectKey: string;
  projectId?: string;
  projectName?: string;
  /** Project's configured `allowedOrigins`; when supplied, shown inline as a
   *  prerequisite so teams configure domains before testing. */
  allowedOrigins?: readonly string[];
  /** Optional link or button to open the Domains editor in Settings. */
  manageDomainsAction?: ReactNode;
}

/** Multi-platform install hub with interactive widget configuration controls
 *  and inline allowed-domain prerequisites. */
export function InstallSnippet({
  projectKey,
  projectId,
  projectName,
  allowedOrigins,
  manageDomainsAction,
}: InstallSnippetProps) {
  const location = useLocation();
  const endpoint = `${API_URL}/ingest`;
  const tabs = installTabs(undefined, endpoint);
  const providers = cmsProviders(endpoint);
  const [picked, setPicked] = useState<InstallPlatform>("web");
  const [cmsProvider, setCmsProvider] = useState<CmsProvider>("gtm");
  const [options, setOptions] = useState<WidgetSnippetOptions>(() => ({ ...DEFAULT_WIDGET_OPTIONS }));

  const isProjectRoute = location.pathname.startsWith("/projects/");
  const returnTo = isProjectRoute
    ? `${location.pathname}${location.search}`
    : projectId
      ? `/projects/${projectId}/settings?tab=install`
      : undefined;
  const returnLabel = isProjectRoute
    ? location.pathname.endsWith("/settings")
      ? "Back to Settings"
      : "Back to project"
    : projectId
      ? "Back to Settings"
      : undefined;
  const guideState: InstallGuideState = {
    ...(projectId ? { projectId } : {}),
    projectKey,
    ...(projectName ? { projectName } : {}),
    ...(returnTo ? { returnTo } : {}),
    ...(returnLabel ? { returnLabel } : {}),
  };

  const tab = tabs.find((t) => t.platform === picked) ?? tabs[0];
  if (!tab) return null;

  const activeCms = tab.platform === "cms" ? (providers.find((p) => p.id === cmsProvider) ?? providers[0]) : null;
  const file = activeCms ? activeCms.file : tab.file;
  const copyLabel = activeCms?.copyLabel ?? tab.copyLabel ?? "Copy snippet";
  const showOptions = activeCms ? Boolean(activeCms.supportsOptions) : Boolean(tab.supportsOptions);
  const code = activeCms
    ? activeCms.code(projectKey, endpoint, options)
    : tab.code(projectKey, endpoint, projectId, options);

  const panel = (
    <div className="space-y-3">
      {tab.platform === "cms" && providers.length > 1 && activeCms && (
        <RadioGroup
          aria-label="Choose a CMS or tag manager"
          value={activeCms.id}
          onValueChange={setCmsProvider}
          className="flex flex-wrap gap-1.5"
        >
          {providers.map((provider) => (
            <RadioGroupItem
              key={provider.id}
              value={provider.id}
              data-label={provider.label}
              className="bold-width h-7 rounded-md px-2.5 text-xs text-muted hover:bg-interactive-hover hover:text-default data-[state=checked]:bg-elevated data-[state=checked]:font-bold data-[state=checked]:text-emphasis data-[state=checked]:hover:bg-elevated data-[state=checked]:hover:text-emphasis"
            >
              {provider.label}
            </RadioGroupItem>
          ))}
        </RadioGroup>
      )}

      <CodePane file={file} code={code} wrap>
        <CopyButton
          text={code}
          label={copyLabel}
          onCopied={() =>
            track("install_snippet_copied", {
              platform: activeCms ? `cms:${activeCms.id}` : tab.platform,
            })
          }
        />
      </CodePane>

      {showOptions && <WidgetOptionsPanel options={options} onChange={setOptions} />}

      {tab.platform === "ios" && (
        <p className="text-sm text-muted">
          Add the Tellfix library to your app target (iOS 15+). If you restrict apps in Settings, include your bundle
          ID. For voice notes, add NSMicrophoneUsageDescription to Info.plist. To check it works, send a test report:
          the connection check is for websites.{" "}
          <Link
            className="text-emphasis underline focus-ring"
            to={installGuideTarget("/install/ios", projectId)}
            state={guideState}
          >
            iOS install guide
          </Link>
        </p>
      )}

      {tab.platform === "android" && (
        <p className="text-sm text-muted">
          Add the Kotlin SDK from source (Android 7.0+). If you restrict apps in Settings, include your package name.
          For voice notes, declare RECORD_AUDIO in your manifest. To check it works, send a test report: the connection
          check is for websites.{" "}
          <Link
            className="text-emphasis underline focus-ring"
            to={installGuideTarget("/install/android", projectId)}
            state={guideState}
          >
            Android install guide
          </Link>
        </p>
      )}

      {tab.platform === "react-native" && (
        <p className="text-sm text-muted">
          Install the local package and rebuild your app. Expo Go cannot load Tellfix. See the{" "}
          <Link
            className="text-emphasis underline focus-ring"
            to={installGuideTarget("/install/react-native", projectId)}
            state={guideState}
          >
            React Native guide
          </Link>{" "}
          or the{" "}
          <Link
            className="text-emphasis underline focus-ring"
            to={installGuideTarget("/install/expo", projectId)}
            state={guideState}
          >
            Expo guide
          </Link>
          . If you restrict apps, include both app IDs. To check it works, send a test report: the connection check is
          for websites.
        </p>
      )}
      {tab.platform === "flutter" && (
        <p className="text-sm text-muted">
          Add the local plugin and rebuild for Android or iOS. Wrap sensitive widgets in TellfixMask.{" "}
          <Link
            className="text-emphasis underline focus-ring"
            to={installGuideTarget("/install/flutter", projectId)}
            state={guideState}
          >
            Flutter install guide
          </Link>
        </p>
      )}
      {!NATIVE_PLATFORMS.has(tab.platform) && allowedOrigins !== undefined && (
        <AllowedDomainsPrerequisite allowedOrigins={allowedOrigins} manageDomainsAction={manageDomainsAction} />
      )}

      {tab.platform === "web" && (
        <details className="group text-sm">
          <summary className="flex cursor-pointer list-none items-center gap-1 text-muted hover:text-emphasis [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden className="h-3.5 w-3.5 group-open:rotate-90" />
            Optional: errors from before the widget loads
          </summary>
          <div className="mt-2 space-y-2">
            <p className="text-muted">
              Reports carry console errors from when the widget's script runs. To include earlier ones, such as an app
              that fails while it starts, paste this as the first thing in <code>&lt;head&gt;</code>. It keeps up to 50
              errors until the widget loads, and the page still logs them as before.
            </p>
            <CodePane file="<head>" code={EARLY_TAG} wrap>
              <CopyButton text={EARLY_TAG} label="Copy" />
            </CodePane>
            <p className="text-muted">
              If your Content Security Policy blocks inline scripts, add{" "}
              <code className="break-all">{EARLY_SNIPPET_HASH}</code> to <code>script-src</code> (it matches only the
              snippet pasted unchanged), or give the script your nonce.
            </p>
          </div>
        </details>
      )}
    </div>
  );

  if (tabs.length === 1) return panel;
  return (
    <Tabs value={tab.platform} onValueChange={(value) => setPicked(value as InstallPlatform)}>
      <TabsList aria-label="Choose an install channel" className="mb-3">
        {tabs.map((t) => (
          <TabsTrigger key={t.platform} value={t.platform}>
            {t.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map((t) => (
        <TabsContent key={t.platform} value={t.platform}>
          {t.platform === tab.platform && panel}
        </TabsContent>
      ))}
    </Tabs>
  );
}

function WidgetOptionsPanel({
  options,
  onChange,
}: {
  options: WidgetSnippetOptions;
  onChange: (next: WidgetSnippetOptions) => void;
}) {
  const baseId = useId();
  const isCustomized =
    options.position !== DEFAULT_WIDGET_OPTIONS.position ||
    options.theme !== DEFAULT_WIDGET_OPTIONS.theme ||
    options.trigger !== DEFAULT_WIDGET_OPTIONS.trigger ||
    options.featureRequests !== DEFAULT_WIDGET_OPTIONS.featureRequests ||
    options.network !== DEFAULT_WIDGET_OPTIONS.network ||
    options.console !== DEFAULT_WIDGET_OPTIONS.console;

  return (
    <div className="rounded-xl bg-elevated p-3.5" aria-label="Widget options">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <span className="text-xs font-bold text-emphasis">Widget options</span>
        {isCustomized && (
          <button
            type="button"
            onClick={() => onChange({ ...DEFAULT_WIDGET_OPTIONS })}
            className="hit-target-y text-xs text-muted underline underline-offset-4 hover:text-emphasis focus-ring"
          >
            Reset defaults
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="flex flex-col gap-1 text-xs text-muted">
          <span>Position</span>
          <Select
            aria-label="Position"
            value={options.position}
            options={POSITION_OPTIONS}
            onValueChange={(value) => onChange({ ...options, position: value as WidgetPosition })}
            className="h-8 rounded-lg border border-interactive bg-background px-2 text-xs text-default focus-ring"
          />
        </div>

        <div className="flex flex-col gap-1 text-xs text-muted">
          <span>Theme</span>
          <Select
            aria-label="Theme"
            value={options.theme}
            options={THEME_OPTIONS}
            onValueChange={(value) => onChange({ ...options, theme: value as WidgetThemeOption })}
            className="h-8 rounded-lg border border-interactive bg-background px-2 text-xs text-default focus-ring"
          />
        </div>

        <div className="flex flex-col gap-1 text-xs text-muted">
          <span>Trigger mode</span>
          <Select
            aria-label="Trigger mode"
            value={options.trigger}
            options={TRIGGER_OPTIONS}
            onValueChange={(value) => onChange({ ...options, trigger: value as WidgetTriggerMode })}
            className="h-8 rounded-lg border border-interactive bg-background px-2 text-xs text-default focus-ring"
          />
        </div>

        <div className="flex flex-col gap-1 text-xs text-muted">
          <span>Console capture</span>
          <Select
            aria-label="Console capture"
            value={options.console}
            options={CONSOLE_OPTIONS}
            onValueChange={(value) => onChange({ ...options, console: value as WidgetConsoleCapture })}
            className="h-8 rounded-lg border border-interactive bg-background px-2 text-xs text-default focus-ring"
          />
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-4">
        <label htmlFor={`${baseId}-features`} className="flex cursor-pointer items-center gap-2 text-xs text-default">
          <input
            id={`${baseId}-features`}
            type="checkbox"
            checked={options.featureRequests}
            onChange={(e) => onChange({ ...options, featureRequests: e.target.checked })}
            className="h-3.5 w-3.5 rounded border-interactive focus-ring"
          />
          <span>Feature requests</span>
        </label>

        <label htmlFor={`${baseId}-network`} className="flex cursor-pointer items-center gap-2 text-xs text-default">
          <input
            id={`${baseId}-network`}
            type="checkbox"
            checked={options.network}
            onChange={(e) => onChange({ ...options, network: e.target.checked })}
            className="h-3.5 w-3.5 rounded border-interactive focus-ring"
          />
          <span>Network capture</span>
        </label>
      </div>
    </div>
  );
}

function AllowedDomainsPrerequisite({
  allowedOrigins,
  manageDomainsAction,
}: {
  allowedOrigins: readonly string[];
  manageDomainsAction?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-elevated px-3.5 py-2.5 text-xs">
      <p className="text-muted">
        <span className="font-bold text-emphasis">Allowed domains: </span>
        {allowedOrigins.length > 0 ? (
          <>
            Only <code className="text-default">{allowedOrigins.join(", ")}</code> can load the widget and send reports.
            Add your local or staging origin before testing elsewhere.
          </>
        ) : (
          "Any site can load the widget right now. Add your allowed origins in Settings before launching."
        )}
      </p>
      {manageDomainsAction}
    </div>
  );
}
