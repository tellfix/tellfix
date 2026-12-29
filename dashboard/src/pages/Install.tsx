import { useSession } from "@hono/auth-js/react";
import type { Project } from "@tellfix/shared";
import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation, useSearchParams } from "react-router";

import { CodePane } from "../components/CodePane";
import { CopyButton } from "../components/CopyButton";
import { SkipLink } from "../components/SkipLink";
import { Wordmark } from "../components/Wordmark";
import { api } from "../lib/api";
import { API_URL } from "../lib/authConfig";
import { cachedProjects, setCachedProjects } from "../lib/boot-cache";
import { installGuideTarget, parseInstallGuideState, type InstallGuideState } from "../lib/install-guide";
import { installTabs } from "../lib/snippet";
import { cn } from "../lib/utils";

const DEFAULT_PROJECT_KEY = "pk_YOUR_KEY";

const PLATFORM_GUIDES = [
  { to: "/install", label: "All guides" },
  { to: "/install/ios", label: "iOS" },
  { to: "/install/android", label: "Android" },
  { to: "/install/react-native", label: "React Native" },
  { to: "/install/expo", label: "Expo" },
  { to: "/install/flutter", label: "Flutter" },
] as const;

interface ResolvedInstallContext {
  projectId: string | undefined;
  projectKey: string;
  hasLiveKey: boolean;
  projectName: string | undefined;
  returnTo: string | undefined;
  returnLabel: string | undefined;
  settingsHref: string;
  guideState: InstallGuideState;
}

function useInstallContext(): ResolvedInstallContext {
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { status: sessionStatus } = useSession();

  const parsedState = parseInstallGuideState(location.state);
  const queryProjectId = searchParams.get("project")?.trim() || undefined;
  const stateMatchesQuery = !queryProjectId || !parsedState.projectId || parsedState.projectId === queryProjectId;
  const projectId = queryProjectId ?? parsedState.projectId;

  const cachedProject = projectId ? (cachedProjects()?.find((p) => p.id === projectId) ?? null) : null;
  const [loaded, setLoaded] = useState<{ projectId: string; project: Project } | null>(null);
  const loadedProject = projectId && loaded?.projectId === projectId ? loaded.project : null;
  const resolvedProject = cachedProject ?? loadedProject;

  const stateKey = stateMatchesQuery ? parsedState.projectKey : undefined;
  const stateName = stateMatchesQuery ? parsedState.projectName : undefined;
  const liveProjectKey = stateKey ?? resolvedProject?.key;
  const projectName = stateName ?? resolvedProject?.name;

  useEffect(() => {
    if (!projectId || sessionStatus !== "authenticated" || (liveProjectKey && projectName)) return;
    let cancelled = false;
    void api
      .listProjects({ redirects: false })
      .then((projects) => {
        // Left already: the cache may have been cleared or updated since.
        if (cancelled) return;
        setCachedProjects(projects);
        const match = projects.find((p) => p.id === projectId);
        if (match) setLoaded({ projectId, project: match });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [projectId, sessionStatus, liveProjectKey, projectName]);

  const hasProjectContext = Boolean(
    liveProjectKey ||
      resolvedProject ||
      (stateMatchesQuery && parsedState.returnTo) ||
      (projectId && sessionStatus === "authenticated"),
  );
  const returnTo =
    (stateMatchesQuery ? parsedState.returnTo : undefined) ??
    (hasProjectContext && projectId ? `/projects/${projectId}/settings?tab=install` : undefined);
  const returnLabel =
    (stateMatchesQuery ? parsedState.returnLabel : undefined) ?? (returnTo ? "Back to Settings" : undefined);
  const settingsHref = hasProjectContext && projectId ? `/projects/${projectId}/settings?tab=install` : "/";

  const guideState: InstallGuideState = {
    ...(projectId ? { projectId } : {}),
    ...(liveProjectKey ? { projectKey: liveProjectKey } : {}),
    ...(projectName ? { projectName } : {}),
    ...(returnTo ? { returnTo } : {}),
    ...(returnLabel ? { returnLabel } : {}),
  };

  return {
    projectId,
    projectKey: liveProjectKey ?? DEFAULT_PROJECT_KEY,
    hasLiveKey: Boolean(liveProjectKey),
    projectName,
    returnTo,
    returnLabel,
    settingsHref,
    guideState,
  };
}

/** The page scrolls here, not a box: a guide opens at its top, not wherever
 *  Settings or the last guide was scrolled to. */
const toTop = (shell: HTMLDivElement | null) => {
  if (shell) window.scrollTo(0, 0);
};

function InstallShell({ context, children }: { context: ResolvedInstallContext; children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <div ref={toTop} className="flex min-h-dvh flex-col bg-background">
      <SkipLink />
      <header>
        <div className="mx-auto flex min-h-14 w-full max-w-2xl flex-wrap items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <Wordmark />
          <nav aria-label="Project navigation" className="flex min-w-0 flex-wrap items-center gap-4 text-sm sm:gap-5">
            {context.projectName && (
              <span className="max-w-44 truncate text-muted" title={context.projectName}>
                {context.projectName}
              </span>
            )}
            {context.returnTo && context.returnLabel && (
              <Link to={context.returnTo} className="shrink-0 text-default hover:text-emphasis focus-ring">
                {context.returnLabel}
              </Link>
            )}
            <Link to="/" className="shrink-0 text-muted hover:text-emphasis focus-ring">
              Your projects
            </Link>
          </nav>
        </div>
      </header>
      <nav
        aria-label="Install guide platforms"
        className="mx-auto flex w-full max-w-2xl flex-wrap items-center gap-5 px-4 pt-2 sm:px-6"
      >
        {PLATFORM_GUIDES.map((guide) => {
          const active = pathname === guide.to;
          return (
            <Link
              key={guide.to}
              to={installGuideTarget(guide.to, context.projectId)}
              state={context.guideState}
              aria-current={active ? "page" : undefined}
              data-label={guide.label}
              className={cn(
                "bold-width border-b-2 pb-1 text-sm focus-ring",
                active ? "border-current font-bold text-emphasis" : "border-transparent text-muted hover:text-emphasis",
              )}
            >
              {guide.label}
            </Link>
          );
        })}
      </nav>
      <main id="main-content" tabIndex={-1} className="flex min-h-0 flex-1 flex-col focus-ring-none">
        <div className="mx-auto w-full max-w-2xl space-y-5 px-4 pb-16 pt-6 text-default sm:px-6">{children}</div>
      </main>
    </div>
  );
}

export function Install() {
  const context = useInstallContext();
  return (
    <InstallShell context={context}>
      <h1 className="text-2xl font-bold text-emphasis">Install Tellfix</h1>
      {context.hasLiveKey ? (
        <p>
          Snippets in these guides already use the public key for {context.projectName ?? "your project"}. Manage keys
          or copy web snippets in{" "}
          <Link className="text-emphasis underline focus-ring" to={context.settingsHref}>
            Settings
          </Link>
          .
        </p>
      ) : (
        <p>
          For a snippet with your project key, open{" "}
          <Link className="text-emphasis underline focus-ring" to={context.settingsHref}>
            {context.settingsHref === "/" ? "project settings" : "Settings"}
          </Link>{" "}
          and choose Install.
        </p>
      )}
      <ul className="space-y-3">
        <li>
          <Link
            className="text-emphasis underline focus-ring"
            to={installGuideTarget("/install/ios", context.projectId)}
            state={context.guideState}
          >
            iOS with SwiftUI or UIKit
          </Link>
        </li>
        <li>
          <Link
            className="text-emphasis underline focus-ring"
            to={installGuideTarget("/install/android", context.projectId)}
            state={context.guideState}
          >
            Android with Compose or Views
          </Link>
        </li>
        <li>
          <Link
            className="text-emphasis underline focus-ring"
            to={installGuideTarget("/install/react-native", context.projectId)}
            state={context.guideState}
          >
            React Native
          </Link>
        </li>
        <li>
          <Link
            className="text-emphasis underline focus-ring"
            to={installGuideTarget("/install/expo", context.projectId)}
            state={context.guideState}
          >
            Expo development builds
          </Link>
        </li>
        <li>
          <Link
            className="text-emphasis underline focus-ring"
            to={installGuideTarget("/install/flutter", context.projectId)}
            state={context.guideState}
          >
            Flutter for Android and iOS
          </Link>
        </li>
        <li>
          <a className="text-emphasis underline focus-ring" href="https://tellfix.app/install">
            Web widget and integrations
          </a>
        </li>
      </ul>
    </InstallShell>
  );
}

export function InstallIOS() {
  const context = useInstallContext();
  const snippet =
    installTabs()
      .find((tab) => tab.platform === "ios")
      ?.code(context.projectKey, `${API_URL}/ingest`) ?? "";
  return (
    <InstallShell context={context}>
      <h1 className="text-2xl font-bold text-emphasis">Tellfix for iOS</h1>
      <p>
        Let people report a bug or suggest a feature from your SwiftUI or UIKit app. You need Swift 6 and an iOS 15 or
        later deployment target.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Add the Swift package</h2>
      <p>
        Download the{" "}
        <a className="text-emphasis underline focus-ring" href="https://github.com/tellfix/tellfix">
          Tellfix source
        </a>
        . In Xcode, choose File, Add Package Dependencies, then Add Local. Select <code>mobile/ios</code> and link the
        Tellfix product to your app target.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Start reporting</h2>
      {context.hasLiveKey ? (
        <p>
          The snippet below already uses the public key for {context.projectName ?? "your project"}. Manage your keys in{" "}
          <Link className="text-emphasis underline focus-ring" to={context.settingsHref}>
            Settings
          </Link>
          , and if you restrict Apps, add the bundle ID of each build you want to test.
        </p>
      ) : (
        <p>
          Replace <code>pk_YOUR_KEY</code> with the public key from{" "}
          <Link className="text-emphasis underline focus-ring" to={context.settingsHref}>
            project settings
          </Link>
          . If you restrict Apps, add the bundle ID of each build you want to test.
        </p>
      )}
      <CodePane file="App.swift" code={snippet} ariaLabel="iOS setup snippet">
        <CopyButton text={snippet} label="Copy snippet" />
      </CodePane>
      <p>
        Shake the device or call <code>Tellfix.open()</code>. For a floating button use <code>.button</code>. For only
        your own control use <code>.manual</code>. In SwiftUI you can also place <code>TellfixButton()</code> in a view.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Protect private details</h2>
      <p>
        Mask sensitive views with <code>.tellfixMasked()</code> or <code>view.tellfixMasked = true</code>. Secure text
        fields are masked automatically. Add <code>NSMicrophoneUsageDescription</code> to Info.plist to offer voice
        notes.
      </p>
      <p>
        Reports include app, device, network type and screen details, the message, a marked screenshot for bugs, any
        voice note and up to 20 entries from <code>Tellfix.log</code>. Identity and custom fields come from your app.
        Review your privacy disclosures before release.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Check the connection</h2>
      <p>
        Open Screenshot on a test screen, draw a box and send a report. In your project, check that the crop matches the
        box and private views are covered.
      </p>
    </InstallShell>
  );
}

export function InstallAndroid() {
  const context = useInstallContext();
  const snippet =
    installTabs()
      .find((tab) => tab.platform === "android")
      ?.code(context.projectKey, `${API_URL}/ingest`) ?? "";
  return (
    <InstallShell context={context}>
      <h1 className="text-2xl font-bold text-emphasis">Tellfix for Android</h1>
      <p>
        Collect bugs and feature requests in Kotlin apps using Views or Jetpack Compose. Use Android 7.0 (API 24) or
        later and compile with API 36.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Add the SDK from source</h2>
      <p>
        Download the{" "}
        <a className="text-emphasis underline focus-ring" href="https://github.com/tellfix/tellfix">
          Tellfix source
        </a>{" "}
        and run <code>./gradlew publishToMavenLocal</code> in its mobile/android folder. You need JDK 21 and Android
        platform 36. Then add <code>mavenLocal()</code> to the repositories in your settings.gradle.kts.
      </p>
      <p>
        In your app’s Gradle dependencies, add <code>implementation("app.tellfix:tellfix-android:0.1.0")</code> for
        Views or <code>implementation("app.tellfix:tellfix-compose:0.1.0")</code> for Compose. The Compose package
        includes the Views SDK.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Start reporting</h2>
      {context.hasLiveKey ? (
        <p>
          The snippet below already uses the public key for {context.projectName ?? "your project"}. Manage your keys in{" "}
          <Link className="text-emphasis underline focus-ring" to={context.settingsHref}>
            Settings
          </Link>
          . If you restrict apps, add each build’s application ID to Settings → Apps. Use an HTTPS endpoint reachable
          from the device.
        </p>
      ) : (
        <p>
          Use the public key from{" "}
          <Link className="text-emphasis underline focus-ring" to={context.settingsHref}>
            Settings → Install
          </Link>
          . If you restrict apps, add each build’s application ID to Settings → Apps. Use an HTTPS endpoint reachable
          from the device.
        </p>
      )}
      <CodePane file="Application.kt" code={snippet} ariaLabel="Android setup snippet">
        <CopyButton text={snippet} label="Copy snippet" />
      </CodePane>
      <p>
        Shake the device or call <code>Tellfix.open()</code>. Use <code>Trigger.BUTTON</code> for a floating button or{" "}
        <code>Trigger.MANUAL</code> for your own controls. In Compose, import <code>app.tellfix.compose.*</code> and add{" "}
        <code>TellfixButton()</code>.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Protect private details</h2>
      <p>
        Use <code>view.tellfixMasked = true</code> or <code>Modifier.tellfixMasked()</code> on sensitive content,
        including Compose password fields. The SDK masks password inputs in Views automatically. To offer voice notes,
        declare <code>android.permission.RECORD_AUDIO</code> in the app manifest.
      </p>
      <p>
        Reports include the message, app, device, network type, screen, up to 20 explicit logs, any identity and fields
        you supply, a screenshot for bugs and any voice note. Review your privacy disclosures before release.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Check the connection</h2>
      <p>
        Choose Screenshot on a test screen. Check the masks, mark a box and send the report. In your project, verify
        that the crop matches the box.
      </p>
    </InstallShell>
  );
}

export function InstallExpo() {
  return <ReactNativeGuide expo />;
}

export function InstallReactNative() {
  return <ReactNativeGuide expo={false} />;
}

const voicePlugin = `["@tellfix/react-native", {
  "voiceNotes": true,
  "microphonePermission": "Record a voice note with your bug report."
}]`;

function ReactNativeGuide({ expo }: { expo: boolean }) {
  const context = useInstallContext();
  const snippet =
    installTabs()
      .find((tab) => tab.platform === "react-native")
      ?.code(context.projectKey, `${API_URL}/ingest`) ?? "";
  return (
    <InstallShell context={context}>
      <h1 className="text-2xl font-bold text-emphasis">Tellfix for {expo ? "Expo" : "React Native"}</h1>
      <p>
        Use a development build. Expo Go cannot load the native SDKs. You need React Native 0.76 or later with Expo
        modules.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Install from source</h2>
      <p>
        Download the{" "}
        <a className="text-emphasis underline focus-ring" href="https://github.com/tellfix/tellfix">
          Tellfix source
        </a>
        . At its root run <code>pnpm install</code>, then <code>cd mobile/react-native</code> and <code>pnpm pack</code>
        . Copy the resulting tarball to your app folder.
      </p>
      {!expo && (
        <p>
          In a bare app without Expo modules, run <code>npx install-expo-modules@latest</code> first. For SDK 52, run{" "}
          <code>npx expo install expo-asset expo-constants expo-file-system expo-font expo-keep-awake</code> so the
          native build can find the Expo dependencies.
        </p>
      )}
      <p>
        In your app run <code>npm install ./tellfix-react-native-0.1.0.tgz</code>. Both native SDKs are included.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Choose whether to offer voice notes</h2>
      {expo ? (
        <>
          <p>
            For voice notes, add this entry to <code>expo.plugins</code> in app.json. Leave it out to skip microphone
            permissions.
          </p>
          <CodePane file="app.json" code={voicePlugin} ariaLabel="Expo voice notes plugin config">
            <CopyButton text={voicePlugin} label="Copy snippet" />
          </CodePane>
          <p>
            Run <code>npx expo install expo-dev-client</code>, <code>npx expo prebuild</code>, then{" "}
            <code>npx expo run:ios</code> or <code>npx expo run:android</code>.
          </p>
        </>
      ) : (
        <>
          <p>
            For voice notes, add <code>NSMicrophoneUsageDescription</code> with a purpose string to Info.plist and
            declare <code>android.permission.RECORD_AUDIO</code> in AndroidManifest.xml.
          </p>
          <p>
            Run <code>npx pod-install</code> for iOS and rebuild your native apps.
          </p>
        </>
      )}
      <h2 className="text-lg font-bold text-emphasis">Start reporting</h2>
      {context.hasLiveKey ? (
        <p>
          The snippet below already uses the public key for {context.projectName ?? "your project"}. Manage your keys in{" "}
          <Link className="text-emphasis underline focus-ring" to={context.settingsHref}>
            Settings
          </Link>
          . Check that your device can reach the endpoint. If you restrict apps, include your iOS bundle ID and Android
          package name.
        </p>
      ) : (
        <p>
          Start once in your app entry point with the public key from{" "}
          <Link className="text-emphasis underline focus-ring" to={context.settingsHref}>
            Settings → Install
          </Link>
          . Check that your device can reach the endpoint. If you restrict apps, include your iOS bundle ID and Android
          package name.
        </p>
      )}
      <CodePane file="App.tsx" code={snippet} ariaLabel={expo ? "Expo setup snippet" : "React Native setup snippet"}>
        <CopyButton text={snippet} label="Copy snippet" />
      </CodePane>
      <p>
        Wrap private views in <code>TellfixMask</code>. JavaScript errors share the last 20 log entries. Pass{" "}
        <code>captureErrors: false</code> to disable automatic collection and <code>voiceNotes: false</code> to hide
        recording even if your app already uses the microphone.
      </p>
      <p>
        <code>beforeSend</code> can edit or drop a report. If it takes more than three seconds, the original report is
        sent, so keep secrets out of logs and fields rather than relying on it to remove them.
      </p>
      <p>
        Call <code>useTellfixScreenTracking(navigationRef)</code> with your React Navigation or Expo Router container
        ref. Open feedback, mark a screenshot and check the screen name and masks in the report.
      </p>
    </InstallShell>
  );
}

export function InstallFlutter() {
  const context = useInstallContext();
  const snippet =
    installTabs()
      .find((tab) => tab.platform === "flutter")
      ?.code(context.projectKey, `${API_URL}/ingest`) ?? "";
  return (
    <InstallShell context={context}>
      <h1 className="text-2xl font-bold text-emphasis">Tellfix for Flutter</h1>
      <p>Collect feedback on Android (API 24+) and iOS (15+). Use Flutter 3.50, JDK 21 and Xcode 16 or later.</p>
      <h2 className="text-lg font-bold text-emphasis">Install from source</h2>
      <p>
        Put the{" "}
        <a className="text-emphasis underline focus-ring" href="https://github.com/tellfix/tellfix">
          Tellfix checkout
        </a>{" "}
        beside your app. From <code>mobile/flutter</code> run <code>sh tool/prepare.sh</code> to include both native
        SDKs. From your app run <code>flutter pub add tellfix --path ../tellfix/mobile/flutter</code>. Adjust the path
        for your checkout. Rebuild the app.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Start reporting</h2>
      {context.hasLiveKey ? (
        <p>
          The snippet below already uses the public key for {context.projectName ?? "your project"}. Manage your keys in{" "}
          <Link className="text-emphasis underline focus-ring" to={context.settingsHref}>
            Settings
          </Link>
          , and use your own root widget in place of MyApp. If you restrict apps, allow the package name and bundle ID
          in Settings → Apps.
        </p>
      ) : (
        <p>
          Use the public key from{" "}
          <Link className="text-emphasis underline focus-ring" to={context.settingsHref}>
            Settings → Install
          </Link>{" "}
          and your own root widget in place of MyApp. If you restrict apps, allow the package name and bundle ID in
          Settings → Apps.
        </p>
      )}
      <CodePane file="lib/main.dart" code={snippet} ariaLabel="Flutter setup snippet">
        <CopyButton text={snippet} label="Copy snippet" />
      </CodePane>
      <p>
        Add <code>TellfixNavigatorObserver()</code> to your navigator or go_router observers for named routes. For
        optional voice notes add <code>NSMicrophoneUsageDescription</code> to Info.plist and declare{" "}
        <code>android.permission.RECORD_AUDIO</code> in AndroidManifest.xml.
      </p>
      <h2 className="text-lg font-bold text-emphasis">Check a test report</h2>
      <p>
        Wrap private content in <code>TellfixMask(child: ...)</code> inside the scope. Without the scope the native SDK
        captures the screen and cannot see Flutter masks. Embedded maps, video and web views may appear blank. Shake or
        call <code>Tellfix.open()</code>, check the masked screenshot, mark a region and send it. Check the route,
        recent logs and screenshot in your project. Use <code>captureErrors: false</code> to skip automatic Flutter and
        Dart error collection.
      </p>
    </InstallShell>
  );
}
